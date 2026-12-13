import test from "node:test";
import assert from "node:assert/strict";
import { createIdentifierResolver } from "../src/matching/identifier-enrichment.js";

test("Kitsu ID is enriched through exact TVDB and TMDB mappings", async () => {
  const calls = [];
  const resolver = createIdentifierResolver({
    tmdbApiKey: "test-key",
    fetchImpl: async url => {
      const parsed = new URL(url);
      calls.push(parsed);
      if (parsed.hostname === "kitsu.io") {
        return { ok: true, json: async () => ({
          data: { id: "1", type: "anime" },
          included: [
            { id: "8", type: "mappings", attributes: { externalSite: "thetvdb", externalId: "81189" } },
            { id: "9", type: "mappings", attributes: { externalSite: "imdb", externalId: "tt0944947" } }
          ]
        }) };
      }
      if (parsed.pathname === "/3/find/tt0944947") {
        return { ok: true, json: async () => ({ tv_results: [{ id: 1399 }] }) };
      }
      if (parsed.pathname === "/3/tv/1399/external_ids") {
        return { ok: true, json: async () => ({ imdb_id: "tt0944947", tvdb_id: 81189 }) };
      }
      throw new Error("Unexpected request " + parsed.href);
    }
  });
  const result = await resolver.resolve({
    imdbId: null, tmdbId: null, tvdbId: null, kitsuId: "1",
    malId: null, anilistId: null, anidbId: null
  }, "series");
  assert.equal(result.kitsuId, "1");
  assert.equal(result.tvdbId, "81189");
  assert.equal(result.tmdbId, "1399");
  assert.equal(result.imdbId, "tt0944947");
  assert.ok(calls.some(url => url.pathname === "/3/find/tt0944947"));
});

test("TMDB ID is enriched with IMDb and TVDB external IDs", async () => {
  const resolver = createIdentifierResolver({
    tmdbApiKey: "test-key",
    fetchImpl: async url => {
      const parsed = new URL(url);
      assert.equal(parsed.pathname, "/3/movie/378064/external_ids");
      return { ok: true, json: async () => ({ imdb_id: "tt5323662", tvdb_id: 12345 }) };
    }
  });
  const result = await resolver.resolve({
    imdbId: null, tmdbId: "378064", tvdbId: null,
    kitsuId: null, malId: null, anilistId: null, anidbId: null
  }, "movie");
  assert.equal(result.imdbId, "tt5323662");
  assert.equal(result.tvdbId, "12345");
});


test("exact TMDB ID maps through Kitsu to MAL and AniList anime IDs", async () => {
  const calls = [];
  const resolver = createIdentifierResolver({
    fetchImpl: async url => {
      const parsed = new URL(url);
      calls.push(parsed);
      if (parsed.hostname !== "kitsu.io") throw new Error("Unexpected host");
      if (parsed.pathname === "/api/edge/mappings") {
        assert.equal(parsed.searchParams.get("filter[externalSite]"), "themoviedb/movie");
        assert.equal(parsed.searchParams.get("filter[externalId]"), "167004");
        return { ok: true, json: async () => ({
          data: [{
            id: "900", type: "mappings",
            attributes: { externalSite: "themoviedb/movie", externalId: "167004" },
            relationships: { item: { data: { id: "500", type: "anime" } } }
          }],
          included: [{ id: "500", type: "anime" }]
        }) };
      }
      if (parsed.pathname === "/api/edge/anime/500") {
        return { ok: true, json: async () => ({
          data: { id: "500", type: "anime" },
          included: [
            { id: "1", type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "28851" } },
            { id: "2", type: "mappings", attributes: { externalSite: "anilist/anime", externalId: "20954" } }
          ]
        }) };
      }
      throw new Error("Unexpected Kitsu path " + parsed.pathname);
    }
  });
  const result = await resolver.resolve({
    imdbId: null, tmdbId: "167004", tvdbId: null, kitsuId: null,
    malId: null, anilistId: null, anidbId: null
  }, "movie");
  assert.equal(result.kitsuId, "500");
  assert.equal(result.malId, "28851");
  assert.equal(result.anilistId, "20954");
  assert.ok(calls.some(url => url.pathname === "/api/edge/mappings"));
});


