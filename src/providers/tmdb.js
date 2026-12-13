const OBVIOUSLY_UNRELATED = /\b(?:amv|fan[\s-]?(?:made|edit)|reaction|reacts|review|recap|ending explained|explained|breakdown|analysis|mashup|compilation|gameplay|walkthrough|parody|spoof|music video|opening theme|ending theme|full movie|behind the scenes|making of|featurette|interview|deleted scene|tv spot|commercial|promo|clip)\b/i;
const LOW_QUALITY_HINT = /\b(?:SD|480p|480i|360p|360i|240p|144p)\b/i;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const KINOCHECK_CHANNEL = /\bkinocheck\b/i;

// Only exclude when YouTube itself identifies the uploader. A title mention
// or missing channel metadata is not sufficient evidence to reject a trailer.
export function isKinoCheckUploader(inspection) {
  return typeof inspection?.authorName === "string" && KINOCHECK_CHANNEL.test(inspection.authorName);
}

function resolutionHint(video) {
  const label = String(video?.name || "").toUpperCase();
  if (/\b(?:4K|2160P|UHD)\b/.test(label)) return 2160;
  if (/\b(?:1440P|2K|QHD)\b/.test(label)) return 1440;
  if (/\b(?:1080P|FHD|FULL[ -]?HD)\b/.test(label)) return 1080;
  if (/\b(?:720P|HD)\b/.test(label)) return 720;
  if (LOW_QUALITY_HINT.test(label)) return 480;
  return 0;
}

function isUsableVideo(video) {
  if (!video || video.site !== "YouTube" || !YOUTUBE_ID.test(String(video.key || ""))) return false;
  if (!["Trailer", "Teaser"].includes(video.type)) return false;
  const label = String(video.name || "");
  return !OBVIOUSLY_UNRELATED.test(label) && !LOW_QUALITY_HINT.test(label);
}

function qualityTier(video) {
  const height = resolutionHint(video);
  if (height >= 2160) return 4;
  if (height >= 1440) return 3;
  if (height >= 1080) return 2;
  if (height >= 720) return 1;
  return 0;
}

function recencyScore(video) {
  const timestamp = Date.parse(video?.published_at || "");
  if (!Number.isFinite(timestamp)) return 0;
  const ageDays = Math.max(0, (Date.now() - timestamp) / 86_400_000);
  return Math.max(0, 10 - ageDays / 365);
}

function scoreVideo(video) {
  const name = String(video.name || "").toLowerCase();
  return qualityTier(video) * 1000 +
    (video.official === true ? 120 : 0) +
    (/\bofficial\b/.test(name) ? 35 : 0) +
    (video.type === "Trailer" ? 30 : -20) +
    (/\b(?:theatrical|final|full)\s+trailer\b/.test(name) ? 15 : 0) +
    (/\b(?:international|red band)\b/.test(name) ? 3 : 0) +
    recencyScore(video);
}

function rankVideos(videos) {
  const unique = new Map();
  for (const video of Array.isArray(videos) ? videos : []) {
    if (!isUsableVideo(video)) continue;
    const previous = unique.get(video.key);
    if (!previous || scoreVideo(video) > scoreVideo(previous)) unique.set(video.key, video);
  }
  return [...unique.values()]
    .sort((a, b) => scoreVideo(b) - scoreVideo(a) ||
      String(b.published_at || "").localeCompare(String(a.published_at || "")))
    .slice(0, 12);
}

async function tmdbFetch(path, apiKey, timeoutMs, fetchImpl = fetch, externalSignal) {
  const safeTimeout = Math.max(250, Math.min(15_000, Number(timeoutMs) || 4500));
  const url = new URL("https://api.themoviedb.org/3" + path);
  url.searchParams.set("api_key", apiKey);
  if (/\/videos(?:\?|$)/.test(path)) {
    // Include English, untagged and Japanese trailers so anime is not
    // silently limited to the API's default English-language result set.
    url.searchParams.set("include_video_language", "en-US,null,ja-JP");
  }
  const timeoutSignal = AbortSignal.timeout(safeTimeout);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
  const response = await fetchImpl(url, { signal });
  if (!response.ok) throw new Error("TMDB responded " + response.status);
  const payload = await response.json();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("TMDB returned an invalid response");
  }
  return payload;
}

