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
