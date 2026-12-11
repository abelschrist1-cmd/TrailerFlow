import test from "node:test";
import assert from "node:assert/strict";
import { rankCandidates } from "../src/matching/rank.js";

test("1080p and higher candidates outrank 720p fallbacks", () => {
  const ranked = rankCandidates([
    { url: "https://cdn.test/720.mp4", height: 720, fallback: true },
    { ytId: "abcdefghijk", height: 1080, fallback: false, official: true },
    { url: "https://cdn.test/4k.mp4", height: 2160, fallback: false }
  ]);
  assert.deepEqual(ranked.map(item => item.height), [2160, 1080]);
});

test("when no candidate reaches 1080p, best available fallback is retained", () => {
  const ranked = rankCandidates([
    { url: "https://cdn.test/480.mp4", height: 480, fallback: true },
    { url: "https://cdn.test/720.mp4", height: 720, fallback: true }
  ]);
  assert.equal(ranked[0].height, 720);
});

test("official trailer breaks ties after resolution", () => {
  const ranked = rankCandidates([
    { ytId: "abcdefghijk", height: 1080, official: false, trailer: true },
    { ytId: "lmnopqrstuv", height: 1080, official: true, trailer: true }
  ]);
  assert.equal(ranked[0].official, true);
});

test("direct playable source breaks otherwise equal candidate ties", () => {
  const ranked = rankCandidates([
    { ytId: "abcdefghijk", height: 1080, official: true, trailer: true },
    { url: "https://cdn.test/1080.mp4", height: 1080, official: true, trailer: true, direct: true }
  ]);
  assert.equal(ranked[0].direct, true);
});

test("duplicate URLs and YouTube IDs are removed", () => {
  const ranked = rankCandidates([
    { url: "https://cdn.test/a.mp4", height: 1080 },
    { url: "https://cdn.test/a.mp4", height: 2160 },
    { ytId: "abcdefghijk", height: 1080 },
    { ytId: "abcdefghijk", height: 720 }
  ]);
  assert.equal(ranked.length, 2);
});
