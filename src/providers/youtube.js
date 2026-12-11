import { Innertube, UniversalCache } from "youtubei.js";

function normalize(value = "") {
  return String(value).normalize("NFKD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function titleScore(title, target) {
  const candidate = normalize(title);
  const expected = normalize(target);
  if (!candidate || !expected) return 0;
  if (candidate === expected || candidate.startsWith(expected + " ")) return 1;
  const tokens = expected.split(" ").filter(token => token.length > 1);
  if (!tokens.length) return 0;
  const candidateTokens = new Set(candidate.split(" "));
  return tokens.filter(token => candidateTokens.has(token)).length / tokens.length;
}

const REJECT = /reaction|review|explained|ending|recap|amv|fan.?made|gameplay|tribute|parody|compilation|\bedit(?:ed|s)?\b|concept trailer|honest trailer|breakdown|analysis|scene pack/i;
const TRAILER = /\bofficial\b.{0,32}\btrailer\b|\btrailer\b.{0,32}\bofficial\b|\bofficial trailer\b/i;
const SEARCH_LIMIT = 24;
const RESULT_LIMIT = 3;

function withTimeout(promise, timeoutMs, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " timed out after " + timeoutMs + "ms")), timeoutMs);
    })
  ]).finally(() => clearTimeout(timer));
}

const TRUSTED_DISTRIBUTORS = [
  "aniplex", "aniplex of america", "toho animation", "toho", "kadokawa",
  "pony canyon", "shochiku", "avex pictures", "crunchyroll", "gkids",
  "sentai filmworks", "eleven arts", "muse asia", "medialink",
  "netflix", "funimation", "sony pictures", "warner bros",
  "universal pictures", "paramount pictures", "20th century studios",
  "studio ghibli", "kyoto animation", "ufotable", "bones film",
  "a-1 pictures", "mappa", "production i.g"
];

function containsChannelBrand(channel, brand) {
  return (" " + channel + " ").includes(" " + normalize(brand) + " ");
}

function trustedChannel(author, companies = []) {
  const channel = normalize(typeof author === "string" ? author : author?.name || "");
  if (!channel) return { trusted: false, reason: "missingChannel" };
  if (author?.is_verified === true || author?.is_verified_artist === true) {
    return { trusted: true, reason: "verifiedChannel" };
  }
  if (/\bofficial\b/.test(channel)) return { trusted: true, reason: "officialChannelName" };
  const matchedCompany = companies.find(name => {
    const company = normalize(name);
    return company.length >= 4 && containsChannelBrand(channel, company);
  });
  if (matchedCompany) return { trusted: true, reason: "tmdbProductionCompany", matchedBrand: matchedCompany };
  const matchedDistributor = TRUSTED_DISTRIBUTORS.find(brand => containsChannelBrand(channel, brand));
  if (matchedDistributor) return { trusted: true, reason: "recognizedDistributor", matchedBrand: matchedDistributor };
  return { trusted: false, reason: "unrecognizedChannel" };
}

export function rankYouTubeSearchResults(videos, targetTitle, companies = [], limit = SEARCH_LIMIT) {
  return (videos || []).map(video => {
    const title = video.title?.text || video.title || "";
    const author = video.author || video.owner || null;
    const channelName = typeof author === "string" ? author : author?.name || "";
    const score = titleScore(title, targetTitle);
    const trust = trustedChannel(author, companies);
    const trailerSignal = TRAILER.test(title);
    if (REJECT.test(title) || score < 0.75 || !trailerSignal || !trust.trusted) return null;
    return { video, score: score + 0.12, channelName, official: true, trustReason: trust.reason };
  }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, limit);
}

export function formatHeight(format = {}) {
  const label = format.quality_label || format.qualityLabel || "";
  const fromLabel = Number(/\b(\d{3,4})p\b/i.exec(String(label))?.[1]) || 0;
  const height = Number(format.height) || fromLabel;
  const mime = String(format.mime_type || format.mimeType || "").toLowerCase();
  if (mime && !mime.includes("video")) return 0;
  return Number.isFinite(height) ? height : 0;
}

