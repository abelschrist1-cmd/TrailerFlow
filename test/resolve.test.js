import test from "node:test";
import assert from "node:assert/strict";
import { resolveTrailer } from "../src/matching/resolve.js";

const ids = () => ({
  imdbId: "tt1234567", tmdbId: "603", tvdbId: null,
  kitsuId: null, malId: null, anilistId: null, anidbId: null,
  season: null, episode: null
});
const empty = async () => [];

test("IMDb is always attempted first and wins with a playable direct file", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return [{
      source: "IMDb", url: "https://imdb-video.media-imdb.com/trailer.mp4",
      title: "Official Trailer · 1080p verified", height: 1080,
      qualityVerified: true, resolutionVerified: true
    }]; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } }
  });
  assert.equal(result.source, "IMDb");
  assert.deepEqual(calls, ["IMDb"]);
  assert.equal(result.streams.length, 1);
  assert.match(result.streams[0].url, /^https:\/\//);
});

test("IMDb no-result falls back to TMDB and returns one native YouTube stream", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => { calls.push("enrichment"); return value; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return [{
      source: "TMDB", ytId: "abcdefghijk", title: "Official Trailer"
    }]; } }
  });
  assert.equal(result.source, "TMDB");
  assert.deepEqual(calls, ["IMDb", "enrichment", "TMDB"]);
  assert.deepEqual(result.streams, [{
    name: "TrailerPlus · TMDB", title: "TMDB · Official Trailer", ytId: "abcdefghijk"
  }]);
});

test("anime reaches Tenrai only after IMDb and TMDB produce no playable result", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: ids(), type: "series",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => { calls.push("enrichment"); return { ...value, malId: "54492" }; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async ({ malId }) => {
      calls.push("Tenrai"); assert.equal(malId, "54492");
      return [{ source: "Tenrai", ytId: "abcdefghijk", title: "Anime trailer" }];
    } }
  });
  assert.equal(result.source, "Tenrai");
  assert.deepEqual(calls, ["IMDb", "enrichment", "TMDB", "Tenrai"]);
  assert.equal(result.streams[0].ytId, "abcdefghijk");
});

test("a playable TMDB result prevents Tenrai from being queried for anime", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: { ...ids(), malId: "16498" }, type: "series",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => value },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return [{
      source: "TMDB", ytId: "abcdefghijk", title: "Attack on Titan official trailer"
    }]; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } }
  });
  assert.equal(result.source, "TMDB");
  assert.deepEqual(calls, ["IMDb", "TMDB"]);
});

test("Attack on Titan MAL identity can reach Tenrai after both earlier providers fail", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: { ...ids(), malId: "16498" }, type: "series",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => value },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async ({ malId }) => {
      calls.push("Tenrai");
      assert.equal(malId, "16498");
      return [{ source: "Tenrai", ytId: "abcdefghijk", title: "Attack on Titan trailer" }];
    } }
  });
  assert.equal(result.source, "Tenrai");
  assert.deepEqual(calls, ["IMDb", "TMDB", "Tenrai"]);
});

test("Tenrai is never queried without a confirmed MAL anime ID", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => value },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } }
  });
  assert.equal(result.source, null);
  assert.deepEqual(calls, ["IMDb", "TMDB"]);
});

test("invalid YouTube IDs are not treated as playable and fallback continues", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return [{
      source: "IMDb", ytId: "not-a-youtube-id"
    }]; } },
    identifierResolver: { resolve: async value => value },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return [{
      source: "TMDB", ytId: "abcdefghijk", title: "Valid trailer"
    }]; } }
  });
  assert.equal(result.source, "TMDB");
  assert.deepEqual(calls, ["IMDb", "TMDB"]);
});

test("invalid URLs and non-HTTPS file links are rejected", async () => {
  const result = await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => [{ source: "IMDb", url: "javascript:alert(1)" }] },
    identifierResolver: { resolve: async value => value },
    tmdbProvider: { resolve: async () => [{ source: "TMDB", url: "http://example.com/trailer.mp4" }] }
  });
  assert.equal(result.source, null);
  assert.deepEqual(result.streams, []);
});

test("IMDb gets its attempt before identity enrichment on AIOMetadata IMDb-ID requests", async () => {
  const calls = [];
  await resolveTrailer({
    parsed: ids(), type: "series",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => { calls.push("IDs"); return value; } },
    tmdbProvider: { resolve: empty }
  });
  assert.deepEqual(calls, ["IMDb", "IDs"]);
});

test("non-anime titles never call Tenrai", async () => {
  const calls = [];
  await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => value },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } }
  });
  assert.deepEqual(calls, ["IMDb", "TMDB"]);
});


test("direct external IDs are enriched once and retain the full IMDb fallback budget", async () => {
  let imdbBudget = 0;
  let tmdbBudget = 0;
  const result = await resolveTrailer({
    parsed: {
      imdbId: null, tmdbId: "603", tvdbId: null, kitsuId: null,
      malId: null, anilistId: null, anidbId: null, season: null, episode: null
    },
    type: "movie",
    identifierResolver: { resolve: async value => ({ ...value, imdbId: "tt1234567" }) },
    imdbProvider: { resolve: async ({ timeoutMs }) => { imdbBudget = timeoutMs; return []; } },
    tmdbProvider: { resolve: async ({ timeoutMs }) => { tmdbBudget = timeoutMs; return []; } },
    deadlineMs: 5700
  });
  assert.equal(result.source, null);
  assert.ok(imdbBudget >= 1500, "IMDb should receive its full primary window after enrichment");
  assert.ok(tmdbBudget >= 2000, "TMDB should retain its expanded fallback window");
});
