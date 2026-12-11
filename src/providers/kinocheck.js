const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const LOW_QUALITY = /\b(?:SD|480p|480i|360p|360i|240p|144p)\b/i;
const UNRELATED = /\b(?:amv|fan[\s-]?(?:made|edit)|reaction|reacts|review|recap|ending explained|explained|breakdown|analysis|mashup|compilation|gameplay|walkthrough|parody|spoof|music video|opening theme|ending theme|full movie|behind the scenes|making of|featurette|interview|deleted scene|tv spot|commercial|promo|clip)\b/i;

function categoryIsTrailer(video) {
  const categories = Array.isArray(video?.categories) ? video.categories : [];
  return categories.some(value => String(value).toLowerCase() === "trailer");
}

function score(video, inspection) {
  const title = String(video?.title || "").toLowerCase();
  const height = Number(inspection?.height) || 0;
  return height * 1000 +
    (/\bofficial\b/.test(title) ? 80 : 0) +
    (/\b(?:theatrical|final)\s+trailer\b/.test(title) ? 35 : 0) +
    Math.min(20, Math.log10(Math.max(1, Number(video?.views) || 1)) * 2);
}

function safeVideo(video) {
  if (!video || !YOUTUBE_ID.test(String(video.youtube_video_id || ""))) return false;
  if (!categoryIsTrailer(video)) return false;
  const title = String(video.title || "");
  return !LOW_QUALITY.test(title) && !UNRELATED.test(title);
}

async function fetchJson(url, { fetchImpl, timeoutMs, signal, apiKey }) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const headers = { accept: "application/json" };
  if (apiKey) {
    headers["X-Api-Key"] = apiKey;
    headers["X-Api-Host"] = "api.kinocheck.com";
  }
  const response = await fetchImpl(url, { headers, signal: requestSignal });
  if (!response.ok) throw new Error("KinoCheck responded " + response.status);
  const payload = await response.json();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("KinoCheck returned an invalid response");
  }
  return payload;
}

export function createKinoCheckProvider({
  apiKey = "",
  tmdbApiKey = "",
  timeoutMs = 1800,
  fetchImpl = fetch,
  inspectYoutube = async () => null
} = {}) {
  const kinoKey = String(apiKey || "").trim();
  const tmdbKey = String(tmdbApiKey || "").trim();
  const budget = Math.max(250, Math.min(5000, Number(timeoutMs) || 1800));

  async function mapTvdbToTmdb(tvdbId, signal, requestBudget) {
    if (!tmdbKey || !/^\d{1,12}$/.test(String(tvdbId || ""))) return null;
    const url = new URL("https://api.themoviedb.org/3/find/" + encodeURIComponent(tvdbId));
    url.searchParams.set("external_source", "tvdb_id");
    url.searchParams.set("api_key", tmdbKey);
    const data = await fetchJson(url, {
      fetchImpl, timeoutMs: Math.min(budget, requestBudget || budget), signal, apiKey: ""
    });
    const result = Array.isArray(data.tv_results) ? data.tv_results[0] : null;
    return result?.id ? String(result.id) : null;
  }

  return {
    name: "KinoCheck",
    timeoutMs: budget,
    async resolve({ imdbId, tmdbId, tvdbId, type, signal, timeoutMs: requestBudgetMs }) {
      if (!["movie", "series"].includes(type)) return [];
      const endpoint = type === "movie" ? "movies" : "shows";
      const params = new URLSearchParams();
      let requestedTmdbId = null;
      if (imdbId && /^tt\d{7,10}$/.test(imdbId)) {
        params.set("imdb_id", imdbId);
      } else if (tmdbId && /^\d{1,12}$/.test(String(tmdbId))) {
        requestedTmdbId = String(tmdbId);
        params.set("tmdb_id", requestedTmdbId);
      } else if (tvdbId) {
        const mapped = await mapTvdbToTmdb(tvdbId, signal, requestBudgetMs);
        if (!mapped) return [];
        requestedTmdbId = mapped;
        params.set("tmdb_id", mapped);
      } else {
        return [];
      }
      params.set("language", "en");
      const url = "https://api.kinocheck.com/" + endpoint + "?" + params.toString();
      const payload = await fetchJson(url, {
        fetchImpl,
        timeoutMs: Math.min(budget, requestBudgetMs || budget),
        signal,
        apiKey: kinoKey
      });

      // The response must echo the requested external ID. This prevents a
      // provider-side fuzzy or malformed result from being played for another title.
      if (imdbId && payload.imdb_id && payload.imdb_id !== imdbId) return [];
      if (requestedTmdbId && payload.tmdb_id && String(payload.tmdb_id) !== requestedTmdbId) return [];
      const resourceTitle = String(payload.title || "").trim();
      const candidates = [];
      if (payload.trailer && safeVideo(payload.trailer)) candidates.push(payload.trailer);
      for (const video of Array.isArray(payload.videos) ? payload.videos : []) {
        if (safeVideo(video) && !candidates.some(item => item.youtube_video_id === video.youtube_video_id)) {
          candidates.push(video);
        }
      }

      const inspected = await Promise.all(candidates.slice(0, 8).map(async video => {
        try {
          return [video.youtube_video_id, await inspectYoutube(video.youtube_video_id, { signal })];
        } catch {
          return [video.youtube_video_id, null];
        }
      }));
      const byId = new Map(inspected);
      const eligible = candidates.filter(video => {
        const result = byId.get(video.youtube_video_id);
        // KinoCheck states its catalog has a 1080p minimum. Reject only a
        // positively observed sub-HD rendition; inspection outages
        // remain eligible but are clearly labelled as unverified.
        return !result || result.available !== true || Number(result.height) >= 720;
      }).sort((a, b) => score(b, byId.get(b.youtube_video_id)) - score(a, byId.get(a.youtube_video_id)));

      return eligible.slice(0, 4).map(video => {
        const result = byId.get(video.youtube_video_id);
        const observedHeight = result?.available === true ? Number(result.height) || 0 : 0;
        const resolution = observedHeight
          ? observedHeight + "p observed"
          : "1080p provider guarantee · playback unverified";
        return {
          name: "TrailerFlow · KinoCheck",
          title: "KinoCheck · " + (video.title || resourceTitle || "Official trailer") + " · " + resolution,
          ytId: video.youtube_video_id,
          source: "KinoCheck",
          official: /\bofficial\b/i.test(String(video.title || "")),
          height: observedHeight,
          qualityVerified: false,
          resolutionVerified: observedHeight >= 720,
          description: "Source: " + String(video.url || payload.url || "https://www.kinocheck.com/"),
          sourceUrl: String(video.url || payload.url || "https://www.kinocheck.com/")
        };
      });
    }
  };
}
