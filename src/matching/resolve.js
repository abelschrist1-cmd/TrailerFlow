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

function stageBudget(remaining, totalDeadline, share, cap) {
  const planned = Math.min(Number(cap) || Infinity, Math.max(50, Math.floor(Number(totalDeadline) * share)));
  return Math.max(0, Math.min(remaining, planned));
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
 * Each stage receives a bounded slice of the overall deadline so a slow
 * upstream cannot consume the entire request and starve every later fallback.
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

  // AIOMetadata commonly supplies only IMDb. Enrich exact IDs before routing,
  // but reserve time for the actual provider chain.
  if (identifierResolver && typeof identifierResolver.resolve === "function") {
    const remaining = remainingBudget(startedAt, deadlineMs, now);
    const budget = stageBudget(remaining, deadlineMs, 0.18, 1200);
    if (budget > 0) {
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
  }

  // 1. IMDb — primary source for every supported title.
  if (parsed.imdbId && imdbProvider) {
    const remaining = remainingBudget(startedAt, deadlineMs, now);
    const budget = stageBudget(remaining, deadlineMs, 0.22, Number(imdbProvider.timeoutMs) || 1400);
    if (budget > 0) {
      try {
        const results = await resolveWithDeadline(
          imdbProvider,
          { ...parsed, type },
          { defaultTimeoutMs: budget, deadlineMs: budget }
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

  // 2. TMDB — first fallback for every title, including anime.
  let remaining = remainingBudget(startedAt, deadlineMs, now);
  const tmdbBudget = stageBudget(remaining, deadlineMs, 0.22, 1500);
  if (tmdbBudget > 0 && tmdbProvider) {
    try {
      const results = await resolveWithDeadline(
        tmdbProvider,
        { ...parsed, type },
        { defaultTimeoutMs: tmdbBudget, deadlineMs: tmdbBudget }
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
  remaining = remainingBudget(startedAt, deadlineMs, now);
  const tenraiBudget = stageBudget(remaining, deadlineMs, 0.16, Number(tenraiProvider?.timeoutMs) || 1200);
  if (tenraiBudget > 0 && parsed.malId && tenraiProvider) {
    try {
      const results = await resolveWithDeadline(
        tenraiProvider,
        { ...parsed, type },
        { defaultTimeoutMs: tenraiBudget, deadlineMs: tenraiBudget }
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
  const kinoBudget = Math.min(remaining, 1800);
  if (kinoBudget > 0 && kinoCheckProvider) {
    const hasSecondExactId = Boolean(parsed.imdbId && parsed.tmdbId);
    const firstKinoBudget = hasSecondExactId
      ? Math.max(50, Math.floor(kinoBudget * 0.55))
      : kinoBudget;
    let results = [];
    try {
      results = await resolveWithDeadline(
        kinoCheckProvider,
        { ...parsed, type },
        { defaultTimeoutMs: firstKinoBudget, deadlineMs: firstKinoBudget }
      );
    } catch (error) {
      // A failed IMDb-ID lookup must not prevent the independent TMDB-ID retry.
      console.warn("[KinoCheck IMDb-ID lookup] " + safeMessage(error));
    }

    // KinoCheck accepts one exact ID per lookup. Retry with the distinct TMDB
    // ID whenever the IMDb lookup has no valid trailer or errors/times out.
    if (!firstResult(results, "KinoCheck", item => Boolean(item?.ytId)) && hasSecondExactId) {
      remaining = remainingBudget(startedAt, deadlineMs, now);
      if (remaining > 0) {
        try {
          results = await resolveWithDeadline(
            kinoCheckProvider,
            { ...parsed, imdbId: null, type },
            { defaultTimeoutMs: remaining, deadlineMs: remaining }
          );
        } catch (error) {
          console.warn("[KinoCheck TMDB-ID lookup] " + safeMessage(error));
        }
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
  }

  return { source: null, cacheTtlSeconds: 300, streams: [] };
}
