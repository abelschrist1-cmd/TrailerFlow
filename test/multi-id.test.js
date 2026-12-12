import test from "node:test";
import assert from "node:assert/strict";
import { resolveTrailer } from "../src/matching/resolve.js";

test("IMDb is tried before enriching an incoming TMDB ID, then TMDB fallback receives enriched identity", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: {
      imdbId: null, tmdbId: "378064", tvdbId: null, kitsuId: null,
      malId: null, anilistId: null, anidbId: null, season: null, episode: null
    },
    type: "movie",
    identifierResolver: { resolve: async value => {
      calls.push("enrichment");
      return { ...value, imdbId: "tt5323662" };
    } },
    imdbProvider: { resolve: async ({ imdbId }) => {
      calls.push("IMDb:" + imdbId);
      return [];
    } },
    tmdbProvider: { resolve: async ({ tmdbId, imdbId }) => {
      calls.push("TMDB:" + tmdbId + ":" + imdbId);
      return [{ source: "TMDB", ytId: "abcdefghijk", title: "Trailer" }];
    } }
  });
  assert.equal(result.source, "TMDB");
  assert.deepEqual(calls, ["enrichment", "IMDb:tt5323662", "TMDB:378064:tt5323662"]);
});
