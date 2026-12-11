import test from "node:test";
import assert from "node:assert/strict";
import { inspectPlayerResponse, createYoutubeVerifier } from "../src/providers/youtube.js";

test("player inspection verifies only actual 1080p+ video formats", () => {
  assert.deepEqual(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:'video/mp4; codecs="avc1"',height:1080,url:"https://cdn.example/1080.mp4"}]}}),{verified:true,height:1080});
  assert.deepEqual(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{adaptiveFormats:[{mimeType:'video/mp4',qualityLabel:"2160p",signatureCipher:"s=abc"}]}}),{verified:true,height:2160});
});

test("unknown, 720p, and audio-only formats fail closed", () => {
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"video/mp4",height:720,url:"https://cdn.example/720.mp4"}]}}).verified,false);
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"audio/mp4",height:2160,url:"https://cdn.example/2160.mp4"}]}}).verified,false);
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[]}}).verified,false);
});

test("formats without a playable URL or signature are rejected", () => {
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"video/mp4",height:2160}]}}).verified,false);
});

test("unplayable YouTube videos are rejected", () => {
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"LOGIN_REQUIRED"},streamingData:{formats:[{mimeType:"video/mp4",height:2160}]}}).verified,false);
});

test("verifier validates ID and posts player request", async () => {
  let request;
  const verify = createYoutubeVerifier({fetchImpl:async (url,options)=>{request={url:String(url),options};return {ok:true,json:async()=>({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"video/mp4",height:1440,url:"https://cdn.example/1440.mp4"}]}})};}});
  assert.equal(await verify("bad-id"),null);
  assert.deepEqual(await verify("abcdefghijk"),{verified:true,height:1440});
  assert.match(request.url,/youtubei\/v1\/player/);
  assert.equal(JSON.parse(request.options.body).videoId,"abcdefghijk");
});
