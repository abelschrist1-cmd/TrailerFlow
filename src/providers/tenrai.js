const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const LOW_QUALITY = /\b(?:SD|480p|480i|360p|360i|240p|144p)\b/i;
const UNRELATED = /\b(?:amv|fan[\s-]?(?:made|edit)|reaction|review|recap|ending explained|explained|breakdown|analysis|mashup|compilation|gameplay|walkthrough|parody|spoof|music video|opening theme|ending theme|full movie|behind the scenes|making of|featurette|interview|deleted scene|tv spot|commercial)\b/i;

function collectPromoTrailers(payload) {
  const promo = Array.isArray(payload?.data?.promo) ? payload.data.promo : [];
  const seen = new Set();
  return promo.map(entry => entry?.trailer).filter(video => {
    const id = String(video?.youtube_id || "");
    if (!YOUTUBE_ID.test(id) || seen.has(id)) return false;
    seen.add(id);
    const title = String(video?.title || "");
    return !LOW_QUALITY.test(title) && !UNRELATED.test(title) &&
      video?.privacy_status !== "private" && video?.embeddable !== false;
  });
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
  now = Date.now
} = {}) {
  const budget = Math.max(250, Math.min(4000, Number(timeoutMs) || 1800));
  const cache = new Map();
  const stats = {
    requests: 0, cacheHits: 0, apiRequests: 0, responses: 0,
    promoEntries: 0, validCandidates: 0, inspectedCandidates: 0,
    unavailableRejected: 0, subHdRejected: 0, selected: 0,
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
      if (!/^[1-9]\\d{0,11}$/.test(id)) {
        stats.lastOutcome = "invalid_mal_id";
        return [];
      }
      const cached = cache.get(id);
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
          headers: { accept: "application/json" },
          signal: requestSignal
        });
      } catch (error) {
        stats.upstreamErrors++;
        stats.lastOutcome = "upstream_error";
        throw error;
      }
      if (!response.ok) {
        if (response.status === 404) {
          stats.notFound++;
          stats.emptyResponses++;
          stats.lastOutcome = "anime_not_found";
          cache.set(id, { value: [], expiresAt: now() + 30 * 60_000 });
          return [];
        }
        stats.upstreamErrors++;
        stats.lastOutcome = "upstream_http_error";
        const error = new Error("Tenrai responded " + response.status);
        error.status = response.status;
        throw error;
      }
      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        stats.upstreamErrors++;
        stats.lastOutcome = "invalid_json";
        throw error;
      }
      stats.responses++;
      const promo = Array.isArray(payload?.data?.promo) ? payload.data.promo : [];
      stats.promoEntries += promo.length;
      const candidates = collectPromoTrailers(payload).slice(0, 12);
      stats.validCandidates += candidates.length;
      if (!candidates.length) {
        stats.emptyResponses++;
        stats.lastOutcome = promo.length ? "no_usable_promo_candidates" : "no_promo_trailers";
        cache.set(id, { value: [], expiresAt: now() + 30 * 60_000 });
        return [];
      }
      stats.inspectedCandidates += candidates.length;

      const inspected = await Promise.all(candidates.map(async video => {
        try {
          return [video.youtube_id, await inspectYoutube(video.youtube_id, { signal: requestSignal })];
        } catch {
          return [video.youtube_id, null];
        }
      }));
      const byId = new Map(inspected);
      const eligible = candidates.filter(video => {
        const result = byId.get(video.youtube_id);
        if (result?.available === false) {
          stats.unavailableRejected++;
          return false;
        }
        // Reject only confirmed SD / 480p-or-lower. Unknown remains eligible.
        if (result?.available === true && Number(result.height) > 0 && Number(result.height) <= 480) {
          stats.subHdRejected++;
          return false;
        }
        return true;
      }).sort((a, b) => candidateScore(b, byId.get(b.youtube_id)) -
        candidateScore(a, byId.get(a.youtube_id)));

      const selected = eligible[0];
      if (!selected) {
        stats.emptyResponses++;
        stats.lastOutcome = "all_candidates_rejected";
        cache.set(id, { value: [], expiresAt: now() + 30 * 60_000 });
        return [];
      }
      const inspection = byId.get(selected.youtube_id);
      const height = inspection?.available === true ? Number(inspection.height) || 0 : 0;
      const resolution = height >= 720 ? height + "p verified" :
        height > 480 ? height + "p observed" : "resolution unknown";
      const result = [{
        name: "Trailer+ · Tenrai",
        title: "Tenrai · " + (selected.title || "Anime trailer") + " · " + resolution,
        ytId: selected.youtube_id,
        source: "Tenrai",
        height,
        qualityVerified: height >= 720,
        resolutionVerified: height > 0,
        cacheTtlSeconds: 3600
      }];
      stats.selected++;
      stats.lastOutcome = height >= 720 ? "selected_verified_hd" :
        height > 480 ? "selected_observed_resolution" : "selected_unknown_resolution";
      cache.set(id, { value: result, expiresAt: now() + 6 * 60 * 60_000 });
      if (cache.size > 1000) {
        for (const [key, value] of cache) if (value.expiresAt <= now()) cache.delete(key);
        while (cache.size > 1000) cache.delete(cache.keys().next().value);
      }
      return result.map(item => ({ ...item }));
    }
  };
}
