import test from "node:test";
import assert from "node:assert/strict";
import { rankCandidates } from "../src/matching/rank.js";

test("only verified 1080p+ candidates are eligible", () => {
  const ranked = rankCandidates([
    { url: "https://cdn.test/720.mp4", height: 720 },
    { ytId: "abcdefghijk", height: 1080, official: true },
    { url: "https://cdn.test/4k.mp4", height: 2160 }
  ]);
  assert.deepEqual(ranked.map(item => item.height), [2160, 1080]);
});

test("no lower-quality or unknown-quality fallback is returned", () => {
  const ranked = rankCandidates([
    { url: "https://cdn.test/720.mp4", height: 720, fallback: true },
    { ytId: "abcdefghijk", height: 0, fallback: true },
    { url: "https://cdn.test/unknown.mp4", height: 0 }
  ]);
  assert.deepEqual(ranked, []);
});

test("missing, undefined, and invalid resolution metadata are rejected", () => {
  const ranked = rankCandidates([
    { url: "https://cdn.test/missing.mp4" },
    { url: "https://cdn.test/undefined.mp4", height: undefined },
    { url: "https://cdn.test/invalid.mp4", height: "unknown" },
    { url: "https://cdn.test/720.mp4", height: 720 },
    { url: "https://cdn.test/1080.mp4", height: 1080 }
  ]);
  assert.deepEqual(ranked.map(item => item.height), [1080]);
});

test("official trailer breaks ties after verified resolution", () => {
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
