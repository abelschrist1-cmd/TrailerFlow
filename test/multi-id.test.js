import test from "node:test";
import assert from "node:assert/strict";
import { resolveTrailer } from "../src/matching/resolve.js";

test("TMDB is tried before final KinoCheck fallback, which retries the second exact ID", async () => {
  const kinoCalls = [];
  let tmdbCalls = 0;
  const result = await resolveTrailer({
    parsed: {
      imdbId: "tt1234567", tmdbId: "603", tvdbId: "123",
      kitsuId: null, malId: null, anilistId: null, anidbId: null,
      season: null, episode: null
    },
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => [] },
    kinoCheckProvider: {
      timeoutMs: 100,
      resolve: async ids => {
        kinoCalls.push({ imdbId: ids.imdbId, tmdbId: ids.tmdbId });
        return ids.imdbId ? [] : [{
          source: "KinoCheck", name: "Trailer+ · KinoCheck",
          title: "Official Trailer", ytId: "abcdefghijk"
        }];
      }
    },
    tmdbProvider: { resolve: async () => { tmdbCalls++; return []; } },
    deadlineMs: 4800
  });
  assert.equal(result.source, "KinoCheck");
  assert.equal(result.streams[0].ytId, "abcdefghijk");
  assert.deepEqual(kinoCalls, [
    { imdbId: "tt1234567", tmdbId: "603" },
    { imdbId: null, tmdbId: "603" }
  ]);
  assert.equal(tmdbCalls, 1);
});

test("identifier enrichment feeds newly discovered IMDb ID to the primary provider", async () => {
  let imdbInput = null;
  let kinoCalls = 0;
  const result = await resolveTrailer({
    parsed: { imdbId: null, tmdbId: "378064", tvdbId: null, season: null, episode: null },
    type: "movie",
    identifierResolver: {
      resolve: async parsed => ({ ...parsed, imdbId: "tt5323662" })
    },
    imdbProvider: {
      timeoutMs: 100,
      resolve: async ({ imdbId }) => { imdbInput = imdbId; return []; }
    },
    kinoCheckProvider: { timeoutMs: 100, resolve: async () => {
      kinoCalls++;
      return [{ source: "KinoCheck", ytId: "abcdefghijk", name: "Trailer+ · KinoCheck", title: "Official Trailer" }];
    } },
    tmdbProvider: { resolve: async () => [] },
    deadlineMs: 4800
  });
  assert.equal(imdbInput, "tt5323662");
  assert.equal(kinoCalls, 1);
  assert.equal(result.source, "KinoCheck");
});
