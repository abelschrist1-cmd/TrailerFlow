import test from "node:test";
import assert from "node:assert/strict";
import { createTmdbProvider } from "../src/providers/tmdb.js";

test("direct TMDB IDs resolve without an IMDb lookup", async () => {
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
  assert.match(calls[0], /movie\/603\/videos/);
  assert.deepEqual(result.map(item => item.height), [0, 0]);
  assert.ok(result.every(item => item.fallback === true));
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
  assert.match(result[0].title, /resolution unverified/);
});
