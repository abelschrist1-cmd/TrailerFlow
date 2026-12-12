import test from "node:test";
import assert from "node:assert/strict";
import { resolveTrailer } from "../src/matching/resolve.js";

const imdbStream = {
  name: "Trailer+ · IMDb",
  title: "IMDb · 1080p",
  url: "https://imdb.example/trailer.mp4",
  height: 1080,
  qualityVerified: true,
  cacheTtlSeconds: 900
};
const empty = async () => [];

function parsed(overrides = {}) {
  return {
    imdbId: "tt1234567", tmdbId: "603", tvdbId: null, kitsuId: null,
    malId: null, anilistId: null, anidbId: null, season: null, episode: null,
    ...overrides
  };
}

test("IMDb is first and stops the chain when a verified trailer is found", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return [imdbStream]; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } },
    kinoCheckProvider: { resolve: async () => { calls.push("KinoCheck"); return []; } }
  });
  assert.equal(result.source, "IMDb");
  assert.deepEqual(calls, ["IMDb"]);
  assert.equal(result.streams.length, 1);
});

test("TMDB is the first fallback after an empty IMDb result", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => {
      calls.push("TMDB");
      return [{ source: "TMDB", ytId: "tmdbfallback1", title: "TMDB official trailer" }];
    } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } },
    kinoCheckProvider: { resolve: async () => { calls.push("KinoCheck"); return []; } }
  });
  assert.equal(result.source, "TMDB");
  assert.deepEqual(calls, ["IMDb", "TMDB"]);
  assert.equal(result.streams[0].ytId, "tmdbfallback1");
});

test("confirmed anime reaches Tenrai only after both IMDb and TMDB fail", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed({ malId: "54492" }),
    type: "series",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { timeoutMs: 100, resolve: async ({ malId }) => {
      calls.push("Tenrai");
      assert.equal(malId, "54492");
      return [{ source: "Tenrai", ytId: "tenraianime01", title: "Anime trailer" }];
    } },
    kinoCheckProvider: { resolve: async () => { calls.push("KinoCheck"); return []; } }
  });
  assert.equal(result.source, "Tenrai");
  assert.deepEqual(calls, ["IMDb", "TMDB", "Tenrai"]);
  assert.equal(result.streams[0].ytId, "tenraianime01");
});

test("Tenrai is never queried for non-anime titles", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } },
    kinoCheckProvider: { resolve: async () => {
      calls.push("KinoCheck");
      return [{ source: "KinoCheck", ytId: "kinocheck01", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.deepEqual(calls, ["IMDb", "TMDB", "KinoCheck"]);
});

test("KinoCheck is the final fallback after IMDb, TMDB and anime-only Tenrai fail", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed({ malId: "16498" }),
    type: "series",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { timeoutMs: 100, resolve: async () => { calls.push("Tenrai"); return []; } },
    kinoCheckProvider: { resolve: async () => {
      calls.push("KinoCheck");
      return [{ source: "KinoCheck", ytId: "kinocheck02", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.deepEqual(calls, ["IMDb", "TMDB", "Tenrai", "KinoCheck"]);
});

test("provider exceptions do not prevent the next fallback from being tried", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); throw new Error("IMDb unavailable"); } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); throw new Error("TMDB unavailable"); } },
    kinoCheckProvider: { resolve: async () => {
      calls.push("KinoCheck");
      return [{ source: "KinoCheck", ytId: "kinocheck03", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.deepEqual(calls, ["IMDb", "TMDB", "KinoCheck"]);
});

test("KinoCheck retries with the exact TMDB ID when its IMDb lookup has no candidate", async () => {
  const requests = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: empty },
    tmdbProvider: { resolve: empty },
    kinoCheckProvider: { resolve: async ids => {
      requests.push({ ...ids });
      if (ids.imdbId) return [];
      return [{ source: "KinoCheck", ytId: "kinocheck04", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].imdbId, "tt1234567");
  assert.equal(requests[1].imdbId, null);
  assert.equal(requests[1].tmdbId, "603");
});

test("KinoCheck still retries the TMDB ID when its IMDb-ID request errors", async () => {
  const requests = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: empty },
    tmdbProvider: { resolve: empty },
    kinoCheckProvider: { resolve: async ids => {
      requests.push({ ...ids });
      if (ids.imdbId) throw new Error("IMDb-ID lookup failed");
      return [{ source: "KinoCheck", ytId: "kinocheck07", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.equal(result.streams[0].ytId, "kinocheck07");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].imdbId, null);
  assert.equal(requests[1].tmdbId, "603");
});

test("a successful provider returns exactly one stream and never mixes sources", async () => {
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: empty },
    tmdbProvider: { resolve: empty },
    kinoCheckProvider: { resolve: async () => [
      { source: "KinoCheck", ytId: "kinocheck05", title: "Official trailer" },
      { source: "KinoCheck", ytId: "kinocheck06", title: "Another trailer" }
    ] }
  });
  assert.equal(result.streams.length, 1);
  assert.equal(result.streams[0].ytId, "kinocheck05");
});
