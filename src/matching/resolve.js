import { rankCandidates } from "./rank.js";
import { resolveWithDeadline } from "./provider-deadline.js";

/**
 * IMDb is the only primary source. TMDB is a whole-provider fallback:
 * once we enter TMDB, no IMDb candidates are mixed into that result.
 */
export async function resolveTrailer({
  parsed,
  type,
  imdbProvider,
  tmdbProvider,
  deadlineMs = 4800,
  now = Date.now
}) {
  const startedAt = now();

  if (parsed.imdbId) {
    let imdbResults = [];
    try {
      imdbResults = await resolveWithDeadline(
        imdbProvider,
        { ...parsed, type },
        {
          defaultTimeoutMs: deadlineMs,
          deadlineMs: Math.max(1, Math.min(deadlineMs, (imdbProvider.timeoutMs || deadlineMs)))
        }
      );
    } catch (error) {
      // A missing, inaccessible, or too-slow IMDb result triggers TMDB fallback.
      console.warn("[IMDb] " + error.message);
    }

    const imdbPool = rankCandidates((imdbResults || []).map(item => ({
      name: item.name || "TrailerFlow · IMDb",
      title: item.title || "IMDb trailer",
      height: Number(item.height) || 0,
      official: item.official === true,
      trailer: true,
      direct: typeof item.url === "string",
      url: item.url,
      ytId: item.ytId,
      fallback: item.fallback === true,
      cacheTtlSeconds: item.cacheTtlSeconds,
      qualityVerified: item.qualityVerified === true
    })), 4);

    if (imdbPool.length) {
      return {
        source: "IMDb",
        cacheTtlSeconds: Math.min(...imdbPool.map(item => Number(item.cacheTtlSeconds) || 300)),
        streams: imdbPool.map(item => ({
          name: item.name,
          title: item.title,
          ...(item.url ? { url: item.url } : {}),
          ...(item.ytId ? { ytId: item.ytId } : {})
        }))
      };
    }
  }

  const remainingMs = deadlineMs - (now() - startedAt);
  if (remainingMs <= 0) return { source: null, cacheTtlSeconds: 300, streams: [] };

  try {
    const tmdbResults = await resolveWithDeadline(
      tmdbProvider,
      { ...parsed, type },
      { defaultTimeoutMs: remainingMs, deadlineMs: remainingMs }
    );

    // TMDB is intentionally more permissive than IMDb: allow unknown resolution,
    // but its provider adapter rejects explicit SD/480p-or-lower labels and
    // ranks remaining candidates by quality hints, official status and relevance.
    const streams = (tmdbResults || [])
      .filter(item => item && item.source === "TMDB" && (item.ytId || item.url))
      .slice(0, 4)
      .map(item => ({
        name: item.name || "TrailerFlow · TMDB",
        title: item.title || "TMDB trailer · resolution unverified",
        ...(item.url ? { url: item.url } : {}),
        ...(item.ytId ? { ytId: item.ytId } : {})
      }));
    return { source: streams.length ? "TMDB" : null, cacheTtlSeconds: 1800, streams };
  } catch (error) {
    console.warn("[TMDB fallback] " + error.message);
    return { source: null, cacheTtlSeconds: 300, streams: [] };
  }
}
