import test from "node:test";
import assert from "node:assert/strict";
import { createTenraiProvider } from "../src/providers/tenrai.js";

const payload = {
  data: {
    promo: [
      { title: "Official Trailer", trailer: { youtube_id: "abcdefghijk", title: "Official Trailer", views: 100000 } },
      { title: "Low quality", trailer: { youtube_id: "lmnopqrstuv", title: "480p trailer" } },
      { title: "Music", trailer: null }
    ],
    music_videos: [{ video: { youtube_id: "zzzzzzzzzzz" } }]
  }
};

test("Tenrai selects verified HD over unknown resolution", async () => {
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => payload }),
    inspectYoutube: async id => id === "abcdefghijk" ? { available: true, height: 1080 } : null
  });
  const result = await provider.resolve({ malId: "1" });
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.equal(result[0].qualityVerified, true);
  assert.deepEqual(provider.getStats(), {
    requests: 1, cacheHits: 0, apiRequests: 1, responses: 1,
    promoEntries: 3, validCandidates: 1, inspectedCandidates: 1,
    englishCandidates: 0, originalCandidates: 0, unknownLanguageCandidates: 1,
    unavailableRejected: 0, subHdRejected: 0, regionRestrictedRejected: 0, selected: 1,
    emptyResponses: 0, notFound: 0, upstreamErrors: 0,
    lastOutcome: "selected_unknown_language_verified_hd"
  });
});

test("Tenrai allows candidates with unknown resolution and unknown language", async () => {
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => ({
      data: { promo: [{ trailer: { youtube_id: "abcdefghijk", title: "Trailer" } }] }
    }) }), inspectYoutube: async () => null
  });
  const result = await provider.resolve({ malId: "2" });
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.equal(result[0].qualityVerified, false);
  assert.equal(result[0].languageTier, "unknown");
});

test("Tenrai rejects confirmed 480p and unavailable candidates", async () => {
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => ({
      data: { promo: [
        { trailer: { youtube_id: "abcdefghijk", title: "Trailer" } },
        { trailer: { youtube_id: "lmnopqrstuv", title: "Trailer" } }
      ] }
    }) }),
    inspectYoutube: async id => id === "abcdefghijk" ? { available: true, height: 480 } : { available: false }
  });
  assert.deepEqual(await provider.resolve({ malId: "3" }), []);
  assert.equal(provider.getStats().unavailableRejected, 1);
  assert.equal(provider.getStats().subHdRejected, 1);
  assert.equal(provider.getStats().lastOutcome, "all_candidates_rejected");
});

test("Tenrai prefers English-dub trailers over original-language candidates", async () => {
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: { promo: [
      { title: "Trailer", trailer: { youtube_id: "abcdefghijk", title: "Official Japanese Trailer", views: 900000 } },
      { title: "English Dub Trailer", trailer: { youtube_id: "lmnopqrstuv", title: "Official English Dub Trailer", views: 1000 } }
    ] } }) }),
    inspectYoutube: async () => ({ available: true, height: 1080 })
  });
  const result = await provider.resolve({ malId: "5" });
  assert.equal(result[0].ytId, "lmnopqrstuv");
  assert.equal(result[0].languageTier, "english");
  assert.match(result[0].title, /English dub preferred/);
});

test("Tenrai falls back to original-language trailer when English candidates fail preflight", async () => {
  const inspected = [];
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: { promo: [
      { title: "English Dub Trailer", trailer: { youtube_id: "abcdefghijk", title: "English Dub Trailer" } },
      { title: "Trailer", trailer: { youtube_id: "lmnopqrstuv", title: "『公式予告』" } }
    ] } }) }),
    inspectYoutube: async id => { inspected.push(id); return id === "abcdefghijk" ? { available: false } : { available: true, height: 1080 }; }
  });
  const result = await provider.resolve({ malId: "6" });
  assert.deepEqual(inspected.sort(), ["abcdefghijk", "lmnopqrstuv"]);
  assert.equal(result[0].ytId, "lmnopqrstuv");
  assert.equal(result[0].languageTier, "original");
  assert.equal(provider.getStats().lastOutcome, "selected_original_language_fallback");
});

