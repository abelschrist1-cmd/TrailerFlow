import test from "node:test";
import assert from "node:assert/strict";
import { createKinoCheckProvider } from "../src/providers/kinocheck.js";

const video = (id, title, views = "1000") => ({
  youtube_video_id: id,
  youtube_channel_id: "channel",
  title,
  url: "https://kinocheck.com/trailer/" + id,
  categories: ["Trailer"],
  views
});

test("KinoCheck resolves a movie by exact TMDB ID and returns playable YouTube IDs", async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    return {
      ok: true,
      json: async () => ({
        title: "Example Movie",
        tmdb_id: 603,
        imdb_id: "tt0110912",
        url: "https://kinocheck.com/film/example",
        trailer: video("abcdefghijk", "Official Theatrical Trailer"),
        videos: [video("abcdefghijk", "Official Theatrical Trailer")]
      })
    };
  };
  const provider = createKinoCheckProvider({
    fetchImpl,
    inspectYoutube: async () => ({ available: true, height: 1080 })
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie" });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /categories=Trailer/);
  assert.match(calls[0], /limit=100/);
  assert.match(calls[0], /\/movies\?tmdb_id=603/);
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.equal(result[0].source, "KinoCheck");
  assert.equal(result[0].qualityVerified, false);
  assert.match(result[0].title, /1080p observed/);

});

test("KinoCheck resolves series by IMDb ID and rejects confirmed sub-HD playback", async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    return {
      ok: true,
      json: async () => ({
        title: "Example Series",
        imdb_id: "tt1234567",
        trailer: video("abcdefghijk", "Official Series Trailer"),
        videos: [
          video("abcdefghijk", "Official Series Trailer"),
          video("lmnopqrstuv", "Official Season Trailer")
        ]
      })
    };
  };
  const provider = createKinoCheckProvider({
    fetchImpl,
    inspectYoutube: async id => id === "abcdefghijk"
      ? { available: true, height: 480 }
      : { available: true, height: 720 }
  });
  const result = await provider.resolve({ imdbId: "tt1234567", type: "series", season: 2 });
  assert.match(calls[0], /\/shows\?imdb_id=tt1234567/);
  assert.deepEqual(result.map(item => item.ytId), ["lmnopqrstuv"]);
  assert.match(result[0].title, /720p observed/);
});

test("KinoCheck uses TMDB to translate TVDB IDs before requesting its series endpoint", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const value = String(url);
    calls.push(value);
    if (value.includes("/find/81189?")) {
      return { ok: true, json: async () => ({ tv_results: [{ id: 1399 }] }) };
    }
    if (value.includes("/shows?tmdb_id=1399")) {
      return {
        ok: true,
        json: async () => ({
          title: "Example Series",
          tmdb_id: 1399,
          trailer: video("abcdefghijk", "Official Series Trailer")
        })
      };
    }
    throw new Error("Unexpected URL " + value);
  };
  const provider = createKinoCheckProvider({
    tmdbApiKey: "test-tmdb-key",
    fetchImpl,
    inspectYoutube: async () => null
  });
  const result = await provider.resolve({ tvdbId: "81189", type: "series" });
  assert.equal(calls.length, 2);
  assert.match(calls[0], /external_source=tvdb_id/);
  assert.match(calls[1], /\/shows\?tmdb_id=1399/);
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.match(result[0].title, /1080p provider guarantee/);
});

test("KinoCheck rejects mismatched external IDs and non-trailer or low-quality entries", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      title: "Wrong Movie",
      tmdb_id: 999,
      trailer: video("abcdefghijk", "Official Trailer"),
      videos: [
        video("lmnopqrstuv", "Official Trailer 480p"),
        { ...video("mnopqrstuvw", "Official clip"), categories: ["Clip"] }
      ]
    })
  });
  const provider = createKinoCheckProvider({
    fetchImpl,
    inspectYoutube: async () => ({ available: true, height: 1080 })
  });
  assert.deepEqual(await provider.resolve({ tmdbId: "603", type: "movie" }), []);
});

test("KinoCheck follows its documented nested resource IDs and validates resource type", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      title: "Example Series",
      resource: { type: "show", imdb_id: "tt1234567", tmdb_id: 1399 },
      trailer: video("abcdefghijk", "Official Series Trailer"),
      videos: []
    })
  });
  const provider = createKinoCheckProvider({ fetchImpl, inspectYoutube: async () => ({ available: true, height: 1080 }) });
  const result = await provider.resolve({ imdbId: "tt1234567", type: "series" });
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.deepEqual(await provider.resolve({ imdbId: "tt1234567", type: "movie" }), []);
});

test("KinoCheck rejects a contradictory nested external ID", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      resource: { type: "movie", imdb_id: "tt9999999", tmdb_id: 603 },
      trailer: video("abcdefghijk", "Official Trailer")
    })
  });
  const provider = createKinoCheckProvider({ fetchImpl, inspectYoutube: async () => ({ available: true, height: 1080 }) });
  assert.deepEqual(await provider.resolve({ imdbId: "tt1234567", type: "movie" }), []);
});

test("KinoCheck prefers the best observed rendition and skips unavailable videos", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      tmdb_id: 603,
      trailer: video("abcdefghijk", "Official Theatrical Trailer", "900000"),
      videos: [
        video("lmnopqrstuv", "Official Final Trailer", "500"),
        { ...video("mnopqrstuvw", "Official Clip"), categories: ["Trailer", "Clip"] }
      ]
    })
  });
  const provider = createKinoCheckProvider({
    fetchImpl,
    inspectYoutube: async id => id === "abcdefghijk"
      ? { available: false, height: 0, reason: "UNPLAYABLE" }
      : { available: true, height: 1080 }
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie" });
  assert.deepEqual(result.map(item => item.ytId), ["lmnopqrstuv"]);
});

