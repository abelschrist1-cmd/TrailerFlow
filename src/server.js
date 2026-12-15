import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { isIP } from "node:net";
import { TokenBucketRateLimiter } from "./security/rate-limiter.js";
import { config } from "./config.js";
import { parseVideoId } from "./matching/ids.js";
import { createIdentifierResolver } from "./matching/identifier-enrichment.js";
import { resolveTrailer } from "./matching/resolve.js";
import { MemoryCache } from "./cache/memory-cache.js";
import { SingleFlight } from "./cache/single-flight.js";
import { createImdbProvider } from "./providers/imdb.js";
import { createTmdbProvider } from "./providers/tmdb.js";
import { createTenraiProvider } from "./providers/tenrai.js";
import { createYoutubeVerifier } from "./providers/youtube.js";
import { createYoutubeSearchProvider } from "./providers/youtube-search.js";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(join(here, "../manifest.json"), "utf8"));
const defaultCache = new MemoryCache(config.cacheTtlSeconds, config.cacheMaxEntries);
const defaultSingleFlight = new SingleFlight();
const defaultIdentifierResolver = createIdentifierResolver({
  tmdbApiKey: config.tmdbApiKey,
  timeoutMs: Math.min(config.requestTimeoutMs, 4500)
});
const defaultImdbProvider = createImdbProvider({ timeoutMs: Math.min(config.requestTimeoutMs, 6000) });
const defaultYoutubeInspector = createYoutubeVerifier({ timeoutMs: 1800, regionCode: config.playbackRegion });
const defaultTenraiProvider = createTenraiProvider({
  timeoutMs: Math.min(config.requestTimeoutMs, 4000),
  inspectYoutube: defaultYoutubeInspector,
  regionCode: config.playbackRegion
});
const defaultTmdbProvider = createTmdbProvider({
  apiKey: config.tmdbApiKey,
  timeoutMs: Math.max(config.requestTimeoutMs, 5000),
  inspectYoutube: defaultYoutubeInspector,
  regionCode: config.playbackRegion
});
const defaultYoutubeSearchProvider = createYoutubeSearchProvider({
  youtubeApiKey: config.youtubeApiKey,
  tmdbApiKey: config.tmdbApiKey,
  dailySearchLimit: config.youtubeDailySearchLimit,
  timeoutMs: Math.min(config.requestTimeoutMs, 2200),
  inspectYoutube: defaultYoutubeInspector,
  regionCode: config.playbackRegion
});

function sendJson(res, data, maxAge = 300, status = 200, cacheControl = null, allowAddonCors = false) {
  if (res.destroyed || res.writableEnded) return;
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": cacheControl || ("public, max-age=" + Math.max(0, Math.floor(maxAge)))
  };
  if (allowAddonCors) {
    headers["access-control-allow-origin"] = "*";
    headers["vary"] = "Origin";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
}

function clientAddress(req) {
  // Best-effort rate-limit grouping only, never authentication. Do not trust
  // X-Forwarded-For: callers can prepend forged addresses to that list.
  const edgeAddress = req.headers["cf-connecting-ip"];
  if (typeof edgeAddress === "string" && isIP(edgeAddress.trim())) return edgeAddress.trim().toLowerCase();
  return String(req.socket?.remoteAddress || "unknown").slice(0, 100).toLowerCase();
}

function ratePolicy(pathname) {
  if (pathname === "/manifest.json") return { name: "manifest", capacity: 30, refillPerSecond: 0.5, globalCapacity: 300, globalRefillPerSecond: 10 };
  if (pathname === "/api/status" || pathname === "/api/diagnostics") return { name: "status", capacity: 20, refillPerSecond: 1 / 3, globalCapacity: 300, globalRefillPerSecond: 10 };
  if (pathname.startsWith("/stream/")) return { name: "stream", capacity: 60, refillPerSecond: 1, globalCapacity: 200, globalRefillPerSecond: 10 };
  return null;
}