test("identifier diagnostics count exact mapping lookups and MAL recovery", async () => {
  const resolver = createIdentifierResolver({
    fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.pathname === "/api/edge/mappings") return { ok: true, json: async () => ({
        data: [{ id: "1", type: "mappings",
          attributes: { externalSite: "themoviedb/movie", externalId: "167004" },
          relationships: { item: { data: { id: "500", type: "anime" } } } }],
        included: [{ id: "500", type: "anime" }]
      }) };
      if (parsed.pathname === "/api/edge/anime/500") return { ok: true, json: async () => ({
        data: { id: "500", type: "anime" },
        included: [{ id: "2", type: "mappings",
          attributes: { externalSite: "myanimelist/anime", externalId: "28851" } }]
      }) };
      throw new Error("Unexpected request " + parsed.pathname);
    }
  });
  const result = await resolver.resolve({
    imdbId: null, tmdbId: "167004", tvdbId: null, kitsuId: null,
    malId: null, anilistId: null, anidbId: null
  }, "movie");
  assert.equal(result.malId, "28851");
  assert.equal(resolver.getStats().malIdsFound, 1);
  assert.equal(resolver.getStats().kitsuMappingMatches, 1);
  assert.equal(resolver.getStats().lastOutcome, "mal_id_resolved");
});


test("AIOMetadata IMDb-only trailer request maps exactly through Kitsu to MAL", async () => {
  const calls = [];
  const resolver = createIdentifierResolver({
    fetchImpl: async url => {
      const parsed = new URL(url);
      calls.push(parsed);
      if (parsed.hostname !== "kitsu.io") throw new Error("Unexpected host");
      if (parsed.pathname === "/api/edge/mappings") {
        assert.equal(parsed.searchParams.get("filter[externalSite]"), "imdb");
        assert.equal(parsed.searchParams.get("filter[externalId]"), "tt1672617");
        return { ok: true, json: async () => ({
          data: [{
            id: "901", type: "mappings",
            attributes: { externalSite: "imdb", externalId: "tt1672617" },
            relationships: { item: { data: { id: "500", type: "anime" } } }
          }],
          included: [{ id: "500", type: "anime" }]
        }) };
      }
      if (parsed.pathname === "/api/edge/anime/500") {
        return { ok: true, json: async () => ({
          data: { id: "500", type: "anime" },
          included: [
            { id: "1", type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "28851" } },
            { id: "2", type: "mappings", attributes: { externalSite: "anilist/anime", externalId: "20954" } }
          ]
        }) };
      }
      throw new Error("Unexpected Kitsu path " + parsed.pathname);
    }
  });
  const result = await resolver.resolve({
    imdbId: "tt1672617", tmdbId: null, tvdbId: null, kitsuId: null,
    malId: null, anilistId: null, anidbId: null
  }, "movie");
  assert.equal(result.malId, "28851");
  assert.equal(result.anilistId, "20954");
  assert.ok(calls.some(url => url.searchParams.get("filter[externalSite]") === "imdb"));
});


