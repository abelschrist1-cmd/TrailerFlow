import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { config } from "./config.js";
import { parseVideoId } from "./matching/ids.js";
import { createIdentifierResolver } from "./matching/identifier-enrichment.js";
import { resolveTrailer } from "./matching/resolve.js";
import { MemoryCache } from "./cache/memory-cache.js";
import { SingleFlight } from "./cache/single-flight.js";
import { createImdbProvider } from "./providers/imdb.js";
import { createTmdbProvider } from "./providers/tmdb.js";
import { createKinoCheckProvider } from "./providers/kinocheck.js";
import { createTenraiProvider } from "./providers/tenrai.js";
import { createYoutubeVerifier } from "./providers/youtube.js";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(join(here, "../manifest.json"), "utf8"));
const defaultCache = new MemoryCache(config.cacheTtlSeconds, config.cacheMaxEntries);
const defaultSingleFlight = new SingleFlight();
const defaultIdentifierResolver = createIdentifierResolver({
  tmdbApiKey: config.tmdbApiKey,
  timeoutMs: Math.min(config.requestTimeoutMs, 1800)
});
const defaultImdbProvider = createImdbProvider({ timeoutMs: Math.min(config.requestTimeoutMs, 1400) });
const defaultYoutubeInspector = createYoutubeVerifier({ timeoutMs: 900 });
const defaultKinoCheckProvider = createKinoCheckProvider({
  apiKey: config.kinoCheckApiKey,
  tmdbApiKey: config.tmdbApiKey,
  timeoutMs: Math.min(config.requestTimeoutMs, 1800),
  inspectYoutube: defaultYoutubeInspector
});
const defaultTenraiProvider = createTenraiProvider({
  timeoutMs: Math.min(config.requestTimeoutMs, 1800),
  inspectYoutube: defaultYoutubeInspector
});
const defaultTmdbProvider = createTmdbProvider({
  apiKey: config.tmdbApiKey,
  timeoutMs: config.requestTimeoutMs,
  inspectYoutube: defaultYoutubeInspector
});

function sendJson(res, data, maxAge = 300, status = 200, cacheControl = null) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, OPTIONS",
    "cache-control": cacheControl || ("public, max-age=" + Math.max(0, Math.floor(maxAge))),
    "x-content-type-options": "nosniff"
  });
  res.end(JSON.stringify(data));
}

