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
      title: "Official Trailer · 1080p verified", height: 1080, qualityVerified: true, resolutionVerified: true
    }]; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } }
  });
  assert.equal(result.source, "IMDb");
  assert.deepEqual([...calls].sort(), ["IMDb", "TMDB"]);
  assert.equal(result.streams.length, 1);
  assert.match(result.streams[0].url, /^https:\/\//);
});

test("IMDb cache TTL zero is preserved for near-expiry signed playback", async () => {
  const result = await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => [{
      source: "IMDb",
      url: "https://imdb-video.media-imdb.com/trailer.mp4?Expires=1800000300",
      title: "1080p verified",
      height: 1080,
      qualityVerified: true,
      resolutionVerified: true,
      cacheTtlSeconds: 0
    }] },
    tmdbProvider: { resolve: empty }
  });
  assert.equal(result.source, "IMDb");
  assert.equal(result.cacheTtlSeconds, 0);
  assert.equal(result.streams.length, 1);
});

test("regular titles use IMDb then TMDB", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => { calls.push("enrichment"); return value; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return [{ source: "TMDB", ytId: "abcdefghijk", title: "Official Trailer" }]; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } }
  });
  assert.equal(result.source, "TMDB");
  assert.deepEqual([...calls].sort(), ["IMDb", "TMDB", "enrichment"]);
  assert.deepEqual(result.streams, [{ name: "TrailerPlus · TMDB", title: "TMDB · Official Trailer", ytId: "abcdefghijk" }]);
});

test("confirmed anime uses IMDb then Tenrai then TMDB", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: ids(), type: "series",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => { calls.push("enrichment"); return { ...value, malId: "54492" }; } },
    tenraiProvider: { resolve: async ({ malId }) => { calls.push("Tenrai"); assert.equal(malId, "54492"); return [{ source: "Tenrai", ytId: "abcdefghijk", title: "Anime trailer" }]; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } }
  });
  assert.equal(result.source, "Tenrai");
  assert.deepEqual([...calls].sort(), ["IMDb", "TMDB", "Tenrai", "enrichment"]);
  assert.ok(calls.indexOf("enrichment") < calls.indexOf("Tenrai"));
  assert.equal(result.streams[0].ytId, "abcdefghijk");
});

test("a failed Tenrai anime lookup falls back to TMDB", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: { ...ids(), malId: "16498" }, type: "series",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => value },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return [{ source: "TMDB", ytId: "abcdefghijk" }]; } }
  });
  assert.equal(result.source, "TMDB");
  assert.deepEqual([...calls].sort(), ["IMDb", "TMDB", "Tenrai"]);
});

test("Tenrai is never queried without an exact MAL ID", async () => {
  const calls = [];
  await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => value },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } }
  });
  assert.deepEqual([...calls].sort(), ["IMDb", "TMDB"]);
});

test("IMDb ID enrichment starts concurrently and completes before anime fallback", async () => {
  const calls = [];
  await resolveTrailer({
    parsed: ids(), type: "series",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => { calls.push("IDs"); return { ...value, malId: "16498" }; } },
    tenraiProvider: { resolve: async ({ malId }) => { calls.push("Tenrai:" + malId); return []; } },
    tmdbProvider: { resolve: empty }
  });
  assert.deepEqual(calls, ["IDs", "IMDb", "Tenrai:16498"]);
});

test("direct external IDs are enriched once and retain the full IMDb fallback budget", async () => {
  let imdbBudget = 0, tmdbBudget = 0;
  await resolveTrailer({
    parsed: { imdbId: null, tmdbId: "603", tvdbId: null, kitsuId: null, malId: null, anilistId: null, anidbId: null, season: null, episode: null },
    type: "movie",
    identifierResolver: { resolve: async value => ({ ...value, imdbId: "tt1234567" }) },
    imdbProvider: { resolve: async ({ timeoutMs }) => { imdbBudget = timeoutMs; return []; } },
    tmdbProvider: { resolve: async ({ timeoutMs }) => { tmdbBudget = timeoutMs; return []; } },
    deadlineMs: 5700
  });
  assert.ok(imdbBudget >= 1500);
  assert.ok(tmdbBudget >= 2000);
});

