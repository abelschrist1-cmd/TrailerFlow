import { rankCandidates } from "./rank.js";
import { resolveWithDeadline } from "./provider-deadline.js";

function sourceTitle(value, source) {
  const title = String(value || "Trailer");
  const prefix = source + " ·";
  return title.startsWith(prefix) ? title : prefix + " " + title;
}

function safeMessage(error) {
  return error instanceof Error ? error.message : String(error || "unknown provider error");
}

/**
 * Providers are queried sequentially. The first provider with one valid candidate wins;
 * results from different providers are never mixed.
 */
export async function resolveTrailer({
  parsed,
  type,
  imdbProvider,
  kinoCheckProvider,
  tmdbProvider,
  identifierResolver = null,
  tenraiProvider = null,
  deadlineMs = 4800,
  now = Date.now
}) {
  const startedAt = now();
  const validType = type === "movie" || type === "series";
  if (!validType || !parsed || typeof parsed !== "object") {
    return { source: null, cacheTtlSeconds: 300, streams: [] };
  }

  // AIOMetadata sends one canonical stream ID, even when its metadata record
  // has several provider IDs. Resolve a safe crosswalk before provider selection.
  if (identifierResolver && typeof identifierResolver.resolve === "function") {
    const budget = Math.max(1, Math.min(1800, Number(deadlineMs) || 4800));
    try {
      parsed = await resolveWithDeadline(
        { timeoutMs: budget, resolve: (value, options) => identifierResolver.resolve(value, type, options) },
        parsed,
        { defaultTimeoutMs: budget, deadlineMs: budget }
      );
    } catch (error) {
      console.warn("[ID enrichment] " + safeMessage(error));
    }
  }

  // A MAL ID is the positive anime identity signal. Only confirmed anime
  // enters Tenrai; ordinary animated films and series keep the standard route.
  if (parsed.malId && tenraiProvider) {
    {
      const elapsed = Math.max(0, now() - startedAt);
      const remaining = Math.max(0, Number(deadlineMs) - elapsed);
      if (remaining > 0) {
        try {
          const animeResults = await resolveWithDeadline(
            tenraiProvider,
            { ...parsed, type },
            { defaultTimeoutMs: remaining, deadlineMs: Math.min(remaining, Number(tenraiProvider.timeoutMs) || remaining) }
          );
          const selected = (Array.isArray(animeResults) ? animeResults : [])
            .find(item => item && item.source === "Tenrai" && item.ytId);
          if (selected) {
            return {
              source: "Tenrai",
              cacheTtlSeconds: Number(selected.cacheTtlSeconds) || 1800,
              streams: [{
                name: selected.name || "Trailer+ · Tenrai",
                title: sourceTitle(selected.title || "Anime trailer", "Tenrai"),
                ytId: selected.ytId
              }]
            };
          }
        } catch (error) {
          console.warn("[Tenrai anime fallback] " + safeMessage(error));
        }
      }
    }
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
        title: sourceTitle(item?.title || "trailer", "IMDb"),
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
      // A missing, inaccessible, or too-slow IMDb result triggers KinoCheck, then TMDB if needed.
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
      let kinoResults = await resolveWithDeadline(
        kinoCheckProvider,
        { ...parsed, type },
        { defaultTimeoutMs: remainingMs, deadlineMs: remainingMs }
      );

      // KinoCheck requires exactly one ID per request. Try the second exact
      // external ID when the first lookup has no valid playable candidate.
      const hasKinoCandidate = value => (Array.isArray(value) ? value : [])
        .some(item => item && item.source === "KinoCheck" && item.ytId);
      if (!hasKinoCandidate(kinoResults) && parsed.imdbId && parsed.tmdbId) {
        elapsed = Math.max(0, now() - startedAt);
        remainingMs = Math.max(0, Number(deadlineMs) - elapsed);
        if (remainingMs > 0) {
          kinoResults = await resolveWithDeadline(
            kinoCheckProvider,
            { ...parsed, imdbId: null, type },
            { defaultTimeoutMs: remainingMs, deadlineMs: remainingMs }
          );
        }
      }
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
          title: sourceTitle(item.title || "trailer", "KinoCheck"),
          ytId: item.ytId,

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
        title: sourceTitle(item.title || "trailer · resolution unverified", "TMDB"),
        ...(item.url ? { url: item.url } : {}),
        ...(item.ytId ? { ytId: item.ytId } : {})
      }));

    return { source: streams.length ? "TMDB" : null, cacheTtlSeconds: 1800, streams };
  } catch (error) {
    console.warn("[TMDB fallback] " + safeMessage(error));
    return { source: null, cacheTtlSeconds: 300, streams: [] };
  }
}
