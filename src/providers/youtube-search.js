const API_ROOT = "https://www.googleapis.com/youtube/v3";
const TMDB_ROOT = "https://api.themoviedb.org/3";
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const NUMERIC_ID = /^[1-9]\d{0,11}$/;
const LOW_RELEVANCE = /\b(?:reaction|review|recap|ending explained|explained|breakdown|analysis|amv|fan[\s-]?(?:made|edit)|mashup|full movie|soundtrack|music video|opening theme|ending theme|behind the scenes|making of|featurette|interview|deleted scene|gameplay|walkthrough|parody|spoof|tv spot|commercial|compilation|kinocheck)\b/i;
const STOP_WORDS = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "from", "with"]);
const TRAILER_WORDS = new Set(["official", "trailer", "teaser", "movie", "film", "season", "series", "hd", "4k", "uhd", "fhd", "1080p", "720p", "sub", "dub", "english", "international", "final", "main", "title", "character", "announcement", "date", "premiere", "release"]);

function validNumericId(value) {
  const id = String(value ?? "").trim();
  return NUMERIC_ID.test(id) ? id : null;
}

function cleanRegion(value) {
  const region = String(value || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(region) ? region : "";
}

function pacificDate(now) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date(now()));
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function tokens(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];
}

function meaningfulTokens(value) {
  const all = tokens(value);
  const filtered = all.filter(token => !STOP_WORDS.has(token));
  return filtered.length ? filtered : all;
}

/**
 * Relevance is measured against the canonical TMDB title, not a title guessed
 * from the incoming request. Extra non-trailer words are penalized so a
 * similarly named sequel or crossover is less likely to pass.
 */
export function scoreTitleMatch(canonicalTitle, candidateTitle, candidateDescription = "") {
  const expected = meaningfulTokens(canonicalTitle);
  const titleWords = new Set(tokens(candidateTitle));
  const allWords = new Set(tokens(String(candidateTitle || "") + " " + String(candidateDescription || "")));
  if (!expected.length) return 0;

  const titleHits = expected.filter(token => titleWords.has(token)).length;
  const allHits = expected.filter(token => allWords.has(token)).length;
  const titleCoverage = titleHits / expected.length;
  const totalCoverage = allHits / expected.length;
  // The actual video title must carry the canonical identity. Descriptions
  // are useful as supporting evidence, but can be SEO-stuffed by unrelated uploads.
  if (titleCoverage < (expected.length === 1 ? 1 : 0.6)) return 0;
  if (totalCoverage < 0.8) return 0;

  const extras = [...titleWords].filter(token =>
    !STOP_WORDS.has(token) && !TRAILER_WORDS.has(token) &&
    !expected.includes(token) && !/^(?:19|20)\d{2}$/.test(token)
  );
  const extraLimit = expected.length <= 2 ? 0 : Math.floor(expected.length * 0.35);
  if (extras.length > extraLimit) return 0;
  return Math.round(titleCoverage * 70 + totalCoverage * 30 - Math.min(20, extras.length * 3));
}

export function regionAllowsVideo(restriction, regionCode) {
  const region = cleanRegion(regionCode);
  if (!region || !restriction || typeof restriction !== "object") return true;
  const blocked = Array.isArray(restriction.blocked)
    ? restriction.blocked.map(value => String(value).toUpperCase()) : [];
  if (blocked.includes(region)) return false;
  const allowed = Array.isArray(restriction.allowed)
    ? restriction.allowed.map(value => String(value).toUpperCase()) : [];
  return !allowed.length || allowed.includes(region);
}

function durationSeconds(value) {
  const match = String(value || "").match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!match) return null;
  return (Number(match[1] || 0) * 3600) +
    (Number(match[2] || 0) * 60) +
    Number(match[3] || 0);
}

function yearFromDate(value) {
  const match = String(value || "").match(/^((?:19|20)\d{2})/);
  return match ? Number(match[1]) : null;
}

function hasConflictingYear(year, text) {
  if (!year) return false;
  const mentioned = [...String(text || "").matchAll(/\b((?:19|20)\d{2})\b/g)]
    .map(match => Number(match[1]));
  return mentioned.some(value => value !== year);
}

