import test from "node:test";
import assert from "node:assert/strict";
import { inspectPlayerResponse, createYoutubeVerifier } from "../src/providers/youtube.js";

test("player inspection reports the best available video resolution", () => {
  assert.deepEqual(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:'video/mp4; codecs="avc1"',height:480,url:"https://cdn.example/480.mp4"}]}}),{available:true,height:480});
  assert.deepEqual(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{adaptiveFormats:[{mimeType:"video/mp4",qualityLabel:"2160p",signatureCipher:"s=abc"}]}}),{available:true,height:2160});
});

test("unknown and audio-only formats remain unknown, not falsely verified", () => {
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"video/mp4",height:0}]}}).available,null);
  assert.equal(inspectPlayerResponse({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"audio/mp4",height:2160}]}}).available,null);
});

test("region- and account-dependent restrictions are inconclusive, not rejected", () => {
  for (const status of ["GEO_RESTRICTED", "AGE_CHECK_REQUIRED", "LOGIN_REQUIRED", "CONTENT_CHECK_REQUIRED"]) {
    assert.deepEqual(inspectPlayerResponse({playabilityStatus:{status}}), {
      available:null, height:0, reason:status
    });
  }
});

test("definitively unplayable videos remain rejected", () => {
  assert.deepEqual(
    inspectPlayerResponse({playabilityStatus:{status:"UNPLAYABLE",reason:"This video is private"}}),
    {available:false,height:0,reason:"UNPLAYABLE",detail:"This video is private"}
  );
});

test("verifier validates ID and posts one region-independent player request", async () => {
  let request;
  const verify = createYoutubeVerifier({
    fetchImpl:async (url,options)=>{
      request={url:String(url),options};
      return {ok:true,json:async()=>({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"video/mp4",height:1080}]}})};
    }
  });
  assert.equal(await verify("bad-id"),null);
  assert.deepEqual(await verify("abcdefghijk"),{available:true,height:1080});
  assert.match(request.url,/youtubei\/v1\/player/);
  const body=JSON.parse(request.options.body);
  assert.equal(body.videoId,"abcdefghijk");
  assert.equal("gl" in body.context.client,false);
  assert.equal(verify.getStats().upstreamRequests,1);
});

test("geo-restricted response is returned as unknown without a regional retry", async () => {
  let calls=0;
  let requestBody;
  const verify=createYoutubeVerifier({
    fetchImpl:async (_url,options)=>{
      calls++;
      requestBody=JSON.parse(options.body);
      return {ok:true,json:async()=>({playabilityStatus:{status:"GEO_RESTRICTED"}})};
    }
  });
  assert.deepEqual(await verify("abcdefghijk"),{available:null,height:0,reason:"GEO_RESTRICTED"});
  assert.equal(calls,1);
  assert.equal("gl" in requestBody.context.client,false);
});

test("missing playability metadata is unknown rather than a false unavailable result", () => {
  assert.deepEqual(
    inspectPlayerResponse({ streamingData: { formats: [{ mimeType: "video/mp4", height: 1080 }] } }),
    { available: null, height: 0, reason: "missing-playability-status" }
  );
});

test("verifier caches completed player inspections and exposes diagnostics", async () => {
  let calls=0, clock=1000;
  const verify=createYoutubeVerifier({
    now:()=>clock, cacheTtlMs:5000,
    fetchImpl:async()=>{
      calls++;
      return {ok:true,json:async()=>({playabilityStatus:{status:"OK"},streamingData:{formats:[{mimeType:"video/mp4",height:1080}]}})};
    }
  });
  assert.deepEqual(await verify("abcdefghijk"),{available:true,height:1080});
  assert.deepEqual(await verify("abcdefghijk"),{available:true,height:1080});
  assert.equal(calls,1);
  assert.deepEqual(verify.getStats(),{requests:2,upstreamRequests:1,cacheHits:1,invalidIds:0,cachedEntries:1});
  clock+=5001;
  await verify("abcdefghijk");
  assert.equal(calls,2);
});

test("verifier does not cache failed upstream requests", async () => {
  let calls=0;
  const verify=createYoutubeVerifier({fetchImpl:async()=>{calls++;return {ok:false,status:503};}});
  await assert.rejects(verify("abcdefghijk"),/503/);
  await assert.rejects(verify("abcdefghijk"),/503/);
  assert.equal(calls,2);
});


test("player inspection returns uploader identity from YouTube video details", () => {
  assert.deepEqual(inspectPlayerResponse({
    playabilityStatus: { status: "OK" },
    videoDetails: { author: "KinoCheck", channelId: "UC1234567890123456789012" },
    streamingData: { formats: [{ mimeType: "video/mp4", height: 1080 }] }
  }), {
    available: true,
    height: 1080,
    authorName: "KinoCheck",
    channelId: "UC1234567890123456789012"
  });
});


test("regional YouTube inspection sends the configured country and rejects a matching geo block", async () => {
  let requestBody;
  const verify = createYoutubeVerifier({
    regionCode: "RO",
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return { ok: true, json: async () => ({ playabilityStatus: { status: "GEO_RESTRICTED" } }) };
    }
  });
  assert.deepEqual(await verify("abcdefghijk"), {
    available: false, height: 0, reason: "GEO_RESTRICTED", regionCode: "RO"
  });
  assert.equal(requestBody.context.client.gl, "RO");
});

test("YouTube inspection cache does not reuse an availability result across countries", async () => {
  const regions = [];
  const verify = createYoutubeVerifier({
    fetchImpl: async (_url, options) => {
      const region = JSON.parse(options.body).context.client.gl;
      regions.push(region);
      return { ok: true, json: async () => ({
        playabilityStatus: { status: region === "RO" ? "GEO_RESTRICTED" : "OK" },
        ...(region === "DE" ? { streamingData: { formats: [{ mimeType: "video/mp4", height: 1080 }] } } : {})
      }) };
    }
  });
  assert.equal((await verify("abcdefghijk", { regionCode: "RO" })).available, false);
  assert.equal((await verify("abcdefghijk", { regionCode: "DE" })).available, true);
  assert.deepEqual(regions, ["RO", "DE"]);
});
