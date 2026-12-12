const IMDB_ID = /^tt\d{7,10}$/;
const NUMERIC_ID = /^[1-9]\d{0,11}$/;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const LOW_QUALITY = /\b(?:SD|480p|480i|360p|360i|240p|144p)\b/i;
const UNRELATED = /\b(?:amv|fan[\s-]?(?:made|edit)|reaction|reacts|review|recap|ending explained|explained|breakdown|analysis|mashup|compilation|gameplay|walkthrough|parody|spoof|music video|opening theme|ending theme|full movie|behind the scenes|making of|featurette|interview|deleted scene|tv spot|commercial|promo|clip)\b/i;

function categoriesOf(video) {
  return Array.isArray(video?.categories)
    ? video.categories.map(value => String(value).trim().toLowerCase())
    : [];
}
function validateVideo(video, type, requestedImdbId, requestedTmdbId) {
  if (!video || typeof video !== "object") return "invalid_video";
  if (!YOUTUBE_ID.test(String(video.youtube_video_id || ""))) return "invalid_youtube_id";
  const categories = categoriesOf(video);
  if (categories.includes("clip") || categories.includes("featurette")) return "clip_or_featurette";
  if (!categories.includes("trailer")) return "missing_trailer_category";
  const resource = video.resource;
  if (resource && typeof resource === "object") {
    const resourceType = String(resource.type || "").toLowerCase();
    if (resourceType) {
      const matchesType = type === "movie"
        ? resourceType === "movie"
        : resourceType === "show" || resourceType === "series";
      if (!matchesType) return "resource_type_mismatch";
    }
    if (requestedImdbId && resource.imdb_id && String(resource.imdb_id) !== requestedImdbId) return "resource_id_mismatch";
    if (requestedTmdbId && resource.tmdb_id && String(resource.tmdb_id) !== requestedTmdbId) return "resource_id_mismatch";
  }
  const title = String(video.title || "");
  if (LOW_QUALITY.test(title)) return "low_quality_title";
  if (UNRELATED.test(title)) return "unrelated_title";
  return null;
}
function returnedId(payload, field) {
  const value = payload?.[field] ?? payload?.resource?.[field];
  return value === undefined || value === null || value === "" ? null : String(value);
}
function isCorrectResourceType(payload, type) {
  const resourceType = String(payload?.resource?.type || "").toLowerCase();
  if (!resourceType) return true;
  return type === "movie" ? resourceType === "movie" : ["show", "series"].includes(resourceType);
}
function videoScore(video, inspection, isDefault) {
  const height = inspection?.available === true ? Number(inspection.height) || 0 : 0;
  const title = String(video?.title || "").toLowerCase();
  const views = Math.max(0, Number(video?.views) || 0);
  return height * 1_000_000 + (isDefault ? 100_000 : 0) +
    (/\bofficial\b/.test(title) ? 5_000 : 0) +
    (/\b(?:theatrical|final)\s+trailer\b/.test(title) ? 2_000 : 0) +
    Math.min(1_000, Math.log10(Math.max(1, views)) * 100);
}
const REJECTION_REASONS = [
  "invalid_video", "invalid_youtube_id", "missing_trailer_category",
  "clip_or_featurette", "resource_type_mismatch", "resource_id_mismatch",
  "low_quality_title", "unrelated_title"
];
function collectCandidates(payload, type, requestedImdbId, requestedTmdbId) {
  const entries = [];
  const rejections = Object.fromEntries(REJECTION_REASONS.map(reason => [reason, 0]));
  const add = (video, isDefault = false) => {
    // KinoCheck documents trailer: null when no default trailer exists.
    // Null is an empty slot, not a malformed candidate.
    if (video === null || video === undefined) return;
    const reason = validateVideo(video, type, requestedImdbId, requestedTmdbId);
    if (reason) { rejections[reason]++; return; }
    const id = video.youtube_video_id;
    const existing = entries.find(item => item.video.youtube_video_id === id);
    if (existing) { existing.isDefault ||= isDefault; return; }
    entries.push({ video, isDefault });
  };
  if (Array.isArray(payload?.trailer)) {
    for (const video of payload.trailer) add(video, true);
  } else add(payload?.trailer, true);
  for (const video of Array.isArray(payload?.videos) ? payload.videos : []) add(video, false);
  return {
    entries,
    rejections,
    trailerIsNull: payload?.trailer === null,
    trailerMissing: !Object.prototype.hasOwnProperty.call(payload || {}, "trailer"),
    videoCount: Array.isArray(payload?.videos) ? payload.videos.length : 0
  };
}
async function fetchJson(url, { fetchImpl, timeoutMs, signal, apiKey, allowArray = false }) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const headers = { accept: "application/json" };
  if (apiKey) {
    headers["X-Api-Key"] = apiKey;
    headers["X-Api-Host"] = "api.kinocheck.com";
  }
  const response = await fetchImpl(url, { headers, signal: requestSignal });
  if (response.status === 404) return null;
  if (!response.ok) {
    const error = new Error("KinoCheck responded " + response.status);
    error.status = response.status;
    throw error;
  }
  const payload = await response.json();
  if (!payload || typeof payload !== "object" || (Array.isArray(payload) && !allowArray)) {
    throw new Error("KinoCheck returned an invalid response");
  }
  return payload;
}

