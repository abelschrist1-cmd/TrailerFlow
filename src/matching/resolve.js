import { rankCandidates } from "./rank.js";
import { resolveWithDeadline } from "./provider-deadline.js";

const BUDGET = Object.freeze({ ids: 4500, imdb: 6500, tmdb: 5000, tenrai: 4000, kino: 6000 });
function sourceTitle(value, source) {
  const title = String(value || "Trailer"), prefix = source + " ·";
  return title.startsWith(prefix) ? title : prefix + " " + title;
}
function safeMessage(error) { return error instanceof Error ? error.message : String(error || "unknown provider error"); }
function remaining(start, deadline, now) { return Math.max(0, deadline - Math.max(0, now() - start)); }
function allocate(left, wanted, reserve = 0) { return Math.max(0, Math.min(wanted, left - reserve)); }
function candidate(results, source, accepts = item => Boolean(item?.ytId || item?.url)) {
  return (Array.isArray(results) ? results : []).find(item => item && item.source === source && accepts(item)) || null;
}
function outcome(error, results) {
  if (error) return /timeout|deadline|abort/i.test(safeMessage(error)) ? "timeout" : "error";
  return Array.isArray(results) && results.some(item => item && (item.ytId || item.url)) ? "candidate_found" : "empty";
}
function asStream(item, source, fallbackTitle = "trailer") {
  return { name: item.name || "Trailer+ · " + source, title: sourceTitle(item.title || fallbackTitle, source),
    ...(item.url ? { url: item.url } : {}), ...(item.ytId ? { ytId: item.ytId } : {}) };
}

