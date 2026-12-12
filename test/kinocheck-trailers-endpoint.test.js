import test from "node:test";
import assert from "node:assert/strict";
import { createKinoCheckProvider } from "../src/providers/kinocheck.js";

test("KinoCheck uses its exact-ID trailers endpoint when the entity record has no candidates", async () => {
  const calls = [];
  const provider = createKinoCheckProvider({
    timeoutMs: 1800,
    fetchImpl: async url => {
      const parsed = new URL(url);
      calls.push(parsed);
      if (parsed.pathname === "/movies") {
        return { ok: true, status: 200, json: async () => ({
          imdb_id: "tt1234567", tmdb_id: 603, title: "The Matrix",
          trailer: null, videos: []
        }) };
      }
      if (parsed.pathname === "/trailers") {
        return { ok: true, status: 200, json: async () => [{
          youtube_video_id: "abcdefghijk",
          title: "Official Trailer",
          categories: ["Trailer"],
          views: 10000,
          resource: { type: "movie", imdb_id: "tt1234567", tmdb_id: 603 }
        }] };
      }
      throw new Error("Unexpected URL " + parsed.href);
    },
    inspectYoutube: async () => ({ available: true, height: 1080 })
  });
  const result = await provider.resolve({
    imdbId: "tt1234567", tmdbId: "603", type: "movie"
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].source, "KinoCheck");
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.ok(calls.some(url => url.pathname === "/trailers" && url.searchParams.get("imdb_id") === "tt1234567"));
  assert.equal(provider.getStats().diagnostics.trailerEndpointFallbacks, 1);
});
