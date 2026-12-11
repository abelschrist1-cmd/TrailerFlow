import { Innertube, UniversalCache } from "youtubei.js";

function normalize(value = "") {
  return String(value).normalize("NFKD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function titleScore(title, target) {
  const a = normalize(title);
  const b = normalize(target);
  if (!a || !b) return 0;
  if (a === b || a.startsWith(b + " ")) return 1;
  const tokens = b.split(" ").filter(token => token.length > 1);
  if (!tokens.length) return 0;
  return tokens.filter(token => a.split(" ").includes(token)).length / tokens.length;
}

const REJECT = /reaction|review|explained|ending|recap|amv|fan.?made|gameplay|tribute|parody|compilation|edit|concept trailer|honest trailer|breakdown|analysis/i;
const TRAILER = /\bofficial\b.*\btrailer\b|\btrailer\b.*\bofficial\b|\bofficial trailer\b/i;

function trustedChannel(author, companies = []) {
  const channel = normalize(typeof author === "string" ? author : author?.name || "");
  if (!channel) return false;
  if (author?.is_verified === true || author?.is_verified_artist === true) return true;
  if (/\bofficial\b/.test(channel)) return true;
  return companies.some(name => {
    const company = normalize(name);
    return company.length >= 4 && (channel.includes(company) || company.includes(channel));
  });
}

export function rankYouTubeSearchResults(videos, targetTitle, companies = [], limit = 12) {
  return (videos || []).map(video => {
    const title = video.title?.text || video.title || "";
    const author = video.author || video.owner || null;
    const channelName = typeof author === "string" ? author : author?.name || "";
    const score = titleScore(title, targetTitle);
    const official = trustedChannel(author, companies);
    const trailerSignal = TRAILER.test(title);
    if (REJECT.test(title) || score < 0.75 || !trailerSignal || !official) return null;
    return { video, score: score + 0.12, channelName, official };
  }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, limit);
}

export function has1080pFormat(streamingData) {
  const formats = [
    ...(streamingData?.formats || []),
    ...(streamingData?.adaptive_formats || [])
  ];
  return formats.some(format => {
    const mime = String(format.mime_type || format.mimeType || "").toLowerCase();
    const height = Number(format.height) || Number(/\b(\d{3,4})p\b/i.exec(format.quality_label || format.qualityLabel || "")?.[1]) || 0;
    return height >= 1080 && (!mime || mime.includes("video"));
  });
}

async function tmdbFetch(path, apiKey, timeoutMs, fetchImpl) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.searchParams.set("api_key", apiKey);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`TMDB responded ${response.status}`);
  return response.json();
}

export function createYouTubeProvider({
  tmdbApiKey,
  timeoutMs = 4200,
  fetchImpl = fetch,
  clientFactory = () => Innertube.create({ cache: new UniversalCache(false), generate_session_locally: true })
} = {}) {
  let clientPromise;
  async function getClient() {
    clientPromise ||= clientFactory();
    return clientPromise;
  }

  async function resolveTitle(parsed) {
    if (!tmdbApiKey) return null;
    let entity = null;
    let movie = parsed.type === "movie";
    if (parsed.tmdbId) {
      entity = { id: parsed.tmdbId };
    } else {
      const externalId = parsed.imdbId || parsed.tvdbId;
      const source = parsed.imdbId ? "imdb_id" : parsed.tvdbId ? "tvdb_id" : null;
      if (!externalId || !source) return null;
      const found = await tmdbFetch(`/find/${encodeURIComponent(externalId)}?external_source=${source}`, tmdbApiKey, timeoutMs, fetchImpl);
      const result = movie ? found.movie_results?.[0] : found.tv_results?.[0];
      if (!result) return null;
      entity = { id: result.id };
    }
    const metadata = await tmdbFetch(`/${movie ? "movie" : "tv"}/${entity.id}`, tmdbApiKey, timeoutMs, fetchImpl);
    const title = movie ? metadata.title || metadata.original_title : metadata.name || metadata.original_name;
    const date = movie ? metadata.release_date : metadata.first_air_date;
    if (!title) return null;
    const companies = [
      ...(metadata.production_companies || []).map(item => item.name),
      ...(metadata.networks || []).map(item => item.name)
    ].filter(Boolean);
    return { title, year: date?.slice(0, 4) || "", type: movie ? "movie" : "series", companies };
  }

  async function searchTitle({ title, year = "", companies = [] }) {
    if (!title) return [];
    const client = await getClient();
    const query = [title, year, "official trailer"].filter(Boolean).join(" ");
    const search = await client.search(query, { type: "video" });
    const ranked = rankYouTubeSearchResults(search?.videos || [], title, companies, 12);
    const inspected = await Promise.all(ranked.slice(0, 8).map(async candidate => {
      const id = candidate.video.id;
      if (!id) return null;
      try {
        const info = await client.getBasicInfo(id);
        const basic = info?.basic_info || {};
        const actualTitle = basic.title || candidate.video.title?.text || candidate.video.title || "";
        const actualAuthor = basic.author || candidate.video.author || null;
        const actualChannel = typeof actualAuthor === "string" ? actualAuthor : actualAuthor?.name || candidate.channelName;
        const actualOfficial = trustedChannel(actualAuthor, companies) || candidate.official;
        if (REJECT.test(actualTitle) || titleScore(actualTitle, title) < 0.75 || !TRAILER.test(actualTitle) || !actualOfficial) return null;
        if (!has1080pFormat(info?.streaming_data)) return null;
        const height = Math.max(1080, ...[
          ...(info.streaming_data?.formats || []),
          ...(info.streaming_data?.adaptive_formats || [])
        ].map(format => Number(format.height) || 0));
        return {
          name: "TrailerFlow · Verified YouTube",
          title: `1080p+ verified · ${actualTitle}`,
          videoTitle: actualTitle,
          channel: actualChannel || "YouTube",
          ytId: id,
          source: "YouTube",
          type: "Trailer",
          official: true,
          height,
          quality: "1080p-verified-available",
          fallback: false
        };
      } catch {
        // A candidate with inaccessible or uninspectable format metadata is not eligible.
        return null;
      }
    }));
    return inspected.filter(Boolean).slice(0, 3);
  }

  return {
    name: "YouTube Search",
    timeoutMs,
    searchTitle,
    async resolve(parsed) {
      try {
        const identity = await resolveTitle(parsed);
        return identity ? await searchTitle(identity) : [];
      } catch (error) {
        console.warn("[Verified YouTube] " + error.message);
        return [];
      }
    }
  };
}
