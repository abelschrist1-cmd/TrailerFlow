import test from "node:test";
import assert from "node:assert/strict";
import { createTmdbProvider } from "../src/providers/tmdb.js";

test("TMDB accepts unknown resolution and keeps it explicitly unverified", async () => {
  const fetchImpl=async()=>({ok:true,json:async()=>({results:[
    {site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Official Trailer",official:true},
    {site:"YouTube",key:"lmnopqrstuv",type:"Teaser",name:"Teaser"}
  ]})});
  const provider=createTmdbProvider({apiKey:"test-key",fetchImpl});
  const result=await provider.resolve({tmdbId:"603",type:"movie",season:null});
  assert.equal(result.length,2);
  assert.equal(result[0].ytId,"abcdefghijk");
  assert.equal(result[0].qualityVerified,false);
  assert.equal(result[0].resolutionVerified,false);
  assert.match(result[0].title,/resolution unverified/i);
});

test("TMDB rejects explicit SD, 480p and lower labels but permits unknown and 720p", async () => {
  const fetchImpl=async()=>({ok:true,json:async()=>({results:[
    {site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Official Trailer SD"},
    {site:"YouTube",key:"lmnopqrstuv",type:"Trailer",name:"Official Trailer 480p"},
    {site:"YouTube",key:"mnopqrstuvw",type:"Trailer",name:"Official Trailer 360p"},
    {site:"YouTube",key:"opqrstuvwxy",type:"Trailer",name:"Official Trailer"},
    {site:"YouTube",key:"pqrstuvwxyz",type:"Trailer",name:"Official Trailer 720p"}
  ]})});
  const provider=createTmdbProvider({apiKey:"test-key",fetchImpl});
  const result=await provider.resolve({tmdbId:"603",type:"movie",season:null});
  assert.deepEqual(result.map(item=>item.ytId).sort(),["opqrstuvwxy","pqrstuvwxyz"].sort());
});

test("TMDB ranks quality hints and official uploads without claiming verification", async () => {
  const fetchImpl=async()=>({ok:true,json:async()=>({results:[
    {site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Official Trailer",official:true},
    {site:"YouTube",key:"lmnopqrstuv",type:"Trailer",name:"4K Official Trailer",official:false},
    {site:"YouTube",key:"mnopqrstuvw",type:"Trailer",name:"1080p Trailer",official:true}
  ]})});
  const provider=createTmdbProvider({apiKey:"test-key",fetchImpl});
  const result=await provider.resolve({tmdbId:"603",type:"movie",season:null});
  assert.equal(result[0].ytId,"lmnopqrstuv");
  assert.equal(result[0].qualityVerified,false);
  assert.match(result[0].title,/2160p hint · resolution unverified/);
});

test("TMDB rejects confirmed 480p and SD playback but allows unknown-resolution fallback", async () => {
  const fetchImpl=async()=>({ok:true,json:async()=>({results:[
    {site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Official Trailer"},
    {site:"YouTube",key:"lmnopqrstuv",type:"Trailer",name:"Official Trailer"},
    {site:"YouTube",key:"mnopqrstuvw",type:"Trailer",name:"Official Trailer"}
  ]})});
  const provider=createTmdbProvider({
    apiKey:"test-key",
    fetchImpl,
    inspectYoutube:async id=>{
      if(id==="abcdefghijk") return {available:true,height:480};
      if(id==="lmnopqrstuv") return {available:true,height:360};
      return null;
    }
  });
  const result=await provider.resolve({tmdbId:"603",type:"movie",season:null});
  assert.deepEqual(result.map(item=>item.ytId),["mnopqrstuvw"]);
  assert.equal(result[0].qualityVerified,false);
  assert.match(result[0].title,/resolution unverified/i);
});

test("fan edits, reactions, clips and featurettes never enter TMDB results", async () => {
  const fetchImpl=async()=>({ok:true,json:async()=>({results:[
    {site:"YouTube",key:"fanedit0001",type:"Trailer",name:"Fan Made Trailer"},
    {site:"YouTube",key:"reacts00001",type:"Trailer",name:"Official Trailer Reaction"},
    {site:"YouTube",key:"realtrail01",type:"Trailer",name:"Theatrical Trailer"},
    {site:"YouTube",key:"featurette1",type:"Trailer",name:"Behind the Scenes Featurette"}
  ]})});
  const provider=createTmdbProvider({apiKey:"test-key",fetchImpl});
  const result=await provider.resolve({tmdbId:"603",type:"movie",season:null});
  assert.deepEqual(result.map(item=>item.ytId),["realtrail01"]);
});

test("TVDB IDs are mapped through TMDB and unknown-quality videos are accepted", async () => {
  const calls=[];
  const fetchImpl=async url=>{
    const value=String(url);calls.push(value);
    if(value.includes("/find/81189?external_source=tvdb_id")) return {ok:true,json:async()=>({tv_results:[{id:1399}]})};
    if(value.includes("/tv/1399/videos")) return {ok:true,json:async()=>({results:[{site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Official Trailer"}]})};
    throw new Error("unexpected URL "+value);
  };
  const provider=createTmdbProvider({apiKey:"test-key",timeoutMs:1000,fetchImpl});
  const result=await provider.resolve({tvdbId:"81189",type:"series",season:null});
  assert.equal(calls.length,2);
  assert.equal(result[0].ytId,"abcdefghijk");
  assert.equal(result[0].qualityVerified,false);
});

test("season trailers rejected by inspection trigger a series-level fallback", async () => {
  const calls=[];
  const fetchImpl=async url=>{
    const value=String(url);calls.push(value);
    if(value.includes("/tv/1399/season/2/videos")) return {ok:true,json:async()=>({results:[
      {site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Season 2 Official Trailer"}
    ]})};
    if(value.includes("/tv/1399/videos")) return {ok:true,json:async()=>({results:[
      {site:"YouTube",key:"lmnopqrstuv",type:"Trailer",name:"Series Official Trailer"}
    ]})};
    throw new Error("unexpected URL "+value);
  };
  const provider=createTmdbProvider({
    apiKey:"test-key",
    fetchImpl,
    inspectYoutube:async id=>id==="abcdefghijk" ? {available:true,height:480} : null
  });
  const result=await provider.resolve({tmdbId:"1399",type:"series",season:2});
  assert.ok(calls.some(url=>url.includes("/tv/1399/season/2/videos")));
  assert.ok(calls.some(url=>url.includes("/tv/1399/videos")));
  assert.deepEqual(result.map(item=>item.ytId),["lmnopqrstuv"]);
});

test("missing TMDB season metadata falls back to the series trailer collection", async () => {
  const calls=[];
  const fetchImpl=async url=>{
    const value=String(url);calls.push(value);
    if(value.includes("/tv/1399/season/8/videos")) return {ok:false,status:404};
    if(value.includes("/tv/1399/videos")) return {ok:true,json:async()=>({results:[
      {site:"YouTube",key:"lmnopqrstuv",type:"Trailer",name:"Series Official Trailer"}
    ]})};
    throw new Error("unexpected URL "+value);
  };
  const provider=createTmdbProvider({apiKey:"test-key",fetchImpl});
  const result=await provider.resolve({tmdbId:"1399",type:"series",season:8});
  assert.ok(calls.some(url=>url.includes("/tv/1399/season/8/videos")));
  assert.ok(calls.some(url=>url.includes("/tv/1399/videos")));
  assert.deepEqual(result.map(item=>item.ytId),["lmnopqrstuv"]);
});


test("episode trailers are checked before season and series fallback", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const value = String(url);
    calls.push(value);
    if (value.includes("/tv/1399/season/2/episode/7/videos")) {
      return { ok: true, json: async () => ({ results: [
        { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Episode 7 Official Trailer" }
      ] }) };
    }
    if (value.includes("/tv/1399/season/2/videos") || value.includes("/tv/1399/videos")) {
      throw new Error("broader fallback should not run when episode trailer exists");
    }
    throw new Error("unexpected URL " + value);
  };
  const provider = createTmdbProvider({ apiKey: "test-key", fetchImpl });
  const result = await provider.resolve({
    tmdbId: "1399", type: "series", season: 2, episode: 7
  });
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.ok(calls.some(url => url.includes("/tv/1399/season/2/episode/7/videos")));
  assert.equal(calls.some(url => url.includes("/tv/1399/season/2/videos")), false);
});

test("episode video absence falls back to season trailers and then series trailers", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const value = String(url);
    calls.push(value);
    if (value.includes("/tv/1399/season/2/episode/7/videos")) return { ok: true, json: async () => ({ results: [] }) };
    if (value.includes("/tv/1399/season/2/videos")) return { ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Season 2 Official Trailer" }
    ] }) };
    throw new Error("unexpected URL " + value);
  };
  const provider = createTmdbProvider({ apiKey: "test-key", fetchImpl });
  const result = await provider.resolve({
    tmdbId: "1399", type: "series", season: 2, episode: 7
  });
  assert.equal(result[0].ytId, "abcdefghijk");
  assert.ok(calls.findIndex(url => url.includes("/episode/7/videos")) <
    calls.findIndex(url => url.includes("/season/2/videos")));
});


test("TMDB bounds YouTube preflight to the first three ranked candidates under load", async () => {
  const inspected = [];
  const fetchImpl = async () => ({ ok: true, json: async () => ({ results: [
    { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "4K Official Trailer" },
    { site: "YouTube", key: "lmnopqrstuv", type: "Trailer", name: "1080p Official Trailer" },
    { site: "YouTube", key: "mnopqrstuvw", type: "Trailer", name: "720p Official Trailer" },
    { site: "YouTube", key: "opqrstuvwxy", type: "Trailer", name: "Official Trailer" },
    { site: "YouTube", key: "pqrstuvwxyz", type: "Trailer", name: "Official Teaser" }
  ] }) });
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl,
    inspectYoutube: async id => { inspected.push(id); return null; }
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie" });
  assert.equal(inspected.length, 3);
  assert.equal(result.length, 5, "uninspected candidates remain eligible as unknown-resolution fallbacks");
});


test("TMDB inspects only its first three ranked candidates concurrently", async () => {
  let active = 0;
  let peak = 0;
  const inspected = [];
  const fetchImpl = async () => ({ ok: true, json: async () => ({ results: [
    { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "4K Official Trailer" },
    { site: "YouTube", key: "lmnopqrstuv", type: "Trailer", name: "1080p Official Trailer" },
    { site: "YouTube", key: "mnopqrstuvw", type: "Trailer", name: "720p Official Trailer" },
    { site: "YouTube", key: "opqrstuvwxy", type: "Trailer", name: "Official Trailer" },
    { site: "YouTube", key: "pqrstuvwxyz", type: "Trailer", name: "Official Teaser" }
  ] }) });
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl,
    inspectYoutube: async id => {
      active++;
      peak = Math.max(peak, active);
      inspected.push(id);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return null;
    }
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie" });
  assert.equal(inspected.length, 3, "the verification fan-out must fit the addon deadline");
  assert.ok(peak <= 3, "verifier fan-out must remain capped at three");
  assert.equal(result.length, 5, "uninspected candidates remain eligible as unknown fallbacks");
});


test("TMDB keeps later candidates when the inspected top three are unusable", async () => {
  const inspected = [];
  const fetchImpl = async () => ({ ok: true, json: async () => ({ results: [
    { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "4K Official Trailer" },
    { site: "YouTube", key: "lmnopqrstuv", type: "Trailer", name: "1080p Official Trailer" },
    { site: "YouTube", key: "mnopqrstuvw", type: "Trailer", name: "720p Official Trailer" },
    { site: "YouTube", key: "opqrstuvwxy", type: "Trailer", name: "Official Trailer" }
  ] }) });
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl,
    inspectYoutube: async id => {
      inspected.push(id);
      return { available: false, height: 0 };
    }
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie" });
  assert.equal(inspected.length, 3);
  assert.deepEqual(result.map(item => item.ytId), ["opqrstuvwxy"]);
  assert.equal(result[0].resolutionVerified, false);
});

test("TMDB excludes a trailer only when YouTube verifies the uploader as KinoCheck", async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ results: [
    { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Official Trailer", official: true },
    { site: "YouTube", key: "lmnopqrstuv", type: "Trailer", name: "Official Trailer", official: true },
    { site: "YouTube", key: "mnopqrstuvw", type: "Trailer", name: "Official Trailer", official: true }
  ] }) });
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl,
    inspectYoutube: async id => id === "abcdefghijk"
      ? { available: true, height: 1080, authorName: "KinoCheck" }
      : id === "lmnopqrstuv"
        ? { available: true, height: 1080, authorName: "Official Studio" }
        : null
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie" });
  assert.deepEqual(result.map(item => item.ytId), ["lmnopqrstuv", "mnopqrstuvw"]);
});

test("TMDB does not reject unknown uploader identity or titles that merely mention KinoCheck", async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ results: [
    { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "KinoCheck Official Trailer" }
  ] }) });
  const provider = createTmdbProvider({
    apiKey: "test-key",
    fetchImpl,
    inspectYoutube: async () => ({ available: null, height: 0 })
  });
  const result = await provider.resolve({ tmdbId: "603", type: "movie" });
  assert.deepEqual(result.map(item => item.ytId), ["abcdefghijk"]);
});


test("TMDB passes configured playback country to YouTube availability checks", async () => {
  let inspectedRegion = null;
  const provider = createTmdbProvider({
    apiKey: "test-key",
    regionCode: "RO",
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [
      { site: "YouTube", key: "abcdefghijk", type: "Trailer", name: "Official Trailer" }
    ] }) }),
    inspectYoutube: async (_id, options) => {
      inspectedRegion = options.regionCode;
      return { available: true, height: 1080 };
    }
  });
  const result = await provider.resolve({ tmdbId: "1429", type: "series" });
  assert.equal(inspectedRegion, "RO");
  assert.equal(result.length, 1);
});
