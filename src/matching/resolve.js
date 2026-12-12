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

function remainingBudget(startedAt, deadlineMs, now) {
  return Math.max(0, Number(deadlineMs) - Math.max(0, now() - startedAt));
}

function firstResult(results, source, accepts = item => Boolean(item?.ytId || item?.url)) {
  return (Array.isArray(results) ? results : [])
    .find(item => item && item.source === source && accepts(item)) || null;
}

function asStream(item, source, fallbackTitle = "trailer") {
  return {
    name: item.name || "Trailer+ · " + source,
    title: sourceTitle(item.title || fallbackTitle, source),
    ...(item.url ? { url: item.url } : {}),
    ...(item.ytId ? { ytId: item.ytId } : {})
  };
}

/**
 * Strict sequential fallback:
 * IMDb → TMDB → Tenrai (positively identified anime only) → KinoCheck.
 * The first provider returning a valid playable candidate wins. Providers are
 * never mixed, and every later provider is attempted only after an empty,
 * invalid, failed, or timed-out result from the preceding eligible provider.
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
  if (!["movie", "series"].includes(type) || !parsed || typeof parsed !== "object") {
    return { source: null, cacheTtlSeconds: 300, streams: [] };
  }

  // AIOMetadata commonly supplies only IMDb. Enrich exact external IDs before
  // selecting providers so TMDB, anime databases and KinoCheck can be queried.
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

  // 1. IMDb — primary source for every supported title.
  if (parsed.imdbId && imdbProvider) {
    const remaining = remainingBudget(startedAt, deadlineMs, now);
    if (remaining > 0) {
      try {
        const results = await resolveWithDeadline(
          imdbProvider,
          { ...parsed, type },
          {
            defaultTimeoutMs: remaining,
            deadlineMs: Math.max(1, Math.min(remaining, Number(imdbProvider.timeoutMs) || remaining))
          }
        );
        const ranked = rankCandidates((Array.isArray(results) ? results : []).map(item => ({
          name: item?.name || "Trailer+ · IMDb",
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
        if (ranked.length) {
          const selected = ranked[0];
          return {
            source: "IMDb",
            cacheTtlSeconds: Number(selected.cacheTtlSeconds) || 300,
            streams: [asStream(selected, "IMDb")]
          };
        }
      } catch (error) {
        console.warn("[IMDb fallback] " + safeMessage(error));
      }
    }
  }

  // 2. TMDB — always gets first fallback opportunity, including anime.
  let remaining = remainingBudget(startedAt, deadlineMs, now);
  if (remaining > 0 && tmdbProvider) {
    try {
      const results = await resolveWithDeadline(
        tmdbProvider,
        { ...parsed, type },
        { defaultTimeoutMs: remaining, deadlineMs: remaining }
      );
      const selected = firstResult(results, "TMDB");
      if (selected) {
        return {
          source: "TMDB",
          cacheTtlSeconds: Number(selected.cacheTtlSeconds) || 1800,
          streams: [asStream(selected, "TMDB", "trailer · resolution unverified")]
        };
      }
    } catch (error) {
      console.warn("[TMDB fallback] " + safeMessage(error));
    }
  }

  // 3. Tenrai — only an exact MAL crosswalk proves anime identity.
  // Never send ordinary animation or unclassified titles to this provider.
  remaining = remainingBudget(startedAt, deadlineMs, now);
  if (remaining > 0 && parsed.malId && tenraiProvider) {
    try {
      const results = await resolveWithDeadline(
        tenraiProvider,
        { ...parsed, type },
        {
          defaultTimeoutMs: remaining,
          deadlineMs: Math.min(remaining, Number(tenraiProvider.timeoutMs) || remaining)
        }
      );
      const selected = firstResult(results, "Tenrai", item => Boolean(item?.ytId));
      if (selected) {
        return {
          source: "Tenrai",
          cacheTtlSeconds: Number(selected.cacheTtlSeconds) || 1800,
          streams: [asStream(selected, "Tenrai", "anime trailer")]
        };
      }
    } catch (error) {
      console.warn("[Tenrai anime fallback] " + safeMessage(error));
    }
  }

  // 4. KinoCheck — final exact-ID fallback for movies and series.
  remaining = remainingBudget(startedAt, deadlineMs, now);
  if (remaining > 0 && kinoCheckProvider) {
    try {
      let results = await resolveWithDeadline(
        kinoCheckProvider,
        { ...parsed, type },
        { defaultTimeoutMs: remaining, deadlineMs: remaining }
      );

      // KinoCheck accepts one exact ID per lookup. If the IMDb lookup has no
      // playable result, retry with the distinct TMDB ID while budget remains.
      if (!firstResult(results, "KinoCheck", item => Boolean(item?.ytId)) &&
          parsed.imdbId && parsed.tmdbId) {
        remaining = remainingBudget(startedAt, deadlineMs, now);
        if (remaining > 0) {
          results = await resolveWithDeadline(
            kinoCheckProvider,
            { ...parsed, imdbId: null, type },
            { defaultTimeoutMs: remaining, deadlineMs: remaining }
          );
        }
      }

      const selected = firstResult(results, "KinoCheck", item => Boolean(item?.ytId));
      if (selected) {
        return {
          source: "KinoCheck",
          cacheTtlSeconds: Number(selected.cacheTtlSeconds) || 3600,
          streams: [asStream(selected, "KinoCheck")]
        };
      }
    } catch (error) {
      console.warn("[KinoCheck final fallback] " + safeMessage(error));
    }
  }

  return { source: null, cacheTtlSeconds: 300, streams: [] };
}
