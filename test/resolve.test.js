import test from "node:test";
import assert from "node:assert/strict";
import { resolveTrailer } from "../src/matching/resolve.js";

const imdbStream = {
  name: "TrailerFlow · IMDb",
  title: "IMDb · 1080p",
  url: "https://imdb.example/trailer.mp4",
  height: 1080,
  qualityVerified: true,
  cacheTtlSeconds: 900
};

test("a verified 1080p IMDb trailer wins and TMDB is never queried", async () => {
  let tmdbCalls = 0;
  const result = await resolveTrailer({
    parsed: { imdbId: "tt1234567", tmdbId: null, tvdbId: null, season: null, episode: null },
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => [imdbStream] },
    tmdbProvider: { resolve: async () => { tmdbCalls++; return []; } }
  });
  assert.equal(result.source, "IMDb");
  assert.equal(result.cacheTtlSeconds, 900);
  assert.equal(result.streams.length, 1);
  assert.equal(result.streams[0].url, imdbStream.url);
  assert.equal(tmdbCalls, 0);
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
          name: "TrailerFlow · TMDB",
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
