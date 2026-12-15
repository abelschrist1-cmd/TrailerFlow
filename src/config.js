import "dotenv/config";

function integerEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(name + " must be an integer between " + min + " and " + max);
  }
  return value;
}

export const config = Object.freeze({
  port: integerEnv("PORT", 7000, 1, 65535),
  tmdbApiKey: String(process.env.TMDB_API_KEY || "").trim(),
  youtubeApiKey: String(process.env.YOUTUBE_API_KEY || "").trim(),
  youtubeDailySearchLimit: Math.min(100, integerEnv("YOUTUBE_DAILY_SEARCH_LIMIT", 60, 0, 1000)),
  playbackRegion: (() => {
    const value = String(process.env.PLAYBACK_REGION || "").trim().toUpperCase();
    if (value && !/^[A-Z]{2}$/.test(value)) throw new Error("PLAYBACK_REGION must be a two-letter ISO country code");
    return value;
  })(),
  requestTimeoutMs: integerEnv("REQUEST_TIMEOUT_MS", 6500, 500, 15000),
  resolutionTimeoutMs: integerEnv("RESOLUTION_TIMEOUT_MS", 5700, 500, 28000),
  cacheTtlSeconds: integerEnv("CACHE_TTL_SECONDS", 21600, 60, 86400),
  cacheMaxEntries: integerEnv("CACHE_MAX_ENTRIES", 1000, 50, 10000)
});
