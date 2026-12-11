import test from "node:test";
import assert from "node:assert/strict";
import { createYouTubeProvider, rankYouTubeSearchResults } from "../src/providers/youtube.js";

test("global YouTube search ranks relevant trailers and requests embeddable HD videos", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const parsed = new URL(String(url));
    calls.push(parsed);
    if (parsed.pathname.endsWith("/search")) {
      return { ok: true, json: async () => ({ items: [
        { id: { videoId: "abcdefghijk" }, snippet: { title: "Signal (2016) Official Trailer", channelTitle: "Studio Official" } },
        { id: { videoId: "zzzzzzzzzzz" }, snippet: { title: "Signal ending explained", channelTitle: "Review Channel" } }
      ] }) };
    }
    if (parsed.pathname.endsWith("/videos")) {
      return { ok: true, json: async () => ({ items: [
        { id: "abcdefghijk", snippet: { title: "Signal (2016) Official Trailer", channelTitle: "Studio Official" },
          contentDetails: { duration: "PT2M10S", definition: "hd" },
          status: { embeddable: true, privacyStatus: "public" } }
      ] }) };
    }
    throw new Error("Unexpected request " + parsed);
  };
  const provider = createYouTubeProvider({ apiKey: "test-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.searchTitle({ title: "Signal", year: "2016", type: "movie" });
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.equal(result[0].height, 0, "YouTube HD metadata must not be misrepresented as verified 1080p");
  assert.equal(result[0].fallback, true);
  assert.equal(result[0].quality, "hd-unverified");
  assert.equal(calls[0].searchParams.get("videoDefinition"), "high");
  assert.equal(calls[0].searchParams.get("videoEmbeddable"), "true");
  assert.equal(calls[0].searchParams.has("regionCode"), false, "search must not be limited to a country");
  assert.equal(calls[0].searchParams.has("videoDuration"), false, "short trailers must not be excluded");
});

test("irrelevant clips and fan edits are excluded from title search ranking", () => {
  const ranked = rankYouTubeSearchResults([
    { id: { videoId: "abcdefghijk" }, snippet: { title: "Signal official trailer", channelTitle: "Studio" } },
    { id: { videoId: "lmnopqrstuv" }, snippet: { title: "Signal ending explained review", channelTitle: "Reviews" } },
    { id: { videoId: "12345678901" }, snippet: { title: "Signal AMV fan made trailer", channelTitle: "Fan" } }
  ], "Signal");
  assert.deepEqual(ranked.map(item => item.id.videoId), ["abcdefghijk"]);
});

test("IMDb identity is resolved through TMDB before title-aware YouTube search", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const parsed = new URL(String(url));
    calls.push(parsed);
    if (parsed.hostname === "api.themoviedb.org" && parsed.pathname.includes("/find/tt1234567")) {
      return { ok: true, json: async () => ({ movie_results: [{ id: 603 }] }) };
    }
    if (parsed.hostname === "api.themoviedb.org" && parsed.pathname === "/3/movie/603") {
      return { ok: true, json: async () => ({ title: "Signal", release_date: "2016-01-01" }) };
    }
    if (parsed.hostname === "www.googleapis.com" && parsed.pathname.endsWith("/search")) {
      return { ok: true, json: async () => ({ items: [
        { id: { videoId: "abcdefghijk" }, snippet: { title: "Signal 2016 Official Trailer", channelTitle: "Studio" } }
      ] }) };
    }
    if (parsed.hostname === "www.googleapis.com" && parsed.pathname.endsWith("/videos")) {
      return { ok: true, json: async () => ({ items: [
        { id: "abcdefghijk", snippet: { title: "Signal 2016 Official Trailer", channelTitle: "Studio" },
          contentDetails: { duration: "PT2M", definition: "hd" }, status: { embeddable: true, privacyStatus: "public" } }
      ] }) };
    }
    throw new Error("Unexpected request " + parsed);
  };
  const provider = createYouTubeProvider({ apiKey: "yt-key", tmdbApiKey: "tmdb-key", timeoutMs: 1000, fetchImpl });
  const result = await provider.resolve({ imdbId: "tt1234567", type: "movie" });
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.ok(calls.some(url => url.hostname === "api.themoviedb.org"));
  assert.ok(calls.some(url => url.hostname === "www.googleapis.com"));
});

test("YouTube search is safely disabled without an API key", async () => {
  const provider = createYouTubeProvider({ tmdbApiKey: "tmdb-key" });
  assert.deepEqual(await provider.searchTitle({ title: "Signal" }), []);
});

test("daily search budget prevents exhausting the default YouTube API quota", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, json: async () => ({ items: [] }) };
  };
  const provider = createYouTubeProvider({ apiKey: "test-key", dailySearchLimit: 1, fetchImpl });
  await provider.searchTitle({ title: "Signal" });
  await provider.searchTitle({ title: "Another title" });
  assert.equal(calls, 1);
  assert.equal(provider.getQuotaStatus().remaining, 0);
});
