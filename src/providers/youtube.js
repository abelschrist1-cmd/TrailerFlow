const API = "https://www.googleapis.com/youtube/v3";

function normalize(value = "") {
  return String(value).normalize("NFKD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function titleScore(title, target) {
  const a = normalize(title);
  const b = normalize(target);
  if (!a || !b) return 0;
  if (a.includes(b)) return 1;
  const tokens = b.split(" ").filter(token => token.length > 1);
  if (!tokens.length) return 0;
  return tokens.filter(token => a.includes(token)).length / tokens.length;
}

function looksLikeTrailer(item, targetTitle) {
  const title = normalize(item.snippet?.title || "");
  const channel = normalize(item.snippet?.channelTitle || "");
  const bad = /reaction|review|explained|ending explained|recap|amv|fan made|fanmade|gameplay|edit|tribute|parody/.test(title);
  const trailerSignal = /trailer|teaser|official preview|promotional video|\bpv\b/.test(title);
  const score = titleScore(item.snippet?.title || "", targetTitle);
  const officialSignal = /official|pictures|studios|animation|anime|networks|films|entertainment/.test(channel);
  return !bad && trailerSignal && score >= 0.55
    ? score + (officialSignal ? 0.08 : 0) + (/official/.test(title) ? 0.06 : 0)
    : -1;
}

async function googleFetch(path, params, apiKey, timeoutMs, fetchImpl) {
  const url = new URL(`${API}/${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  url.searchParams.set("key", apiKey);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`YouTube API responded ${response.status}`);
  return response.json();
}

async function tmdbFetch(path, apiKey, timeoutMs, fetchImpl) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.searchParams.set("api_key", apiKey);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`TMDB responded ${response.status}`);
  return response.json();
}

export function rankYouTubeSearchResults(items, targetTitle, limit = 4) {
  return (items || []).map(item => ({ item, score: looksLikeTrailer(item, targetTitle) }))
    .filter(entry => entry.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(entry => entry.item);
}

export function createYouTubeProvider({
  apiKey,
  tmdbApiKey,
  timeoutMs = 3500,
  dailySearchLimit = 80,
  fetchImpl = fetch
} = {}) {
  let quotaDay = new Date().toISOString().slice(0, 10);
  let searchesToday = 0;
  function refreshQuota() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== quotaDay) { quotaDay = today; searchesToday = 0; }
  }
  function getQuotaStatus() {
    refreshQuota();
    return { limit: dailySearchLimit, used: searchesToday, remaining: Math.max(0, dailySearchLimit - searchesToday), day: quotaDay };
  }
  async function searchTitle({ title, year, type }) {
    if (!apiKey || !title) return [];
    refreshQuota();
    if (searchesToday >= dailySearchLimit) return [];
    searchesToday += 1;
    const query = [title, year, "trailer"].filter(Boolean).join(" ");
    const search = await googleFetch("search", {
      part: "snippet",
      type: "video",
      q: query,
      maxResults: 15,
      order: "relevance",
      videoEmbeddable: "true",
      videoSyndicated: "true",
      videoDefinition: "high",
      // No regionCode is sent: search remains worldwide rather than
      // restricting results to the server's hosting country.
    }, apiKey, timeoutMs, fetchImpl);

    const ranked = rankYouTubeSearchResults(search.items || [], title, 8);
    if (!ranked.length) return [];
    const ids = ranked.map(item => item.id?.videoId).filter(Boolean);
    if (!ids.length) return [];

    const details = await googleFetch("videos", {
      part: "snippet,contentDetails,status",
      id: ids.join(",")
    }, apiKey, timeoutMs, fetchImpl);
    const detailById = new Map((details.items || []).map(item => [item.id, item]));

    return ranked.map(item => {
      const id = item.id?.videoId;
      const detail = detailById.get(id);
      const duration = detail?.contentDetails?.duration || "";
      const seconds = durationSeconds(duration);
      const embeddable = detail?.status?.embeddable !== false;
      const publicVideo = detail?.status?.privacyStatus === "public";
      if (!id || !embeddable || !publicVideo || seconds < 25 || seconds > 1200) return null;
      const label = detail?.contentDetails?.definition === "hd" ? "HD · resolution unverified" : "quality unknown";
      return {
        name: "TrailerFlow · YouTube Search",
        title: `YouTube · ${label} · ${detail?.snippet?.title || item.snippet?.title || "Trailer"}`,
        videoTitle: detail?.snippet?.title || item.snippet?.title || "Trailer",
        channel: detail?.snippet?.channelTitle || item.snippet?.channelTitle || "YouTube",
        ytId: id,
        source: "YouTube Search",
        type: "Trailer",
        official: /official/i.test(detail?.snippet?.title || ""),
        height: 0,
        quality: detail?.contentDetails?.definition === "hd" ? "hd-unverified" : "unknown",
        fallback: true
      };
    }).filter(Boolean);
  }

  async function resolveTitle(parsed) {
    if (!tmdbApiKey) return null;
    let movie = null;
    let show = null;
    if (parsed.tmdbId) {
      if (parsed.type === "movie") movie = { id: parsed.tmdbId };
      else show = { id: parsed.tmdbId };
    } else {
      const externalId = parsed.imdbId || parsed.tvdbId;
      const source = parsed.imdbId ? "imdb_id" : parsed.tvdbId ? "tvdb_id" : null;
      if (!externalId || !source) return null;
      const found = await tmdbFetch(`/find/${encodeURIComponent(externalId)}?external_source=${source}`, tmdbApiKey, timeoutMs, fetchImpl);
      movie = parsed.type === "movie" ? (found.movie_results?.[0] || null) : null;
      show = parsed.type === "series" ? (found.tv_results?.[0] || null) : null;
    }
    const entity = movie || show;
    if (!entity?.id) return null;
    const endpoint = movie ? `/movie/${entity.id}` : `/tv/${entity.id}`;
    const metadata = await tmdbFetch(endpoint, tmdbApiKey, timeoutMs, fetchImpl);
    const title = movie ? (metadata.title || metadata.original_title) : (metadata.name || metadata.original_name);
    const date = movie ? metadata.release_date : metadata.first_air_date;
    if (!title) return null;
    return { title, year: date?.slice(0, 4) || "", type: movie ? "movie" : "series" };
  }

  return {
    name: "YouTube Search",
    timeoutMs,
    searchTitle,
    getQuotaStatus,
    async resolve(parsed) {
      if (!apiKey) return [];
      try {
        const identity = await resolveTitle(parsed);
        return identity ? await searchTitle(identity) : [];
      } catch (error) {
        console.warn("[YouTube Search] " + error.message);
        return [];
      }
    }
  };
}

function durationSeconds(value) {
  const match = String(value).match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return 0;
  return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
}