export function createTrailerFlowServer({
  appManifest = manifest,
  appConfig = config,
  cacheStore = defaultCache,
  singleFlightStore = defaultSingleFlight,
  imdbProvider = defaultImdbProvider,
  kinoCheckProvider = defaultKinoCheckProvider,
  tmdbProvider = defaultTmdbProvider,
  identifierResolver = defaultIdentifierResolver,
  tenraiProvider = defaultTenraiProvider
} = {}) {
  return createServer(async (req, res) => {
    try {
      // Apply baseline browser protections consistently to every route.
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("referrer-policy", "strict-origin-when-cross-origin");
      res.setHeader("x-frame-options", "DENY");
      res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "content-type",
          "access-control-max-age": "86400"
        });
        return res.end();
      }

      if (req.method !== "GET") {
        res.writeHead(405, {
          "allow": "GET, OPTIONS",
          "content-type": "application/json; charset=utf-8",
          "access-control-allow-origin": "*"
        });
        return res.end(JSON.stringify({ streams: [] }));
      }

      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname === "/") {
        try {
          const html = await readFile(join(here, "../public/index.html"), "utf8");
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; img-src 'self' data: https://cdn.brandfetch.io; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'",
            "x-content-type-options": "nosniff",
            "referrer-policy": "strict-origin-when-cross-origin",
            "x-frame-options": "DENY",
            "permissions-policy": "camera=(), microphone=(), geolocation=()"
          });
          return res.end(html);
        } catch {
          res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
          return res.end("Trailer+ Control Center is unavailable.");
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
        "/logos/imdb.png": "imdb.png",
        "/logos/tmdb.png": "tmdb.png",
        "/logos/kinocheck.png": "kinocheck.png"
      };
      if (Object.hasOwn(publicImages, url.pathname)) {
        try {
          const image = await readFile(join(here, "../public/logos", publicImages[url.pathname]));
          res.writeHead(200, {
            "content-type": "image/png",
            "cache-control": "public, max-age=86400",
            "x-content-type-options": "nosniff"
          });
          return res.end(image);
        } catch {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          return res.end("Provider logo not found.");
        }
      }

      if (url.pathname === "/manifest.json") return sendJson(res, appManifest, 0, 200, "no-store");

      if (url.pathname === "/api/status") return sendJson(res, {
        ok: true,
        version: appManifest.version,
        providers: {
          imdb: true,
          tmdb: Boolean(appConfig.tmdbApiKey),
          kinoCheck: true,
          kinoCheckApiKeyConfigured: Boolean(appConfig.kinoCheckApiKey),
          youtubeResolutionInspection: true,
          tenraiAnimeTrailers: true
        },
        resolutionPolicy: {
          primary: "IMDb",
          fallback: "KinoCheck → TMDB",
          providerOrder: ["Tenrai (confirmed anime only)", "IMDb", "KinoCheck", "TMDB"],
          selectionStrategy: "sequential-first-valid-provider",
          maxStreamsPerRequest: 1,
          mixesProviders: false,
          imdbMinimumVerifiedHeight: 1080,
          imdbRejectsUnknownAndSd: true,
          tmdbRequiresVerifiedResolution: false,
          tmdbAllowsUnknownResolution: true,
          tmdbRejectsExplicitSdAnd480pOrLower: true,
          youtubePlaybackInspection: "reject-confirmed-480p-or-lower-allow-unknown",
          tmdbSmartRanking: true,
          tenraiAnimeMinimumAcceptedHeight: 0,
          tenraiAnimeRejectsConfirmedHeightAtOrBelow: 480,
          tenraiAnimeAllowsUnknownResolution: true,
          tenraiAnimePrefersVerifiedHd: true,
          youtubeSmartSearch: false
        },
        providerHealth: {
          identifierEnrichment: typeof identifierResolver?.getStats === "function" ? identifierResolver.getStats() : null,
          tenrai: typeof tenraiProvider?.getStats === "function" ? tenraiProvider.getStats() : null,
          kinoCheck: typeof kinoCheckProvider?.getStats === "function" ? kinoCheckProvider.getStats() : null
        },
        performance: {
          cache: cacheStore.getStats(),
          inFlightResolutions: singleFlightStore.size
        },
        integration: "aiometadata-stream-v2",
        qualityPolicy: "anime-tenrai-reject-confirmed-480p-or-lower-allow-unknown; imdb-verified-1080p-kinoCheck-hd-tmdb-flexible"
      }, 30);

      const parts = url.pathname.split("/");
      if (parts.length !== 4 || parts[1] !== "stream" ||
          !["movie", "series"].includes(parts[2]) || !parts[3].endsWith(".json")) {
        res.writeHead(404, { "access-control-allow-origin": "*" });
        return res.end("Not found");
      }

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
      if (!parsed) return sendJson(res, { streams: [] }, 60);

      const sourceId = parsed.imdbId || (parsed.tmdbId ? "tmdb:" + parsed.tmdbId :
        parsed.tvdbId ? "tvdb:" + parsed.tvdbId :
          parsed.kitsuId ? "kitsu:" + parsed.kitsuId :
            parsed.malId ? "mal:" + parsed.malId :
              parsed.anilistId ? "anilist:" + parsed.anilistId :
                "anidb:" + parsed.anidbId);
      const cacheKey = [type, sourceId, parsed.season ?? "", parsed.episode ?? ""].join(":");
      const cached = cacheStore.get(cacheKey);
      if (cached !== undefined) return sendJson(res, { streams: cached }, 300);

      const resolution = await singleFlightStore.run(cacheKey, async () => {
        const result = await resolveTrailer({
          parsed,
          type,
          imdbProvider,
          kinoCheckProvider,
          tmdbProvider,
          identifierResolver,
          tenraiProvider,
          deadlineMs: appConfig.resolutionTimeoutMs
        });
        const streams = Array.isArray(result?.streams) ? result.streams : [];
        const requestedTtl = Number(result?.cacheTtlSeconds) || 300;
        const cacheTtl = streams.length
          ? Math.max(60, Math.min(appConfig.cacheTtlSeconds, requestedTtl))
          : 300;
        cacheStore.set(cacheKey, streams, cacheTtl);
        return { streams, cacheTtl };
      });

      return sendJson(res, { streams: resolution.streams }, Math.min(resolution.cacheTtl, 300));
    } catch (error) {
      console.error("[request] " + (error instanceof Error ? error.message : "unexpected failure"));
      // Keep the addon's response contract stable for Nuvio even during
      // transient upstream failures. Do not leak provider errors to clients.
      if (!res.headersSent) return sendJson(res, { streams: [] }, 0, 200);
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  });
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath === import.meta.url) {
  const server = createTrailerFlowServer();
  server.listen(config.port, () => {
    console.log("Trailer+ listening on http://localhost:" + config.port);
  });
}
