import test from "node:test";
import assert from "node:assert/strict";
import {
  createYouTubeProvider,
  rankYouTubeSearchResults,
  has1080pFormat,
  has720pFormat,
  highestVerifiedHeight
} from "../src/providers/youtube.js";

function fakeClient({
  height = 1080,
  title = "Signal (2016) Official Trailer",
  channel = "Signal Studio Official",
  verified = true,
  searchError = null,
  inspectionError = null
} = {}) {
  const video = { id: "abcdefghijk", title: { text: title }, author: { name: channel, is_verified: verified } };
  return {
    async search() {
      if (searchError) throw searchError;
      return { videos: [video] };
    },
    async getBasicInfo() {
      if (inspectionError) throw inspectionError;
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
  assert.equal(result[0].qualityVerified, true);
  assert.equal(result[0].quality, "1080p-verified-available");
});

test("720p is a verified fallback when no 1080p rendition exists", async () => {
  const provider = createYouTubeProvider({ clientFactory: async () => fakeClient({ height: 720 }) });
  const result = await provider.searchTitle({ title: "Signal" });
  assert.equal(result.length, 1);
  assert.equal(result[0].height, 720);
  assert.equal(result[0].fallback, true);
  assert.equal(result[0].qualityVerified, true);
  assert.equal(result[0].quality, "720p-verified-fallback");
});

test("SD and unknown format metadata never qualify", async () => {
  for (const height of [480, 360, 0]) {
    const provider = createYouTubeProvider({ clientFactory: async () => fakeClient({ height }) });
    assert.deepEqual(await provider.searchTitle({ title: "Signal" }), []);
  }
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

test("format helpers distinguish verified HD from SD and audio-only formats", () => {
  assert.equal(has1080pFormat(null), false);
  assert.equal(has720pFormat(null), false);
  assert.equal(has720pFormat({ adaptive_formats: [{ height: 720, mime_type: "video/mp4" }] }), true);
  assert.equal(has1080pFormat({ formats: [{ height: 1080, mime_type: "video/mp4" }] }), true);
  assert.equal(has720pFormat({ adaptive_formats: [{ height: 1080, mime_type: "audio/mp4" }] }), false);
  assert.equal(highestVerifiedHeight({ adaptive_formats: [{ quality_label: "720p", mime_type: "video/mp4" }] }), 720);
});

test("diagnostics identify successful stages and the selected fallback tier", async () => {
  const provider = createYouTubeProvider({ clientFactory: async () => fakeClient({ height: 720 }) });
  const { results, diagnostics } = await provider.searchTitleDetailed({ title: "Signal", year: "2016" });
  assert.equal(results.length, 1);
  assert.equal(diagnostics.searchQueries, 5);
  assert.equal(diagnostics.successfulSearches, 3);
  assert.equal(diagnostics.uniqueVideosFound, 1);
  assert.equal(diagnostics.titleTrailerMatches, 1);
  assert.equal(diagnostics.trustedChannelMatches, 1);
  assert.equal(diagnostics.formatInspectionSucceeded, 1);
  assert.equal(diagnostics.verified720p, 1);
  assert.equal(diagnostics.returnedQuality, "720p-fallback");
});

test("diagnostics expose YouTube search failures instead of silently returning an empty list", async () => {
  const provider = createYouTubeProvider({
    clientFactory: async () => fakeClient({ searchError: new Error("YouTube blocked request") })
  });
  const { results, diagnostics } = await provider.searchTitleDetailed({ title: "Signal" });
  assert.deepEqual(results, []);
  assert.equal(diagnostics.searchFailure, true);
  assert.equal(diagnostics.searchErrors.length, 5);
});

test("diagnostics count format-inspection failures", async () => {
  const provider = createYouTubeProvider({
    clientFactory: async () => fakeClient({ inspectionError: new Error("format endpoint unavailable") })
  });
  const { results, diagnostics } = await provider.searchTitleDetailed({ title: "Signal" });
  assert.deepEqual(results, []);
  assert.equal(diagnostics.rejected.inspectionError, 1);
});


test("manual title diagnostics enrich title and channel matching from TMDB", async () => {
  const fetchImpl = async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/3/search/movie") {
      return { ok: true, json: async () => ({
        results: [{ id: 603, title: "Signal", release_date: "2016-01-01" }]
      }) };
    }
    if (parsed.pathname === "/3/movie/603") {
      return { ok: true, json: async () => ({
        title: "Signal",
        release_date: "2016-01-01",
        production_companies: [{ name: "Signal Studio" }]
      }) };
    }
    throw new Error("Unexpected request " + parsed);
  };
  const provider = createYouTubeProvider({
    tmdbApiKey: "tmdb-key",
    fetchImpl,
    clientFactory: async () => fakeClient({ channel: "Signal Studio Official", verified: false })
  });
  const { results, diagnostics } = await provider.searchTitleDetailed({
    title: "Signal", year: "2016", type: "movie"
  });
  assert.equal(diagnostics.identityResolved, true);
  assert.equal(diagnostics.canonicalTitle, "Signal");
  assert.equal(diagnostics.productionCompanyCount, 1);
  assert.equal(results.length, 1);
  assert.equal(results[0].channel, "Signal Studio Official");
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

test("recognized anime distributor channels can reach format verification", async () => {
  const provider = createYouTubeProvider({
    clientFactory: async () => fakeClient({
      title: "I Want to Eat Your Pancreas Official Trailer",
      channel: "TOHO animation チャンネル",
      verified: false,
      height: 1080
    })
  });
  const { results, diagnostics } = await provider.searchTitleDetailed({
    title: "I Want to Eat Your Pancreas", year: "2018", type: "movie"
  });
  assert.equal(diagnostics.trustedChannelMatches, 1);
  assert.equal(diagnostics.candidatesInspected, 1);
  assert.equal(diagnostics.formatInspectionSucceeded, 1);
  assert.equal(diagnostics.verified1080p, 1);
  assert.equal(results.length, 1);
  assert.equal(results[0].height, 1080);
});

test("untrusted-channel diagnostics show the rejected title and channel", async () => {
  const provider = createYouTubeProvider({
    clientFactory: async () => fakeClient({
      title: "Signal Official Trailer",
      channel: "Random Anime Uploads",
      verified: false
    })
  });
  const { results, diagnostics } = await provider.searchTitleDetailed({ title: "Signal" });
  assert.deepEqual(results, []);
  assert.equal(diagnostics.rejected.untrustedChannel, 1);
  assert.deepEqual(diagnostics.rejectedSamples[0], {
    title: "Signal Official Trailer",
    channel: "Random Anime Uploads",
    reason: "unrecognizedChannel"
  });
});


test("format-unavailable diagnostics identify the candidate and player state", async () => {
  const video = {
    id: "formatmiss01",
    title: { text: "Signal Official Trailer" },
    author: { name: "Signal Studio Official", is_verified: true }
  };
  const provider = createYouTubeProvider({
    clientFactory: async () => ({
      async search() { return { videos: [video] }; },
      async getBasicInfo() {
        return {
          basic_info: { title: "Signal Official Trailer" },
          playability_status: { status: "ERROR", reason: "Video unavailable" }
        };
      }
    })
  });
  const { results, diagnostics } = await provider.searchTitleDetailed({ title: "Signal" });
  assert.deepEqual(results, []);
  assert.equal(diagnostics.rejected.formatUnavailable, 1);
  assert.equal(diagnostics.formatUnavailableSamples[0].videoId, "formatmiss01");
  assert.equal(diagnostics.formatUnavailableSamples[0].playabilityStatus, "ERROR");
  assert.ok(diagnostics.formatUnavailableSamples[0].infoKeys.includes("playability_status"));
});


test("targeted distributor discovery finds an Aniplex USA 1080p upload missed by generic search", async () => {
  const calls = [];
  const unrelated = {
    id: "unrelated001",
    title: { text: "I Want to Eat Your Pancreas Official Trailer" },
    author: { name: "Random Anime Uploads", is_verified: false }
  };
  const aniplex = {
    id: "aniplex1080p",
    title: { text: "I Want to Eat Your Pancreas Official Trailer" },
    author: { name: "Aniplex USA", is_verified: false }
  };
  const client = {
    async search(query) {
      calls.push(query);
      return { videos: query.includes("Aniplex USA") ? [aniplex] : [unrelated] };
    },
    async getBasicInfo(id) {
      assert.equal(id, "aniplex1080p");
      return {
        basic_info: { title: "I Want to Eat Your Pancreas Official Trailer", author: { name: "Aniplex USA", is_verified: false } },
        streaming_data: { adaptive_formats: [{ height: 1080, mime_type: "video/mp4" }] }
      };
    }
  };
  const provider = createYouTubeProvider({ clientFactory: async () => client });
  const { results, diagnostics } = await provider.searchTitleDetailed({
    title: "I Want to Eat Your Pancreas", year: "2018", type: "movie"
  });
  assert.ok(calls.some(query => query.includes("Aniplex USA")));
  assert.ok(diagnostics.searchQueries > 3);
  assert.equal(diagnostics.verified1080p, 1);
  assert.equal(results.length, 1);
  assert.equal(results[0].ytId, "aniplex1080p");
  assert.equal(results[0].height, 1080);
});

test("targeted discovery does not weaken the official-channel or HD requirements", async () => {
  const client = {
    async search(query) {
      return { videos: [{
        id: "untrusted1080",
        title: { text: "I Want to Eat Your Pancreas Official Trailer" },
        author: { name: "Random Uploads", is_verified: false }
      }] };
    },
    async getBasicInfo() {
      throw new Error("Untrusted candidate must never reach format inspection");
    }
  };
  const provider = createYouTubeProvider({ clientFactory: async () => client });
  const { results, diagnostics } = await provider.searchTitleDetailed({
    title: "I Want to Eat Your Pancreas", year: "2018", type: "movie"
  });
  assert.deepEqual(results, []);
  assert.equal(diagnostics.rejected.untrustedChannel, 1);
  assert.equal(diagnostics.candidatesInspected, 0);
});
