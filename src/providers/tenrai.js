const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const LOW_QUALITY = /\b(?:SD|480p|480i|360p|360i|240p|144p)\b/i;
const UNRELATED = /\b(?:amv|fan[\s-]?(?:made|edit)|reaction|review|recap|ending explained|explained|breakdown|analysis|mashup|compilation|gameplay|walkthrough|parody|spoof|music video|opening theme|ending theme|full movie|behind the scenes|making of|featurette|interview|deleted scene|tv spot|commercial)\b/i;
const ENGLISH_DUB = /\b(?:english[\s-]?(?:dub(?:bed)?|audio|version)|dub(?:bed)?[\s-]?in[\s-]?english|eng[\s-]?dub)\b/i;
const ENGLISH_TRAILER = /\benglish[\s-]+(?:official[\s-]+)?(?:trailer|teaser|pv)\b/i;
const JAPANESE_SCRIPT = /[\u3040-\u30ff\u3400-\u9fff]/u;

function languageTier(entry, video) {
  const text = [entry?.title, video?.title].filter(Boolean).join(" ");
  if (ENGLISH_DUB.test(text) || ENGLISH_TRAILER.test(text)) return "english";
  if (JAPANESE_SCRIPT.test(text)) return "original";
  return "unknown";
}

function collectPromoTrailers(payload) {
  const promo = Array.isArray(payload?.data?.promo) ? payload.data.promo : [];
  const seen = new Set();
  return promo.map(entry => {
    const video = entry?.trailer;
    if (!video) return null;
    const id = String(video.youtube_id || "");
    if (!YOUTUBE_ID.test(id) || seen.has(id)) return null;
    seen.add(id);
    const title = String(video.title || "");
    if (LOW_QUALITY.test(title) || UNRELATED.test(title) ||
        video.privacy_status === "private" || video.embeddable === false) return null;
    return { ...video, languageTier: languageTier(entry, video) };
  }).filter(Boolean);
}

function regionAllowsVideo(video, regionCode) {
  if (!regionCode) return true;
  const restriction = video?.region_restriction ?? video?.regionRestriction;
  if (!restriction || typeof restriction !== "object") return true;
  const region = regionCode.toUpperCase();
  const blocked = Array.isArray(restriction.blocked)
    ? restriction.blocked.map(value => String(value).toUpperCase()) : [];
  if (blocked.includes(region)) return false;
  const allowed = Array.isArray(restriction.allowed)
    ? restriction.allowed.map(value => String(value).toUpperCase()) : [];
  return allowed.length === 0 || allowed.includes(region);
}

function candidateScore(video, inspection) {
  const height = inspection?.available === true ? Number(inspection.height) || 0 : 0;
  const title = String(video?.title || "").toLowerCase();
  const views = Math.max(0, Number(video?.views) || 0);
  return height * 1_000_000 +
    (/\bofficial\b/.test(title) ? 20_000 : 0) +
    (/\b(?:trailer|teaser)\b/.test(title) ? 10_000 : 0) +
    Math.min(5_000, Math.log10(Math.max(1, views)) * 250);
}