export function highestVerifiedHeight(streamingData) {
  const formats = [
    ...(streamingData?.formats || []),
    ...(streamingData?.adaptive_formats || [])
  ];
  return formats.reduce((highest, format) => Math.max(highest, formatHeight(format)), 0);
}

export function has1080pFormat(streamingData) {
  return highestVerifiedHeight(streamingData) >= 1080;
}

export function has720pFormat(streamingData) {
  const height = highestVerifiedHeight(streamingData);
  return height >= 720;
}

async function tmdbFetch(path, apiKey, timeoutMs, fetchImpl) {
  const url = new URL("https://api.themoviedb.org/3" + path);
  url.searchParams.set("api_key", apiKey);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error("TMDB responded " + response.status);
  return response.json();
}

function emptyDiagnostics(title, year, type) {
  return {
    query: { title, year: year || null, type },
    identityResolved: false,
    canonicalTitle: null,
    productionCompanyCount: 0,
    searchQueries: 0,
    successfulSearches: 0,
    searchErrors: [],
    youtubeVideosFound: 0,
    uniqueVideosFound: 0,
    titleTrailerMatches: 0,
    trustedChannelMatches: 0,
    candidatesInspected: 0,
    formatInspectionSucceeded: 0,
    verified1080p: 0,
    verified720p: 0,
    rejected: {
      titleOrTrailerMismatch: 0,
      untrustedChannel: 0,
      formatUnavailable: 0,
      below720p: 0,
      inspectionError: 0
    },
    rejectedSamples: [],
    formatUnavailableSamples: [],
    returnedQuality: null
  };
}