/** Sequential, quality-first routing with reserved time for every later provider. */
export async function resolveTrailer({
  parsed, type, imdbProvider, kinoCheckProvider, tmdbProvider,
  identifierResolver = null, tenraiProvider = null, deadlineMs = 27000, now = Date.now
}) {
  const started = now(), attempts = [];
  const scale = Math.min(1, Math.max(0, Number(deadlineMs) || 0) / 26000);
  const budgets = Object.fromEntries(Object.entries(BUDGET).map(([key, value]) => [key, Math.floor(value * scale)]));
  const finish = (source, cacheTtlSeconds, streams) => ({ source, cacheTtlSeconds, streams, attempts });
  if (!["movie", "series"].includes(type) || !parsed || typeof parsed !== "object") return finish(null, 300, []);

  if (identifierResolver && typeof identifierResolver.resolve === "function") {
    const reserve = budgets.imdb + budgets.tmdb + (parsed.malId ? budgets.tenrai : 0) + budgets.kino;
    const budget = allocate(remaining(started, deadlineMs, now), budgets.ids, reserve);
    if (budget > 0) {
      const began = now(); let error = null;
      try {
        parsed = await resolveWithDeadline(
          { timeoutMs: budget, resolve: (value, options) => identifierResolver.resolve(value, type, options) },
          parsed, { defaultTimeoutMs: budget, deadlineMs: budget }
        );
      } catch (caught) { error = caught; console.warn("[ID enrichment] " + safeMessage(caught)); }
      attempts.push({ provider: "ID enrichment", durationMs: Math.max(0, now() - began), budgetMs: budget,
        outcome: error ? outcome(error) : "completed",
        identifiers: { imdb: Boolean(parsed.imdbId), tmdb: Boolean(parsed.tmdbId), tvdb: Boolean(parsed.tvdbId), mal: Boolean(parsed.malId) },\n        identityConflicts: Array.isArray(parsed.identityConflicts) ? parsed.identityConflicts : [] });
    }
  }

  // 1. IMDb — primary source for all supported movies and series.
  if (parsed.imdbId && imdbProvider) {
    const reserve = budgets.tmdb + (parsed.malId ? budgets.tenrai : 0) + budgets.kino;
    const budget = allocate(remaining(started, deadlineMs, now), budgets.imdb, reserve);
    if (budget > 0) {
      const began = now(); let results = [], error = null;
      try { results = await resolveWithDeadline(imdbProvider, { ...parsed, type }, { defaultTimeoutMs: budget, deadlineMs: budget }); }
      catch (caught) { error = caught; console.warn("[IMDb fallback] " + safeMessage(caught)); }
      attempts.push({ provider: "IMDb", durationMs: Math.max(0, now() - began), budgetMs: budget, outcome: outcome(error, results) });
      const ranked = rankCandidates((Array.isArray(results) ? results : []).map(item => ({
        name: item?.name || "Trailer+ · IMDb", title: sourceTitle(item?.title || "trailer", "IMDb"),
        height: Number(item?.height) || 0, official: item?.official === true, trailer: true,
        direct: typeof item?.url === "string", url: item?.url, ytId: item?.ytId,
        fallback: item?.fallback === true, cacheTtlSeconds: item?.cacheTtlSeconds,
        qualityVerified: item?.qualityVerified === true, resolutionVerified: item?.resolutionVerified === true
      })), 4);
      if (ranked.length) return finish("IMDb", Number(ranked[0].cacheTtlSeconds) || 300, [asStream(ranked[0], "IMDb")]);
    }
  }

  // 2. TMDB — first fallback for every title, including anime.
  let left = remaining(started, deadlineMs, now);
  const tmdbBudget = allocate(left, budgets.tmdb, (parsed.malId ? budgets.tenrai : 0) + budgets.kino);
  if (tmdbBudget > 0 && tmdbProvider) {
    const began = now(); let results = [], error = null;
    try { results = await resolveWithDeadline(tmdbProvider, { ...parsed, type }, { defaultTimeoutMs: tmdbBudget, deadlineMs: tmdbBudget }); }
    catch (caught) { error = caught; console.warn("[TMDB fallback] " + safeMessage(caught)); }
    attempts.push({ provider: "TMDB", durationMs: Math.max(0, now() - began), budgetMs: tmdbBudget, outcome: outcome(error, results) });
    const selected = candidate(results, "TMDB");
    if (selected) return finish("TMDB", Number(selected.cacheTtlSeconds) || 1800, [asStream(selected, "TMDB", "trailer · resolution unverified")]);
  }

  // 3. Tenrai — only an exact MAL ID positively confirms anime identity.
  left = remaining(started, deadlineMs, now);
  const tenraiBudget = allocate(left, budgets.tenrai, budgets.kino);
  if (tenraiBudget > 0 && parsed.malId && tenraiProvider) {
    const began = now(); let results = [], error = null;
    try { results = await resolveWithDeadline(tenraiProvider, { ...parsed, type }, { defaultTimeoutMs: tenraiBudget, deadlineMs: tenraiBudget }); }
    catch (caught) { error = caught; console.warn("[Tenrai anime fallback] " + safeMessage(caught)); }
    attempts.push({ provider: "Tenrai", durationMs: Math.max(0, now() - began), budgetMs: tenraiBudget, outcome: outcome(error, results) });
    const selected = candidate(results, "Tenrai", item => Boolean(item?.ytId));
    if (selected) return finish("Tenrai", Number(selected.cacheTtlSeconds) || 1800, [asStream(selected, "Tenrai", "anime trailer")]);
  }

  // 4. KinoCheck — final fallback. Two exact IDs get independent time slices.
  left = remaining(started, deadlineMs, now);
  const kinoBudget = Math.min(left, budgets.kino);
  if (kinoBudget > 0 && kinoCheckProvider) {
    const twoIds = Boolean(parsed.imdbId && parsed.tmdbId);
    const firstBudget = twoIds ? Math.max(1000, Math.floor(kinoBudget * 0.48)) : kinoBudget;
    let results = [], error = null, began = now();
    try { results = await resolveWithDeadline(kinoCheckProvider, { ...parsed, type }, { defaultTimeoutMs: firstBudget, deadlineMs: firstBudget }); }
    catch (caught) { error = caught; console.warn("[KinoCheck IMDb-ID lookup] " + safeMessage(caught)); }
    attempts.push({ provider: "KinoCheck (IMDb ID)", durationMs: Math.max(0, now() - began), budgetMs: firstBudget, outcome: outcome(error, results) });
    if (!candidate(results, "KinoCheck", item => Boolean(item?.ytId)) && twoIds) {
      left = remaining(started, deadlineMs, now);
      const secondBudget = Math.min(left, kinoBudget - firstBudget);
      if (secondBudget > 0) {
        began = now(); error = null;
        try { results = await resolveWithDeadline(kinoCheckProvider, { ...parsed, imdbId: null, type }, { defaultTimeoutMs: secondBudget, deadlineMs: secondBudget }); }
        catch (caught) { error = caught; results = []; console.warn("[KinoCheck TMDB-ID lookup] " + safeMessage(caught)); }
        attempts.push({ provider: "KinoCheck (TMDB ID)", durationMs: Math.max(0, now() - began), budgetMs: secondBudget, outcome: outcome(error, results) });
      }
    }
    const selected = candidate(results, "KinoCheck", item => Boolean(item?.ytId));
    if (selected) return finish("KinoCheck", Number(selected.cacheTtlSeconds) || 3600, [asStream(selected, "KinoCheck")]);
  }
  return finish(null, 300, []);
}
