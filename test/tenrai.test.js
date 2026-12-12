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
    inspectYoutube: async id => id === "abcdefghijk"
      ? { available: true, height: 1080 }
      : null
  });
  const result = await provider.resolve({ malId: "1" });
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.equal(result[0].qualityVerified, true);
  assert.deepEqual(provider.getStats(), {
    requests: 1, cacheHits: 0, apiRequests: 1, responses: 1,
    promoEntries: 3, validCandidates: 1, inspectedCandidates: 1,
    unavailableRejected: 0, subHdRejected: 0, selected: 1,
    emptyResponses: 0, notFound: 0, upstreamErrors: 0,
    lastOutcome: "selected_verified_hd"
  });
});

test("Tenrai allows playable candidates with unknown resolution", async () => {
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => ({
      data: { promo: [{ trailer: { youtube_id: "abcdefghijk", title: "Trailer" } }] }
    }) }),
    inspectYoutube: async () => null
  });
  const result = await provider.resolve({ malId: "2" });
  assert.equal(result.length, 1);
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.equal(result[0].qualityVerified, false);
});

test("Tenrai rejects confirmed 480p and unavailable candidates", async () => {
  const provider = createTenraiProvider({
    fetchImpl: async () => ({ ok: true, json: async () => ({
      data: { promo: [
        { trailer: { youtube_id: "abcdefghijk", title: "Trailer" } },
        { trailer: { youtube_id: "lmnopqrstuv", title: "Trailer" } }
      ] }
    }) }),
    inspectYoutube: async id => id === "abcdefghijk"
      ? { available: true, height: 480 }
      : { available: false }
  });
  assert.deepEqual(await provider.resolve({ malId: "3" }), []);
  assert.equal(provider.getStats().unavailableRejected, 1);
  assert.equal(provider.getStats().subHdRejected, 1);
  assert.equal(provider.getStats().lastOutcome, "all_candidates_rejected");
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
