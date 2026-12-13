import { rankCandidates } from "./rank.js";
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
function candidate(results, source) {
  return (Array.isArray(results) ? results : []).find(item => item && (!item.source || item.source === source) && isPlayable(item)) || null;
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

/** IMDb remains primary; confirmed anime use Tenrai before TMDB fallback. */
export async function resolveTrailer({
  parsed, type, imdbProvider, tmdbProvider,
  identifierResolver = null, tenraiProvider = null, deadlineMs = 5700, now = Date.now
}) {
  const started = now(), attempts = [];
  const scale = Math.min(1, Math.max(0, Number(deadlineMs) || 0) / 5700);
  const budgets = Object.fromEntries(Object.entries(BUDGET).map(([key, value]) => [key, Math.floor(value * scale)]));
  const finish = (source, cacheTtlSeconds, streams) => ({ source, cacheTtlSeconds, streams, attempts });
  if (!["movie", "series"].includes(type) || !parsed || typeof parsed !== "object") return finish(null, 300, []);

  const runProvider = async (label, provider, source, input, budget) => {
    if (!provider || budget <= 0) return null;
    const began = now();
    let results = [], error = null;
    try { results = await resolveWithDeadline(provider, input, { defaultTimeoutMs: budget, deadlineMs: budget }); }
    catch (caught) { error = caught; console.warn("[" + label + "] " + safeMessage(caught)); }
    attempts.push({ provider: label, durationMs: Math.max(0, now() - began), budgetMs: budget, outcome: outcome(error, results) });
    return candidate(results, source);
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

  if (parsed.imdbId) void enrich();
  else await enrich();

  // IMDb is always the primary source, independent of content type.
  if (parsed.imdbId && imdbProvider) {
    const reserve = MIN_TMDB_FALLBACK_BUDGET + (parsed.malId ? budgets.tenrai : 0);
    const budget = allocate(remaining(started, deadlineMs, now), budgets.imdb, reserve);
    const imdb = await runProvider("IMDb", imdbProvider, "IMDb", { ...parsed, type }, budget);
    if (imdb) {
      const ranked = rankCandidates([{
        ...imdb, name: imdb.name || "TrailerPlus · IMDb",
        title: sourceTitle(imdb.title || "Official trailer", "IMDb"),
        trailer: true, direct: typeof imdb.url === "string"
      }], 1);
      if (ranked.length) {
        const ttl = Number(imdb.cacheTtlSeconds);
        return finish("IMDb", Number.isFinite(ttl) && ttl >= 0 ? ttl : 300, [asStream(ranked[0], "IMDb")]);
      }
    }
  }

  if (parsed.imdbId) await enrich();

  // A MAL ID is an exact crosswalk, not a title guess. Only then route anime
  // through Tenrai before TMDB; regular content keeps TMDB as first fallback.
  if (parsed.malId && tenraiProvider) {
    const budget = allocate(remaining(started, deadlineMs, now), budgets.tenrai, MIN_TMDB_FALLBACK_BUDGET);
    const tenrai = await runProvider("Tenrai anime", tenraiProvider, "Tenrai", { ...parsed, type }, budget);
    if (tenrai) return finish("Tenrai", Number(tenrai.cacheTtlSeconds) || 1800, [asStream(tenrai, "Tenrai")]);
  }

  const tmdbBudget = allocate(remaining(started, deadlineMs, now), budgets.tmdb);
  const tmdb = await runProvider("TMDB", tmdbProvider, "TMDB", { ...parsed, type }, tmdbBudget);
  if (tmdb) return finish("TMDB", Number(tmdb.cacheTtlSeconds) || 1800, [asStream(tmdb, "TMDB")]);
  return finish(null, 45, []);
}