const OBVIOUSLY_UNRELATED = /\b(?:amv|fan[\s-]?(?:made|edit)|reaction|reacts|review|recap|ending explained|explained|breakdown|analysis|mashup|compilation|gameplay|walkthrough|parody|spoof|music video|opening theme|ending theme|full movie)\b/i;

// TMDB does not verify the rendition YouTube will actually play. We only use
// resolution words explicitly present in the video name as hints. In
// particular, TMDB's numeric "size" field is never treated as resolution.
const LOW_QUALITY_HINT = /\b(?:SD|480p|480i|360p|360i|240p|144p)\b/i;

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
  if (!video || video.site !== "YouTube" || !video.key) return false;
  if (!["Trailer", "Teaser"].includes(video.type)) return false;
  const label = [video.name, video.key].filter(Boolean).join(" ");
  if (OBVIOUSLY_UNRELATED.test(label)) return false;
  // Reject only explicit low-resolution labels. Unknown quality remains
  // eligible so Nuvio's native YouTube player can select its best rendition.
  if (LOW_QUALITY_HINT.test(String(video.name || ""))) return false;
  return true;
}

function rankVideos(videos) {
  const unique = new Map();
  for (const video of Array.isArray(videos) ? videos : []) {
    if (!isUsableVideo(video)) continue;
    const previous = unique.get(video.key);
    if (!previous || resolutionHint(video) > resolutionHint(previous)) {
      unique.set(video.key, video);
    }
  }

  return [...unique.values()]
    .sort((a, b) =>
      resolutionHint(b) - resolutionHint(a) ||
      Number(b.official === true) - Number(a.official === true) ||
      Number(b.type === "Trailer") - Number(a.type === "Trailer") ||
      String(b.published_at || "").localeCompare(String(a.published_at || ""))
    )
    .slice(0, 5);
}

async function tmdbFetch(path, apiKey, timeoutMs, fetchImpl = fetch) {
  const url = new URL("https://api.themoviedb.org/3" + path);
  url.searchParams.set("api_key", apiKey);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error("TMDB responded " + response.status);
  return response.json();
}

function toStreams(videos) {
  return rankVideos(videos).map(video => ({
    name: "TrailerFlow · TMDB",
    title: video.type + " · resolution unverified · " + (video.name || "YouTube trailer"),
    ytId: video.key,
    source: "TMDB",
    type: video.type,
    official: Boolean(video.official),
    // A name-based resolution hint is used for ranking only. It is not
    // exposed as verified quality and never overrides YouTube's rendition.
    height: 0,
    fallback: true,
    qualityVerified: false
  }));
}

export function createTmdbProvider({ apiKey, timeoutMs = 4500, fetchImpl = fetch }) {
  return {
    name: "TMDB",
    timeoutMs,
    async resolve({ imdbId, tmdbId, tvdbId, season, type }) {
      if (!apiKey) return [];
      let movie = null;
      let show = null;

      // A TMDB ID is already canonical. IMDb and TVDB IDs are translated
      // through TMDB's external-ID resolver.
      if (tmdbId) {
        if (type === "movie") movie = { id: tmdbId };
        else show = { id: tmdbId };
      } else {
        const externalId = imdbId || tvdbId;
        const externalSource = imdbId ? "imdb_id" : tvdbId ? "tvdb_id" : null;
        if (!externalId || !externalSource) return [];
        const found = await tmdbFetch(
          "/find/" + encodeURIComponent(externalId) + "?external_source=" + externalSource,
          apiKey,
          timeoutMs,
          fetchImpl
        );
        movie = type === "movie" ? found.movie_results?.[0] || null : null;
        show = type === "series" ? found.tv_results?.[0] || null : null;
      }

      if (movie) {
        const data = await tmdbFetch("/movie/" + movie.id + "/videos", apiKey, timeoutMs, fetchImpl);
        return toStreams(data.results);
      }

      if (show) {
        const path = season === null
          ? "/tv/" + show.id + "/videos"
          : "/tv/" + show.id + "/season/" + season + "/videos";
        let data = await tmdbFetch(path, apiKey, timeoutMs, fetchImpl);
        let videos = rankVideos(data.results || []);

        // Many shows, including anime, have no season-level video records.
        // Fall back to the series-level list before declaring a miss.
        if (season !== null && videos.length === 0) {
          data = await tmdbFetch("/tv/" + show.id + "/videos", apiKey, timeoutMs, fetchImpl);
          videos = rankVideos(data.results || []);
        }
        return toStreams(videos);
      }

      return [];
    }
  };
}
