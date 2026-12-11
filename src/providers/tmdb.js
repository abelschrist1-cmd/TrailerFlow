function rankVideos(videos) {
  const eligible = videos.filter(v => v.site === "YouTube" && v.key && ["Trailer", "Teaser"].includes(v.type));
  eligible.sort((a, b) =>
    Number(b.size || 0) - Number(a.size || 0) ||
    Number(b.official === true) - Number(a.official === true) ||
    Number(b.type === "Trailer") - Number(a.type === "Trailer") ||
    String(b.published_at || "").localeCompare(String(a.published_at || ""))
  );
  return eligible.slice(0, 5);
}

async function tmdbFetch(path, apiKey, timeoutMs, fetchImpl = fetch) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.searchParams.set("api_key", apiKey);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`TMDB responded ${response.status}`);
  return response.json();
}

export function createTmdbProvider({ apiKey, timeoutMs, fetchImpl = fetch }) {
  return {
    name: "TMDB",
    async resolve({ imdbId, tmdbId, tvdbId, season, type }) {
      if (!apiKey) return [];
      let movie = null;
      let show = null;

      // A TMDB ID is already canonical. TVDB and IMDb IDs are translated
      // through TMDB's external-ID resolver so all three namespaces converge.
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
        movie = found.movie_results?.[0] || null;
        show = found.tv_results?.[0] || null;
      }
      if (movie) {
        const data = await tmdbFetch(`/movie/${movie.id}/videos`, apiKey, timeoutMs, fetchImpl);
        return rankVideos(data.results || []).map(v => (() => {
          const height = Number(v.size) || 0;
          const quality = height >= 2160 ? "4K" : height >= 1440 ? "1440p" : height >= 1080 ? "1080p" : height >= 720 ? "720p" : "quality unknown";
          return {
            name: "TrailerFlow · TMDB",
            title: `${v.type === "Trailer" ? "Trailer" : "Teaser"} · ${quality} · ${v.name || "YouTube"}`,
            ytId: v.key,
            source: "TMDB",
            type: v.type,
            official: Boolean(v.official),
            height,
            fallback: height < 1080
          };
        })());
      }
      if (show) {
        const path = season === null
          ? `/tv/${show.id}/videos`
          : `/tv/${show.id}/season/${season}/videos`;
        let data = await tmdbFetch(path, apiKey, timeoutMs, fetchImpl);
        let videos = rankVideos(data.results || []);
        // Many shows (including anime) have no season-level video records.
        // Fall back to the series-level trailer list before declaring a miss.
        if (season !== null && videos.length === 0) {
          data = await tmdbFetch(`/tv/${show.id}/videos`, apiKey, timeoutMs, fetchImpl);
          videos = rankVideos(data.results || []);
        }
        return videos.map(v => (() => {
          const height = Number(v.size) || 0;
          const quality = height >= 2160 ? "4K" : height >= 1440 ? "1440p" : height >= 1080 ? "1080p" : height >= 720 ? "720p" : "quality unknown";
          return {
            name: "TrailerFlow · TMDB",
            title: `${v.type === "Trailer" ? "Trailer" : "Teaser"} · ${quality} · ${v.name || "YouTube"}`,
            ytId: v.key,
            source: "TMDB",
            type: v.type,
            official: Boolean(v.official),
            height,
            fallback: height < 1080
          };
        })());
      }
      return [];
    }
  };
}