export function createTrailerFlowServer({
  appManifest = manifest,
  appConfig = config,
  cacheStore = defaultCache,
  rateLimiter = new TokenBucketRateLimiter(),
  singleFlightStore = defaultSingleFlight,
  imdbProvider = defaultImdbProvider,
  tmdbProvider = defaultTmdbProvider,
  identifierResolver = defaultIdentifierResolver,
  tenraiProvider = defaultTenraiProvider,
  youtubeSearchProvider = defaultYoutubeSearchProvider
} = {}) {
  // Diagnostics belong to this server instance. Keeping this state inside the
  // factory prevents test servers (and any future embedded instances) from
  // leaking provider history into one another.
  const recentResolutionDiagnostics = [];
  function recordResolutionDiagnostic({ requestId, requestedId, identifiers, type, source, streams, cached = false, attempts = [], durationMs = null }) {
    const stream = Array.isArray(streams) ? streams[0] : null;
    const streamList = Array.isArray(streams) ? streams : [];
    const title = String(stream?.title || "No playable trailer returned").slice(0, 240);
    const heightMatch = title.match(/(\d{3,4})p\s+(verified|observed)/i);
    const qualityInspection = heightMatch
      ? { status: heightMatch[2].toLowerCase(), height: Number(heightMatch[1]) }
      : /unknown|unverified/i.test(title)
        ? { status: "unknown", height: null }
        : { status: "not_reported", height: null };
    recentResolutionDiagnostics.unshift({
      timestamp: new Date().toISOString(),
      requestId,
      requestedId,
      identifiers: identifiers ? {
        imdbId: identifiers.imdbId || null,
        tmdbId: identifiers.tmdbId || null,
        tvdbId: identifiers.tvdbId || null,
        kitsuId: identifiers.kitsuId || null,
        malId: identifiers.malId || null,
        anilistId: identifiers.anilistId || null,
        anidbId: identifiers.anidbId || null,
        season: identifiers.season ?? null,
        episode: identifiers.episode ?? null
      } : null,
      durationMs,
      type,
      provider: source || (stream?.name || "").replace(/^.*?·\s*/, "") || "none",
      title,
      qualityInspection,
      outcome: stream ? "trailer_choices_returned" : "no_trailer",
      streamCount: streamList.length,
      providers: streamList.map(item => String(item?.title || "").split(" ·")[0]).filter(Boolean),
      cached,
      attempts: Array.isArray(attempts) ? attempts.slice(0, 8) : []
    });
    if (recentResolutionDiagnostics.length > 30) recentResolutionDiagnostics.length = 30;
  }

  return createServer(async (req, res) => {
    let allowAddonCors = false;
    try {
      // Baseline protections apply to every response, including errors.
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("referrer-policy", "strict-origin-when-cross-origin");
      res.setHeader("x-frame-options", "DENY");
      res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
      res.setHeader("x-permitted-cross-domain-policies", "none");
      res.setHeader("x-dns-prefetch-control", "off");
      res.setHeader("cross-origin-opener-policy", "same-origin");
      if (process.env.NODE_ENV === "production") {
        res.setHeader("strict-transport-security", "max-age=31536000; includeSubDomains");
      }

      const rawUrl = req.url || "/";
      if (rawUrl.length > 2048) {
        res.writeHead(414, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        return res.end("URI too long.");
      }
      const url = new URL(rawUrl, "http://localhost");
      allowAddonCors = url.pathname === "/manifest.json" || url.pathname.startsWith("/stream/");

      if (req.method === "OPTIONS") {
        if (!allowAddonCors) {
          res.writeHead(405, { "allow": "GET", "cache-control": "no-store" });
          return res.end();
        }
        res.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "content-type",
          "access-control-max-age": "86400",
          "vary": "Origin"
        });
        return res.end();
      }

      if (req.method !== "GET") {
        res.writeHead(405, {
          "allow": "GET, OPTIONS",
          "content-type": "application/json; charset=utf-8",
        });
        return res.end(JSON.stringify({ streams: [] }));
      }

      const policy = ratePolicy(url.pathname);
      if (policy) {
        const clientLimit = rateLimiter.consume(policy.name + ":" + clientAddress(req), policy);
        if (!clientLimit.allowed) {
          res.setHeader("retry-after", String(clientLimit.retryAfterSeconds));
          return sendJson(res, policy.name === "status" ? { error: "rate_limited" } : { streams: [] }, 0, 429, "no-store", allowAddonCors);
        }
        // Global backstop protects a single instance even when requests arrive
        // from many IPs or a caller attempts to rotate/spoof forwarded addresses.
        const globalLimit = rateLimiter.consume("global:" + policy.name, {
          capacity: policy.globalCapacity,
          refillPerSecond: policy.globalRefillPerSecond
        });
        if (!globalLimit.allowed) {
          res.setHeader("retry-after", String(globalLimit.retryAfterSeconds));
          return sendJson(res, policy.name === "status" ? { error: "rate_limited" } : { streams: [] }, 0, 429, "no-store", allowAddonCors);
        }
      }

      if (url.pathname === "/") {
        try {
          const html = await readFile(join(here, "../public/index.html"), "utf8");
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; script-src-attr 'none'; connect-src 'self'",
            "x-content-type-options": "nosniff",
            "referrer-policy": "strict-origin-when-cross-origin",
            "x-frame-options": "DENY",
            "permissions-policy": "camera=(), microphone=(), geolocation=()"
          });
          return res.end(html);
        } catch {
          res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
          return res.end("TrailerPlus Control Center is unavailable.");
        }
      }

      if (url.pathname === "/style.css") {
        try {
          const stylesheet = await readFile(join(here, "../public/style.css"), "utf8");
          res.writeHead(200, {
            "content-type": "text/css; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff"
          });
          return res.end(stylesheet);
        } catch {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
          return res.end("Stylesheet not found.");
        }
      }

      if (url.pathname === "/app.js") {
        try {
          const script = await readFile(join(here, "../public/app.js"), "utf8");
          res.writeHead(200, {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff"
          });
          return res.end(script);
        } catch {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
          return res.end("Application script not found.");
        }
      }

      if (url.pathname === "/logo.svg") {
        try {
          const svg = await readFile(join(here, "../public/logo.svg"), "utf8");
          res.writeHead(200, {
            "content-type": "image/svg+xml; charset=utf-8",
            "cache-control": "public, max-age=86400",
            "x-content-type-options": "nosniff"
          });
          return res.end(svg);
        } catch {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          return res.end("Logo not found.");
        }
      }

      const publicImages = {
        "/logos/imdb.png": { file: "imdb.png", contentType: "image/png" },
        "/logos/tmdb.png": { file: "tmdb.png", contentType: "image/png" },
        "/logos/imdb.svg": { file: "imdb.svg", contentType: "image/svg+xml; charset=utf-8" },
        "/logos/tmdb.svg": { file: "tmdb.svg", contentType: "image/svg+xml; charset=utf-8" }
      };
      if (Object.hasOwn(publicImages, url.pathname)) {
        try {
          const asset = publicImages[url.pathname];
          const image = await readFile(join(here, "../public/logos", asset.file));
          res.writeHead(200, {
            "content-type": asset.contentType,
            "cache-control": "public, max-age=86400",
            "x-content-type-options": "nosniff"
          });
          return res.end(image);
        } catch {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          return res.end("Provider logo not found.");
        }
      }

      if (url.pathname === "/manifest.json") return sendJson(res, appManifest, 0, 200, "no-store", true);

      if (url.pathname === "/api/diagnostics") return sendJson(res, {
        ok: true,
        description: "Recent TrailerPlus stream resolutions with request IDs, requested identifiers, provider attempts, cache status, and selected-trailer quality inspection. Titles are not supplied by the Stremio stream protocol.",
        recentResolutions: recentResolutionDiagnostics
      }, 0, 200, "no-store");

      if (url.pathname === "/api/status") return sendJson(res, {
        ok: true,
        version: appManifest.version,
        providers: {
          imdb: true,
          tmdb: Boolean(appConfig.tmdbApiKey),
          youtubeResolutionInspection: true,
          tenraiAnimeTrailers: true,
          youtubeGlobalSearch: Boolean(appConfig.youtubeApiKey && appConfig.tmdbApiKey && Number(appConfig.youtubeDailySearchLimit) > 0)
        },
        resolutionPolicy: {
          primary: "IMDb",
          fallback: "Confirmed anime: Tenrai → TMDB → YouTube Global; regular content: TMDB → YouTube Global",
          providerOrder: ["IMDb", "Tenrai (confirmed anime only)", "TMDB", "YouTube Global"],
          selectionStrategy: "ordered-provider-fallback-pack",
          maxStreamsPerRequest: 5,
          mixesProviders: true,
          imdbPreferredVerifiedHeight: 1080,
          imdbAllowsUnknownResolution: true,
          imdbRejectsConfirmedBelowHd: true,
          resolutionDeadlineMs: appConfig.resolutionTimeoutMs,
          providerBudgetsMs: { imdb: Math.floor(appConfig.resolutionTimeoutMs * 2500 / 5700), idEnrichment: Math.floor(appConfig.resolutionTimeoutMs * 1600 / 5700), tmdb: Math.floor(appConfig.resolutionTimeoutMs * 2300 / 5700), tenrai: Math.floor(appConfig.resolutionTimeoutMs * 900 / 5700), youtubeGlobalSearch: Math.floor(appConfig.resolutionTimeoutMs * 2200 / 5700), minimumTmdbFallback: Math.floor(appConfig.resolutionTimeoutMs * 1500 / 5700) },
          emptyResultCacheTtlSeconds: 45,
          tmdbRequiresVerifiedResolution: false,
          tmdbAllowsUnknownResolution: true,
          tmdbRejectsExplicitSdAnd480pOrLower: true,
          youtubePlaybackInspection: "reject-confirmed-480p-or-lower-allow-unknown",
          tmdbSmartRanking: true,
          tenraiAnimeMinimumAcceptedHeight: 0,
          tenraiAnimeRejectsConfirmedHeightAtOrBelow: 480,
          tenraiAnimeAllowsUnknownResolution: true,
          tenraiAnimePrefersVerifiedHd: true,
          playbackRegion: appConfig.playbackRegion || null,
          regionAwareCandidateFiltering: Boolean(appConfig.playbackRegion),
          youtubeAvailabilityInspection: appConfig.playbackRegion
            ? "regional search first; worldwide fallback requires positive target-region HD preflight for " + appConfig.playbackRegion
            : "worldwide search with best-effort player availability inspection",
          worldwideFallbackRequiresVerifiedTargetRegionHd: Boolean(appConfig.playbackRegion),
          youtubeSearchDailyLimit: Number(appConfig.youtubeDailySearchLimit) || 0
        },
        providerHealth: {
          imdb: typeof imdbProvider?.getStats === "function" ? imdbProvider.getStats() : null,
          identifierEnrichment: typeof identifierResolver?.getStats === "function" ? identifierResolver.getStats() : null,
          tenrai: typeof tenraiProvider?.getStats === "function" ? tenraiProvider.getStats() : null,
          youtubeGlobalSearch: typeof youtubeSearchProvider?.getStats === "function" ? youtubeSearchProvider.getStats() : null,
        },
        performance: {
          cache: cacheStore.getStats(),
          inFlightResolutions: singleFlightStore.size
        },
        integration: "aiometadata-trailer-projection-v1",
        clientCompatibility: { stremioProtocol: true, nuvio: true, aiometadata: true, aiometadataDefaultTimeoutMs: 6000, responseShape: "{ streams: [] }", orderedTrailerFallbacks: true, maxTrailerChoices: 5 },
        qualityPolicy: "prefer-verified-hd; allow-unknown-resolution; reject-confirmed-sd; tenrai-confirmed-anime-only; exact-id-youtube-global-search; region-first-with-target-region-hd-worldwide-fallback; english-dub-first-then-original-language"
      }, 0, 200, "no-store");

      const parts = url.pathname.split("/");
      if (parts.length !== 4 || parts[1] !== "stream" ||
          !["movie", "series"].includes(parts[2]) || !parts[3].endsWith(".json")) {
        res.writeHead(404, allowAddonCors ? { "access-control-allow-origin": "*", "vary": "Origin" } : {});
        return res.end("Not found");
      }

      const requestStartedAt = performance.now();
      const requestId = randomUUID();
      const type = parts[2];
      const encodedId = parts[3].slice(0, -5);
      let parsed;
      try {
        parsed = parseVideoId(encodedId);
      } catch {
        parsed = null;
      }

      // Nuvio expects the standard stream envelope. Invalid IDs are a clean
      // empty result, not an exception or an HTML error page.
      if (!parsed) {
        recordResolutionDiagnostic({ requestId, requestedId: encodedId.slice(0, 128), identifiers: null, type, source: null, streams: [], durationMs: Math.round(performance.now() - requestStartedAt) });
        return sendJson(res, { streams: [] }, 60, 200, null, true);
      }
      const requestedBaseId = parsed.imdbId ||
        (parsed.tmdbId ? "tmdb:" + parsed.tmdbId :
          parsed.tvdbId ? "tvdb:" + parsed.tvdbId :
            parsed.kitsuId ? "kitsu:" + parsed.kitsuId :
              parsed.malId ? "mal:" + parsed.malId :
                parsed.anilistId ? "anilist:" + parsed.anilistId : "anidb:" + parsed.anidbId);
      const requestedId = requestedBaseId +
        (parsed.season !== null && parsed.episode !== null ? ":" + parsed.season + ":" + parsed.episode : "");

      const sourceId = parsed.imdbId || (parsed.tmdbId ? "tmdb:" + parsed.tmdbId :
        parsed.tvdbId ? "tvdb:" + parsed.tvdbId :
          parsed.kitsuId ? "kitsu:" + parsed.kitsuId :
            parsed.malId ? "mal:" + parsed.malId :
              parsed.anilistId ? "anilist:" + parsed.anilistId :
                "anidb:" + parsed.anidbId);
      const cacheKey = [type, sourceId, parsed.season ?? "", parsed.episode ?? ""].join(":");
      let cachedEntry;
      let cached;
      if (typeof cacheStore.getWithTtl === "function") {
        cachedEntry = cacheStore.getWithTtl(cacheKey);
        cached = cachedEntry?.value;
      } else {
        cached = cacheStore.get(cacheKey);
      }
      if (cached !== undefined) {
        const remainingTtl = cachedEntry?.ttlSeconds;
        recordResolutionDiagnostic({
          requestId,
          requestedId,
          identifiers: parsed,
          type,
          source: null,
          streams: cached,
          cached: true,
          durationMs: Math.round(performance.now() - requestStartedAt)
        });
        return sendJson(res, { streams: cached },
          Number.isFinite(remainingTtl) ? Math.min(300, remainingTtl) : 300,
          200,
          Number.isFinite(remainingTtl) && remainingTtl <= 0 ? "no-store" : null,
          true);
      }

      const resolution = await singleFlightStore.run(cacheKey, async () => {
        const result = await resolveTrailer({
          parsed,
          type,
          imdbProvider,
          tmdbProvider,
          identifierResolver,
          tenraiProvider,
          youtubeSearchProvider,
          deadlineMs: appConfig.resolutionTimeoutMs
        });
        const streams = Array.isArray(result?.streams) ? result.streams : [];
        recordResolutionDiagnostic({ requestId, requestedId, identifiers: result?.identifiers || parsed, type, source: result?.source || null, streams, attempts: result?.attempts || [], durationMs: Math.round(performance.now() - requestStartedAt) });
        const requestedTtl = Number(result?.cacheTtlSeconds);
        const cacheTtl = streams.length
          ? (Number.isFinite(requestedTtl)
            ? Math.max(0, Math.min(appConfig.cacheTtlSeconds, requestedTtl))
            : appConfig.cacheTtlSeconds)
          : 45;
        // A signed direct-file URL can remain playable even when it is too
        // close to expiry for safe caching. Never cache or advertise it beyond
        // the provider's explicit safe TTL.
        if (cacheTtl > 0) cacheStore.set(cacheKey, streams, cacheTtl);
        return { streams, cacheTtl };
      });

      return sendJson(res, { streams: resolution.streams }, Math.min(resolution.cacheTtl, 300), 200,
        resolution.cacheTtl > 0 ? null : "no-store", true);
    } catch (error) {
      console.error("[request] " + (error instanceof Error ? error.message : "unexpected failure"));
      // Keep the addon's response contract stable for Nuvio even during
      // transient upstream failures. Do not leak provider errors to clients.
      if (!res.headersSent) return sendJson(res, { streams: [] }, 0, 200, "no-store", allowAddonCors);
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  });
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath === import.meta.url) {
  const server = createTrailerFlowServer();
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 30_000;
  server.maxHeadersCount = 50;
  server.maxRequestsPerSocket = 1000;
  server.listen(config.port, () => {
    console.log("TrailerPlus listening on http://localhost:" + config.port);
  });
}