function studioMatchScore(channelTitle, companies) {
  const channel = tokens(channelTitle).join("");
  if (!channel) return 0;
  const names = Array.isArray(companies) ? companies : [];
  return names.some(name => {
    const normalized = tokens(name).join("");
    return normalized.length >= 5 && (channel.includes(normalized) || normalized.includes(channel));
  }) ? 180 : 0;
}

function channelTrustScore(channelTitle) {
  const channel = String(channelTitle || "");
  if (/\bkinocheck\b/i.test(channel)) return -1000;
  if (/\bofficial\b/i.test(channel)) return 110;
  if (/\b(?:pictures|studios|entertainment|animation|films|film|distribution)\b/i.test(channel)) return 45;
  return 0;
}

function resolutionLabel(height) {
  if (height >= 2160) return "4K verified";
  if (height >= 1440) return "1440p verified";
  if (height >= 1080) return "1080p verified";
  if (height >= 720) return "720p verified";
  return "HD metadata · resolution unverified";
}

async function fetchJson(url, { fetchImpl, signal, timeoutMs, headers = {} }) {
  const timeout = AbortSignal.timeout(Math.max(250, Math.min(15_000, Number(timeoutMs) || 2000)));
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetchImpl(url, {
    headers: { accept: "application/json", ...headers },
    signal: requestSignal
  });
  if (!response.ok) {
    const error = new Error("Trailer discovery upstream responded " + response.status);
    error.status = response.status;
    throw error;
  }
  const payload = await response.json();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Trailer discovery upstream returned invalid JSON");
  }
  return payload;
}