export function createKinoCheckProvider({
  apiKey = "", tmdbApiKey = "", timeoutMs = 1800, fetchImpl = fetch,
  inspectYoutube = async () => null, now = Date.now
} = {}) {
  const kinoKey = String(apiKey || "").trim();
  const tmdbKey = String(tmdbApiKey || "").trim();
  const budget = Math.max(250, Math.min(5000, Number(timeoutMs) || 1800));
  const tvdbMapCache = new Map();
  let cooldownUntil = 0;
  let lastFailure = null;
  const diagnostics = {
    requests: 0, selected: 0, cooldownSkips: 0, missingIdentifier: 0,
    tvdbMappingMisses: 0, notFound: 0, wrongResourceType: 0,
    echoedIdMismatches: 0, noValidCandidates: 0, inspectedCandidates: 0,
    unavailableRejected: 0, subHdRejected: 0, upstreamErrors: 0,
    candidateEntries: 0,
    nullTrailerResponses: 0,
    missingTrailerFields: 0,
    emptyVideoResponses: 0,
    trailerEndpointFallbacks: 0,
    candidateRejections: Object.fromEntries(REJECTION_REASONS.map(reason => [reason, 0])),
    lastOutcome: "not_run"
  };
  function outcome(value) { diagnostics.lastOutcome = value; }

  async function mapTvdbToTmdb(tvdbId, type, signal, requestBudget) {
    if (!tmdbKey || !NUMERIC_ID.test(String(tvdbId || ""))) return null;
    const cacheKey = type + ":" + tvdbId;
    const cached = tvdbMapCache.get(cacheKey);
    if (cached && cached.expiresAt > now()) return cached.tmdbId;
    const url = new URL("https://api.themoviedb.org/3/find/" + encodeURIComponent(tvdbId));
    url.searchParams.set("external_source", "tvdb_id");
    url.searchParams.set("api_key", tmdbKey);
    const data = await fetchJson(url, {
      fetchImpl, timeoutMs: Math.min(budget, requestBudget || budget), signal, apiKey: ""
    });
    if (!data) return null;
    const results = type === "movie" ? data.movie_results : data.tv_results;
    const result = Array.isArray(results) ? results.find(item => NUMERIC_ID.test(String(item?.id || ""))) : null;
    if (!result?.id) return null;
    const mappedId = String(result.id);
    tvdbMapCache.set(cacheKey, { tmdbId: mappedId, expiresAt: now() + 6 * 60 * 60 * 1000 });
    if (tvdbMapCache.size > 500) {
      for (const [key, value] of tvdbMapCache) if (value.expiresAt <= now()) tvdbMapCache.delete(key);
      while (tvdbMapCache.size > 500) tvdbMapCache.delete(tvdbMapCache.keys().next().value);
    }
    return mappedId;
  }
  function recordFailure(error) {
    lastFailure = error?.status || "network";
    if (error?.status === 429) cooldownUntil = now() + 60_000;
    else if (Number(error?.status) >= 500) cooldownUntil = now() + 15_000;
  }

  return {
    name: "KinoCheck",
    timeoutMs: budget,
    getStats() {
      return { cooldownActive: cooldownUntil > now(), lastFailure, cachedTvdbMappings: tvdbMapCache.size, diagnostics: { ...diagnostics } };
    },
    async resolve({ imdbId, tmdbId, tvdbId, type, signal, timeoutMs: requestBudgetMs }) {
      diagnostics.requests++;
      if (!["movie", "series"].includes(type)) { outcome("invalid_type"); return []; }
      if (cooldownUntil > now()) { diagnostics.cooldownSkips++; outcome("cooldown"); return []; }
      const endpoint = type === "movie" ? "movies" : "shows";
      const params = new URLSearchParams();
      let requestedTmdbId = NUMERIC_ID.test(String(tmdbId || "")) ? String(tmdbId) : null;
      let requestedImdbId = IMDB_ID.test(String(imdbId || "")) ? String(imdbId) : null;

      // Query KinoCheck with one ID, but retain all known IDs for strict cross-checking.
      if (requestedImdbId) {
        params.set("imdb_id", requestedImdbId);
      } else if (requestedTmdbId) {
        params.set("tmdb_id", requestedTmdbId);
      } else if (tvdbId && NUMERIC_ID.test(String(tvdbId))) {
        requestedTmdbId = await mapTvdbToTmdb(tvdbId, type, signal, requestBudgetMs);
        if (!requestedTmdbId) { diagnostics.tvdbMappingMisses++; outcome("tvdb_mapping_miss"); return []; }
        params.set("tmdb_id", requestedTmdbId);
      } else { diagnostics.missingIdentifier++; outcome("missing_identifier"); return []; }

      params.set("language", "en");
      params.set("categories", "Trailer");
      params.set("limit", "100");
      const url = "https://api.kinocheck.com/" + endpoint + "?" + params.toString();
      let payload;
      try {
        payload = await fetchJson(url, {
          fetchImpl, timeoutMs: Math.min(budget, requestBudgetMs || budget),
          signal, apiKey: kinoKey
        });
      } catch (error) {
        recordFailure(error);
        diagnostics.upstreamErrors++;
        outcome("upstream_error_" + (error?.status || "network"));
        throw error;
      }
      if (!payload) { diagnostics.notFound++; outcome("not_found"); return []; }
      if (!isCorrectResourceType(payload, type)) { diagnostics.wrongResourceType++; outcome("resource_type_mismatch"); return []; }

      // Exact-ID lookup is authoritative; any echoed IDs must agree.
      const echoedImdb = returnedId(payload, "imdb_id");
      const echoedTmdb = returnedId(payload, "tmdb_id");
      if ((requestedImdbId && echoedImdb && echoedImdb !== requestedImdbId) || (requestedTmdbId && echoedTmdb && echoedTmdb !== requestedTmdbId)) { diagnostics.echoedIdMismatches++; outcome("echoed_id_mismatch"); return []; }

      let collected = collectCandidates(payload, type, requestedImdbId, requestedTmdbId);

      // If the entity endpoint has no usable videos, retry the same exact ID
      // against KinoCheck's dedicated /trailers catalog endpoint.
      const primaryRejectedCount = Object.values(collected.rejections).reduce((sum, count) => sum + count, 0);
      if (!collected.entries.length && primaryRejectedCount === 0) {
        const trailerParams = new URLSearchParams();
        if (requestedImdbId) trailerParams.set("imdb_id", requestedImdbId);
        else if (requestedTmdbId) trailerParams.set("tmdb_id", requestedTmdbId);
        trailerParams.set("language", "en");
        trailerParams.set("limit", "100");
        diagnostics.trailerEndpointFallbacks++;
        try {
          const trailerPayload = await fetchJson(
            "https://api.kinocheck.com/trailers?" + trailerParams.toString(),
            {
              fetchImpl,
              timeoutMs: Math.min(budget, requestBudgetMs || budget),
              signal,
              apiKey: kinoKey,
              allowArray: true
            }
          );
          const rawVideos = Array.isArray(trailerPayload) ? trailerPayload :
            Array.isArray(trailerPayload?.videos) ? trailerPayload.videos :
              Array.isArray(trailerPayload?.results) ? trailerPayload.results :
                Array.isArray(trailerPayload?.data) ? trailerPayload.data :
                  trailerPayload?.youtube_video_id ? [trailerPayload] : [];
          const fallbackCollected = collectCandidates({
            imdb_id: requestedImdbId,
            tmdb_id: requestedTmdbId,
            trailer: null,
            videos: rawVideos.map(video => video?.attributes || video)
          }, type, requestedImdbId, requestedTmdbId);
          for (const entry of fallbackCollected.entries) {
            if (!collected.entries.some(existing => existing.video.youtube_video_id === entry.video.youtube_video_id)) {
              collected.entries.push(entry);
            }
          }
          for (const [reason, count] of Object.entries(fallbackCollected.rejections)) {
            collected.rejections[reason] += count;
          }
          collected.videoCount += fallbackCollected.videoCount;
        } catch (error) {
          if (error?.name !== "AbortError" && error?.name !== "TimeoutError") {
            recordFailure(error);
            diagnostics.upstreamErrors++;
          }
        }
      }
      const candidates = collected.entries;
      if (collected.trailerIsNull) diagnostics.nullTrailerResponses++;
      if (collected.trailerMissing) diagnostics.missingTrailerFields++;
      if (collected.videoCount === 0) diagnostics.emptyVideoResponses++;
      diagnostics.candidateEntries += Object.values(collected.rejections).reduce((sum, count) => sum + count, 0) + candidates.length;
      for (const [reason, count] of Object.entries(collected.rejections)) {
        diagnostics.candidateRejections[reason] += count;
      }
      if (!candidates.length) {
        diagnostics.noValidCandidates++;
        const hadCandidateObjects = Object.values(collected.rejections).reduce((sum, count) => sum + count, 0) > 0;
        outcome(hadCandidateObjects ? "no_valid_candidates" : "no_catalog_videos");
        return [];
      }
      const preInspectionScore = item => {
        const title = String(item.video.title || "").toLowerCase();
        const views = Math.max(0, Number(item.video.views) || 0);
        return (item.isDefault ? 1000000 : 0) +
          (/\bofficial\b/.test(title) ? 10000 : 0) +
          (/\b(?:theatrical|final)\s+trailer\b/.test(title) ? 5000 : 0) +
          Math.min(1000, Math.log10(Math.max(1, views)) * 100);
      };
      candidates.sort((a, b) => preInspectionScore(b) - preInspectionScore(a));
      const inspectionPool = candidates.slice(0, 12);
      const inspected = await Promise.all(inspectionPool.map(async item => {
        try { return [item.video.youtube_video_id, await inspectYoutube(item.video.youtube_video_id, { signal })]; }
        catch { return [item.video.youtube_video_id, null]; }
      }));
      const byId = new Map(inspected);
      diagnostics.inspectedCandidates += inspected.length;
      const eligible = inspectionPool.filter(item => {
        const result = byId.get(item.video.youtube_video_id);
        if (result?.available === false) { diagnostics.unavailableRejected++; return false; }
        if (result?.available === true && Number(result.height) > 0 && Number(result.height) < 720) { diagnostics.subHdRejected++; return false; }
        if (result?.available === true && Number(result.height) > 0) return Number(result.height) >= 720;
        // Inspection outage/unknown formats remain eligible under KinoCheck's
        // published 1080p minimum, but are never labelled as verified.
        return true;
      }).sort((a, b) =>
        videoScore(b.video, byId.get(b.video.youtube_video_id), b.isDefault) -
        videoScore(a.video, byId.get(a.video.youtube_video_id), a.isDefault)
      );
      const selected = eligible[0];
      if (!selected) { outcome("all_candidates_failed_playback_quality"); return []; }
      diagnostics.selected++;
      outcome("selected");
      const video = selected.video;
      const inspection = byId.get(video.youtube_video_id);
      const observedHeight = inspection?.available === true ? Number(inspection.height) || 0 : 0;
      const resolution = observedHeight
        ? observedHeight + "p observed"
        : "1080p provider guarantee · playback unverified";
      return [{
        name: "Trailer+ · KinoCheck",
        title: "KinoCheck · " + (video.title || payload.title || "Official trailer") + " · " + resolution,
        ytId: video.youtube_video_id,
        source: "KinoCheck",
        official: true,
        height: observedHeight,
        qualityVerified: false,
        resolutionVerified: observedHeight >= 720,
        cacheTtlSeconds: 3600
      }];
    }
  };
}