test("invalid YouTube IDs and unsafe URLs do not become playable streams", async () => {
  const result = await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => [{ source: "IMDb", ytId: "bad" }] },
    identifierResolver: { resolve: async value => value },
    tmdbProvider: { resolve: async () => [{ source: "TMDB", url: "http://example.com/trailer.mp4" }] }
  });
  assert.equal(result.source, null);
  assert.deepEqual(result.streams, []);
});

test("regular titles receive the full IMDb and TMDB budget without reserving unused Tenrai time", async () => {
  let imdbBudget = 0, tmdbBudget = 0, tenraiCalls = 0;
  await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async ({ timeoutMs }) => { imdbBudget = timeoutMs; return []; } },
    identifierResolver: { resolve: async value => value },
    tmdbProvider: { resolve: async ({ timeoutMs }) => { tmdbBudget = timeoutMs; return []; } },
    tenraiProvider: { resolve: async () => { tenraiCalls++; return []; } },
    deadlineMs: 5700
  });
  assert.equal(imdbBudget, 2500);
  assert.equal(tmdbBudget, 2300);
  assert.equal(tenraiCalls, 0);
});

test("confirmed anime reserves a bounded Tenrai attempt while preserving TMDB fallback time", async () => {
  let imdbBudget = 0, tenraiBudget = 0, tmdbBudget = 0;
  await resolveTrailer({
    parsed: { ...ids(), malId: "16498" }, type: "series",
    imdbProvider: { resolve: async ({ timeoutMs }) => { imdbBudget = timeoutMs; return []; } },
    identifierResolver: { resolve: async value => value },
    tenraiProvider: { resolve: async ({ timeoutMs }) => { tenraiBudget = timeoutMs; return []; } },
    tmdbProvider: { resolve: async ({ timeoutMs }) => { tmdbBudget = timeoutMs; return []; } },
    deadlineMs: 5700
  });
  assert.equal(imdbBudget, 2500);
  assert.equal(tenraiBudget, 900);
  assert.equal(tmdbBudget, 2300);
});


test("an unavailable IMDb result continues through exact anime mapping, Tenrai, then TMDB", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: { ...ids(), tmdbId: null },
    type: "series",
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    identifierResolver: { resolve: async value => {
      calls.push("ID mapping");
      return { ...value, tmdbId: "1429", kitsuId: "7442", malId: "16498" };
    } },
    tenraiProvider: { resolve: async ({ malId }) => {
      calls.push("Tenrai " + malId);
      return [];
    } },
    tmdbProvider: { resolve: async ({ imdbId, tmdbId }) => {
      calls.push("TMDB " + imdbId + "/" + tmdbId);
      return [{ source: "TMDB", ytId: "abcdefghijk", title: "Regional fallback" }];
    } }
  });
  assert.ok(calls.includes("ID mapping"));
  assert.ok(calls.includes("IMDb"));
  assert.ok(calls.includes("Tenrai 16498"));
  assert.ok(calls.includes("TMDB tt1234567/null"));
  assert.ok(calls.indexOf("ID mapping") < calls.indexOf("Tenrai 16498"));
  assert.equal(result.source, "TMDB");
  assert.equal(result.streams[0].ytId, "abcdefghijk");
});


