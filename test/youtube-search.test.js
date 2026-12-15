import test from "node:test";
import assert from "node:assert/strict";
import { createYoutubeSearchProvider, regionAllowsVideo, scoreTitleMatch } from "../src/providers/youtube-search.js";

function fakeResponse(payload) {
  return { ok: true, json: async () => payload };
}

function searchItem(id, title, channelTitle = "Warner Bros. Pictures", description = "Official movie trailer") {
  return {
    id: { kind: "youtube#video", videoId: id },
    snippet: { title, channelTitle, description, publishedAt: "2025-01-10T00:00:00Z" }
  };
}

function videoItem(id, overrides = {}) {
  return {
    id,
    snippet: {
      title: "The Batman - Official Trailer",
      description: "The Batman 2022 official trailer",
      channelTitle: "Warner Bros. Pictures",
      publishedAt: "2025-01-10T00:00:00Z"
    },
    contentDetails: {
      duration: "PT2M45S",
      definition: "hd",
      ...(overrides.contentDetails || {})
    },
    status: { embeddable: true, ...(overrides.status || {}) }
  };
}

test("canonical title matching rejects sequel and review title mismatches", () => {
  assert.ok(scoreTitleMatch("The Batman", "The Batman - Official Trailer") >= 70);
  assert.equal(scoreTitleMatch("The Batman", "Batman v Superman - Official Trailer"), 0);
  assert.equal(scoreTitleMatch("The Batman", "Batman Returns - Official Trailer"), 0);
  assert.ok(scoreTitleMatch("Dune: Part Two", "Dune Part Two - Official Trailer") >= 70);
  assert.equal(scoreTitleMatch("Dune: Part Two", "Dune Part Three - Official Trailer"), 0);
  assert.equal(scoreTitleMatch("A Silent Voice", "Official Trailer", "A Silent Voice official trailer"), 0);
  assert.ok(scoreTitleMatch("A Silent Voice", "A Silent Voice - Official Trailer") >= 70);
  assert.equal(scoreTitleMatch("The Batman", "Movie Review: The Batman"), 0);
});

test("region restrictions are checked against the configured playback country", () => {
  assert.equal(regionAllowsVideo({ blocked: ["RO", "HU"] }, "RO"), false);
  assert.equal(regionAllowsVideo({ allowed: ["US", "GB"] }, "RO"), false);
  assert.equal(regionAllowsVideo({ allowed: ["RO", "GB"] }, "RO"), true);
  assert.equal(regionAllowsVideo(null, "RO"), true);
});

test("regional search uses official title identity and verified HD playback", async () => {
  const calls = [];
  const provider = createYoutubeSearchProvider({
    youtubeApiKey: "youtube-test-key",
    tmdbApiKey: "tmdb-test-key",
    dailySearchLimit: 10,
    regionCode: "RO",
    fetchImpl: async url => {
      const parsed = new URL(url);
      calls.push(parsed);
      if (parsed.hostname === "api.themoviedb.org") {
        assert.equal(parsed.pathname, "/3/movie/603");
        return fakeResponse({
          id: 603, title: "The Batman", original_title: "The Batman",
          release_date: "2022-03-01",
          production_companies: [{ name: "Warner Bros. Pictures" }]
        });
      }
      if (parsed.pathname.endsWith("/search")) {
        assert.equal(parsed.searchParams.get("regionCode"), "RO");
        assert.equal(parsed.searchParams.get("videoDefinition"), "high");
        assert.equal(parsed.searchParams.get("videoEmbeddable"), "true");
        return fakeResponse({ items: [searchItem("abcdefghijk", "The Batman - Official Trailer")] });
      }
      if (parsed.pathname.endsWith("/videos")) {
        return fakeResponse({ items: [videoItem("abcdefghijk")] });
      }
      throw new Error("Unexpected request " + parsed.href);
    },
    inspectYoutube: async () => ({ available: true, height: 1080 })
  });

  const results = await provider.resolve({
    type: "movie", tmdbId: "603", timeoutMs: 2000
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].ytId, "abcdefghijk");
  assert.equal(results[0].source, "YouTube Global");
  assert.match(results[0].title, /1080p verified/);
  assert.equal(calls.filter(url => url.pathname.endsWith("/search")).length, 1);
  assert.equal(provider.getStats().regionalSearches, 1);
});