test("KinoCheck retains unknown-resolution official trailers but labels them unverified", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      tmdb_id: 603,
      trailer: video("abcdefghijk", "Official Theatrical Trailer")
    })
  });
  const provider = createKinoCheckProvider({ fetchImpl, inspectYoutube: async () => null });
  const result = await provider.resolve({ tmdbId: "603", type: "movie" });
  assert.equal(result.length, 1);
  assert.equal(result[0].qualityVerified, false);
  assert.equal(result[0].resolutionVerified, false);
  assert.match(result[0].title, /1080p provider guarantee/);
});

test("KinoCheck opens a short circuit after rate limiting", async () => {
  let calls = 0;
  const provider = createKinoCheckProvider({
    fetchImpl: async () => { calls++; return { ok: false, status: 429 }; },
    now: () => 1000
  });
  await assert.rejects(provider.resolve({ tmdbId: "603", type: "movie" }), /429/);
  assert.deepEqual(await provider.resolve({ tmdbId: "603", type: "movie" }), []);
  assert.equal(calls, 1);
  assert.equal(provider.getStats().cooldownActive, true);
});

test("KinoCheck accepts an exact IMDb-ID lookup when the provider omits nullable external-ID fields", async () => {
  const calls = [];
  const provider = createKinoCheckProvider({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), headers: options.headers });
      return {
        ok: true,
        json: async () => ({
          title: "Example Movie",
          trailer: video("abcdefghijk", "Official Trailer")
        })
      };
    },
    apiKey: "test-kino-key",
    inspectYoutube: async () => ({ available: true, height: 1080 })
  });
  const result = await provider.resolve({ imdbId: "tt1234567", type: "movie" });
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.match(calls[0].url, /imdb_id=tt1234567/);
  assert.equal(calls[0].headers["X-Api-Key"], "test-kino-key");
  assert.equal(calls[0].headers["X-Api-Host"], "api.kinocheck.com");
});

test("KinoCheck rejects a video whose embedded resource ID or media type conflicts", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      tmdb_id: 603,
      trailer: {
        ...video("abcdefghijk", "Official Trailer"),
        resource: { type: "show", tmdb_id: 999 }
      },
      videos: [
        {
          ...video("lmnopqrstuv", "Official Trailer"),
          resource: { type: "movie", tmdb_id: 999 }
        }
      ]
    })
  });
  const provider = createKinoCheckProvider({
    fetchImpl,
    inspectYoutube: async () => ({ available: true, height: 1080 })
  });
  assert.deepEqual(await provider.resolve({ tmdbId: "603", type: "movie" }), []);
});

test("KinoCheck exposes safe outcome diagnostics for an exact-ID lookup with no valid trailer", async () => {
  const provider = createKinoCheckProvider({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        tmdb_id: 378064,
        trailer: video("abcdefghijk", "Official clip", "1000")
      })
    }),
    inspectYoutube: async () => ({ available: true, height: 1080 })
  });
  assert.deepEqual(await provider.resolve({ tmdbId: "378064", type: "movie" }), []);
  const stats = provider.getStats();
  assert.equal(stats.diagnostics.requests, 1);
  assert.equal(stats.diagnostics.noValidCandidates, 1);
  assert.equal(stats.diagnostics.candidateEntries, 1);
  assert.equal(stats.diagnostics.candidateRejections.unrelated_title, 1);
  assert.equal(stats.diagnostics.lastOutcome, "no_valid_candidates");
  assert.equal(stats.diagnostics.selected, 0);
});


test("KinoCheck reports candidate rejection reasons without weakening validation", async () => {
  const provider = createKinoCheckProvider({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        tmdb_id: 603,
        trailer: video("bad-id", "Official Trailer"),
        videos: [
          { ...video("lmnopqrstuv", "Official Trailer"), categories: ["Teaser"] },
          { ...video("mnopqrstuvw", "Official Clip"), categories: ["Trailer", "Clip"] },
          { ...video("opqrstuvwxy", "Official Trailer 480p") },
          { ...video("pqrstuvwxyz", "Official Trailer"), resource: { type: "show", tmdb_id: 603 } },
          { ...video("qrstuvwxyzA", "Official Trailer"), resource: { type: "movie", tmdb_id: 999 } }
        ]
      })
    })
  });
  assert.deepEqual(await provider.resolve({ tmdbId: "603", type: "movie" }), []);
  const rejection = provider.getStats().diagnostics.candidateRejections;
  assert.equal(rejection.invalid_youtube_id, 1);
  assert.equal(rejection.missing_trailer_category, 1);
  assert.equal(rejection.clip_or_featurette, 1);
  assert.equal(rejection.low_quality_title, 1);
  assert.equal(rejection.resource_type_mismatch, 1);
  assert.equal(rejection.resource_id_mismatch, 1);
});


test("KinoCheck distinguishes an empty catalog response from an invalid video", async () => {
  const provider = createKinoCheckProvider({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        tmdb_id: 378064,
        trailer: null,
        videos: []
      })
    })
  });
  assert.deepEqual(await provider.resolve({ tmdbId: "378064", type: "movie" }), []);
  const diagnostics = provider.getStats().diagnostics;
  assert.equal(diagnostics.candidateEntries, 0);
  assert.equal(diagnostics.candidateRejections.invalid_video, 0);
  assert.equal(diagnostics.nullTrailerResponses, 1);
  assert.equal(diagnostics.emptyVideoResponses, 1);
  assert.equal(diagnostics.noValidCandidates, 1);
  assert.equal(diagnostics.lastOutcome, "no_catalog_videos");
});
