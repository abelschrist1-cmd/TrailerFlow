import { resolveWithDeadline } from "./provider-deadline.js";

const BUDGET = Object.freeze({ imdb: 2500, ids: 1600, tmdb: 2300, tenrai: 900, youtubeSearch: 2200 });
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function sourceTitle(value, source) {
  const title = String(value || "Trailer");
  const prefix = source + " ·";
  return title.startsWith(prefix) ? title : prefix + " " + title;
}
function safeMessage(error) { return error instanceof Error ? error.message : String(error || "unknown provider error"); }
function isPlayable(item) {
  if (!item || typeof item !== "object") return false;
  if (typeof item.ytId === "string" && YOUTUBE_ID.test(item.ytId)) return true;
  if (typeof item.url !== "string") return false;
  try {
    const url = new URL(item.url);
    return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}
function candidates(results, source) {
  return (Array.isArray(results) ? results : []).filter(item =>
    item && (!item.source || item.source === source) && isPlayable(item)
  );
}
function outcome(error, results) {
  if (error) return /timeout|deadline|abort/i.test(safeMessage(error)) ? "timeout" : "error";
  return Array.isArray(results) && results.some(isPlayable) ? "playable_candidate" : "no_playable_candidate";
}
function asStream(item, source) {
  return {
    name: item.name || "TrailerPlus · " + source,
    title: sourceTitle(item.title || "Official trailer", source),
    ...(item.url ? { url: item.url } : {}),
    ...(item.ytId ? { ytId: item.ytId } : {})
  };
}
function dedupeKey(stream) {
  return stream.ytId ? "yt:" + stream.ytId : stream.url ? "url:" + stream.url : null;
}
function mergeIdentifiers(current, incoming) {
  if (!incoming || typeof incoming !== "object") return current;
  const merged = { ...current, ...incoming };
  for (const key of ["imdbId", "tmdbId", "tvdbId", "kitsuId", "malId", "anilistId", "anidbId"]) {
    merged[key] = incoming[key] || current[key] || null;
  }
  if (Array.isArray(current.identityConflicts) || Array.isArray(incoming.identityConflicts)) {
    merged.identityConflicts = [
      ...(Array.isArray(current.identityConflicts) ? current.identityConflicts : []),
      ...(Array.isArray(incoming.identityConflicts) ? incoming.identityConflicts : [])
    ];
  }
  return merged;
}

/**
 * IMDb and TMDB are independent lookups and run concurrently. Exact ID
 * enrichment runs alongside them; Tenrai starts as soon as a confirmed MAL
 * identity is available. YouTube Global searches exact TMDB identity metadata
 * after enrichment and supplies additional region-checked fallback choices.
 */
export async function resolveTrailer({
  parsed, type, imdbProvider, tmdbProvider,
  identifierResolver = null, tenraiProvider = null, youtubeSearchProvider = null,
  deadlineMs = 5700, now = Date.now
}) {
  const attempts = [], streams = [], seen = new Set(), ttls = [];
  let resolved = parsed && typeof parsed === "object" ? { ...parsed } : null;
  const scale = Math.min(1, Math.max(0, Number(deadlineMs) || 0) / 5700);
  const budgets = Object.fromEntries(Object.entries(BUDGET).map(([key, value]) => [key, Math.floor(value * scale)]));
  const finish = (source, cacheTtlSeconds, resultStreams) => ({ source, cacheTtlSeconds, streams: resultStreams, attempts, identifiers: resolved ? { ...resolved } : null });
  if (!["movie", "series"].includes(type) || !parsed || typeof parsed !== "object") return finish(null, 300, []);

  resolved = { ...parsed };
  const runProvider = async (label, provider, source, input, budget) => {
    if (!provider || budget <= 0) return [];
    const began = now();
    let results = [], error = null;
    try {
      results = await resolveWithDeadline(provider, input, {
        defaultTimeoutMs: budget,
        deadlineMs: budget
      });
    } catch (caught) {
      error = caught;
      console.warn("[" + label + "] " + safeMessage(caught));
    }
    const playable = candidates(results, source);
    attempts.push({
      provider: label,
      durationMs: Math.max(0, now() - began),
      budgetMs: budget,
      outcome: outcome(error, results),
      candidateCount: playable.length
    });
    return playable;
  };

  let enrichmentPromise = Promise.resolve();
  if (identifierResolver && typeof identifierResolver.resolve === "function") {
    const began = now();
    enrichmentPromise = (async () => {
      let error = null;
      try {
        const budget = budgets.ids;
        if (budget > 0) {
          const result = await resolveWithDeadline(
            {
              timeoutMs: budget,
              resolve: value => identifierResolver.resolve(value, type, {
                signal: value.signal,
                timeoutMs: value.timeoutMs
              })
            },
            resolved,
            { defaultTimeoutMs: budget, deadlineMs: budget }
          );
          resolved = mergeIdentifiers(resolved, result);
        }
      } catch (caught) {
        error = caught;
        console.warn("[ID enrichment] " + safeMessage(caught));
      }
      attempts.push({
        provider: "ID enrichment",
        durationMs: Math.max(0, now() - began),
        budgetMs: budgets.ids,
        outcome: error ? (/timeout|deadline|abort/i.test(safeMessage(error)) ? "timeout" : "error") : "completed",
        identifiers: {
          imdb: Boolean(resolved.imdbId),
          tmdb: Boolean(resolved.tmdbId),
          tvdb: Boolean(resolved.tvdbId),
          mal: Boolean(resolved.malId)
        },
        identityConflicts: Array.isArray(resolved.identityConflicts) ? resolved.identityConflicts : []
      });
    })();
  }

  // A TMDB-only ID gets its exact external-ID lookup without blocking TMDB's
  // own video lookup. Both requests can proceed at the same time.
  let imdbMappingPromise = Promise.resolve();
  if (!resolved.imdbId && resolved.tmdbId &&
      identifierResolver && typeof identifierResolver.resolveImdbId === "function") {
    const began = now();
    imdbMappingPromise = (async () => {
      let error = null;
      try {
        const budget = budgets.ids;
        if (budget > 0) {
          const result = await resolveWithDeadline(
            {
              timeoutMs: budget,
              resolve: value => identifierResolver.resolveImdbId(value, type, {
                signal: value.signal,
                timeoutMs: value.timeoutMs
              })
            },
            resolved,
            { defaultTimeoutMs: budget, deadlineMs: budget }
          );
          resolved = mergeIdentifiers(resolved, result);
        }
      } catch (caught) {
        error = caught;
        console.warn("[TMDB→IMDb mapping] " + safeMessage(caught));
      }
      attempts.push({
        provider: "TMDB external IDs",
        durationMs: Math.max(0, now() - began),
        budgetMs: budgets.ids,
        outcome: error ? (/timeout|deadline|abort/i.test(safeMessage(error)) ? "timeout" : "error") :
          resolved.imdbId ? "imdb_id_resolved" : "no_imdb_id",
        identifiers: { imdb: Boolean(resolved.imdbId), tmdb: Boolean(resolved.tmdbId) }
      });
    })();
  }

  const appendProviderChoices = (items, source, maxCount = 1) => {
    let added = 0;
    for (const item of items) {
      if (added >= maxCount) break;
      const stream = asStream(item, source);
      const key = dedupeKey(stream);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      streams.push(stream);
      const ttl = Number(item.cacheTtlSeconds);
      if (Number.isFinite(ttl) && ttl >= 0) ttls.push(ttl);
      added++;
    }
  };

  // Start TMDB immediately whenever the incoming metadata has a usable ID.
  let tmdbPromise = null;
  let tmdbStartedWithTmdbId = null;
  const startTmdb = (afterEnrichment = false) => {
    if (tmdbPromise || !tmdbProvider) return tmdbPromise;
    if (!afterEnrichment && !(resolved.tmdbId || resolved.imdbId || resolved.tvdbId)) return null;
    tmdbStartedWithTmdbId = resolved.tmdbId || null;
    tmdbPromise = runProvider("TMDB", tmdbProvider, "TMDB", { ...resolved, type }, budgets.tmdb);
    return tmdbPromise;
  };
  startTmdb();

  // IMDb waits only for exact TMDB→IMDb mapping when that is the only input.
  // Full enrichment proceeds independently and does not hold up the primary lookup.
  const imdbPromise = (async () => {
    await imdbMappingPromise;
    if (!resolved.imdbId && !parsed.imdbId) await enrichmentPromise;
    startTmdb();
    if (!resolved.imdbId || !imdbProvider) return [];
    return runProvider("IMDb", imdbProvider, "IMDb", { ...resolved, type }, budgets.imdb);
  })();

  const tmdbAfterEnrichment = (async () => {
    if (!tmdbPromise) {
      await enrichmentPromise;
      return startTmdb(true) || [];
    }

    const initialItems = await tmdbPromise;
    await enrichmentPromise;
    const discoveredNewTmdbId = Boolean(
      resolved.tmdbId && resolved.tmdbId !== tmdbStartedWithTmdbId
    );
    if (!discoveredNewTmdbId || !tmdbProvider) return initialItems;

    // An IMDb/TVDB lookup can miss even when an exact Kitsu crosswalk later
    // supplies the canonical TMDB ID. Retry only when the first pass has no
    // verified HD candidate and enrichment discovered a different TMDB ID.
    const initialVerifiedHeight = initialItems.reduce((best, item) =>
      item.qualityVerified === true ? Math.max(best, Number(item.height) || 0) : best, 0);
    if (initialVerifiedHeight >= 720) return initialItems;

    const enrichedItems = await runProvider(
      "TMDB enriched fallback", tmdbProvider, "TMDB", { ...resolved, type }, budgets.tmdb
    );
    const enrichedVerifiedHeight = enrichedItems.reduce((best, item) =>
      item.qualityVerified === true ? Math.max(best, Number(item.height) || 0) : best, 0);
    return enrichedVerifiedHeight > initialVerifiedHeight || !initialItems.length
      ? enrichedItems.length ? enrichedItems : initialItems
      : initialItems;
  })();

  // Tenrai is gated by a confirmed MAL ID, never by title guessing.
  const tenraiPromise = (async () => {
    if (!resolved.malId) await enrichmentPromise;
    if (!resolved.malId || !tenraiProvider) return [];
    return runProvider("Tenrai anime", tenraiProvider, "Tenrai", { ...resolved, type }, budgets.tenrai);
  })();

  // Global discovery is identity-gated. Wait for exact ID crosswalks so a
  // stale or conflicting TMDB mapping cannot select another title's trailer.
  const youtubeSearchPromise = (async () => {
    if (!youtubeSearchProvider) return [];
    await Promise.all([imdbMappingPromise, enrichmentPromise]);
    if (!resolved.tmdbId) return [];
    return runProvider(
      "YouTube Global", youtubeSearchProvider, "YouTube Global",
      { ...resolved, type }, budgets.youtubeSearch
    );
  })();

  const [imdbItems, tenraiItems, tmdbItems, youtubeSearchItems] = await Promise.all([
    imdbPromise,
    tenraiPromise,
    tmdbAfterEnrichment,
    youtubeSearchPromise
  ]);
  // Preserve a stable user-facing provider order regardless of completion order.
  appendProviderChoices(imdbItems, "IMDb");
  appendProviderChoices(tenraiItems, "Tenrai");
  appendProviderChoices(tmdbItems, "TMDB");
  appendProviderChoices(youtubeSearchItems, "YouTube Global", 2);

  const order = new Map([
    ["ID enrichment", 0], ["TMDB external IDs", 1], ["IMDb", 2],
    ["Tenrai anime", 3], ["TMDB", 4], ["YouTube Global", 5]
  ]);
  attempts.sort((a, b) => (order.get(a.provider) ?? 99) - (order.get(b.provider) ?? 99));

  if (!streams.length) return finish(null, 45, []);
  const ttl = ttls.length ? Math.min(...ttls) : 300;
  return finish(
    streams[0].name.includes("IMDb") ? "IMDb" :
      streams[0].name.includes("Tenrai") ? "Tenrai" :
        streams[0].name.includes("TMDB") ? "TMDB" : "YouTube Global",
    Math.max(0, ttl),
    streams.slice(0, 5)
  );
}
