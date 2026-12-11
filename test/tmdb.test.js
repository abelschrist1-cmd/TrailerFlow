import test from "node:test";
import assert from "node:assert/strict";
import { createTmdbProvider } from "../src/providers/tmdb.js";

test("direct TMDB IDs resolve without an IMDb lookup and do not claim verified quality", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const value = String(url); calls.push(value);
    if (value.includes("/movie/603/videos")) return { ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "abcdefghijk", type: "Trailer", size: 720, official: true },
      { site: "YouTube", key: "lmnopqrstuv", type: "Trailer", size: 1080, official: false }
    ] }) };
    throw new Error("unexpected URL " + value);
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("/movie/603/videos"));
  assert.deepEqual(result.map(item => item.height), [0, 0]);
  assert.ok(result.every(item => item.fallback && !item.qualityVerified && item.title.includes("resolution unverified")));
});

test("TVDB IDs are mapped through TMDB before trailer lookup", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const value = String(url); calls.push(value);
    if (value.includes("/find/81189?external_source=tvdb_id")) return { ok: true, json: async () => ({ tv_results: [{ id: 1399 }] }) };
    if (value.includes("/tv/1399/videos")) return { ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "abcdefghijk", type: "Trailer", size: 1080, official: true }
    ] }) };
    throw new Error("unexpected URL " + value);
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tvdbId: "81189", type: "series", season: null });
  assert.equal(calls.length, 2); assert.equal(result[0].height, 0); assert.equal(result[0].fallback, true);
});

test("TMDB accepts unverified and non-official trailers but filters fan, clip and promo content", async () => {
  const fetchImpl = async url => {
    if (String(url).includes("/movie/603/videos")) return { ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "fanedit0001", type: "Trailer", name: "Fan Made Trailer", official: false },
      { site: "YouTube", key: "reacts00001", type: "Trailer", name: "Official Trailer Reaction", official: true },
      { site: "YouTube", key: "realtrail01", type: "Trailer", name: "Theatrical Trailer", official: false },
      { site: "YouTube", key: "teaser00001", type: "Teaser", name: "First Teaser", official: false },
      { site: "Vimeo", key: "vimeo000001", type: "Trailer", name: "Trailer", official: true },
      { site: "YouTube", key: "amvvideo001", type: "Trailer", name: "AMV Trailer", official: true },
      { site: "YouTube", key: "featurette1", type: "Trailer", name: "Behind the Scenes Featurette", official: true }
    ] }) };
    throw new Error("unexpected URL " + String(url));
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.deepEqual(result.map(item => item.ytId), ["realtrail01", "teaser00001"]);
  assert.ok(result.every(item => !item.qualityVerified));
});

test("TMDB rejects explicit SD, 480p, 360p and lower labels but keeps unknown quality", async () => {
  const fetchImpl = async url => {
    if (String(url).includes("/movie/603/videos")) return { ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "sdsource001", type: "Trailer", name: "Official Trailer SD", official: true },
      { site: "YouTube", key: "480source01", type: "Trailer", name: "Official Trailer 480p", official: true },
      { site: "YouTube", key: "360source01", type: "Trailer", name: "Trailer 360p", official: true },
      { site: "YouTube", key: "240source01", type: "Teaser", name: "Teaser 240p", official: true },
      { site: "YouTube", key: "unknownsrc1", type: "Trailer", name: "Official theatrical trailer", official: true },
      { site: "YouTube", key: "hdsource001", type: "Trailer", name: "Trailer 1080p", official: false }
    ] }) };
    throw new Error("unexpected URL " + String(url));
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.deepEqual(result.map(item => item.ytId), ["hdsource001", "unknownsrc1"]);
  assert.ok(result.every(item => item.height === 0 && !item.qualityVerified && item.title.includes("resolution unverified")));
});

test("TMDB scoring ranks explicit quality first, then official theatrical trailers and full trailers", async () => {
  const fetchImpl = async url => {
    if (String(url).includes("/movie/603/videos")) return { ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "unknownsrc1", type: "Trailer", name: "Official theatrical trailer", official: true },
      { site: "YouTube", key: "hdsource001", type: "Teaser", name: "1080p teaser", official: false },
      { site: "YouTube", key: "720source01", type: "Trailer", name: "720p trailer", official: true },
      { site: "YouTube", key: "officialsrc", type: "Trailer", name: "Official trailer", official: true }
    ] }) };
    throw new Error("unexpected URL " + String(url));
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.deepEqual(result.map(item => item.ytId), ["hdsource001", "720source01", "unknownsrc1", "officialsrc"]);
});

test("TMDB numeric size metadata is not treated as verified resolution", async () => {
  const fetchImpl = async url => {
    if (String(url).includes("/movie/603/videos")) return { ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "smallsize01", type: "Trailer", name: "Trailer", size: 480, official: true },
      { site: "YouTube", key: "bigsize0001", type: "Trailer", name: "Trailer", size: 1080, official: true }
    ] }) };
    throw new Error("unexpected URL " + String(url));
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.equal(result.length, 2);
  assert.ok(result.every(item => !item.qualityVerified && item.height === 0));
});

test("TMDB rejects malformed YouTube IDs before returning unusable streams", async () => {
  const fetchImpl = async url => {
    if (String(url).includes("/movie/603/videos")) return { ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "not-an-id", type: "Trailer", name: "Official trailer", official: true },
      { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Valid trailer", official: false }
    ] }) };
    throw new Error("unexpected URL " + String(url));
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.deepEqual(result.map(item => item.ytId), ["abcdefghijk"]);
});