export function createYouTubeProvider({
  tmdbApiKey,
  timeoutMs = 6500,
  fetchImpl = fetch,
  clientFactory = () => Innertube.create({
    cache: new UniversalCache(false),
    generate_session_locally: true
  })
} = {}) {
  let clientPromise;
  async function getClient() {
    clientPromise ||= Promise.resolve().then(clientFactory).catch(error => {
      clientPromise = undefined;
      throw error;
    });
    return clientPromise;
  }

  async function resolveTitle(parsed) {
    if (!tmdbApiKey) return null;
    let entity = null;
    const movie = parsed.type === "movie";
    if (parsed.tmdbId) {
      entity = { id: parsed.tmdbId };
    } else {
      const externalId = parsed.imdbId || parsed.tvdbId;
      const source = parsed.imdbId ? "imdb_id" : parsed.tvdbId ? "tvdb_id" : null;
      if (!externalId || !source) return null;
      const found = await tmdbFetch(
        "/find/" + encodeURIComponent(externalId) + "?external_source=" + source,
        tmdbApiKey, timeoutMs, fetchImpl
      );
      const result = movie ? found.movie_results?.[0] : found.tv_results?.[0];
      if (!result) return null;
      entity = { id: result.id };
    }
    const metadata = await tmdbFetch("/" + (movie ? "movie" : "tv") + "/" + entity.id, tmdbApiKey, timeoutMs, fetchImpl);
    const title = movie
      ? metadata.title || metadata.original_title
      : metadata.name || metadata.original_name;
    const date = movie ? metadata.release_date : metadata.first_air_date;
    if (!title) return null;
    const companies = [
      ...(metadata.production_companies || []).map(item => item.name),
      ...(metadata.networks || []).map(item => item.name)
    ].filter(Boolean);
    return {
      title,
      year: date?.slice(0, 4) || "",
      type: movie ? "movie" : "series",
      companies
    };
  }

  async function resolveManualIdentity({ title, year = "", type = "movie" }) {
    if (!tmdbApiKey) return null;
    const movie = type !== "series";
    const path = "/search/" + (movie ? "movie" : "tv")
      + "?query=" + encodeURIComponent(title)
      + (year ? (movie ? "&year=" : "&first_air_date_year=") + encodeURIComponent(year) : "");
    const found = await tmdbFetch(path, tmdbApiKey, timeoutMs, fetchImpl);
    const results = movie ? found.results || [] : found.results || [];
    const matchingYear = year
      ? results.filter(item => {
          const date = movie ? item.release_date : item.first_air_date;
          return date?.slice(0, 4) === year;
        })
      : results;
    const result = matchingYear.find(item => normalize(movie ? (item.title || item.original_title) : (item.name || item.original_name)) === normalize(title))
      || matchingYear[0];
    if (!result?.id) return null;
    return resolveTitle({ tmdbId: String(result.id), type: movie ? "movie" : "series" });
  }

  async function searchTitleDetailed({ title, year = "", type = "movie", companies = [] }) {
    const diagnostics = emptyDiagnostics(title, year, type);
    if (!title) return { results: [], diagnostics };

    let target = { title, year, type, companies };
    if (!companies.length && tmdbApiKey) {
      try {
        const identity = await resolveManualIdentity({ title, year, type });
        if (identity) {
          target = identity;
          diagnostics.identityResolved = true;
          diagnostics.canonicalTitle = identity.title;
          diagnostics.productionCompanyCount = identity.companies.length;
        }
      } catch (error) {
        diagnostics.identityError = String(error?.message || error).slice(0, 180);
      }
    }

    let client;
    try {
      client = await getClient();
    } catch (error) {
      diagnostics.clientError = String(error?.message || error).slice(0, 180);
      return { results: [], diagnostics };
    }

    // Broaden discovery without relaxing acceptance rules. Generic search can
    // bury distributor uploads, so include quality- and studio-targeted variants.
    const companyQueries = (target.companies || [])
      .filter(name => TRUSTED_DISTRIBUTORS.some(brand =>
        normalize(name).includes(normalize(brand)) || normalize(brand).includes(normalize(name))
      ))
      .slice(0, 2)
      .map(name => [target.title, name, "official trailer"].join(" "));
    const queries = [...new Set([
      [target.title, target.year, "official trailer"].filter(Boolean).join(" "),
      [target.title, "official trailer"].join(" "),
      [target.title, "trailer"].join(" "),
      [target.title, "official trailer 1080p"].join(" "),
      [target.title, "Aniplex USA official trailer"].join(" "),
      ...companyQueries
    ])].slice(0, 7);
    diagnostics.searchQueries = queries.length;
    diagnostics.searchedQueries = queries;

    const settled = await Promise.allSettled(queries.map(query =>
      withTimeout(Promise.resolve().then(() => client.search(query, { type: "video" })), timeoutMs, "YouTube search")
    ));
    const videos = new Map();
    settled.forEach((result, index) => {
      if (result.status === "rejected") {
        diagnostics.searchErrors.push({
          query: queries[index],
          message: String(result.reason?.message || result.reason).slice(0, 180)
        });
        return;
      }
      diagnostics.successfulSearches += 1;
      const list = result.value?.videos || [];
      diagnostics.youtubeVideosFound += list.length;
      for (const video of list) {
        const id = video?.id;
        if (id && !videos.has(id)) videos.set(id, video);
      }
    });
    diagnostics.uniqueVideosFound = videos.size;

    if (!videos.size && diagnostics.searchErrors.length === queries.length) {
      diagnostics.searchFailure = true;
      return { results: [], diagnostics };
    }

    const ranked = [];
    for (const video of videos.values()) {
      const videoTitle = video.title?.text || video.title || "";
      const author = video.author || video.owner || null;
      const score = titleScore(videoTitle, target.title);
      const trailerSignal = TRAILER.test(videoTitle);
      if (REJECT.test(videoTitle) || score < 0.75 || !trailerSignal) {
        diagnostics.rejected.titleOrTrailerMismatch += 1;
        continue;
      }
      diagnostics.titleTrailerMatches += 1;
      const trust = trustedChannel(author, target.companies || []);
      if (!trust.trusted) {
        diagnostics.rejected.untrustedChannel += 1;
        if (diagnostics.rejectedSamples.length < 12) diagnostics.rejectedSamples.push({
          title: String(videoTitle).slice(0, 180),
          channel: String(typeof author === "string" ? author : author?.name || "").slice(0, 120),
          reason: trust.reason
        });
        continue;
      }
      diagnostics.trustedChannelMatches += 1;
      ranked.push({
        video,
        score: score + 0.12,
        channelName: typeof author === "string" ? author : author?.name || "",
        official: true,
        trustReason: trust.reason
      });
    }
    ranked.sort((a, b) => b.score - a.score);
    diagnostics.candidatesInspected = Math.min(ranked.length, SEARCH_LIMIT);

    const inspected = await Promise.all(ranked.slice(0, SEARCH_LIMIT).map(async candidate => {
      const id = candidate.video.id;
      try {
        const info = await withTimeout(client.getBasicInfo(id), timeoutMs, "YouTube format inspection");
        const streamingData = info?.streaming_data;
        if (!streamingData) {
          diagnostics.rejected.formatUnavailable += 1;
          if (diagnostics.formatUnavailableSamples.length < 5) {
            const playability = info?.playability_status || info?.playabilityStatus || {};
            diagnostics.formatUnavailableSamples.push({
              videoId: String(id || "").slice(0, 32),
              title: String(candidate.video.title?.text || candidate.video.title || "").slice(0, 180),
              channel: String(candidate.channelName || "").slice(0, 120),
              infoKeys: Object.keys(info || {}).slice(0, 20),
              playabilityStatus: String(playability.status || playability.reason || "notReported").slice(0, 100)
            });
          }
          return null;
        }
        diagnostics.formatInspectionSucceeded += 1;
        const height = highestVerifiedHeight(streamingData);
        if (height < 720) {
          diagnostics.rejected.below720p += 1;
          return null;
        }

        const basic = info?.basic_info || {};
        const actualTitle = basic.title || candidate.video.title?.text || candidate.video.title || "";
        const actualAuthor = basic.author || candidate.video.author || null;
        const actualChannel = typeof actualAuthor === "string"
          ? actualAuthor
          : actualAuthor?.name || candidate.channelName;
        const actualTrust = trustedChannel(actualAuthor, target.companies || []);
        // Re-check the channel returned by the format endpoint when present.
        // If that endpoint omits author metadata, retain the already-trusted
        // search-result identity; never override an explicitly untrusted author.
        const hasActualAuthor = Boolean(
          (typeof actualAuthor === "string" && actualAuthor.trim())
          || (typeof actualAuthor === "object" && actualAuthor?.name)
        );
        const actualOfficial = hasActualAuthor
          ? actualTrust.trusted
          : candidate.official;
        if (REJECT.test(actualTitle) || titleScore(actualTitle, target.title) < 0.75
          || !TRAILER.test(actualTitle) || !actualOfficial) {
          diagnostics.rejected.titleOrTrailerMismatch += 1;
          return null;
        }

        const quality = height >= 1080 ? "1080p+" : "720p";
        if (height >= 1080) diagnostics.verified1080p += 1;
        else diagnostics.verified720p += 1;

        return {
          name: "TrailerFlow · Verified YouTube",
          title: quality + " verified · " + actualTitle,
          videoTitle: actualTitle,
          channel: actualChannel || "YouTube",
          ytId: id,
          source: "YouTube",
          type: "Trailer",
          official: true,
          height,
          quality: height >= 1080 ? "1080p-verified-available" : "720p-verified-fallback",
          qualityVerified: true,
          fallback: height < 1080
        };
      } catch (error) {
        diagnostics.rejected.inspectionError += 1;
        return null;
      }
    }));

    const valid = inspected.filter(Boolean);
    const has1080 = valid.some(item => item.height >= 1080);
    const preferred = has1080
      ? valid.filter(item => item.height >= 1080)
      : valid.filter(item => item.height >= 720 && item.height < 1080);
    preferred.sort((a, b) =>
      b.height - a.height ||
      Number(b.official === true) - Number(a.official === true)
    );
    const results = preferred.slice(0, RESULT_LIMIT);
    diagnostics.returnedQuality = results.length
      ? (has1080 ? "1080p+" : "720p-fallback")
      : null;
    return { results, diagnostics };
  }

  return {
    name: "YouTube Search",
    timeoutMs,
    async searchTitle(args) {
      return (await searchTitleDetailed(args)).results;
    },
    searchTitleDetailed,
    async resolve(parsed) {
      try {
        const identity = await resolveTitle(parsed);
        return identity ? (await searchTitleDetailed(identity)).results : [];
      } catch (error) {
        console.warn("[Verified YouTube] " + error.message);
        return [];
      }
    }
  };
}
