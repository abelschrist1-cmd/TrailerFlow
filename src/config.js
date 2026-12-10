import "dotenv/config";

export const config = {
  port: Number(process.env.PORT || 7000),
  tmdbApiKey: process.env.TMDB_API_KEY || "",
  requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS || 6500),
  cacheTtlSeconds: Number(process.env.CACHE_TTL_SECONDS || 21600)
};