export function createYoutubeSearchProvider({
  youtubeApiKey = "",
  tmdbApiKey = "",
  dailySearchLimit = 60,
  timeoutMs = 2200,
  fetchImpl = fetch,
  inspectYoutube = async () => null,
  regionCode = "",
  cacheTtlMs = 6 * 60 * 60_000,
  maxCacheEntries = 1000,
  now = Date.now
} = {}) {
  const youtubeKey = String(youtubeApiKey || "").trim();
  const tmdbKey = String(tmdbApiKey || "").trim();
  const region = cleanRegion(regionCode);
  const limit = Math.max(0, Math.min(100, Math.floor(Number(dailySearchLimit) || 0)));
  const requestTimeout = Math.max(250, Math.min(8000, Number(timeoutMs) || 2200));
  const cache = new Map();
  const inFlight = new Map();
  let activeDay = pacificDate(now);
  let searchesToday = 0;
  const stats = {
    requests: 0,
    metadataLookups: 0,
    regionalSearches: 0,
    worldwideSearches: 0,
    videoHydrations: 0,
    inspections: 0,
    rejectedIdentity: 0,
    rejectedUnavailable: 0,
    rejectedQuality: 0,
    quotaBlocked: 0,
    selected: 0,
    lastOutcome: "not_requested"
  };

  function rotateDailyCounter() {
    const day = pacificDate(now);
    if (day !== activeDay) {
      activeDay = day;
      searchesToday = 0;
    }
  }

  function consumeSearchQuota() {
    rotateDailyCounter();
    if (!limit || searchesToday >= limit) {
      stats.quotaBlocked++;
      return false;
    }
    searchesToday++;
    return true;
  }

  function cacheRead(key) {
    const entry = cache.get(key);
    if (!entry || entry.expiresAt <= now()) {
      if (entry) cache.delete(key);
      return null;
    }
    cache.delete(key);
    cache.set(key, entry);
    return entry.value.map(item => ({ ...item }));
  }

  function cacheWrite(key, value) {
    cache.delete(key);
    const ttl = value.length ? cacheTtlMs : Math.min(cacheTtlMs, 15 * 60_000);
    cache.set(key, { value: value.map(item => ({ ...item })), expiresAt: now() + ttl });
    while (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value);
  }

  async function tmdbRequest(path, signal, budget) {
    if (!tmdbKey) return null;
    const url = new URL(TMDB_ROOT + path);
    url.searchParams.set("api_key", tmdbKey);
    stats.metadataLookups++;
    return fetchJson(url, { fetchImpl, signal, timeoutMs: budget });
  }

  async function getCanonicalMetadata(parsed, type, signal, budget) {
    if (!tmdbKey || !["movie", "series"].includes(type)) return null;
    let tmdbId = validNumericId(parsed?.tmdbId);
    if (!tmdbId) {
      const externalId = /^tt\d{7,10}$/.test(String(parsed?.imdbId || ""))
        ? parsed.imdbId
        : validNumericId(parsed?.tvdbId) && type === "series" ? parsed.tvdbId : null;
      const externalSource = parsed?.imdbId ? "imdb_id" : parsed?.tvdbId && type === "series" ? "tvdb_id" : null;
      if (!externalId || !externalSource) return null;
      const found = await tmdbRequest("/find/" + encodeURIComponent(externalId) +
        "?external_source=" + externalSource, signal, budget);
      const results = type === "movie" ? found?.movie_results : found?.tv_results;
      const exact = Array.isArray(results) ? results.find(item => validNumericId(item?.id)) : null;
      tmdbId = exact ? String(exact.id) : null;
    }
    if (!tmdbId) return null;

    const path = type === "movie" ? "/movie/" : "/tv/";
    const data = await tmdbRequest(path + encodeURIComponent(tmdbId), signal, budget);
    if (!data) return null;
    const title = String(type === "movie" ? data.title || "" : data.name || "").trim();
    const originalTitle = String(type === "movie" ? data.original_title || "" : data.original_name || "").trim();
    if (!title) return null;
    const year = yearFromDate(type === "movie" ? data.release_date : data.first_air_date);
    const companies = [
      ...(Array.isArray(data.production_companies) ? data.production_companies.map(item => item?.name) : []),
      ...(Array.isArray(data.networks) ? data.networks.map(item => item?.name) : [])
    ].filter(Boolean);
    return { tmdbId, title, originalTitle, year, companies };
  }

  async function youtubeRequest(method, params, signal, budget) {
    const url = new URL(API_ROOT + "/" + method);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
    url.searchParams.set("key", youtubeKey);
    return fetchJson(url, { fetchImpl, signal, timeoutMs: budget });
  }

  async function searchCandidates(metadata, { worldwide = false, signal, budget }) {
    if (!consumeSearchQuota()) return [];
    const primaryQuery = [metadata.title, metadata.year, "official trailer"].filter(Boolean).join(" ");
    const alternateQuery = metadata.originalTitle && metadata.originalTitle.toLowerCase() !== metadata.title.toLowerCase()
      ? [metadata.originalTitle, metadata.year, "official trailer"].filter(Boolean).join(" ")
      : "";
    // The Data API supports OR terms; this keeps localized and original titles
    // as alternatives instead of requiring both names in the same upload.
    const query = alternateQuery ? primaryQuery + "|" + alternateQuery : primaryQuery;
    const params = {
      part: "snippet",
      q: query,
      type: "video",
      videoEmbeddable: "true",
      videoDefinition: "high",
      maxResults: 15,
      order: "relevance"
    };
    if (!worldwide && region) params.regionCode = region;
    if (worldwide) stats.worldwideSearches++;
    else stats.regionalSearches++;
    const data = await youtubeRequest("search", params, signal, budget);
    return (Array.isArray(data.items) ? data.items : [])
      .map(item => ({
        id: String(item?.id?.videoId || ""),
        title: String(item?.snippet?.title || ""),
        description: String(item?.snippet?.description || ""),
        channelTitle: String(item?.snippet?.channelTitle || ""),
        publishedAt: String(item?.snippet?.publishedAt || "")
      }))
      .filter(item => YOUTUBE_ID.test(item.id));
  }

  async function hydrateCandidates(searchResults, signal, budget) {
    const ids = [...new Set(searchResults.map(item => item.id))].slice(0, 15);
    if (!ids.length) return [];
    stats.videoHydrations++;
    const data = await youtubeRequest("videos", {
      part: "snippet,contentDetails,status",
      id: ids.join(",")
    }, signal, budget);
    const order = new Map(searchResults.map((item, index) => [item.id, index]));
    return (Array.isArray(data.items) ? data.items : [])
      .map(item => ({
        id: String(item.id || ""),
        title: String(item.snippet?.title || ""),
        description: String(item.snippet?.description || ""),
        channelTitle: String(item.snippet?.channelTitle || ""),
        publishedAt: String(item.snippet?.publishedAt || ""),
        duration: durationSeconds(item.contentDetails?.duration),
        definition: String(item.contentDetails?.definition || "").toLowerCase(),
        regionRestriction: item.contentDetails?.regionRestriction || null,
        embeddable: item.status?.embeddable === true,
        searchOrder: order.get(String(item.id)) ?? 999
      }))
      .filter(item => YOUTUBE_ID.test(item.id));
  }

  async function rankAndInspect(metadata, videos, { worldwide, signal, budget }) {
    const prepared = [];
    for (const video of videos) {
      if (!video.embeddable || video.definition !== "hd" ||
          !regionAllowsVideo(video.regionRestriction, region)) {
        stats.rejectedQuality++;
        continue;
      }
      if (video.duration !== null && (video.duration < 20 || video.duration > 15 * 60)) {
        stats.rejectedQuality++;
        continue;
      }
      if (LOW_RELEVANCE.test(video.title) || LOW_RELEVANCE.test(video.channelTitle)) {
        stats.rejectedIdentity++;
        continue;
      }
      const match = Math.max(
        scoreTitleMatch(metadata.title, video.title, video.description),
        metadata.originalTitle ? scoreTitleMatch(metadata.originalTitle, video.title, video.description) : 0
      );
      if (match < 70 || hasConflictingYear(metadata.year, video.title)) {
        stats.rejectedIdentity++;
        continue;
      }
      prepared.push({ ...video, match });
    }
    if (!prepared.length) return [];

    const inspectionTargets = prepared.slice(0, 6);
    stats.inspections += inspectionTargets.length;
    const checks = await Promise.all(inspectionTargets.map(async video => {
      try {
        const result = await inspectYoutube(video.id, { signal, regionCode: region });
        return [video.id, result || null];
      } catch {
        return [video.id, null];
      }
    }));
    const byId = new Map(checks);
    const eligible = prepared.filter(video => {
      const result = byId.get(video.id);
      if (result?.available === false) {
        stats.rejectedUnavailable++;
        return false;
      }
      const height = Number(result?.height) || 0;
      if (result?.available === true && height > 0 && height < 720) {
        stats.rejectedQuality++;
        return false;
      }
      // A worldwide search is not proof of local availability. When we have
      // a target market, require positive playback inspection before using a
      // worldwide result as a regional substitute.
      if (worldwide && region && !(result?.available === true && height >= 720)) {
        stats.rejectedUnavailable++;
        return false;
      }
      return true;
    });

    eligible.sort((a, b) => {
      const aInspection = byId.get(a.id);
      const bInspection = byId.get(b.id);
      const aHeight = aInspection?.available === true ? Number(aInspection.height) || 0 : 0;
      const bHeight = bInspection?.available === true ? Number(bInspection.height) || 0 : 0;
      const aYear = metadata.year && String(a.title).includes(String(metadata.year)) ? 25 : 0;
      const bYear = metadata.year && String(b.title).includes(String(metadata.year)) ? 25 : 0;
      const aScore = aHeight * 4 + a.match * 10 + studioMatchScore(a.channelTitle, metadata.companies) +
        channelTrustScore(a.channelTitle) + (/\bofficial\b/i.test(a.title) ? 70 : 0) +
        (/\btrailer\b/i.test(a.title) ? 50 : /\bteaser\b/i.test(a.title) ? 25 : 0) + aYear;
      const bScore = bHeight * 4 + b.match * 10 + studioMatchScore(b.channelTitle, metadata.companies) +
        channelTrustScore(b.channelTitle) + (/\bofficial\b/i.test(b.title) ? 70 : 0) +
        (/\btrailer\b/i.test(b.title) ? 50 : /\bteaser\b/i.test(b.title) ? 25 : 0) + bYear;
      return bScore - aScore || a.searchOrder - b.searchOrder ||
        String(b.publishedAt).localeCompare(String(a.publishedAt));
    });

    return eligible.slice(0, 2).map(video => {
      const inspection = byId.get(video.id);
      const height = inspection?.available === true ? Number(inspection.height) || 0 : 0;
      return {
        name: "TrailerPlus · YouTube Global",
        title: "YouTube Global · " + resolutionLabel(height) + " · " + video.title,
        ytId: video.id,
        source: "YouTube Global",
        height,
        qualityVerified: height >= 720,
        resolutionVerified: height > 0,
        officialChannelMatch: studioMatchScore(video.channelTitle, metadata.companies) > 0 ||
          channelTrustScore(video.channelTitle) > 0,
        cacheTtlSeconds: 1800
      };
    });
  }

  async function resolve(input) {
    stats.requests++;
    if (!youtubeKey || !tmdbKey || !input || !["movie", "series"].includes(input.type) || limit === 0) {
      stats.lastOutcome = !youtubeKey ? "youtube_api_key_missing" :
        !tmdbKey ? "tmdb_api_key_missing" : limit === 0 ? "daily_search_disabled" : "invalid_input";
      return [];
    }
    const identity = [
      input.type,
      input.tmdbId || "",
      input.imdbId || "",
      input.tvdbId || "",
      input.season ?? "",
      input.episode ?? "",
      region || "GLOBAL"
    ].join(":");
    const cached = cacheRead(identity);
    if (cached) {
      stats.lastOutcome = cached.length ? "cache_hit_candidates" : "cache_hit_empty";
      return cached;
    }
    if (inFlight.has(identity)) return (await inFlight.get(identity)).map(item => ({ ...item }));

    const promise = (async () => {
      const budget = Math.min(requestTimeout, Math.max(250, Number(input.timeoutMs) || requestTimeout));
      let results = [];
      try {
        const metadata = await getCanonicalMetadata(input, input.type, input.signal, budget);
        if (!metadata) {
          stats.lastOutcome = "canonical_metadata_not_found";
          cacheWrite(identity, []);
          return [];
        }

        // Search for videos returned as viewable in the configured market
        // before asking for worldwide candidates.
        if (region) {
          const localResults = await searchCandidates(metadata, { worldwide: false, signal: input.signal, budget });
          const localVideos = await hydrateCandidates(localResults, input.signal, budget);
          results = await rankAndInspect(metadata, localVideos, {
            worldwide: false, signal: input.signal, budget
          });
        }

        if (!results.length) {
          const globalResults = await searchCandidates(metadata, {
            worldwide: true, signal: input.signal, budget
          });
          const globalVideos = await hydrateCandidates(globalResults, input.signal, budget);
          results = await rankAndInspect(metadata, globalVideos, {
            worldwide: true, signal: input.signal, budget
          });
        }
        stats.selected += results.length;
        stats.lastOutcome = results.length
          ? region ? "regional_or_worldwide_hd_candidates_found" : "worldwide_hd_candidates_found"
          : "no_region_safe_hd_candidate";
        cacheWrite(identity, results);
        return results.map(item => ({ ...item }));
      } catch (error) {
        stats.lastOutcome = /timeout|abort|deadline/i.test(String(error?.message || error))
          ? "search_timeout" : "upstream_error";
        throw error;
      }
    })();
    inFlight.set(identity, promise);
    try {
      return await promise;
    } finally {
      if (inFlight.get(identity) === promise) inFlight.delete(identity);
    }
  }

  return {
    name: "YouTube Global",
    timeoutMs: requestTimeout,
    resolve,
    getStats() {
      rotateDailyCounter();
      return {
        ...stats,
        enabled: Boolean(youtubeKey && tmdbKey && limit > 0),
        playbackRegion: region || null,
        dailySearchLimit: limit,
        searchesToday,
        quotaResetTimeZone: "America/Los_Angeles",
        cachedEntries: cache.size
      };
    }
  };
}