test("Tenrai returns an unverified candidate when inspection exceeds its short budget", async () => {
  const started = Date.now();
  const provider = createTenraiProvider({
    timeoutMs: 1800,
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: { promo: [
      { trailer: { youtube_id: "abcdefghijk", title: "Official Trailer" } },
      { trailer: { youtube_id: "lmnopqrstuv", title: "Official Trailer" } }
    ] } }) }),
    inspectYoutube: async () => new Promise(() => {})
  });
  const result = await provider.resolve({ malId: "7", timeoutMs: 900 });
  assert.equal(result.length, 1);
  assert.equal(result[0].qualityVerified, false);
  assert.equal(result[0].resolutionVerified, false);
  assert.ok(Date.now() - started < 850, "best-effort checks must not starve the final fallback");
});

test("Tenrai does not mistake Japanese titles for English audio", async () => {
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: { promo: [
      { title: "Trailer", trailer: { youtube_id: "abcdefghijk", title: "『ゴブリンスレイヤー』本予告" } }
    ] } }) }), inspectYoutube: async () => null
  });
  const result = await provider.resolve({ malId: "39576" });
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.equal(result[0].languageTier, "original");
});

test("Tenrai ignores music videos and malformed YouTube IDs", async () => {
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => ({
      data: {
        promo: [{ trailer: { youtube_id: "short", title: "Trailer" } }],
        music_videos: [{ video: { youtube_id: "abcdefghijk" } }]
      }
    }) })
  });
  assert.deepEqual(await provider.resolve({ malId: "4" }), []);
});

test("Tenrai bounds preflight and retains the remaining unknown candidates", async () => {
  const inspected = [];
  const promo = Array.from({ length: 6 }, (_, index) => ({
    trailer: { youtube_id: [
      "abcdefghijk", "lmnopqrstuv", "mnopqrstuvw",
      "opqrstuvwxy", "pqrstuvwxyz", "qrstuvwxyz1"
    ][index], title: "Official Trailer " + index, views: 100000 - index }
  }));
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: { promo } }) }),
    inspectYoutube: async id => { inspected.push(id); return null; }
  });
  const result = await provider.resolve({ malId: "123" });
  assert.equal(inspected.length, 3);
  assert.equal(result.length, 1);
  assert.equal(result[0].qualityVerified, false);
});


test("Tenrai rejects trailers blocked or not allowed in the configured playback region", async () => {
  const inspected = [];
  const provider = createTenraiProvider({
    regionCode: "RO",
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: { promo: [
      { trailer: { youtube_id: "abcdefghijk", title: "Official Trailer", region_restriction: { blocked: ["RO", "HU"] } } },
      { trailer: { youtube_id: "lmnopqrstuv", title: "Official Trailer", region_restriction: { allowed: ["US", "CA"] } } }
    ] } }) }),
    inspectYoutube: async id => { inspected.push(id); return null; }
  });
  assert.deepEqual(await provider.resolve({ malId: "16498" }), []);
  assert.deepEqual(inspected, []);
  assert.equal(provider.getStats().regionRestrictedRejected, 2);
  assert.equal(provider.getStats().lastOutcome, "all_candidates_region_restricted");
});

test("Tenrai preserves trailers whose allowed-country list includes the playback region", async () => {
  const provider = createTenraiProvider({
    regionCode: "RO",
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: { promo: [
      { trailer: { youtube_id: "abcdefghijk", title: "Official Trailer", region_restriction: { allowed: ["RO", "DE"] } } }
    ] } }) }),
    inspectYoutube: async (_id, options) => {
      assert.equal(options.regionCode, "RO");
      return { available: true, height: 1080 };
    }
  });
  const result = await provider.resolve({ malId: "16498" });
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.equal(provider.getStats().regionRestrictedRejected, 0);
});

test("Tenrai cache entries do not leak availability between configured playback regions", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, json: async () => ({ data: { promo: [
      { trailer: { youtube_id: "abcdefghijk", title: "Official Trailer", region_restriction: { blocked: ["RO"] } } }
    ] } }) };
  };
  const romania = createTenraiProvider({ regionCode: "RO", fetchImpl });
  const global = createTenraiProvider({ fetchImpl });
  assert.deepEqual(await romania.resolve({ malId: "16498" }), []);
  assert.equal((await global.resolve({ malId: "16498" })).length, 1);
  assert.equal(calls, 2);
});
