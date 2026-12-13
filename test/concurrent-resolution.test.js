import test from "node:test";
import assert from "node:assert/strict";
import { resolveTrailer } from "../src/matching/resolve.js";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const ids = () => ({
  imdbId: "tt1234567", tmdbId: "603", tvdbId: null,
  kitsuId: null, malId: null, anilistId: null, anidbId: null,
  season: null, episode: null
});

test("IMDb and TMDB begin before identifier enrichment finishes", async () => {
  const events = [];
  let enrichmentFinishedAt = 0;
  const result = await resolveTrailer({
    parsed: ids(),
    type: "series",
    identifierResolver: {
      resolve: async value => {
        events.push("IDs:start");
        await delay(80);
        enrichmentFinishedAt = Date.now();
        events.push("IDs:done");
        return { ...value, malId: "16498" };
      }
    },
    imdbProvider: {
      resolve: async () => {
        events.push("IMDb:start");
        await delay(15);
        return [{ source: "IMDb", ytId: "aaaaaaaaaaa" }];
      }
    },
    tmdbProvider: {
      resolve: async () => {
        events.push("TMDB:start");
        await delay(10);
        return [{ source: "TMDB", ytId: "ccccccccccc" }];
      }
    },
    tenraiProvider: {
      resolve: async () => {
        events.push("Tenrai:start");
        return [{ source: "Tenrai", ytId: "bbbbbbbbbbb" }];
      }
    }
  });

  assert.ok(events.includes("IMDb:start"));
  assert.ok(events.includes("TMDB:start"));
  assert.ok(events.indexOf("IMDb:start") < events.indexOf("IDs:done"));
  assert.ok(events.indexOf("TMDB:start") < events.indexOf("IDs:done"));
  assert.ok(events.indexOf("Tenrai:start") > events.indexOf("IDs:done"));
  assert.deepEqual(result.streams.map(item => item.title.split(" ·")[0]), ["IMDb", "Tenrai", "TMDB"]);
  assert.ok(Date.now() >= enrichmentFinishedAt);
});

test("TMDB-only IDs start video lookup while exact IMDb mapping is pending", async () => {
  const events = [];
  const parsed = { ...ids(), imdbId: null };
  const result = await resolveTrailer({
    parsed,
    type: "movie",
    identifierResolver: {
      resolveImdbId: async value => {
        events.push("mapping:start");
        await delay(80);
        events.push("mapping:done");
        return { ...value, imdbId: "tt1234567" };
      },
      resolve: async value => value
    },
    imdbProvider: {
      resolve: async ({ imdbId }) => {
        events.push("IMDb:" + imdbId);
        return [{ source: "IMDb", ytId: "aaaaaaaaaaa" }];
      }
    },
    tmdbProvider: {
      resolve: async ({ tmdbId }) => {
        events.push("TMDB:" + tmdbId);
        return [{ source: "TMDB", ytId: "ccccccccccc" }];
      }
    }
  });

  assert.ok(events.indexOf("TMDB:603") < events.indexOf("mapping:done"));
  assert.ok(events.includes("IMDb:tt1234567"));
  assert.deepEqual(result.streams.map(item => item.title.split(" ·")[0]), ["IMDb", "TMDB"]);
});


test("anime-native IDs are enriched before TMDB receives a lookup request", async () => {
  const events = [];
  const result = await resolveTrailer({
    parsed: { imdbId: null, tmdbId: null, tvdbId: null, kitsuId: null, malId: "16498", anilistId: null, anidbId: null },
    type: "series",
    identifierResolver: {
      resolve: async value => {
        events.push("enrichment:start");
        await delay(20);
        events.push("enrichment:done");
        return { ...value, tmdbId: "1429" };
      }
    },
    imdbProvider: { resolve: async () => [] },
    tenraiProvider: { resolve: async () => [] },
    tmdbProvider: {
      resolve: async ({ tmdbId }) => {
        events.push("TMDB:" + tmdbId);
        return [{ source: "TMDB", ytId: "ccccccccccc" }];
      }
    }
  });
  assert.ok(events.indexOf("enrichment:done") < events.indexOf("TMDB:1429"));
  assert.equal(result.source, "TMDB");
});


test("TMDB retries with the exact ID discovered by anime enrichment after an empty IMDb lookup", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: { imdbId: "tt2560140", tmdbId: null, tvdbId: null, kitsuId: null, malId: null, anilistId: null, anidbId: null },
    type: "series",
    identifierResolver: {
      resolve: async value => {
        await delay(20);
        return { ...value, tmdbId: "1429", kitsuId: "7442", malId: "16498" };
      }
    },
    imdbProvider: { resolve: async () => [] },
    tenraiProvider: { resolve: async () => [] },
    tmdbProvider: {
      resolve: async ({ tmdbId, imdbId }) => {
        calls.push({ tmdbId: tmdbId || null, imdbId });
        return tmdbId === "1429"
          ? [{ source: "TMDB", ytId: "ccccccccccc", qualityVerified: true, height: 1080 }]
          : [];
      }
    }
  });
  assert.deepEqual(calls, [
    { tmdbId: null, imdbId: "tt2560140" },
    { tmdbId: "1429", imdbId: "tt2560140" }
  ]);
  assert.equal(result.source, "TMDB");
  assert.equal(result.streams[0].ytId, "ccccccccccc");
});


test("anime movie requests use the exact MAL identity for the Tenrai fallback", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: { imdbId: null, tmdbId: "movie-identifier", tvdbId: null, kitsuId: null, malId: null, anilistId: null, anidbId: null },
    type: "movie",
    identifierResolver: {
      resolveImdbId: async value => ({ ...value, imdbId: "tt1234567" }),
      resolve: async value => ({ ...value, kitsuId: "67890", malId: "12345" })
    },
    imdbProvider: { resolve: async () => [] },
    tenraiProvider: {
      resolve: async ({ malId, type }) => {
        calls.push("Tenrai:" + malId + ":" + type);
        return [{ source: "Tenrai", ytId: "bbbbbbbbbbb", title: "Anime movie trailer" }];
      }
    },
    tmdbProvider: { resolve: async () => [] }
  });
  assert.deepEqual(calls, ["Tenrai:12345:movie"]);
  assert.equal(result.source, "Tenrai");
  assert.equal(result.streams[0].ytId, "bbbbbbbbbbb");
});