export function createTenraiProvider({
  timeoutMs = 1800,
  fetchImpl = fetch,
  inspectYoutube = async () => null,
  now = Date.now,
  regionCode = ""
} = {}) {
  const budget = Math.max(250, Math.min(4000, Number(timeoutMs) || 1800));
  const normalizedRegion = /^[A-Z]{2}$/.test(String(regionCode || "").trim().toUpperCase())
    ? String(regionCode).trim().toUpperCase() : "";
  const cache = new Map();
  const stats = {
    requests: 0, cacheHits: 0, apiRequests: 0, responses: 0,
    promoEntries: 0, validCandidates: 0, inspectedCandidates: 0,
    englishCandidates: 0, originalCandidates: 0, unknownLanguageCandidates: 0,
    unavailableRejected: 0, subHdRejected: 0, regionRestrictedRejected: 0, selected: 0,
    emptyResponses: 0, notFound: 0, upstreamErrors: 0,
    lastOutcome: "not_requested"
  };

  return {
    getStats() { return { ...stats }; },
    name: "Tenrai",
    timeoutMs: budget,
    async resolve({ malId, signal, timeoutMs: requestBudgetMs }) {
      stats.requests++;
      const id = String(malId || "");
      if (!/^[1-9]\d{0,11}$/.test(id)) {
        stats.lastOutcome = "invalid_mal_id";
        return [];
      }
      const cacheKey = (normalizedRegion || "GLOBAL") + ":" + id;
      const cached = cache.get(cacheKey);
      if (cached && cached.expiresAt > now()) {
        stats.cacheHits++;
        stats.lastOutcome = cached.value.length ? "cache_hit_trailer" : "cache_hit_empty";
        return cached.value.map(item => ({ ...item }));
      }

      const timeout = AbortSignal.timeout(Math.max(250, Math.min(budget, requestBudgetMs || budget)));
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let response;
      try {
        stats.apiRequests++;
        response = await fetchImpl("https://api.tenrai.org/v1/anime/" + encodeURIComponent(id) + "/videos", {
          headers: { accept: "application/json" }, signal: requestSignal
        });
      } catch (error) {
        stats.upstreamErrors++;
        stats.lastOutcome = "upstream_error";
        throw error;
      }
      if (!response.ok) {
        if (response.status === 404) {
          stats.notFound++; stats.emptyResponses++; stats.lastOutcome = "anime_not_found";
          cache.set(cacheKey, { value: [], expiresAt: now() + 30 * 60_000 });
          return [];
        }
        stats.upstreamErrors++;
        stats.lastOutcome = "upstream_http_error";
        const error = new Error("Tenrai responded " + response.status);
        error.status = response.status;
        throw error;
      }
      let payload;
      try { payload = await response.json(); }
      catch (error) { stats.upstreamErrors++; stats.lastOutcome = "invalid_json"; throw error; }
      stats.responses++;
      const promo = Array.isArray(payload?.data?.promo) ? payload.data.promo : [];
      stats.promoEntries += promo.length;
      let regionRestrictedForRequest = 0;
      const allCandidates = collectPromoTrailers(payload);
      const candidates = allCandidates.filter(video => {
        if (regionAllowsVideo(video, normalizedRegion)) return true;
        regionRestrictedForRequest++;
        stats.regionRestrictedRejected++;
        return false;
      }).slice(0, 4);
      stats.validCandidates += candidates.length;
      for (const video of candidates) {
        if (video.languageTier === "english") stats.englishCandidates++;
        else if (video.languageTier === "original") stats.originalCandidates++;
        else stats.unknownLanguageCandidates++;
      }
      if (!candidates.length) {
        stats.emptyResponses++;
        stats.lastOutcome = regionRestrictedForRequest > 0 && regionRestrictedForRequest === allCandidates.length
          ? "all_candidates_region_restricted"
          : promo.length ? "no_usable_promo_candidates" : "no_promo_trailers";
        cache.set(cacheKey, { value: [], expiresAt: now() + 30 * 60_000 });
        return [];
      }

      // Tenrai gets a smaller resolver slice than TMDB. Keep its best-effort
      // inspection strictly bounded so the 900ms anime-provider window cannot
      // consume the minimum time reserved for the TMDB fallback.
      const inspectionTargets = candidates.slice(0, 3);
      stats.inspectedCandidates += inspectionTargets.length;
      const inspectionController = new AbortController();
      const inspectionSignal = AbortSignal.any([requestSignal, inspectionController.signal]);
      const inspectionBudgetMs = Math.max(100, Math.min(500, (requestBudgetMs || budget) - 200));
      let inspectionTimer;
      const inspectionPromise = Promise.all(inspectionTargets.map(async video => {
        try { return [video.youtube_id, await inspectYoutube(video.youtube_id, { signal: inspectionSignal, regionCode: normalizedRegion })]; }
        catch { return [video.youtube_id, null]; }
      }));
      const inspected = await Promise.race([
        inspectionPromise,
        new Promise(resolve => {
          inspectionTimer = setTimeout(() => resolve(null), inspectionBudgetMs);
        })
      ]);
      if (inspectionTimer) clearTimeout(inspectionTimer);
      if (!inspected) inspectionController.abort(new Error("Tenrai preflight budget elapsed"));
      const byId = new Map(inspected || []);
      const eligible = candidates.filter(video => {
        const result = byId.get(video.youtube_id);
        if (result?.available === false) { stats.unavailableRejected++; return false; }
        if (result?.available === true && Number(result.height) > 0 && Number(result.height) <= 480) {
          stats.subHdRejected++; return false;
        }
        return true;
      });
      // English-dub candidates are preferred. If none survive preflight, try
      // metadata-ambiguous candidates, then clearly original-language trailers.
      const tiers = ["english", "unknown", "original"];
      let selectedTier = null, eligibleTier = [];
      for (const tier of tiers) {
        const tierCandidates = eligible.filter(video => video.languageTier === tier)
          .sort((a, b) => candidateScore(b, byId.get(b.youtube_id)) - candidateScore(a, byId.get(a.youtube_id)));
        if (tierCandidates.length) { selectedTier = tier; eligibleTier = tierCandidates; break; }
      }
      const selected = eligibleTier[0];
      if (!selected) {
        stats.emptyResponses++; stats.lastOutcome = "all_candidates_rejected";
        cache.set(cacheKey, { value: [], expiresAt: now() + 30 * 60_000 });
        return [];
      }
      const inspection = byId.get(selected.youtube_id);
      const height = inspection?.available === true ? Number(inspection.height) || 0 : 0;
      const resolution = height >= 720 ? height + "p verified" :
        height > 480 ? height + "p observed" : "resolution unknown";
      const languageLabel = selectedTier === "english" ? "English dub preferred" :
        selectedTier === "original" ? "original language fallback" : "language unconfirmed";
      const result = [{
        name: "Trailer+ · Tenrai",
        title: "Tenrai · " + (selected.title || "Anime trailer") + " · " + languageLabel + " · " + resolution,
        ytId: selected.youtube_id, source: "Tenrai", height,
        languageTier: selectedTier,
        qualityVerified: height >= 720, resolutionVerified: height > 0,
        cacheTtlSeconds: 3600
      }];
      stats.selected++;
      stats.lastOutcome = selectedTier === "english" ? "selected_english_first" :
        selectedTier === "original" ? "selected_original_language_fallback" :
          height >= 720 ? "selected_unknown_language_verified_hd" :
            height > 480 ? "selected_unknown_language_observed_resolution" : "selected_unknown_language_unknown_resolution";
      cache.set(cacheKey, { value: result, expiresAt: now() + 6 * 60 * 60_000 });
      if (cache.size > 1000) {
        for (const [key, value] of cache) if (value.expiresAt <= now()) cache.delete(key);
        while (cache.size > 1000) cache.delete(cache.keys().next().value);
      }
      return result.map(item => ({ ...item }));
    }
  };
}