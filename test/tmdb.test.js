import test from "node:test";
import assert from "node:assert/strict";
import { createTmdbProvider } from "../src/providers/tmdb.js";

test("direct TMDB IDs resolve without an IMDb lookup and do not claim verified quality", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const value = String(url);
    calls.push(value);
    if (value.includes("/movie/603/videos")) {
      return {
        ok: true,
        json: async () => ({ results: [
          { site: "YouTube", key: "abcdefghijk", type: "Trailer", size: 720, official: true },
          { site: "YouTube", key: "lmnopqrstuv", type: "Trailer", size: 1080, official: false }
        ] })
      };
    }
    throw new Error("unexpected URL " + value);
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("/movie/603/videos"));
  assert.deepEqual(result.map(item => item.height), [0, 0]);
  assert.ok(result.every(item => item.fallback === true));
  assert.ok(result.every(item => item.qualityVerified === false));
  assert.ok(result.every(item => item.title.includes("resolution unverified")));
});

test("TVDB IDs are mapped through TMDB before trailer lookup", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const value = String(url);
    calls.push(value);
    if (value.includes("/find/81189?external_source=tvdb_id")) {
      return { ok: true, json: async () => ({ tv_results: [{ id: 1399 }] }) };
    }
    if (value.includes("/tv/1399/videos")) {
      return { ok: true, json: async () => ({ results: [
        { site: "YouTube", key: "abcdefghijk", type: "Trailer", size: 1080, official: true }
      ] }) };
    }
    throw new Error("unexpected URL " + value);
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tvdbId: "81189", type: "series", season: null });
  assert.equal(calls.length, 2);
  assert.equal(result[0].height, 0);
  assert.equal(result[0].fallback, true);
});

test("TMDB accepts unverified and non-official trailers but filters obvious fan content", async () => {
  const fetchImpl = async url => {
    const value = String(url);
    if (value.includes("/movie/603/videos")) {
      return { ok: true, json: async () => ({ results: [
        { site: "YouTube", key: "fanedit12345", type: "Trailer", name: "Fan Made Trailer", official: false },
        { site: "YouTube", key: "reaction1234", type: "Trailer", name: "Official Trailer Reaction", official: true },
        { site: "YouTube", key: "realtrailer1", type: "Trailer", name: "Theatrical Trailer", official: false },
        { site: "YouTube", key: "teaser123456", type: "Teaser", name: "First Teaser", official: false },
        { site: "Vimeo", key: "vimeo123456", type: "Trailer", name: "Trailer", official: true },
        { site: "YouTube", key: "amvvideo1234", type: "Trailer", name: "AMV Trailer", official: true }
      ] }) };
    }
    throw new Error("unexpected URL " + value);
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.deepEqual(result.map(item => item.ytId), ["realtrailer1", "teaser123456"]);
  assert.ok(result.every(item => item.qualityVerified === false));
});

test("TMDB rejects explicit SD, 480p, 360p and lower labels but keeps unknown quality", async () => {
  const fetchImpl = async url => {
    if (String(url).includes("/movie/603/videos")) {
      return { ok: true, json: async () => ({ results: [
        { site: "YouTube", key: "sdsource001", type: "Trailer", name: "Official Trailer SD", official: true },
        { site: "YouTube", key: "480psource01", type: "Trailer", name: "Official Trailer 480p", official: true },
        { site: "YouTube", key: "360psource01", type: "Trailer", name: "Trailer 360p", official: true },
        { site: "YouTube", key: "240psource01", type: "Teaser", name: "Teaser 240p", official: true },
        { site: "YouTube", key: "unknownsrc01", type: "Trailer", name: "Official theatrical trailer", official: true },
        { site: "YouTube", key: "hdsource0001", type: "Trailer", name: "Trailer 1080p", official: false }
      ] }) };
    }
    throw new Error("unexpected URL " + String(url));
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.deepEqual(result.map(item => item.ytId), ["hdsource0001", "unknownsrc01"]);
  assert.ok(result.every(item => item.height === 0 && item.qualityVerified === false));
  assert.ok(result.every(item => item.title.includes("resolution unverified")));
});

test("TMDB ranks explicit quality hints first, then official uploads and full trailers", async () => {
  const fetchImpl = async url => {
    if (String(url).includes("/movie/603/videos")) {
      return { ok: true, json: async () => ({ results: [
        { site: "YouTube", key: "unknownsrc01", type: "Trailer", name: "Official theatrical trailer", official: true },
        { site: "YouTube", key: "hdsource0001", type: "Teaser", name: "1080p teaser", official: false },
        { site: "YouTube", key: "720psource01", type: "Trailer", name: "720p trailer", official: true },
        { site: "YouTube", key: "officialsrc01", type: "Trailer", name: "Official trailer", official: true }
      ] }) };
    }
    throw new Error("unexpected URL " + String(url));
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.deepEqual(result.map(item => item.ytId), ["hdsource0001", "720psource01", "unknownsrc01", "officialsrc01"]);
});

test("TMDB numeric size metadata is not treated as verified resolution", async () => {
  const fetchImpl = async url => {
    if (String(url).includes("/movie/603/videos")) {
      return { ok: true, json: async () => ({ results: [
        { site: "YouTube", key: "smallsize001", type: "Trailer", name: "Trailer", size: 480, official: true },
        { site: "YouTube", key: "bigsize00001", type: "Trailer", name: "Trailer", size: 1080, official: true }
      ] }) };
    }
    throw new Error("unexpected URL " + String(url));
  };
  const provider = createTmdbProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ tmdbId: "603", type: "movie", season: null });
  assert.equal(result.length, 2);
  assert.ok(result.every(item => item.qualityVerified === false && item.height === 0));
});
