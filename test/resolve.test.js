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

test("a verified 1080p IMDb trailer wins and TMDB is never queried", async () => {
  let tmdbCalls = 0;
  let kinoCalls = 0;
  const result = await resolveTrailer({
    parsed: { imdbId: "tt1234567", tmdbId: null, tvdbId: null, season: null, episode: null },
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => [imdbStream] },
    kinoCheckProvider: { resolve: async () => { kinoCalls++; return []; } },
    tmdbProvider: { resolve: async () => { tmdbCalls++; return []; } }
  });
  assert.equal(result.source, "IMDb");
  assert.equal(result.cacheTtlSeconds, 900);
  assert.equal(result.streams.length, 1);
  assert.equal(result.streams[0].url, imdbStream.url);
  assert.equal(tmdbCalls, 0);
  assert.equal(kinoCalls, 0);
});

test("TMDB takes over with unverified-resolution candidates after IMDb fails strict HD", async () => {
  let tmdbCalls = 0;
  const result = await resolveTrailer({
    parsed: { imdbId: "tt1234567", tmdbId: null, tvdbId: null, season: null, episode: null },
    type: "movie",
    imdbProvider: {
      timeoutMs: 100,
      resolve: async () => [{ url: "https://imdb.example/sd.mp4", height: 480, qualityVerified: true }]
    },
    tmdbProvider: {
      resolve: async () => {
        tmdbCalls++;
        return [{
          name: "Trailer+ · TMDB",
          title: "Trailer · resolution unverified · Official upload",
          source: "TMDB",
          ytId: "tmdbfallback1",
          height: 1080,
          official: false,
          qualityVerified: false,
          resolutionVerified: false
        }];
      }
    }
  });
  assert.equal(result.source, "TMDB");
  assert.equal(tmdbCalls, 1);
  assert.deepEqual(result.streams.map(item => item.ytId), ["tmdbfallback1"]);
  assert.ok(!result.streams.some(item => item.url === "https://imdb.example/sd.mp4"));
});

test("TMDB is used directly when the caller supplies no IMDb ID", async () => {
  let imdbCalls = 0;
  let tmdbCalls = 0;
  const result = await resolveTrailer({
    parsed: { imdbId: null, tmdbId: "603", tvdbId: null, season: null, episode: null },
    type: "movie",
    imdbProvider: { resolve: async () => { imdbCalls++; return []; } },
    tmdbProvider: { resolve: async () => { tmdbCalls++; return [{ ytId: "directtmdb01", source: "TMDB", height: 0, qualityVerified: false }]; } }
  });
  assert.equal(imdbCalls, 0);
  assert.equal(tmdbCalls, 1);
  assert.equal(result.source, "TMDB");
  assert.equal(result.streams[0].ytId, "directtmdb01");
});

