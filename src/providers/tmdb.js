const OBVIOUSLY_UNRELATED = /\\b(?:amv|fan[\\s-]?(?:made|edit)|reaction|reacts|review|recap|ending explained|explained|breakdown|analysis|mashup|compilation|gameplay|walkthrough|parody|spoof|music video|opening theme|ending theme|full movie)\\b/i;

function isUsableVideo(video) {
  if (!video || video.site !== "YouTube" || !video.key) return false;
  if (!["Trailer", "Teaser"].includes(video.type)) return false;
  const label = [video.name, video.key].filter(Boolean).join(" ");
  return !OBVIOUSLY_UNRELATED.test(label);
}

function rankVideos(videos) {
  return (Array.isArray(videos) ? videos : [])
    .filter(isUsableVideo)
    .sort((a, b) =>
      Number(b.official === true) - Number(a.official === true) ||
      Number(b.type === "Trailer") - Number(a.type === "Trailer") ||
      String(b.published_at || "").localeCompare(String(a.published_at || ""))
    )
    .slice(0, 5);
}

async function tmdbFetch(path, apiKey, timeoutMs, fetchImpl = fetch) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.searchParams.set("api_key", apiKey);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`TMDB responded ${response.status}`);
  return response.json();
}

function toStreams(videos) {
  return rankVideos(videos).map(video => ({
    name: "TrailerFlow · TMDB",
    title: `${video.type} · resolution unverified · ${video.name || "YouTube trailer"}`,
    ytId: video.key,
    source: "TMDB",
    type: video.type,
    official: Boolean(video.official),
    // TMDB's size field is not proof of the actual playable rendition.
    // Keep it unverified and allow the native YouTube player to adapt.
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
          `/find/${encodeURIComponent(externalId)}?external_source=${externalSource}`,
          apiKey,
          timeoutMs,
          fetchImpl
        );
        movie = type === "movie" ? found.movie_results?.[0] || null : null;
        show = type === "series" ? found.tv_results?.[0] || null : null;
      }

      if (movie) {
        const data = await tmdbFetch(`/movie/${movie.id}/videos`, apiKey, timeoutMs, fetchImpl);
        return toStreams(data.results);
      }

      if (show) {
        const path = season === null
          ? `/tv/${show.id}/videos`
          : `/tv/${show.id}/season/${season}/videos`;
        let data = await tmdbFetch(path, apiKey, timeoutMs, fetchImpl);
        let videos = rankVideos(data.results || []);

        // Many shows, including anime, have no season-level video records.
        // Fall back to the series-level list before declaring a miss.
        if (season !== null && videos.length === 0) {
          data = await tmdbFetch(`/tv/${show.id}/videos`, apiKey, timeoutMs, fetchImpl);
          videos = rankVideos(data.results || []);
        }
        return toStreams(videos);
      }

      return [];
    }
  };
}
