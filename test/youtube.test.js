import test from "node:test";
import assert from "node:assert/strict";
import { inspectPlayerResponse, createYoutubeVerifier } from "../src/providers/youtube.js";

test("player inspection reports the best available video resolution", () => {
  assert.deepEqual(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:'video/mp4; codecs="avc1"',height:480,url:"https://cdn.example/480.mp4"}]}}),{available:true,height:480});
  assert.deepEqual(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{adaptiveFormats:[{mimeType:'video/mp4',qualityLabel:"2160p",signatureCipher:"s=abc"}]}}),{available:true,height:2160});
});

test("unknown and audio-only formats remain unknown, not falsely verified", () => {
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"video/mp4",height:0}]}}).available,null);
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"audio/mp4",height:2160}]}}).available,null);
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"LOGIN_REQUIRED"},streamingData:{formats:[{mimeType:"video/mp4",height:2160}]}}).available,false);
});

test("verifier validates ID and posts player request", async () => {
  let request;
  const verify = createYoutubeVerifier({fetchImpl:async (url,options)=>{request={url:String(url),options};return {ok:true,json:async()=>({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"video/mp4",height:480,url:"https://cdn.example/480.mp4"}]}})};}});
  assert.equal(await verify("bad-id"),null);
  assert.deepEqual(await verify("abcdefghijk"),{available:true,height:480});
  assert.match(request.url,/youtubei\/v1\/player/);
  assert.equal(JSON.parse(request.options.body).videoId,"abcdefghijk");
});

test("non-OK playability status is distinguished from unknown resolution", () => {
  assert.deepEqual(
    inspectPlayerResponse({ playabilityStatus: { status: "LOGIN_REQUIRED" } }),
    { available: false, height: 0, reason: "LOGIN_REQUIRED" }
  );
});

test("missing playability metadata is unknown rather than a false unavailable result", () => {
  assert.deepEqual(
    inspectPlayerResponse({ streamingData: { formats: [{ mimeType: "video/mp4", height: 1080 }] } }),
    { available: null, height: 0, reason: "missing-playability-status" }
  );
});


test("verifier caches completed player inspections and exposes cache diagnostics", async () => {
  let calls = 0;
  let clock = 1000;
  const verify = createYoutubeVerifier({
    now: () => clock,
    cacheTtlMs: 5000,
    fetchImpl: async () => {
      calls++;
      return { ok: true, json: async () => ({
        playabilityStatus: { status: "OK" },
        streamingData: { formats: [{ mimeType: "video/mp4", height: 1080 }] }
      }) };
    }
  });
  assert.deepEqual(await verify("abcdefghijk"), { available: true, height: 1080 });
  assert.deepEqual(await verify("abcdefghijk"), { available: true, height: 1080 });
  assert.equal(calls, 1);
  assert.deepEqual(verify.getStats(), {
    requests: 2, upstreamRequests: 1, cacheHits: 1, invalidIds: 0, globalChecks: 1, localFallbackChecks: 0, regionCode: "RO", cachedEntries: 1
  });
  clock += 5001;
  await verify("abcdefghijk");
  assert.equal(calls, 2);
});

test("verifier does not cache failed upstream requests", async () => {
  let calls = 0;
  const verify = createYoutubeVerifier({
    fetchImpl: async () => {
      calls++;
      return { ok: false, status: 503 };
    }
  });
  await assert.rejects(verify("abcdefghijk"), /503/);
  await assert.rejects(verify("abcdefghijk"), /503/);
  assert.equal(calls, 2);
});


test("verifier checks global availability first and uses configured region as fallback", async () => {
  const bodies = [];
  const verify = createYoutubeVerifier({
    regionCode: "ro",
    fetchImpl: async (_url, options) => {
      bodies.push(JSON.parse(options.body));
      const local = bodies.length === 2;
      return { ok: true, json: async () => local
        ? ({ playabilityStatus: { status: "OK" }, streamingData: { formats: [{ mimeType: "video/mp4", height: 1080 }] } })
        : ({ playabilityStatus: { status: "GEO_RESTRICTED" } }) };
    }
  });
  assert.deepEqual(await verify("abcdefghijk"), { available: true, height: 1080, checkedRegion: "RO", fallbackFrom: "global" });
  assert.equal("gl" in bodies[0].context.client, false);
  assert.equal(bodies[1].context.client.gl, "RO");
  assert.equal(verify.getStats().globalChecks, 1);
  assert.equal(verify.getStats().localFallbackChecks, 1);
});