test("KinoCheck is tried after IMDb and before TMDB, and wins when it finds a trailer", async () => {
  let kinoCalls = 0;
  let tmdbCalls = 0;
  const result = await resolveTrailer({
    parsed: { imdbId: "tt1234567", tmdbId: "603", tvdbId: null, season: null, episode: null },
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => [] },
    kinoCheckProvider: {
      timeoutMs: 100,
      resolve: async () => {
        kinoCalls++;
        return [{
          source: "KinoCheck",
          name: "Trailer+ · KinoCheck",
          title: "KinoCheck · Official Trailer · 1080p observed",
          ytId: "abcdefghijk"
        }, {
          source: "KinoCheck",
          name: "Trailer+ · KinoCheck",
          title: "KinoCheck · Alternate",
          ytId: "lmnopqrstuv"
        }];
      }
    },
    tmdbProvider: { resolve: async () => { tmdbCalls++; return []; } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.equal(result.streams.length, 1);
  assert.equal(kinoCalls, 1);
  assert.equal(tmdbCalls, 0);
  assert.equal(result.streams[0].ytId, "abcdefghijk");
});

test("TMDB remains the final fallback when KinoCheck has no matching trailer", async () => {
  const result = await resolveTrailer({
    parsed: { imdbId: null, tmdbId: "603", tvdbId: null, season: null, episode: null },
    type: "movie",
    imdbProvider: { resolve: async () => [] },
    kinoCheckProvider: { resolve: async () => [] },
    tmdbProvider: {
      resolve: async () => [{ source: "TMDB", ytId: "tmdbfallback1", title: "Trailer" }]
    }
  });
  assert.equal(result.source, "TMDB");
  assert.equal(result.streams[0].ytId, "tmdbfallback1");
});


test("confirmed MAL anime uses Tenrai first and returns one trailer", async () => {
  let imdbCalls = 0;
  let kinoCalls = 0;
  let tmdbCalls = 0;
  const result = await resolveTrailer({
    parsed: { imdbId: "tt5323662", tmdbId: "378064", malId: "28851", season: null, episode: null },
    type: "movie",
    tenraiProvider: {
      timeoutMs: 100,
      resolve: async ({ malId }) => {
        assert.equal(malId, "28851");
        return [{ source: "Tenrai", ytId: "abcdefghijk", title: "Anime trailer", cacheTtlSeconds: 1800 }];
      }
    },
    imdbProvider: { resolve: async () => { imdbCalls++; return [imdbStream]; } },
    kinoCheckProvider: { resolve: async () => { kinoCalls++; return []; } },
    tmdbProvider: { resolve: async () => { tmdbCalls++; return []; } }
  });
  assert.equal(result.source, "Tenrai");
  assert.deepEqual(result.streams.map(item => item.ytId), ["abcdefghijk"]);
  assert.equal(imdbCalls, 0);
  assert.equal(kinoCalls, 0);
  assert.equal(tmdbCalls, 0);
});

test("non-anime titles never call Tenrai", async () => {
  let tenraiCalls = 0;
  const result = await resolveTrailer({
    parsed: { imdbId: "tt1234567", tmdbId: "603", malId: null, season: null, episode: null },
    type: "movie",
    tenraiProvider: { resolve: async () => { tenraiCalls++; return []; } },
    imdbProvider: { timeoutMs: 100, resolve: async () => [imdbStream] }
  });
  assert.equal(result.source, "IMDb");
  assert.equal(tenraiCalls, 0);
});


test("2.0 anime benchmarks route each known series to its own Tenrai identity", async () => {
  const benchmarks = [
    { title: "The Apothecary Diaries", imdbId: "tt26743760", malId: "54492" },
    { title: "Attack on Titan", imdbId: "tt2560140", malId: "16498" },
    { title: "Bleach", imdbId: "tt0434665", malId: "269" },
    { title: "Bleach: Thousand-Year Blood War", imdbId: "tt14986406", malId: "41467" }
  ];
  for (const benchmark of benchmarks) {
    let tenraiId = null;
    let imdbCalls = 0;
    const result = await resolveTrailer({
      parsed: {
        imdbId: benchmark.imdbId, tmdbId: null, tvdbId: null, kitsuId: null,
        malId: benchmark.malId, anilistId: null, anidbId: null,
        season: null, episode: null
      },
      type: "series",
      tenraiProvider: {
        timeoutMs: 100,
        resolve: async ({ malId }) => {
          tenraiId = malId;
          return [{ source: "Tenrai", ytId: "abcdefghijk", title: benchmark.title + " official trailer" }];
        }
      },
      imdbProvider: { timeoutMs: 100, resolve: async () => { imdbCalls++; return [imdbStream]; } },
      kinoCheckProvider: { resolve: async () => [] },
      tmdbProvider: { resolve: async () => [] }
    });
    assert.equal(tenraiId, benchmark.malId, benchmark.title + " must keep its exact MAL identity");
    assert.equal(result.source, "Tenrai", benchmark.title + " should prefer Tenrai");
    assert.equal(imdbCalls, 0, benchmark.title + " should not fall through after a valid Tenrai result");
    assert.equal(result.streams.length, 1);
  }
});
