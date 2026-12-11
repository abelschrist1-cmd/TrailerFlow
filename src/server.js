import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "./config.js";
import { parseVideoId } from "./matching/ids.js";
import { rankCandidates } from "./matching/rank.js";
import { MemoryCache } from "./cache/memory-cache.js";
import { createImdbProvider } from "./providers/imdb.js";
import { createTmdbProvider } from "./providers/tmdb.js";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(join(here, "../manifest.json"), "utf8"));
const cache = new MemoryCache(config.cacheTtlSeconds);
const providers = [
  createImdbProvider({ timeoutMs: 4000 }),
  createTmdbProvider({ apiKey: config.tmdbApiKey, timeoutMs: config.requestTimeoutMs })
];

function sendJson(res, data, maxAge = 300) {
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "cache-control": `public, max-age=${maxAge}`
  });
  res.end(JSON.stringify(data));
}

async function resolveWithTimeout(provider, parsed) {
  let timer;
  // AIOMetadata defaults to a 6-second trailer-addon deadline. Cap each
  // provider below that budget so the addon can return before AIO falls back
  // to its metadata-provider trailer. Providers still run concurrently.
  const timeoutMs = Math.min(
    provider.timeoutMs || config.requestTimeoutMs,
    config.resolutionTimeoutMs
  );
  try {
    return await Promise.race([
      provider.resolve(parsed),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`provider timeout after ${timeoutMs}ms`)), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function signedUrlTtl(url) {
  try {
    const parsed = new URL(url);
    const expiry = parsed.searchParams.get("Expires")
      || parsed.searchParams.get("expires")
      || parsed.searchParams.get("expire");
    if (!expiry || !/^[0-9]+$/.test(expiry)) return null;
    const remaining = Number(expiry) - Math.floor(Date.now() / 1000) - 900;
    return Number.isFinite(remaining) ? Math.max(60, remaining) : null;
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "content-type"
    });
    return res.end();
  }
  const url = new URL(req.url || "/", "http://localhost");
  if (url.pathname === "/manifest.json") return sendJson(res, manifest, 3600);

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
  if (cached) return sendJson(res, { streams: cached }, cached.some(item => item.url) ? 300 : config.cacheTtlSeconds);

  let cacheTtl = config.cacheTtlSeconds;
  const candidates = [];
  // Resolve sources concurrently. The final selector ranks every candidate
  // together instead of blindly preferring whichever provider was listed first.
  const resolved = await Promise.all(providers.map(async provider => {
    try { return await resolveWithTimeout(provider, { ...parsed, type }); }
    catch (error) { console.warn('[' + provider.name + '] ' + error.message); return []; }
  }));

  for (const result of resolved) {
    for (const item of result) {
      if (item.cacheTtlSeconds) cacheTtl = Math.min(cacheTtl, item.cacheTtlSeconds);
      const candidate = {
        name: item.name || "TrailerFlow",
        title: item.title || "Trailer",
        height: Number(item.height) || 0,
        official: item.official === true,
        trailer: item.type === "Trailer",
        direct: typeof item.url === "string",
        url: item.url,
        ytId: item.ytId,
        fallback: item.fallback === true
      };
      if (!candidate.url && !candidate.ytId) continue;
      const duplicate = candidates.some(existing =>
        (candidate.url && existing.url === candidate.url) ||
        (candidate.ytId && existing.ytId === candidate.ytId)
      );
      if (!duplicate) candidates.push(candidate);
    }
  }

  // Use one deterministic selector for IMDb MP4/HLS and TMDB YouTube candidates.
  const pool = rankCandidates(candidates, 4);

  const streams = pool.map(item => ({
    name: item.name,
    title: item.title,
    ...(item.url ? { url: item.url } : {}),
    ...(item.ytId ? { ytId: item.ytId } : {})
  }));
  cache.set(cacheKey, streams, streams.length ? cacheTtl : 300);
  return sendJson(res, { streams }, streams.length ? cacheTtl : 300);
});

server.listen(config.port, () => {
  console.log(`TrailerFlow listening on http://localhost:${config.port}`);
});
