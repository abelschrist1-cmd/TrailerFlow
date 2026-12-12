import test from "node:test";
import assert from "node:assert/strict";
import { rankCandidates } from "../src/matching/rank.js";
const verified = { qualityVerified: true };
test("verified 1080p+ ranks above verified 720p HD", () => {
  const ranked = rankCandidates([
    { url: "https://cdn.test/720.mp4", height: 720, ...verified, fallback: true },
    { ytId: "abcdefghijk", height: 1080, official: true, ...verified },
    { url: "https://cdn.test/4k.mp4", height: 2160, ...verified }
  ]);
  assert.deepEqual(ranked.map(item => item.height), [2160,1080,720]);
});
test("verified 720p is eligible when it is the only HD candidate", () => {
  const ranked = rankCandidates([
    { url: "https://cdn.test/720-a.mp4", height: 720, ...verified },
    { url: "https://cdn.test/720-b.mp4", height: 720, ...verified },
    { url: "https://cdn.test/480.mp4", height: 480, ...verified }
  ]);
  assert.deepEqual(ranked.map(item => item.height), [720,720]);
});
test("confirmed SD and unverified known resolutions are rejected; unknown playable remains eligible", () => {
  const ranked = rankCandidates([
    { url: "https://cdn.test/480.mp4", height: 480, ...verified },
    { url: "https://cdn.test/360.mp4", height: 360, ...verified },
    { url: "https://cdn.test/unverified.mp4", height: 2160 },
    { url: "https://cdn.test/tmdb.mp4", height: 1080, fallback: true },
    { url: "https://cdn.test/unknown.mp4", height: 0, qualityVerified: false, resolutionVerified: false }
  ]);
  assert.equal(ranked.length,1);
  assert.equal(ranked[0].height,0);
});
test("official trailer breaks ties after verified resolution", () => {
  const ranked = rankCandidates([
    { ytId:"abcdefghijk",height:1080,official:false,trailer:true,...verified },
    { ytId:"lmnopqrstuv",height:1080,official:true,trailer:true,...verified }
  ]);
  assert.equal(ranked[0].official,true);
});
test("direct playable source breaks otherwise equal candidate ties", () => {
  const ranked = rankCandidates([
    { ytId:"abcdefghijk",height:1080,official:true,trailer:true,...verified },
    { url:"https://cdn.test/1080.mp4",height:1080,official:true,trailer:true,direct:true,...verified }
  ]);
  assert.equal(ranked[0].direct,true);
});
test("duplicate URLs and YouTube IDs retain their highest verified rendition", () => {
  const ranked = rankCandidates([
    { url:"https://cdn.test/a.mp4",height:1080,...verified },
    { url:"https://cdn.test/a.mp4",height:2160,...verified },
    { ytId:"abcdefghijk",height:1080,...verified },
    { ytId:"abcdefghijk",height:720,...verified }
  ]);
  assert.equal(ranked.length,2);
  assert.deepEqual(ranked.map(item=>item.height),[2160,1080]);
});
