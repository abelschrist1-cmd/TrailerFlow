import { rankCandidates } from "./rank.js";
import { resolveWithDeadline } from "./provider-deadline.js";

function safeMessage(error) {
  return error instanceof Error ? error.message : String(error || "unknown provider error");
}

/**
 * IMDb is the only primary source. TMDB is a whole-provider fallback:
 * once we enter TMDB, no IMDb candidates are mixed into that result.
 */
export async function resolveTrailer({
  parsed,
  type,
  imdbProvider,
  kinoCheckProvider,
  tmdbProvider,
  deadlineMs = 4800,
  now = Date.now
}) {
  const startedAt = now();
  const validType = type === "movie" || type === "series";
  if (!validType || !parsed || typeof parsed !== "object") {
    return { source: null, cacheTtlSeconds: 300, streams: [] };
  }

  if (parsed.imdbId) {
    try {
      const imdbResults = await resolveWithDeadline(
        imdbProvider,
        { ...parsed, type },
        {
          defaultTimeoutMs: deadlineMs,
          deadlineMs: Math.max(1, Math.min(deadlineMs, Number(imdbProvider?.timeoutMs) || deadlineMs))
        }
      );

      const imdbPool = rankCandidates((Array.isArray(imdbResults) ? imdbResults : []).map(item => ({
        name: item?.name || "TrailerFlow · IMDb",
        title: item?.title || "IMDb trailer",
        height: Number(item?.height) || 0,
        official: item?.official === true,
        trailer: true,
        direct: typeof item?.url === "string",
        url: item?.url,
        ytId: item?.ytId,
        fallback: item?.fallback === true,
        cacheTtlSeconds: item?.cacheTtlSeconds,
        qualityVerified: item?.qualityVerified === true
      })), 4);

      if (imdbPool.length) {
        return {
          source: "IMDb",
          cacheTtlSeconds: Math.min(...imdbPool.map(item => Number(item.cacheTtlSeconds) || 300)),
          streams: imdbPool.slice(0, 1).map(item => ({
            name: item.name,
            title: item.title,
            ...(item.url ? { url: item.url } : {}),
            ...(item.ytId ? { ytId: item.ytId } : {})
          }))
        };
      }
    } catch (error) {
      // A missing, inaccessible, or too-slow IMDb result triggers TMDB fallback.
      console.warn("[IMDb] " + safeMessage(error));
    }
  }

  let elapsed = Math.max(0, now() - startedAt);
  let remainingMs = Math.max(0, Number(deadlineMs) - elapsed);

  // KinoCheck is the dedicated additional provider between IMDb and TMDB.
  // It receives the original AIOMetadata IDs and translates TVDB through TMDB
  // only when needed; no title-only fuzzy search is used.
  if (remainingMs > 0 && kinoCheckProvider) {
    try {
      const kinoResults = await resolveWithDeadline(
        kinoCheckProvider,
        { ...parsed, type },
        { defaultTimeoutMs: remainingMs, deadlineMs: remainingMs }
      );
      const seenKino = new Set();
      const kinoStreams = (Array.isArray(kinoResults) ? kinoResults : [])
        .filter(item => item && item.source === "KinoCheck" && item.ytId)
        .filter(item => {
          const key = String(item.ytId);
          if (seenKino.has(key)) return false;
          seenKino.add(key);
          return true;
        })
        .slice(0, 1)
        .map(item => ({
          name: item.name || "TrailerFlow · KinoCheck",
          title: item.title || "KinoCheck · trailer",
          ytId: item.ytId,
          ...(item.description ? { description: item.description } : {})
        }));
      if (kinoStreams.length) {
        return { source: "KinoCheck", cacheTtlSeconds: 3600, streams: kinoStreams };
      }
    } catch (error) {
      console.warn("[KinoCheck fallback] " + safeMessage(error));
    }
  }

  elapsed = Math.max(0, now() - startedAt);
  remainingMs = Math.max(0, Number(deadlineMs) - elapsed);
  if (remainingMs <= 0 || !tmdbProvider) {
    return { source: null, cacheTtlSeconds: 300, streams: [] };
  }

  try {
    const tmdbResults = await resolveWithDeadline(
      tmdbProvider,
      { ...parsed, type },
      { defaultTimeoutMs: remainingMs, deadlineMs: remainingMs }
    );

    const seen = new Set();
    const streams = (Array.isArray(tmdbResults) ? tmdbResults : [])
      .filter(item => item && item.source === "TMDB" && (item.ytId || item.url))
      .filter(item => {
        const key = item.ytId ? "yt:" + item.ytId : "url:" + item.url;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 1)
      .map(item => ({
        name: item.name || "TrailerFlow · TMDB",
        title: item.title || "TMDB trailer · resolution unverified",
        ...(item.url ? { url: item.url } : {}),
        ...(item.ytId ? { ytId: item.ytId } : {})
      }));

    return { source: streams.length ? "TMDB" : null, cacheTtlSeconds: 1800, streams };
  } catch (error) {
    console.warn("[TMDB fallback] " + safeMessage(error));
    return { source: null, cacheTtlSeconds: 300, streams: [] };
  }
}
