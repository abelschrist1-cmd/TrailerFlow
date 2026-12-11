import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "./config.js";
import { parseVideoId } from "./matching/ids.js";
import { resolveTrailer } from "./matching/resolve.js";
import { MemoryCache } from "./cache/memory-cache.js";
import { SingleFlight } from "./cache/single-flight.js";
import { createImdbProvider } from "./providers/imdb.js";
import { createTmdbProvider } from "./providers/tmdb.js";
import { createYoutubeVerifier } from "./providers/youtube.js";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(join(here, "../manifest.json"), "utf8"));
const cache = new MemoryCache(config.cacheTtlSeconds, config.cacheMaxEntries);
const singleFlight = new SingleFlight();
const imdbProvider = createImdbProvider({ timeoutMs: Math.min(config.requestTimeoutMs, 1800) });
const youtubeInspector = createYoutubeVerifier({ timeoutMs: 900 });
const tmdbProvider = createTmdbProvider({ apiKey: config.tmdbApiKey, timeoutMs: config.requestTimeoutMs, inspectYoutube: youtubeInspector });

function sendJson(res, data, maxAge = 300, status = 200) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "cache-control": `public, max-age=${Math.max(0, Math.floor(maxAge))}`
  });
  res.end(JSON.stringify(data));
}

const server = createServer(async (req, res) => {
  try {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "content-type"
    });
    return res.end();
  }

  const url = new URL(req.url || "/", "http://localhost");
  if (url.pathname === "/") {
    try {
      const html = await readFile(join(here, "../public/index.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(html);
    } catch {
      res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
      return res.end("TrailerFlow Control Center is unavailable.");
    }
  }

  if (url.pathname === "/manifest.json") return sendJson(res, manifest, 3600);
  if (url.pathname === "/api/status") return sendJson(res, {
    ok: true,
    version: manifest.version,
    providers: { imdb: true, tmdb: Boolean(config.tmdbApiKey), youtubeResolutionInspection: true },
    resolutionPolicy: {
      primary: "IMDb",
      fallback: "TMDB",
      imdbMinimumVerifiedHeight: 1080,
      imdbRejectsUnknownAndSd: true,
      tmdbRequiresVerifiedResolution: false,
      tmdbAllowsUnknownResolution: true,
      tmdbRejectsExplicitSdAnd480pOrLower: true,
      youtubePlaybackInspection: "reject-confirmed-480p-or-lower-allow-unknown",
      tmdbSmartRanking: true,
      youtubeSmartSearch: false
    },
    performance: { cache: cache.getStats(), inFlightResolutions: singleFlight.size },
    integration: "aiometadata-stream-v1",
    qualityPolicy: "provider-specific-imdb-strict-tmdb-flexible"
  }, 30);

  const parts = url.pathname.split("/");
  if (parts.length !== 4 || parts[1] !== "stream" || !["movie", "series"].includes(parts[2]) || !parts[3].endsWith(".json")) {
    res.writeHead(404, { "access-control-allow-origin": "*" });
    return res.end("Not found");
  }

  const type = parts[2];
  const encodedId = parts[3].slice(0, -5);
  let parsed;
  try { parsed = parseVideoId(encodedId); } catch { parsed = null; }
  if (!parsed) return sendJson(res, { streams: [] }, 60);

  const sourceId = parsed.imdbId || (parsed.tmdbId ? `tmdb:${parsed.tmdbId}` : `tvdb:${parsed.tvdbId}`);
  const cacheKey = `${type}:${sourceId}:${parsed.season ?? ""}:${parsed.episode ?? ""}`;
  const cached = cache.get(cacheKey);
  if (cached !== undefined) return sendJson(res, { streams: cached }, 300);

  const resolution = await singleFlight.run(cacheKey, async () => {
    const result = await resolveTrailer({
      parsed, type, imdbProvider, tmdbProvider,
      deadlineMs: config.resolutionTimeoutMs
    });
    const streams = result.streams || [];
    const cacheTtl = streams.length
      ? Math.max(60, Math.min(config.cacheTtlSeconds, result.cacheTtlSeconds || 1800))
      : 300;
    cache.set(cacheKey, streams, cacheTtl);
    return { streams, cacheTtl };
  });

  return sendJson(res, { streams: resolution.streams }, Math.min(resolution.cacheTtl, 300));
  } catch (error) {
    console.error("[request] " + (error?.message || "unexpected failure"));
    if (!res.headersSent) return sendJson(res, { streams: [] }, 0, 500);
    if (!res.writableEnded) res.end();
  }
});

server.listen(config.port, () => {
  console.log(`TrailerFlow listening on http://localhost:${config.port}`);
});
