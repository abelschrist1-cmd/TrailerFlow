import { resolveWithDeadline } from "./provider-deadline.js";

const BUDGET = Object.freeze({ imdb: 2500, ids: 1600, tmdb: 2300, tenrai: 900 });
const MIN_TMDB_FALLBACK_BUDGET = 1500;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function sourceTitle(value, source) {
  const title = String(value || "Trailer");
  const prefix = source + " ·";
  return title.startsWith(prefix) ? title : prefix + " " + title;
}
function safeMessage(error) { return error instanceof Error ? error.message : String(error || "unknown provider error"); }
function remaining(start, deadline, now) { return Math.max(0, deadline - Math.max(0, now() - start)); }
function allocate(left, wanted, reserve = 0) { return Math.max(0, Math.min(wanted, left - reserve)); }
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

/**
 * Return a short, ordered fallback pack: IMDb first, Tenrai for exact-mapped
 * anime only, then TMDB. One best candidate per provider prevents duplicate
 * clutter while allowing Nuvio to offer another source when playback fails.
 */
export async function resolveTrailer({
  parsed, type, imdbProvider, tmdbProvider,
  identifierResolver = null, tenraiProvider = null, deadlineMs = 5700, now = Date.now
}) {
  const started = now(), attempts = [], streams = [], seen = new Set(), ttls = [];
  const scale = Math.min(1, Math.max(0, Number(deadlineMs) || 0) / 5700);
  const budgets = Object.fromEntries(Object.entries(BUDGET).map(([key, value]) => [key, Math.floor(value * scale)]));
  const finish = (source, cacheTtlSeconds, resultStreams) => ({ source, cacheTtlSeconds, streams: resultStreams, attempts });
  if (!["movie", "series"].includes(type) || !parsed || typeof parsed !== "object") return finish(null, 300, []);

  const runProvider = async (label, provider, source, input, budget) => {
    if (!provider || budget <= 0) return [];
    const began = now();
    let results = [], error = null;
    try { results = await resolveWithDeadline(provider, input, { defaultTimeoutMs: budget, deadlineMs: budget }); }
    catch (caught) { error = caught; console.warn("[" + label + "] " + safeMessage(caught)); }
    const playable = candidates(results, source);
    attempts.push({ provider: label, durationMs: Math.max(0, now() - began), budgetMs: budget, outcome: outcome(error, results), candidateCount: playable.length });
    return playable;
  };

  let enriched = false;
  let enrichmentPromise = null;
  const enrich = () => {
    if (enrichmentPromise) return enrichmentPromise;
    if (enriched) return Promise.resolve();
    enriched = true;
    if (!identifierResolver || typeof identifierResolver.resolve !== "function") return Promise.resolve();
    const budget = allocate(remaining(started, deadlineMs, now), budgets.ids);
    if (!budget) return Promise.resolve();
    const began = now();
    enrichmentPromise = (async () => {
      let error = null;
      try {
        parsed = await resolveWithDeadline(
          { timeoutMs: budget, resolve: value => identifierResolver.resolve(value, type, { signal: value.signal, timeoutMs: value.timeoutMs }) },
          parsed, { defaultTimeoutMs: budget, deadlineMs: budget }
        );
      } catch (caught) { error = caught; console.warn("[ID enrichment] " + safeMessage(caught)); }
      attempts.push({
        provider: "ID enrichment", durationMs: Math.max(0, now() - began), budgetMs: budget,
        outcome: error ? "error" : "completed",
        identifiers: { imdb: Boolean(parsed.imdbId), tmdb: Boolean(parsed.tmdbId), tvdb: Boolean(parsed.tvdbId), mal: Boolean(parsed.malId) },
        identityConflicts: Array.isArray(parsed.identityConflicts) ? parsed.identityConflicts : []
      });
    })();
    return enrichmentPromise;
  };

  if (parsed.imdbId) {
    void enrich();
  } else if (parsed.tmdbId && identifierResolver && typeof identifierResolver.resolveImdbId === "function") {
    // Prioritize TMDB's exact external-ID endpoint so a TMDB-only Nuvio ID
    // can still reach IMDb before slower anime crosswalk lookups complete.
    const budget = allocate(remaining(started, deadlineMs, now), budgets.ids);
    const began = now();
    let error = null;
    try {
      if (budget > 0) {
        parsed = await resolveWithDeadline(
          { timeoutMs: budget, resolve: value => identifierResolver.resolveImdbId(value, type, { signal: value.signal, timeoutMs: value.timeoutMs }) },
          parsed, { defaultTimeoutMs: budget, deadlineMs: budget }
        );
      }
    } catch (caught) {
      error = caught;
      console.warn("[TMDB→IMDb mapping] " + safeMessage(caught));
    }
    attempts.push({
      provider: "TMDB external IDs", durationMs: Math.max(0, now() - began), budgetMs: budget,
      outcome: error ? "error" : parsed.imdbId ? "imdb_id_resolved" : "no_imdb_id",
      identifiers: { imdb: Boolean(parsed.imdbId), tmdb: Boolean(parsed.tmdbId) }
    });
    // Defer broader anime crosswalks until after IMDb has had its primary attempt.
  } else {
    await enrich();
  }

  const appendProviderChoice = (items, source) => {
    if (!items.length) return;
    // Keep the provider's first ranked playable result, not every search hit.
    const stream = asStream(items[0], source);
    const key = dedupeKey(stream);
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    streams.push(stream);
    const ttl = Number(items[0].cacheTtlSeconds);
    if (Number.isFinite(ttl) && ttl >= 0) ttls.push(ttl);
  };

  // IMDb is always the primary source. Exact-ID enrichment runs alongside it.
  if (parsed.imdbId && imdbProvider) {
    const reserve = MIN_TMDB_FALLBACK_BUDGET + (parsed.malId ? budgets.tenrai : 0);
    const budget = allocate(remaining(started, deadlineMs, now), budgets.imdb, reserve);
    const imdbItems = await runProvider("IMDb", imdbProvider, "IMDb", { ...parsed, type }, budget);
    if (imdbItems.length) {
      // The IMDb provider has already ranked and filtered its candidates.
      // Do not run them through the generic TMDB quality gate again: that
      // gate intentionally requires resolution metadata, while valid IMDb
      // YouTube trailers can arrive without it. The shared playable check
      // above is sufficient to keep malformed IDs and unsafe URLs out.
      const best = {
        ...imdbItems[0],
        name: imdbItems[0].name || "TrailerPlus · IMDb",
        title: sourceTitle(imdbItems[0].title || "Official trailer", "IMDb")
      };
      appendProviderChoice([best], "IMDb");
    }
  }

  if (parsed.imdbId || parsed.tmdbId) await enrich();

  // Tenrai is included only when exact identity enrichment confirms anime.
  if (parsed.malId && tenraiProvider) {
    const budget = allocate(remaining(started, deadlineMs, now), budgets.tenrai, MIN_TMDB_FALLBACK_BUDGET);
    const tenraiItems = await runProvider("Tenrai anime", tenraiProvider, "Tenrai", { ...parsed, type }, budget);
    appendProviderChoice(tenraiItems, "Tenrai");
  }

  // Always attempt TMDB last, even when IMDb or Tenrai already supplied a
  // candidate. This is the final independent fallback in the Nuvio stream list.
  const tmdbBudget = allocate(remaining(started, deadlineMs, now), budgets.tmdb);
  const tmdbItems = await runProvider("TMDB", tmdbProvider, "TMDB", { ...parsed, type }, tmdbBudget);
  appendProviderChoice(tmdbItems, "TMDB");

  if (!streams.length) return finish(null, 45, []);
  // The shortest provider TTL bounds the whole cached fallback pack, ensuring
  // no signed direct URL outlives its safe cache window.
  const ttl = ttls.length ? Math.min(...ttls) : 300;
  return finish(streams[0].name.includes("IMDb") ? "IMDb" : streams[0].name.includes("Tenrai") ? "Tenrai" : "TMDB",
    Math.max(0, ttl), streams.slice(0, 3));
}