test("successful providers are returned as ordered IMDb, Tenrai, and TMDB choices", async () => {
  const result = await resolveTrailer({
    parsed: ids(), type: "series",
    imdbProvider: { resolve: async () => [{ source: "IMDb", ytId: "aaaaaaaaaaa", title: "IMDb official", height: 1080, qualityVerified: true }] },
    identifierResolver: { resolve: async value => ({ ...value, malId: "16498" }) },
    tenraiProvider: { resolve: async () => [{ source: "Tenrai", ytId: "bbbbbbbbbbb", title: "Tenrai anime" }] },
    tmdbProvider: { resolve: async () => [{ source: "TMDB", ytId: "ccccccccccc", title: "TMDB official" }] }
  });
  assert.deepEqual(result.streams.map(stream => stream.title.split(" ·")[0]), ["IMDb", "Tenrai", "TMDB"]);
  assert.deepEqual(result.streams.map(stream => stream.ytId), ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"]);
  assert.equal(result.streams.length, 3);
});


test("YouTube Global waits for exact ID enrichment and appends two distinct fallback choices", async () => {
  let seen = null;
  const result = await resolveTrailer({
    parsed: { ...ids(), tmdbId: null }, type: "movie",
    imdbProvider: { resolve: async () => [] },
    identifierResolver: { resolve: async value => ({ ...value, tmdbId: "603" }) },
    tmdbProvider: { resolve: async () => [] },
    youtubeSearchProvider: {
      resolve: async value => {
        seen = { ...value };
        return [
          { source: "YouTube Global", ytId: "ddddddddddd", title: "1080p verified official trailer" },
          { source: "YouTube Global", ytId: "eeeeeeeeeee", title: "720p verified alternate trailer" }
        ];
      }
    }
  });
  assert.equal(seen.tmdbId, "603");
  assert.deepEqual(result.streams.map(item => item.ytId), ["ddddddddddd", "eeeeeeeeeee"]);
  assert.deepEqual(result.streams.map(item => item.title.split(" ·")[0]), ["YouTube Global", "YouTube Global"]);
  assert.equal(result.source, "YouTube Global");
});

test("duplicate trailer IDs across providers are returned only once", async () => {
  const result = await resolveTrailer({
    parsed: ids(), type: "series",
    imdbProvider: { resolve: async () => [{ source: "IMDb", ytId: "aaaaaaaaaaa", height: 1080, qualityVerified: true }] },
    identifierResolver: { resolve: async value => ({ ...value, malId: "16498" }) },
    tenraiProvider: { resolve: async () => [{ source: "Tenrai", ytId: "aaaaaaaaaaa" }] },
    tmdbProvider: { resolve: async () => [{ source: "TMDB", ytId: "ccccccccccc" }] }
  });
  assert.deepEqual(result.streams.map(stream => stream.ytId), ["aaaaaaaaaaa", "ccccccccccc"]);
  assert.deepEqual(result.streams.map(stream => stream.title.split(" ·")[0]), ["IMDb", "TMDB"]);
});

test("regular titles never receive a Tenrai choice but still receive TMDB backup after IMDb", async () => {
  const result = await resolveTrailer({
    parsed: ids(), type: "movie",
    imdbProvider: { resolve: async () => [{ source: "IMDb", ytId: "aaaaaaaaaaa", height: 1080, qualityVerified: true }] },
    identifierResolver: { resolve: async value => value },
    tenraiProvider: { resolve: async () => [{ source: "Tenrai", ytId: "bbbbbbbbbbb" }] },
    tmdbProvider: { resolve: async () => [{ source: "TMDB", ytId: "ccccccccccc" }] }
  });
  assert.deepEqual(result.streams.map(stream => stream.title.split(" ·")[0]), ["IMDb", "TMDB"]);
});

test("TMDB-only metadata IDs are translated to IMDb before the primary trailer lookup", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: { imdbId: null, tmdbId: "1242898", tvdbId: null, kitsuId: null, malId: null, anilistId: null, anidbId: null, season: null, episode: null },
    type: "movie",
    identifierResolver: {
      resolveImdbId: async value => { calls.push("TMDB external IDs"); return { ...value, imdbId: "tt1234567" }; },
      resolve: async value => { calls.push("full enrichment"); return value; }
    },
    imdbProvider: { resolve: async value => { calls.push("IMDb " + value.imdbId); return [{ source: "IMDb", ytId: "abcdefghijk", title: "Clayface trailer" }]; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB videos"); return []; } }
  });
  assert.ok(calls.includes("TMDB external IDs"));
  assert.ok(calls.includes("IMDb tt1234567"));
  assert.ok(calls.includes("full enrichment"));
  assert.ok(calls.includes("TMDB videos"));
  assert.ok(calls.indexOf("TMDB external IDs") < calls.indexOf("IMDb tt1234567"));
  assert.equal(result.source, "IMDb");
  assert.equal(result.streams[0].ytId, "abcdefghijk");
});