test("worldwide fallback is tried after regional results are unavailable and is target-region checked", async () => {
  const searches = [];
  const provider = createYoutubeSearchProvider({
    youtubeApiKey: "youtube-test-key",
    tmdbApiKey: "tmdb-test-key",
    dailySearchLimit: 10,
    regionCode: "RO",
    fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.hostname === "api.themoviedb.org") {
        return fakeResponse({
          id: 603, title: "The Batman", original_title: "The Batman",
          release_date: "2022-03-01", production_companies: []
        });
      }
      if (parsed.pathname.endsWith("/search")) {
        searches.push(parsed.searchParams.get("regionCode"));
        return fakeResponse({
          items: searches.length === 1 ? [] : [searchItem("abcdefghijk", "The Batman - Official Trailer")]
        });
      }
      if (parsed.pathname.endsWith("/videos")) {
        return fakeResponse({ items: [videoItem("abcdefghijk")] });
      }
      throw new Error("Unexpected request " + parsed.href);
    },
    inspectYoutube: async (id, options) => {
      assert.equal(options.regionCode, "RO");
      return { available: true, height: 720 };
    }
  });

  const results = await provider.resolve({ type: "movie", tmdbId: "603", timeoutMs: 2200 });
  assert.deepEqual(searches, ["RO", null]);
  assert.equal(results.length, 1);
  assert.match(results[0].title, /720p verified/);
  assert.equal(provider.getStats().worldwideSearches, 1);
  assert.equal(provider.getStats().searchesToday, 2);
});

test("worldwide candidates blocked in the target country are rejected", async () => {
  const provider = createYoutubeSearchProvider({
    youtubeApiKey: "youtube-test-key",
    tmdbApiKey: "tmdb-test-key",
    dailySearchLimit: 10,
    regionCode: "RO",
    fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.hostname === "api.themoviedb.org") {
        return fakeResponse({ id: 603, title: "The Batman", original_title: "The Batman", release_date: "2022-03-01" });
      }
      if (parsed.pathname.endsWith("/search")) {
        return fakeResponse({ items: [searchItem("abcdefghijk", "The Batman - Official Trailer")] });
      }
      if (parsed.pathname.endsWith("/videos")) {
        return fakeResponse({ items: [videoItem("abcdefghijk")] });
      }
      throw new Error("Unexpected request");
    },
    inspectYoutube: async () => ({ available: false, reason: "GEO_RESTRICTED" })
  });
  const results = await provider.resolve({ type: "movie", tmdbId: "603" });
  assert.deepEqual(results, []);
});

test("daily search cap prevents more API search calls after the configured quota", async () => {
  let searchCalls = 0;
  const provider = createYoutubeSearchProvider({
    youtubeApiKey: "youtube-test-key",
    tmdbApiKey: "tmdb-test-key",
    dailySearchLimit: 1,
    regionCode: "RO",
    fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.hostname === "api.themoviedb.org") {
        return fakeResponse({ id: 603, title: "The Batman", release_date: "2022-03-01" });
      }
      if (parsed.pathname.endsWith("/search")) {
        searchCalls++;
        return fakeResponse({ items: [] });
      }
      throw new Error("Unexpected request");
    }
  });
  const results = await provider.resolve({ type: "movie", tmdbId: "603" });
  assert.deepEqual(results, []);
  assert.equal(searchCalls, 1);
  assert.equal(provider.getStats().quotaBlocked, 1);
});

test("missing API credentials disable global search without breaking other providers", async () => {
  const provider = createYoutubeSearchProvider({ tmdbApiKey: "tmdb-test-key" });
  assert.deepEqual(await provider.resolve({ type: "movie", tmdbId: "603" }), []);
  assert.equal(provider.getStats().lastOutcome, "youtube_api_key_missing");
});
