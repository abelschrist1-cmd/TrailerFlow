import test from "node:test";
import assert from "node:assert/strict";
import { createYouTubeProvider, rankYouTubeSearchResults, has1080pFormat } from "../src/providers/youtube.js";

function fakeClient({ height = 1080, title = "Signal (2016) Official Trailer", channel = "Signal Studio Official", verified = true } = {}) {
  const video = { id: "abcdefghijk", title: { text: title }, author: { name: channel, is_verified: verified } };
  return {
    async search() { return { videos: [video] }; },
    async getBasicInfo() {
      return {
        basic_info: { title, author: { name: channel, is_verified: verified }, upload_date: "2016-01-01" },
        streaming_data: { adaptive_formats: [{ height, mime_type: "video/mp4" }] }
      };
    }
  };
}

test("actual 1080p format metadata qualifies a credible official trailer", async () => {
  const provider = createYouTubeProvider({ clientFactory: async () => fakeClient() });
  const result = await provider.searchTitle({ title: "Signal", year: "2016" });
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.equal(result[0].height, 1080);
  assert.equal(result[0].fallback, false);
  assert.equal(result[0].quality, "1080p-verified-available");
});

test("720p is rejected even when the title and channel look official", async () => {
  const provider = createYouTubeProvider({ clientFactory: async () => fakeClient({ height: 720 }) });
  assert.deepEqual(await provider.searchTitle({ title: "Signal" }), []);
});

test("unverified or unofficial channel candidates are rejected", async () => {
  const provider = createYouTubeProvider({ clientFactory: async () => fakeClient({ channel: "Random Uploads", verified: false }) });
  assert.deepEqual(await provider.searchTitle({ title: "Signal" }), []);
});

test("reactions, recaps, fan edits and non-trailer videos are filtered", () => {
  const ranked = rankYouTubeSearchResults([
    { id: "a", title: { text: "Signal Official Trailer" }, author: { name: "Signal Studio Official" } },
    { id: "b", title: { text: "Signal ending explained Official Trailer" }, author: { name: "Signal Studio Official" } },
    { id: "c", title: { text: "Signal fan made trailer" }, author: { name: "Signal Studio Official" } },
    { id: "d", title: { text: "Signal Official Trailer Reaction" }, author: { name: "Signal Studio Official" } }
  ], "Signal");
  assert.deepEqual(ranked.map(item => item.video.id), ["a"]);
});

test("old genuine trailers remain eligible when their available format is 1080p", async () => {
  const provider = createYouTubeProvider({ clientFactory: async () => fakeClient({ title: "Signal (1996) Official Trailer" }) });
  const result = await provider.searchTitle({ title: "Signal", year: "1996" });
  assert.equal(result.length, 1);
  assert.equal(result[0].height, 1080);
});

test("format inspection rejects missing or SD-only stream metadata", () => {
  assert.equal(has1080pFormat(null), false);
  assert.equal(has1080pFormat({ adaptive_formats: [{ height: 720, mime_type: "video/mp4" }] }), false);
  assert.equal(has1080pFormat({ formats: [{ height: 1080, mime_type: "video/mp4" }] }), true);
  assert.equal(has1080pFormat({ adaptive_formats: [{ height: 1080, mime_type: "audio/mp4" }] }), false);
});

test("IMDb identity is resolved through TMDB before title-aware YouTube search", async () => {
  const fetchImpl = async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname.includes("/find/tt1234567")) {
      return { ok: true, json: async () => ({ movie_results: [{ id: 603 }] }) };
    }
    if (parsed.pathname === "/3/movie/603") {
      return { ok: true, json: async () => ({ title: "Signal", release_date: "2016-01-01", production_companies: [{ name: "Signal Studio" }] }) };
    }
    throw new Error("Unexpected request " + parsed);
  };
  const provider = createYouTubeProvider({
    tmdbApiKey: "tmdb-key",
    fetchImpl,
    clientFactory: async () => fakeClient({ channel: "Signal Studio Official" })
  });
  const result = await provider.resolve({ imdbId: "tt1234567", type: "movie" });
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
});