async function toStreams(videos, inspectYoutube, signal, regionCode = "") {
  const ranked = rankVideos(videos);
  // Inspect the complete, capped candidate set without creating a burst of
  // twelve simultaneous upstream requests. Three workers preserve coverage
  // while keeping latency, sockets, and upstream load predictable.
  // Three inspections fit inside the addon fallback window. Remaining
  // ranked IDs stay eligible as unverified YouTube streams: Nuvio resolves
  // actual playback on the viewer's device.
  const inspectionTargets = ranked.slice(0, 3);
  const checks = new Array(inspectionTargets.length);
  let nextIndex = 0;
  const workerCount = Math.min(3, inspectionTargets.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < inspectionTargets.length) {
      const index = nextIndex++;
      const video = inspectionTargets[index];
      try { checks[index] = [video.key, await inspectYoutube(video.key, { signal, regionCode })]; }
      catch { checks[index] = [video.key, null]; }
    }
  }));
  const observed = new Map(checks);
  const eligible = ranked.filter(video => {
    const result = observed.get(video.key);
    if (isKinoCheckUploader(result)) return false;
    const height = Number(result?.height) || 0;
    return result?.available !== false &&
      !(result?.available === true && height > 0 && height <= 480);
  }).sort((a, b) => {
    const aObserved = observed.get(a.key)?.available === true ? Number(observed.get(a.key)?.height) || 0 : 0;
    const bObserved = observed.get(b.key)?.available === true ? Number(observed.get(b.key)?.height) || 0 : 0;
    return bObserved - aObserved || scoreVideo(b) - scoreVideo(a);
  });

  return eligible.map(video => {
    const hint = resolutionHint(video);
    const result = observed.get(video.key);
    const observedHeight = result?.available === true ? Number(result.height) || 0 : 0;
    return {
      name: "Trailer+ · TMDB",
      title: video.type + " · " +
        (observedHeight >= 720 ? observedHeight + "p verified · " :
          "UNVERIFIED fallback · " +
            (hint >= 1080 ? hint + "p hint · resolution unverified · " :
              hint === 720 ? "HD hint · resolution unverified · " :
                "resolution unverified · ")) +
        (video.name || "YouTube trailer"),
      ytId: video.key,
      source: "TMDB",
      type: video.type,
      official: Boolean(video.official),
      // Never expose a title-derived guess as an observed resolution.
      height: observedHeight,
      resolutionHintHeight: hint || null,
      fallback: true,
      qualityVerified: observedHeight >= 720,
      resolutionVerified: observedHeight > 0
    };
  });
}

export function createTmdbProvider({
  apiKey,
  timeoutMs = 4500,
  fetchImpl = fetch,
  inspectYoutube = async () => null,
  regionCode = ""
} = {}) {
  const key = String(apiKey || "").trim();

  return {
    name: "TMDB",
    timeoutMs: Math.max(250, Math.min(15_000, Number(timeoutMs) || 4500)),
    async resolve({ imdbId, tmdbId, tvdbId, season, episode, type, signal, timeoutMs: requestBudgetMs }) {
      if (!key || !["movie", "series"].includes(type)) return [];
      let movie = null;
      let show = null;

      if (tmdbId && /^\d{1,12}$/.test(String(tmdbId))) {
        if (type === "movie") movie = { id: String(tmdbId) };
        else show = { id: String(tmdbId) };
      } else {
        const externalId = imdbId || tvdbId;
        const externalSource = imdbId ? "imdb_id" : tvdbId ? "tvdb_id" : null;
        if (!externalId || !externalSource) return [];
        const found = await tmdbFetch(
          "/find/" + encodeURIComponent(externalId) + "?external_source=" + externalSource,
          key, Math.min(this.timeoutMs, requestBudgetMs || this.timeoutMs), fetchImpl, signal
        );
        movie = type === "movie" ? found.movie_results?.[0] || null : null;
        show = type === "series" ? found.tv_results?.[0] || null : null;
      }

      if (movie?.id) {
        const data = await tmdbFetch("/movie/" + encodeURIComponent(movie.id) + "/videos", key, Math.min(this.timeoutMs, requestBudgetMs || this.timeoutMs), fetchImpl, signal);
        return toStreams(data.results, inspectYoutube, signal, regionCode);
      }

      if (show?.id) {
        const videoBudget = Math.min(this.timeoutMs, requestBudgetMs || this.timeoutMs);
        // Episode-level trailers are the most relevant result for episodic
        // requests. Fall through to season and series videos when absent.
        if (season !== null && season !== undefined && episode !== null && episode !== undefined) {
          try {
            const episodeData = await tmdbFetch(
              "/tv/" + encodeURIComponent(show.id) + "/season/" + encodeURIComponent(season) +
                "/episode/" + encodeURIComponent(episode) + "/videos",
              key, videoBudget, fetchImpl, signal
            );
            const episodeStreams = await toStreams(episodeData.results, inspectYoutube, signal, regionCode);
            if (episodeStreams.length) return episodeStreams;
          } catch {
            // Some TMDB episodes have no video endpoint data. Continue upward.
          }
        }

        if (season !== null && season !== undefined) {
          try {
            const seasonData = await tmdbFetch(
              "/tv/" + encodeURIComponent(show.id) + "/season/" + encodeURIComponent(season) + "/videos",
              key, videoBudget, fetchImpl, signal
            );
            const seasonStreams = await toStreams(seasonData.results, inspectYoutube, signal, regionCode);
            if (seasonStreams.length) return seasonStreams;
          } catch {
            // Missing season data is not a reason to abandon the series.
          }
        }

        const seriesData = await tmdbFetch(
          "/tv/" + encodeURIComponent(show.id) + "/videos",
          key, videoBudget, fetchImpl, signal
        );
        return toStreams(seriesData.results, inspectYoutube, signal, regionCode);
      }
      return [];
    }
  };
}
