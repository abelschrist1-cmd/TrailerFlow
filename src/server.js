import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "./config.js";
import { parseVideoId } from "./matching/ids.js";
import { MemoryCache } from "./cache/memory-cache.js";
import { createImdbProvider } from "./providers/imdb.js";
import { createTmdbProvider } from "./providers/tmdb.js";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(join(here, "../manifest.json"), "utf8"));
const cache = new MemoryCache(config.cacheTtlSeconds);
const providers = [
  createImdbProvider({ timeoutMs: config.requestTimeoutMs }),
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
  try {
    return await Promise.race([
      provider.resolve(parsed),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("provider timeout")), config.requestTimeoutMs);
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

  const cacheKey = `${type}:${parsed.imdbId}:${parsed.season ?? ""}:${parsed.episode ?? ""}`;
  const cached = cache.get(cacheKey);
  if (cached) return sendJson(res, { streams: cached }, cached.some(item => item.url) ? 300 : config.cacheTtlSeconds);

  const streams = [];
  let cacheTtl = config.cacheTtlSeconds;
  for (const provider of providers) {
    try {
      const result = await resolveWithTimeout(provider, parsed);
      for (const item of result) {
        if (item.cacheTtlSeconds) cacheTtl = Math.min(cacheTtl, item.cacheTtlSeconds);
        if (item.url) {
          const ttl = signedUrlTtl(item.url);
          if (ttl !== null) cacheTtl = Math.min(cacheTtl, ttl);
        }
        if (item.ytId && !streams.some(s => s.ytId === item.ytId)) {
          streams.push({ name: item.name, title: item.title, ytId: item.ytId });
        } else if (item.url && !streams.some(s => s.url === item.url)) {
          streams.push({ name: item.name, title: item.title, url: item.url });
        }
      }
    } catch (error) {
      console.warn(`[${provider.name}] ${error.message}`);
    }
  }
  const responseTtl = streams.length ? cacheTtl : 300;
  cache.set(cacheKey, streams, responseTtl);
  return sendJson(res, { streams }, responseTtl);
});

server.listen(config.port, () => {
  console.log(`TrailerFlow listening on http://localhost:${config.port}`);
});
