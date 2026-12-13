const NUMERIC_ID = /^[1-9]\d{0,11}$/;
const IMDB_ID = /^tt\d{7,10}$/;
const MAX_CACHE_ENTRIES = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function positiveId(value) {
  const id = String(value ?? "").trim();
  return NUMERIC_ID.test(id) ? id : null;
}

function externalSiteKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z]/g, "");
}

function readAnimeMappings(payload) {
  const included = Array.isArray(payload?.included) ? payload.included : [];
  return included
    .filter(item => String(item?.type || "").toLowerCase() === "mappings")
    .map(item => ({
      site: externalSiteKey(item?.attributes?.externalSite),
      id: String(item?.attributes?.externalId || "").trim()
    }))
    .filter(item => item.id);
}

function firstMapping(mappings, sites, validate = positiveId) {
  const accepted = new Set(sites);
  return mappings.find(item => accepted.has(item.site) && validate(item.id)) || null;
}

export function createIdentifierResolver({
  tmdbApiKey = "",
  fetchImpl = fetch,
  timeoutMs = 1200,
  now = Date.now
} = {}) {
  const key = String(tmdbApiKey || "").trim();
  const cache = new Map();
  const inFlightRequests = new Map();
  const stats = {
    requests: 0, cacheHits: 0, deduplicatedFetches: 0, tmdbExternalIdLookups: 0, kitsuMappingLookups: 0,
    kitsuMappingMatches: 0, kitsuAnimeDetails: 0,
    aniListLookups: 0, aniListMatches: 0,
    tmdbFinds: 0, malIdsFound: 0, identityConflicts: 0,
    lastOutcome: "not_requested"
  };
  const budget = Math.max(300, Math.min(4500, Number(timeoutMs) || 1200));

  function cacheGet(cacheKey) {
    const held = cache.get(cacheKey);
    if (!held) return undefined;
    if (held.expiresAt <= now()) {
      cache.delete(cacheKey);
      return undefined;
    }
    cache.delete(cacheKey);
    cache.set(cacheKey, held);
    return held.value;
  }

  function cacheSet(cacheKey, value, ttlMs = DAY_MS) {
    cache.delete(cacheKey);
    cache.set(cacheKey, { value, expiresAt: now() + ttlMs });
    while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  }

  async function getJson(url, signal, requestTimeout = budget, init = {}) {
    const method = String(init.method || "GET").toUpperCase();
    const requestKey = method + ":" + String(url) + ":" + String(init.body || "");
    const existing = inFlightRequests.get(requestKey);
    if (existing) {
      stats.deduplicatedFetches++;
      return existing;
    }
    const request = (async () => {
      const timeout = AbortSignal.timeout(Math.max(250, Math.min(budget, requestTimeout || budget)));
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const response = await fetchImpl(url, {
        ...init,
        headers: {
          accept: "application/vnd.api+json, application/json",
          ...(init.headers || {})
        },
        signal: requestSignal
      });
      if (!response.ok) throw new Error("Identifier lookup responded " + response.status);
      return response.json();
    })();
    inFlightRequests.set(requestKey, request);
    try {
      return await request;
    } finally {
      if (inFlightRequests.get(requestKey) === request) inFlightRequests.delete(requestKey);
    }
  }

  async function tmdbFind(externalId, source, type, signal) {
    if (!key || !externalId) return null;
    const url = new URL("https://api.themoviedb.org/3/find/" + encodeURIComponent(externalId));
    url.searchParams.set("external_source", source);
    url.searchParams.set("api_key", key);
    stats.tmdbFinds++;
    const data = await getJson(url, signal);
    const results = type === "movie" ? data.movie_results : data.tv_results;
    const result = Array.isArray(results) ? results.find(item => positiveId(item?.id)) : null;
    return result ? String(result.id) : null;
  }

  async function tmdbExternalIds(tmdbId, type, signal) {
    if (!key || !positiveId(tmdbId)) return {};
    const cacheKey = "tmdb-external-ids:" + type + ":" + tmdbId;
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
    const url = new URL("https://api.themoviedb.org/3/" +
      (type === "movie" ? "movie/" : "tv/") + encodeURIComponent(tmdbId) + "/external_ids");
    url.searchParams.set("api_key", key);
    stats.tmdbExternalIdLookups++;
    const data = await getJson(url, signal);
    const ids = {
      imdbId: IMDB_ID.test(String(data?.imdb_id || "")) ? String(data.imdb_id) : null,
      tvdbId: positiveId(data?.tvdb_id)
    };
    cacheSet(cacheKey, ids);
    return ids;
  }

  async function kitsuMappings(kitsuId, signal) {
    const cacheKey = "kitsu-details:" + kitsuId;
    const held = cacheGet(cacheKey);
    if (held) return held;
    const url = new URL("https://kitsu.io/api/edge/anime/" + encodeURIComponent(kitsuId));
    url.searchParams.set("include", "mappings");
    const payload = await getJson(url, signal);
    const mappings = readAnimeMappings(payload);
    cacheSet(cacheKey, mappings);
    stats.kitsuAnimeDetails++;
    return mappings;
  }

  async function findKitsuAnimeId(source, externalId, type, signal) {
    if (!externalId) return null;
    const normalized = source + ":" + type + ":" + externalId;
    const cacheKey = "kitsu-crosswalk:" + normalized;
    const held = cacheGet(cacheKey);
    if (held !== undefined) return held;

    const sites = source === "mal" ? ["myanimelist/anime"] :
      source === "anilist" ? ["anilist/anime"] :
      source === "anidb" ? ["anidb"] :
      source === "tvdb" ? ["thetvdb"] :
      source === "imdb" ? ["imdb"] :
      source === "tmdb" ? [type === "movie" ? "themoviedb/movie" : "themoviedb/tv"] : [];

    let lookupFailed = false;
    for (const site of sites) {
      stats.kitsuMappingLookups++;
      const url = new URL("https://kitsu.io/api/edge/mappings");
      url.searchParams.set("filter[externalSite]", site);
      url.searchParams.set("filter[externalId]", String(externalId));
      url.searchParams.set("include", "item.mappings");
      let payload;
      try {
        payload = await getJson(url, signal);
      } catch {
        lookupFailed = true;
        continue;
      }
      const item = (Array.isArray(payload?.data) ? payload.data : [])
        .find(entry => externalSiteKey(entry?.attributes?.externalSite) === externalSiteKey(site) &&
          String(entry?.attributes?.externalId || "") === String(externalId));
      const included = Array.isArray(payload?.included) ? payload.included : [];
      const relation = item?.relationships?.item?.data;
      const anime = included.find(entry => entry?.id === relation?.id &&
        String(entry?.type || "").toLowerCase() === "anime");
      if (anime?.id && positiveId(anime.id)) {
        stats.kitsuMappingMatches++;
        const id = String(anime.id);
        const nestedMappings = readAnimeMappings(payload);
        if (nestedMappings.length) cacheSet("kitsu-details:" + id, nestedMappings);
        cacheSet(cacheKey, id);
        return id;
      }
    }
    // Do not turn a transient upstream failure into a long-lived "not anime"
    // answer. Only cache a negative result when every mapping lookup completed.
    if (lookupFailed) throw new Error("Kitsu mapping lookup failed");
    cacheSet(cacheKey, null, 15 * 60 * 1000);
    return null;
  }

  async function aniListCrosswalk(parsed, signal) {
    const id = positiveId(parsed.anilistId);
    const malId = positiveId(parsed.malId);
    if (!id && !malId) return {};
    const cacheKey = "anilist:" + (id ? "id:" + id : "mal:" + malId);
    const held = cacheGet(cacheKey);
    if (held) return held;

    const query = id
      ? "query ($id: Int!) { Media(id: $id, type: ANIME) { id idMal } }"
      : "query ($idMal: Int!) { Media(idMal: $idMal, type: ANIME) { id idMal } }";
    stats.aniListLookups++;
    const payload = await getJson("https://graphql.anilist.co", signal, budget, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables: id ? { id: Number(id) } : { idMal: Number(malId) } })
    });
    const media = payload?.data?.Media;
    const mapped = {
      anilistId: positiveId(media?.id),
      malId: positiveId(media?.idMal)
    };
    if (mapped.anilistId || mapped.malId) {
      stats.aniListMatches++;
      cacheSet(cacheKey, mapped);
      return mapped;
    }
    cacheSet(cacheKey, {}, 15 * 60 * 1000);
    return {};
  }

  function applyKitsuMappings(result, mappings, type) {
    const tvdb = firstMapping(mappings, ["thetvdb", "thetvdbseries", "tvdb"]);
    const imdb = firstMapping(mappings, ["imdb"], value => IMDB_ID.test(value));
    const tmdb = firstMapping(mappings, type === "movie"
      ? ["themoviedbmovie"]
      : ["themoviedbtv"]);
    const mal = firstMapping(mappings, ["myanimelistanime", "myanimelist"]);
    const anilist = firstMapping(mappings, ["anilistanime", "anilist"]);
    const anidb = firstMapping(mappings, ["anidb"]);
    if (!result.tvdbId && tvdb) result.tvdbId = positiveId(tvdb.id);
    if (!result.imdbId && imdb) result.imdbId = imdb.id;
    if (!result.tmdbId && tmdb) result.tmdbId = positiveId(tmdb.id);
    if (!result.malId && mal) result.malId = positiveId(mal.id);
    if (!result.anilistId && anilist) result.anilistId = positiveId(anilist.id);
    if (!result.anidbId && anidb) result.anidbId = positiveId(anidb.id);
  }

  return {
    timeoutMs: budget,
    getStats() { return { ...stats, cacheEntries: cache.size, cacheLimit: MAX_CACHE_ENTRIES }; },
    async resolveImdbId(parsed, type, { signal } = {}) {
      if (!parsed || !["movie", "series"].includes(type) || parsed.imdbId || !parsed.tmdbId) return { ...parsed };
      const ids = await tmdbExternalIds(parsed.tmdbId, type, signal);
      return {
        ...parsed,
        ...(ids.imdbId ? { imdbId: ids.imdbId } : {}),
        ...(ids.tvdbId && !parsed.tvdbId ? { tvdbId: ids.tvdbId } : {})
      };
    },
    async resolve(parsed, type, { signal } = {}) {
      stats.requests++;
      if (!parsed || !["movie", "series"].includes(type)) {
        stats.lastOutcome = "invalid_input";
        return { ...parsed };
      }

      const inputKey = "resolved:" + type + ":" + [
        parsed.imdbId || "", parsed.tmdbId || "", parsed.tvdbId || "",
        parsed.kitsuId || "", parsed.malId || "", parsed.anilistId || "", parsed.anidbId || ""
      ].join(":");
      const cachedResult = cacheGet(inputKey);
      if (cachedResult) {
        stats.cacheHits++;
        stats.lastOutcome = cachedResult.malId ? "cache_hit_mal_id_available" : "cache_hit_no_mal_id";
        return { ...cachedResult };
      }

      const suppliedIds = { imdbId: parsed.imdbId || null, tmdbId: parsed.tmdbId || null, tvdbId: parsed.tvdbId || null };
      const result = { ...parsed, identityConflicts: [] };
      let lookupErrors = 0;

      // Exact IMDb→TMDB and IMDb→Kitsu crosswalks are independent. Run them
      // together so a short addon deadline does not serialize anime detection
      // behind a second network round-trip.
      const aniListPromise = result.anilistId && !result.malId
        ? aniListCrosswalk(result, signal).catch(() => { lookupErrors++; return {}; })
        : Promise.resolve({});
      const imdbKitsuPromise = !result.kitsuId && result.imdbId
        ? findKitsuAnimeId("imdb", result.imdbId, type, signal).catch(() => { lookupErrors++; return null; })
        : Promise.resolve(null);
      const tmdbFindPromise = !result.tmdbId && result.imdbId
        ? tmdbFind(result.imdbId, "imdb_id", type, signal).catch(() => { lookupErrors++; return null; })
        : Promise.resolve(null);
      const tvdbFindPromise = !result.tmdbId && result.tvdbId && type === "series"
        ? tmdbFind(result.tvdbId, "tvdb_id", type, signal).catch(() => { lookupErrors++; return null; })
        : Promise.resolve(null);
      const [aniListIds, imdbKitsuId, foundTmdbId, foundTvdbTmdbId] = await Promise.all([
        aniListPromise, imdbKitsuPromise, tmdbFindPromise, tvdbFindPromise
      ]);
      if (!result.anilistId && aniListIds.anilistId) result.anilistId = aniListIds.anilistId;
      if (!result.malId && aniListIds.malId) result.malId = aniListIds.malId;
      if (!result.tmdbId && foundTmdbId) result.tmdbId = foundTmdbId;
      if (!result.tmdbId && foundTvdbTmdbId) result.tmdbId = foundTvdbTmdbId;

      // Exact provider-ID crosswalks only; never title-search or guess.
      // Probe all available IDs together so one slow mapping source cannot
      // prevent anime-native identifiers from being discovered in time.
      const mappingSources = [
        ["tmdb", result.tmdbId],
        ["mal", result.malId],
        ["anilist", result.anilistId],
        ["anidb", result.anidbId],
        ["tvdb", type === "series" ? result.tvdbId : null]
      ].filter(([, id]) => id);
      const mappingResults = await Promise.all(mappingSources.map(([source, id]) =>
        findKitsuAnimeId(source, id, type, signal).catch(() => { lookupErrors++; return null; })
      ));
      const kitsuId = positiveId(result.kitsuId) || positiveId(imdbKitsuId) ||
        mappingResults.find(id => positiveId(id)) || null;

      if (kitsuId) {
        result.kitsuId = kitsuId;
        let mappings = [];
        try {
          mappings = await kitsuMappings(kitsuId, signal);
        } catch {
          lookupErrors++;
        }
        applyKitsuMappings(result, mappings, type);
        // Kitsu may have supplied the IMDb/TVDB crosswalk only after its
        // details request. Resolve TMDB from those newly discovered IDs too.
        if (!result.tmdbId && result.imdbId) {
          result.tmdbId = await tmdbFind(result.imdbId, "imdb_id", type, signal).catch(() => { lookupErrors++; return null; });
        }
        if (!result.tmdbId && result.tvdbId && type === "series") {
          result.tmdbId = await tmdbFind(result.tvdbId, "tvdb_id", type, signal).catch(() => { lookupErrors++; return null; });
        }
      }

      const needsExternalIds = result.tmdbId && (
        (!suppliedIds.imdbId && (!result.imdbId || !result.tvdbId)) ||
        (suppliedIds.imdbId && suppliedIds.tmdbId)
      );
      if (needsExternalIds) {
        const ids = await tmdbExternalIds(result.tmdbId, type, signal).catch(() => { lookupErrors++; return {}; });
        if (result.imdbId && ids.imdbId && result.imdbId !== ids.imdbId) {
          // A TMDB crosswalk that names a different IMDb title is unsafe.
          // Quarantine the TMDB candidate instead of risking a wrong trailer.
          result.identityConflicts.push({ provider: "TMDB", field: "imdbId", supplied: result.imdbId, mapped: ids.imdbId });
          stats.identityConflicts++;
          result.tmdbId = null;
        } else {
          if (!result.imdbId && ids.imdbId) result.imdbId = ids.imdbId;
          if (!result.tvdbId && ids.tvdbId) result.tvdbId = ids.tvdbId;
        }
      }

      if (result.malId) {
        stats.malIdsFound++;
        stats.lastOutcome = parsed.malId ? "already_has_mal_id" : "mal_id_resolved";
      } else {
        stats.lastOutcome = lookupErrors ? "lookup_incomplete_retryable" : "no_mal_mapping";
      }
      // A failed upstream crosswalk is not evidence that the title is not
      // anime. Leave incomplete negative results uncached so the next request
      // can retry instead of poisoning trailer discovery for fifteen minutes.
      if (result.malId || !lookupErrors) {
        cacheSet(inputKey, { ...result }, result.malId ? DAY_MS : 15 * 60 * 1000);
      }
      return result;
    }
  };
}