test("IMDb-only AIO requests recover anime identity through TMDB TV then Kitsu mappings", async () => {
  const benchmarks = [
    { title: "The Apothecary Diaries", imdbId: "tt26743760", tmdbId: "220542", kitsuId: "47083", malId: "54492", anilistId: "161645" },
    { title: "Attack on Titan", imdbId: "tt2560140", tmdbId: "1429", kitsuId: "7442", malId: "16498", anilistId: "16498" },
    { title: "Bleach", imdbId: "tt0434665", tmdbId: "30984", kitsuId: "244", malId: "269", anilistId: "269" }
  ];

  for (const benchmark of benchmarks) {
    const resolver = createIdentifierResolver({
      tmdbApiKey: "test-key",
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        if (parsed.hostname === "kitsu.io" && parsed.pathname === "/api/edge/mappings") {
          const site = parsed.searchParams.get("filter[externalSite]");
          const externalId = parsed.searchParams.get("filter[externalId]");
          if (site === "imdb") return { ok: true, json: async () => ({ data: [], included: [] }) };
          assert.equal(site, "themoviedb/tv");
          assert.equal(externalId, benchmark.tmdbId);
          return { ok: true, json: async () => ({
            data: [{
              id: "mapping-" + benchmark.kitsuId,
              type: "mappings",
              attributes: { externalSite: "themoviedb/tv", externalId: benchmark.tmdbId },
              relationships: { item: { data: { id: benchmark.kitsuId, type: "anime" } } }
            }],
            included: [{ id: benchmark.kitsuId, type: "anime" }]
          }) };
        }
        if (parsed.hostname === "api.themoviedb.org" && parsed.pathname === "/3/find/" + benchmark.imdbId) {
          assert.equal(parsed.searchParams.get("external_source"), "imdb_id");
          return { ok: true, json: async () => ({ tv_results: [{ id: Number(benchmark.tmdbId) }] }) };
        }
        if (parsed.hostname === "kitsu.io" && parsed.pathname === "/api/edge/anime/" + benchmark.kitsuId) {
          return { ok: true, json: async () => ({
            data: { id: benchmark.kitsuId, type: "anime" },
            included: [
              { id: "mal", type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: benchmark.malId } },
              { id: "anilist", type: "mappings", attributes: { externalSite: "anilist/anime", externalId: benchmark.anilistId } }
            ]
          }) };
        }
        if (parsed.hostname === "api.themoviedb.org" && parsed.pathname === "/3/tv/" + benchmark.tmdbId + "/external_ids") {
          return { ok: true, json: async () => ({ imdb_id: benchmark.imdbId, tvdb_id: 700000 + Number(benchmark.tmdbId) }) };
        }
        throw new Error("Unexpected request for " + benchmark.title + ": " + parsed.href + " " + init.method);
      }
    });

    const resolved = await resolver.resolve({
      imdbId: benchmark.imdbId, tmdbId: null, tvdbId: null, kitsuId: null,
      malId: null, anilistId: null, anidbId: null
    }, "series");

    assert.equal(resolved.tmdbId, benchmark.tmdbId, benchmark.title + " TMDB identity");
    assert.equal(resolved.kitsuId, benchmark.kitsuId, benchmark.title + " Kitsu identity");
    assert.equal(resolved.malId, benchmark.malId, benchmark.title + " MAL identity");
    assert.equal(resolved.anilistId, benchmark.anilistId, benchmark.title + " AniList identity");
  }
});

test("AniList IDs resolve their exact MAL crosswalk through the official GraphQL API", async () => {
  let request;
  const resolver = createIdentifierResolver({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if (parsed.hostname === "graphql.anilist.co") {
        request = JSON.parse(init.body);
        return { ok: true, json: async () => ({ data: { Media: { id: 16498, idMal: 16498 } } }) };
      }
      if (parsed.hostname === "kitsu.io" && parsed.pathname === "/api/edge/mappings") {
        return { ok: true, json: async () => ({ data: [], included: [] }) };
      }
      throw new Error("Unexpected request " + parsed.href);
    }
  });
  const result = await resolver.resolve({
    imdbId: null, tmdbId: null, tvdbId: null, kitsuId: null,
    malId: null, anilistId: "16498", anidbId: null
  }, "series");
  assert.equal(request.variables.id, 16498);
  assert.equal(result.anilistId, "16498");
  assert.equal(result.malId, "16498");
});


