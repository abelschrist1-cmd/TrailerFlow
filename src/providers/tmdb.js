const OBVIOUSLY_UNRELATED = /\b(?:amv|fan[\s-]?(?:made|edit)|reaction|reacts|review|recap|ending explained|explained|breakdown|analysis|mashup|compilation|gameplay|walkthrough|parody|spoof|music video|opening theme|ending theme|full movie|behind the scenes|making of|featurette|interview|deleted scene|tv spot|commercial|promo|clip)\b/i;
const LOW_QUALITY_HINT = /\b(?:SD|480p|480i|360p|360i|240p|144p)\b/i;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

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
    .slice(0, 5);
}
async function tmdbFetch(path, apiKey, timeoutMs, fetchImpl = fetch) {
  const url = new URL("https://api.themoviedb.org/3" + path);
  url.searchParams.set("api_key", apiKey);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error("TMDB responded " + response.status);
  return response.json();
}
function toStreams(videos, verifiedById = new Map()) {
  return rankVideos(videos).filter(video => (verifiedById.get(video.key)?.height || 0) >= 1080).map(video => ({
    name: "TrailerFlow · TMDB",
    title: video.type + " · " + verifiedById.get(video.key).height + "p verified · " + (video.name || "YouTube trailer"),
    ytId: video.key,
    source: "TMDB",
    type: video.type,
    official: Boolean(video.official),
    height: verifiedById.get(video.key).height,
    fallback: true,
    qualityVerified: true
  }));
}
export function createTmdbProvider({ apiKey, timeoutMs = 4500, fetchImpl = fetch, verifyYoutube = async () => null }) {
  async function verifyAndConvert(videos) {
    const candidates = rankVideos(videos).slice(0, 5);
    const checks = await Promise.all(candidates.map(async video => {
      try {
        const verified = await verifyYoutube(video.key);
        if (!verified || verified.verified !== true || Number(verified.height) < 1080) return null;
        return [video.key, { height: Number(verified.height) }];
      } catch { return null; }
    }));
    return toStreams(candidates, new Map(checks.filter(Boolean)));
  }
  return {
    name: "TMDB",
    timeoutMs,
    async resolve({ imdbId, tmdbId, tvdbId, season, type }) {
      if (!apiKey) return [];
      let movie = null, show = null;
      if (tmdbId) {
        if (type === "movie") movie = { id: tmdbId };
        else show = { id: tmdbId };
      } else {
        const externalId = imdbId || tvdbId;
        const externalSource = imdbId ? "imdb_id" : tvdbId ? "tvdb_id" : null;
        if (!externalId || !externalSource) return [];
        const found = await tmdbFetch(
          "/find/" + encodeURIComponent(externalId) + "?external_source=" + externalSource,
          apiKey, timeoutMs, fetchImpl
        );
        movie = type === "movie" ? found.movie_results?.[0] || null : null;
        show = type === "series" ? found.tv_results?.[0] || null : null;
      }
      if (movie) {
        const data = await tmdbFetch("/movie/" + movie.id + "/videos", apiKey, timeoutMs, fetchImpl);
        return await verifyAndConvert(data.results);
      }
      if (show) {
        const path = season === null
          ? "/tv/" + show.id + "/videos"
          : "/tv/" + show.id + "/season/" + season + "/videos";
        let data = await tmdbFetch(path, apiKey, timeoutMs, fetchImpl);
        let videos = rankVideos(data.results || []);
        if (season !== null && videos.length === 0) {
          data = await tmdbFetch("/tv/" + show.id + "/videos", apiKey, timeoutMs, fetchImpl);
          videos = rankVideos(data.results || []);
        }
        return await verifyAndConvert(videos);
      }
      return [];
    }
  };
}
