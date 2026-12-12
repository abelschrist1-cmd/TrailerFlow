import { rankCandidates } from "./rank.js";
import { resolveWithDeadline } from "./provider-deadline.js";

const BUDGET = Object.freeze({ imdb: 1800, ids: 1200, tmdb: 1500, tenrai: 1000 });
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

/** Strict sequential playback chain: IMDb -> TMDB -> Tenrai (confirmed anime only). */
export async function resolveTrailer({
  parsed, type, imdbProvider, tmdbProvider,
  identifierResolver = null, tenraiProvider = null, deadlineMs = 5500, now = Date.now
}) {
  const started = now(), attempts = [];
  const scale = Math.min(1, Math.max(0, Number(deadlineMs) || 0) / 5500);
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
  const enrich = async () => {
    if (enriched) return;
    enriched = true;
    if (!identifierResolver || typeof identifierResolver.resolve !== "function") return;
    const budget = allocate(remaining(started, deadlineMs, now), budgets.ids);
    if (!budget) return;
    const began = now();
    let error = null;
    try {
      parsed = await resolveWithDeadline(
        { timeoutMs: budget, resolve: (value, options) => identifierResolver.resolve(value, type, options) },
        parsed, { defaultTimeoutMs: budget, deadlineMs: budget }
      );
    } catch (caught) { error = caught; console.warn("[ID enrichment] " + safeMessage(caught)); }
    attempts.push({
      provider: "ID enrichment", durationMs: Math.max(0, now() - began), budgetMs: budget,
      outcome: error ? "error" : "completed",
      identifiers: { imdb: Boolean(parsed.imdbId), tmdb: Boolean(parsed.tmdbId), tvdb: Boolean(parsed.tvdbId), mal: Boolean(parsed.malId) },
      identityConflicts: Array.isArray(parsed.identityConflicts) ? parsed.identityConflicts : []
    });
  };

  // Direct non-IMDb requests need enrichment to discover their canonical IMDb ID.
  if (!parsed.imdbId) await enrich();

  // 1. IMDb — primary. Try it immediately for normal AIOMetadata IMDb-ID requests.
  if (parsed.imdbId && imdbProvider) {
    const pendingEnrichmentReserve = parsed.imdbId ? budgets.ids : 0;
    const budget = allocate(remaining(started, deadlineMs, now), budgets.imdb, pendingEnrichmentReserve + budgets.tmdb + budgets.tenrai);
    const imdb = await runProvider("IMDb", imdbProvider, "IMDb", { ...parsed, type }, budget);
    if (imdb) {
      const ranked = rankCandidates([{
        ...imdb, name: imdb.name || "TrailerPlus · IMDb",
        title: sourceTitle(imdb.title || "Official trailer", "IMDb"),
        trailer: true, direct: typeof imdb.url === "string"
      }], 1);
      if (ranked.length) return finish("IMDb", Number(imdb.cacheTtlSeconds) || 300, [asStream(ranked[0], "IMDb")]);
    }
  }

  // AIOMetadata sends IMDb IDs only; enrich after the primary attempt so it
  // cannot consume IMDb's time window.
  if (parsed.imdbId && !enriched) await enrich();

  // 2. TMDB — first fallback for all titles, including anime.
  const tmdbBudget = allocate(remaining(started, deadlineMs, now), budgets.tmdb, budgets.tenrai);
  const tmdb = await runProvider("TMDB", tmdbProvider, "TMDB", { ...parsed, type }, tmdbBudget);
  if (tmdb) return finish("TMDB", Number(tmdb.cacheTtlSeconds) || 1800, [asStream(tmdb, "TMDB")]);

  // 3. Tenrai — only an exact MAL ID positively confirms anime identity.
  if (parsed.malId && tenraiProvider) {
    const tenraiBudget = allocate(remaining(started, deadlineMs, now), budgets.tenrai);
    const tenrai = await runProvider("Tenrai anime", tenraiProvider, "Tenrai", { ...parsed, type }, tenraiBudget);
    if (tenrai) return finish("Tenrai", Number(tenrai.cacheTtlSeconds) || 1800, [asStream(tenrai, "Tenrai")]);
  }
  return finish(null, 45, []);
}