test("Kitsu TMDB crosswalk prefers the matching media type when both mappings exist", async () => {
  const resolver = createIdentifierResolver({
    fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.pathname === "/api/edge/mappings") return { ok: true, json: async () => ({
        data: [{ id: "1", type: "mappings",
          attributes: { externalSite: "themoviedb/tv", externalId: "1399" },
          relationships: { item: { data: { id: "500", type: "anime" } } } }],
        included: [{ id: "500", type: "anime" }]
      }) };
      if (parsed.pathname === "/api/edge/anime/500") return { ok: true, json: async () => ({
        data: { id: "500", type: "anime" },
        included: [
          { id: "movie", type: "mappings", attributes: { externalSite: "themoviedb/movie", externalId: "603" } },
          { id: "tv", type: "mappings", attributes: { externalSite: "themoviedb/tv", externalId: "1399" } }
        ]
      }) };
      throw new Error("Unexpected request " + parsed.href);
    }
  });
  const result = await resolver.resolve({
    imdbId: null, tmdbId: null, tvdbId: null, kitsuId: "500",
    malId: null, anilistId: null, anidbId: null
  }, "series");
  assert.equal(result.tmdbId, "1399");
});


test("rejects a TMDB crosswalk when it resolves to a different IMDb title", async () => {
  const resolver = createIdentifierResolver({
    tmdbApiKey: "test-key",
    fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.pathname === "/3/movie/603/external_ids") {
        return { ok: true, json: async () => ({ imdb_id: "tt9999999", tvdb_id: 123 }) };
      }
      throw new Error("Unexpected request " + parsed.href);
    }
  });
  const result = await resolver.resolve({
    imdbId: "tt0133093", tmdbId: "603", tvdbId: null,
    kitsuId: null, malId: null, anilistId: null, anidbId: null
  }, "movie");
  assert.equal(result.imdbId, "tt0133093");
  assert.equal(result.tmdbId, null);
  assert.equal(result.identityConflicts.length, 1);
  assert.equal(result.identityConflicts[0].provider, "TMDB");
  assert.equal(resolver.getStats().identityConflicts, 1);
});

test("type-scoped Kitsu TMDB mapping never falls back to ambiguous generic TMDB IDs", async () => {
  const requestedSites = [];
  const resolver = createIdentifierResolver({
    fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.pathname === "/api/edge/mappings") {
        const site = parsed.searchParams.get("filter[externalSite]");
        requestedSites.push(site);
        if (site === "themoviedb/tv") return { ok:true, json:async()=>({data:[],included:[]}) };
        throw new Error("Unexpected or ambiguous mapping site: " + site);
      }
      if (parsed.pathname === "/api/edge/anime/500") return { ok:true, json:async()=>({
        data:{id:"500",type:"anime"},
        included:[{id:"generic",type:"mappings",attributes:{externalSite:"themoviedb",externalId:"603"}}]
      }) };
      throw new Error("Unexpected request " + parsed.href);
    }
  });
  const result = await resolver.resolve({
    imdbId:null,tmdbId:null,tvdbId:null,kitsuId:"500",malId:null,anilistId:null,anidbId:null
  },"series");
  assert.equal(result.tmdbId,null);
  assert.deepEqual(requestedSites,[]);
});


test("IMDb-to-Kitsu lookup resolves Attack on Titan with nested MAL mappings in one request", async () => {
  const requests = [];
  const resolver = createIdentifierResolver({
    fetchImpl: async url => {
      const parsed = new URL(url);
      requests.push(parsed);
      assert.equal(parsed.hostname, "kitsu.io");
      if (parsed.pathname === "/api/edge/mappings") {
        assert.equal(parsed.searchParams.get("filter[externalSite]"), "imdb");
        assert.equal(parsed.searchParams.get("filter[externalId]"), "tt2560140");
        assert.equal(parsed.searchParams.get("include"), "item.mappings");
        return { ok: true, json: async () => ({
          data: [{
            id: "mapping-aot",
            type: "mappings",
            attributes: { externalSite: "imdb", externalId: "tt2560140" },
            relationships: { item: { data: { id: "7442", type: "anime" } } }
          }],
          included: [
            { id: "7442", type: "anime" },
            { id: "mal-aot", type: "mappings", attributes: {
              externalSite: "myanimelist/anime", externalId: "16498"
            } },
            { id: "anilist-aot", type: "mappings", attributes: {
              externalSite: "anilist/anime", externalId: "16498"
            } }
          ]
        }) };
      }
      throw new Error("Unexpected extra Kitsu request: " + parsed.href);
    }
  });
  const result = await resolver.resolve({
    imdbId: "tt2560140", tmdbId: null, tvdbId: null, kitsuId: null,
    malId: null, anilistId: null, anidbId: null
  }, "series");
  assert.equal(result.kitsuId, "7442");
  assert.equal(result.malId, "16498");
  assert.equal(result.anilistId, "16498");
  assert.equal(requests.length, 1);
});

