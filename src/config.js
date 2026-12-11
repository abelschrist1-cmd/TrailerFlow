import "dotenv/config";

export const config = {
  port: Number(process.env.PORT || 7000),
  tmdbApiKey: process.env.TMDB_API_KEY || "",
  requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS || 6500),
  resolutionTimeoutMs: Number(process.env.RESOLUTION_TIMEOUT_MS || 4800),
  cacheTtlSeconds: Number(process.env.CACHE_TTL_SECONDS || 21600),
  cacheMaxEntries: Number(process.env.CACHE_MAX_ENTRIES || 1000)
};
