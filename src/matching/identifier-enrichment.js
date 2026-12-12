const NUMERIC_ID = /^[1-9]\d{0,11}$/;
const IMDB_ID = /^tt\d{7,10}$/;

function positiveId(value) {
  const id = String(value ?? "").trim();
  return NUMERIC_ID.test(id) ? id : null;
}

function externalSiteKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z]/g, "");
}

export function createIdentifierResolver({
  tmdbApiKey = "",
  fetchImpl = fetch,
  timeoutMs = 1200,
  now = Date.now
} = {}) {
  const key = String(tmdbApiKey || "").trim();
  const cache = new Map();
  const stats = {
    requests: 0, cacheHits: 0, kitsuMappingLookups: 0,
    kitsuMappingMatches: 0, malIdsFound: 0,
    lastOutcome: "not_requested"
  };
  const budget = Math.max(300, Math.min(3000, Number(timeoutMs) || 1200));

  async function getJson(url, signal, requestTimeout = budget) {
    const timeout = AbortSignal.timeout(Math.max(250, Math.min(budget, requestTimeout || budget)));
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetchImpl(url, {
      headers: { accept: "application/vnd.api+json, application/json" },
      signal: requestSignal
    });
    if (!response.ok) throw new Error("Identifier lookup responded " + response.status);
    return response.json();
  }

  async function tmdbFind(externalId, source, type, signal) {
    if (!key || !externalId) return null;
    const url = new URL("https://api.themoviedb.org/3/find/" + encodeURIComponent(externalId));
    url.searchParams.set("external_source", source);
    url.searchParams.set("api_key", key);
    const data = await getJson(url, signal);
    const results = type === "movie" ? data.movie_results : data.tv_results;
    const result = Array.isArray(results) ? results.find(item => positiveId(item?.id)) : null;
    return result ? String(result.id) : null;
  }

  async function tmdbExternalIds(tmdbId, type, signal) {
    if (!key || !positiveId(tmdbId)) return {};
    const url = new URL("https://api.themoviedb.org/3/" +
      (type === "movie" ? "movie/" : "tv/") + encodeURIComponent(tmdbId) + "/external_ids");
    url.searchParams.set("api_key", key);
    const data = await getJson(url, signal);
    return {
      imdbId: IMDB_ID.test(String(data?.imdb_id || "")) ? String(data.imdb_id) : null,
      tvdbId: positiveId(data?.tvdb_id)
    };
  }

  async function kitsuMappings(kitsuId, signal) {
    const cacheKey = "kitsu:" + kitsuId;
    const held = cache.get(cacheKey);
    if (held && held.expiresAt > now()) return held.value;
    const url = new URL("https://kitsu.io/api/edge/anime/" + encodeURIComponent(kitsuId));
    url.searchParams.set("include", "mappings");
    const payload = await getJson(url, signal);
    const included = Array.isArray(payload?.included) ? payload.included : [];
    const mappings = included
      .filter(item => String(item?.type || "").toLowerCase() === "mappings")
      .map(item => ({
        site: externalSiteKey(item?.attributes?.externalSite),
        id: String(item?.attributes?.externalId || "").trim()
      }))
      .filter(item => item.id);
    cache.set(cacheKey, { value: mappings, expiresAt: now() + 24 * 60 * 60 * 1000 });
    return mappings;
  }

  async function findKitsuAnimeId(source, externalId, signal) {
    const sites = source === "mal" ? ["myanimelist/anime"] :
      source === "anilist" ? ["anilist/anime"] :
      source === "anidb" ? ["anidb"] :
      source === "imdb" ? ["imdb"] :
      source === "tmdb" ? ["themoviedb/movie", "themoviedb/tv", "themoviedb"] : [];
    for (const site of sites) {
      stats.kitsuMappingLookups++;
      const url = new URL("https://kitsu.io/api/edge/mappings");
      url.searchParams.set("filter[externalSite]", site);
      url.searchParams.set("filter[externalId]", String(externalId));
      url.searchParams.set("include", "item");
      const payload = await getJson(url, signal).catch(() => null);
      const item = (Array.isArray(payload?.data) ? payload.data : [])
        .find(entry => String(entry?.attributes?.externalSite || "").toLowerCase() === site &&
          String(entry?.attributes?.externalId || "") === String(externalId));
      const included = Array.isArray(payload?.included) ? payload.included : [];
      const relation = item?.relationships?.item?.data;
      const anime = included.find(entry => entry?.id === relation?.id &&
        String(entry?.type || "").toLowerCase() === "anime");
      if (anime?.id && positiveId(anime.id)) {
        stats.kitsuMappingMatches++;
        return String(anime.id);
      }
    }
    return null;
  }

  return {
    timeoutMs: budget,
    getStats() { return { ...stats }; },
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
      const cachedResult = cache.get(inputKey);
      if (cachedResult && cachedResult.expiresAt > now()) {
        stats.cacheHits++;
        stats.lastOutcome = cachedResult.value.malId ? "cache_hit_mal_id_available" : "cache_hit_no_mal_id";
        return { ...cachedResult.value };
      }
      if (parsed.malId) stats.lastOutcome = "already_has_mal_id";
      const result = { ...parsed };
      let kitsuId = positiveId(parsed.kitsuId);
      // Resolve exact external IDs directly through Kitsu mappings. This is
      // the bridge that lets an IMDb/TMDB-only AIO request reach MAL.
      if (!kitsuId && parsed.imdbId) kitsuId = await findKitsuAnimeId("imdb", parsed.imdbId, signal).catch(() => null);
      if (!kitsuId && parsed.tmdbId) kitsuId = await findKitsuAnimeId("tmdb", parsed.tmdbId, signal).catch(() => null);
      if (!kitsuId && parsed.malId) kitsuId = await findKitsuAnimeId("mal", parsed.malId, signal).catch(() => null);
      if (!kitsuId && parsed.anilistId) kitsuId = await findKitsuAnimeId("anilist", parsed.anilistId, signal).catch(() => null);
      if (!kitsuId && parsed.anidbId) kitsuId = await findKitsuAnimeId("anidb", parsed.anidbId, signal).catch(() => null);

      if (kitsuId) {
        result.kitsuId = kitsuId;
        const mappings = await kitsuMappings(kitsuId, signal).catch(() => []);
        const tvdb = mappings.find(item => ["thetvdb", "thetvdbseries", "tvdb"].includes(item.site));
        const imdb = mappings.find(item => item.site === "imdb" && IMDB_ID.test(item.id));
        const tmdb = mappings.find(item => ["themoviedb", "tmdb"].includes(item.site) && positiveId(item.id));
        if (!result.tvdbId && tvdb) result.tvdbId = positiveId(tvdb.id);
        if (!result.imdbId && imdb) result.imdbId = imdb.id;
        if (!result.tmdbId && tmdb) result.tmdbId = positiveId(tmdb.id);
        const mal = mappings.find(item => ["myanimelistanime", "myanimelist"].includes(item.site) && positiveId(item.id));
        const anilist = mappings.find(item => ["anilistanime", "anilist"].includes(item.site) && positiveId(item.id));
        const anidb = mappings.find(item => item.site === "anidb" && positiveId(item.id));
        if (!result.malId && mal) result.malId = positiveId(mal.id);
        if (!result.anilistId && anilist) result.anilistId = positiveId(anilist.id);
        if (!result.anidbId && anidb) result.anidbId = positiveId(anidb.id);
      }

      if (!result.tmdbId && result.imdbId) {
        result.tmdbId = await tmdbFind(result.imdbId, "imdb_id", type, signal).catch(() => null);
      }
      if (!result.tmdbId && result.tvdbId) {
        result.tmdbId = await tmdbFind(result.tvdbId, "tvdb_id", type, signal).catch(() => null);
      }
      if (result.tmdbId && (!result.imdbId || !result.tvdbId)) {
        const ids = await tmdbExternalIds(result.tmdbId, type, signal).catch(() => ({}));
        if (!result.imdbId && ids.imdbId) result.imdbId = ids.imdbId;
        if (!result.tvdbId && ids.tvdbId) result.tvdbId = ids.tvdbId;
      }
      if (result.malId) {
        stats.malIdsFound++;
        stats.lastOutcome = parsed.malId ? "already_has_mal_id" : "mal_id_resolved";
      } else {
        stats.lastOutcome = "no_mal_mapping";
      }
      cache.set(inputKey, { value: { ...result }, expiresAt: now() + 24 * 60 * 60 * 1000 });
      if (cache.size > 1000) {
        for (const [key, value] of cache) if (value.expiresAt <= now()) cache.delete(key);
        while (cache.size > 1000) cache.delete(cache.keys().next().value);
      }
      return result;
    }
  };
}