test("concurrent identifier requests coalesce the same exact Kitsu mapping fetch", async () => {
  let fetchCalls = 0;
  const resolver = createIdentifierResolver({
    fetchImpl: async () => {
      fetchCalls++;
      await new Promise(resolve => setTimeout(resolve, 15));
      return { ok: true, json: async () => ({ data: [], included: [] }) };
    }
  });
  const input = {
    imdbId: "tt2560140", tmdbId: null, tvdbId: null, kitsuId: null,
    malId: null, anilistId: null, anidbId: null
  };
  await Promise.all([
    resolver.resolve(input, "series"),
    resolver.resolve(input, "series")
  ]);
  assert.equal(fetchCalls, 1);
  assert.equal(resolver.getStats().deduplicatedFetches, 1);
});


test("TMDB movie metadata IDs resolve their exact IMDb ID through external_ids", async () => {
  const calls = [];
  const resolver = createIdentifierResolver({
    tmdbApiKey: "test-key",
    fetchImpl: async url => {
      const parsed = new URL(url);
      calls.push(parsed);
      assert.equal(parsed.pathname, "/3/movie/1242898/external_ids");
      assert.equal(parsed.searchParams.get("api_key"), "test-key");
      return { ok: true, json: async () => ({ imdb_id: "tt1234567", tvdb_id: null }) };
    }
  });
  const result = await resolver.resolveImdbId({
    imdbId: null, tmdbId: "1242898", tvdbId: null
  }, "movie");
  assert.equal(result.imdbId, "tt1234567");
  assert.equal(result.tmdbId, "1242898");
  assert.equal(calls.length, 1);
  assert.equal(resolver.getStats().tmdbExternalIdLookups, 1);
});


test("transient Kitsu mapping failures are not cached as non-anime results", async () => {
  let mappingCalls = 0;
  const resolver = createIdentifierResolver({
    fetchImpl: async url => {
      const parsed = new URL(url);
      assert.equal(parsed.hostname, "kitsu.io");
      assert.equal(parsed.pathname, "/api/edge/mappings");
      mappingCalls++;
      if (mappingCalls === 1) throw new Error("temporary Kitsu outage");
      return { ok: true, json: async () => ({
        data: [{
          id: "attack-on-titan",
          type: "mappings",
          attributes: { externalSite: "imdb", externalId: "tt2560140" },
          relationships: { item: { data: { id: "7442", type: "anime" } } }
        }],
        included: [
          { id: "7442", type: "anime" },
          { id: "mal", type: "mappings", attributes: {
            externalSite: "myanimelist/anime", externalId: "16498"
          } }
        ]
      }) };
    }
  });
  const input = {
    imdbId: "tt2560140", tmdbId: null, tvdbId: null, kitsuId: null,
    malId: null, anilistId: null, anidbId: null
  };

  const first = await resolver.resolve(input, "series");
  assert.equal(first.malId, null);
  assert.equal(resolver.getStats().lastOutcome, "lookup_incomplete_retryable");

  const second = await resolver.resolve(input, "series");
  assert.equal(second.kitsuId, "7442");
  assert.equal(second.malId, "16498");
  assert.equal(mappingCalls, 2);
});
