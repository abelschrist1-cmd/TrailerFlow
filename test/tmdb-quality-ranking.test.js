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
  assert.equal(result[1].height, 720);
});
