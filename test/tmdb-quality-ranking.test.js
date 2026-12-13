import test from "node:test";
import assert from "node:assert/strict";
import { createTmdbProvider } from "../src/providers/tmdb.js";

test("TMDB chooses the highest observed eligible rendition, not the first API result", async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ results: [
    { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Official Trailer" },
    { site: "YouTube", key: "lmnopqrstuv", type: "Trailer", name: "Official Trailer" },
    { site: "YouTube", key: "mnopqrstuvw", type: "Trailer", name: "Official Trailer" }
  ] }) });
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl,
    inspectYoutube: async id => id === "abcdefghijk"
      ? { available: true, height: 720 }
      : id === "lmnopqrstuv"
        ? { available: true, height: 1080 }
        : { available: true, height: 480 }
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.deepEqual(result.map(item => item.ytId), ["lmnopqrstuv", "abcdefghijk"]);
  assert.equal(result[0].height, 1080);
  assert.equal(result[0].qualityVerified, true);
  assert.equal(result[0].resolutionVerified, true);
  assert.equal(result[1].height, 720);
  assert.equal(result[1].qualityVerified, true);
});


test("TMDB widens trailer languages and keeps geo-dependent candidates eligible", async () => {
  let requested;
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl: async url => {
      requested = new URL(url);
      return { ok: true, json: async () => ({ results: [
        { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Official Japanese Trailer", official: true }
      ] }) };
    },
    inspectYoutube: async () => ({ available: null, height: 0, reason: "GEO_RESTRICTED" })
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.equal(requested.searchParams.get("include_video_language"), "en-US,null,ja-JP");
  assert.deepEqual(result.map(item => item.ytId), ["abcdefghijk"]);
  assert.equal(result[0].resolutionVerified, false);
});


test("TMDB never exposes a title-derived resolution as verified metadata", async () => {
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Official 1080p Trailer" }
    ] }) }),
    inspectYoutube: async () => ({ available: null, height: 0, reason: "UNKNOWN" })
  });
  const [result] = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.equal(result.height, 0);
  assert.equal(result.resolutionHintHeight, 1080);
  assert.equal(result.qualityVerified, false);
  assert.equal(result.resolutionVerified, false);
  assert.match(result.title, /UNVERIFIED fallback/);
});

test("TMDB excludes observed sub-HD candidates rather than presenting them as HD", async () => {
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Official Trailer" },
      { site: "YouTube", key: "lmnopqrstuv", type: "Trailer", name: "Official 1080p Trailer" }
    ] }) }),
    inspectYoutube: async id => id === "abcdefghijk"
      ? { available: true, height: 480 }
      : { available: true, height: 720 }
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.deepEqual(result.map(item => item.ytId), ["lmnopqrstuv"]);
  assert.equal(result[0].qualityVerified, true);
});


test("verified HD outranks an unverified 4K title hint", async () => {
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Official 4K Trailer", official: true },
      { site: "YouTube", key: "lmnopqrstuv", type: "Trailer", name: "Official Trailer", official: true }
    ] }) }),
    inspectYoutube: async id => id === "abcdefghijk"
      ? { available: null, height: 0, reason: "UNKNOWN" }
      : { available: true, height: 720 }
  });
  const result = await provider.resolve({ tmdbId: "1396", type: "series", season: null });
  assert.equal(result[0].ytId, "lmnopqrstuv");
  assert.equal(result[0].qualityVerified, true);
  assert.equal(result[0].height, 720);
  assert.equal(result[1].ytId, "abcdefghijk");
  assert.equal(result[1].qualityVerified, false);
  assert.equal(result[1].height, 0);
  assert.match(result[1].title, /UNVERIFIED fallback/);
});
