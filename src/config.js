import "dotenv/config";

export const config = {
  port: Number(process.env.PORT || 7000),
  tmdbApiKey: process.env.TMDB_API_KEY || "",
  youtubeApiKey: process.env.YOUTUBE_API_KEY || "",
  youtubeDailySearchLimit: Number(process.env.YOUTUBE_DAILY_SEARCH_LIMIT || 80),
  requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS || 6500),
  // AIOMetadata's documented default addon timeout is 6 seconds. Leave
  // headroom for routing, JSON serialization, and network latency.
  resolutionTimeoutMs: Number(process.env.RESOLUTION_TIMEOUT_MS || 4800),
  cacheTtlSeconds: Number(process.env.CACHE_TTL_SECONDS || 21600)
};
