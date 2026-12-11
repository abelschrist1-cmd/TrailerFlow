import test from "node:test";
import assert from "node:assert/strict";
import { createTmdbProvider } from "../src/providers/tmdb.js";

test("direct TMDB IDs return only YouTube candidates independently verified at 1080p+", async () => {
  const calls = [];
  const verifyCalls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    if (String(url).includes("/movie/603/videos")) return {ok:true,json:async()=>({results:[
      {site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Official Trailer",official:true},
      {site:"YouTube",key:"lmnopqrstuv",type:"Trailer",name:"Second Trailer",official:false}
    ]})};
    throw new Error("unexpected URL");
  };
  const provider=createTmdbProvider({apiKey:"test-key",timeoutMs:1000,fetchImpl,verifyYoutube:async id=>{verifyCalls.push(id);return id==="abcdefghijk"?{verified:true,height:2160}:{verified:true,height:720};}});
  const result=await provider.resolve({tmdbId:"603",type:"movie",season:null});
  assert.equal(calls.length,1);
  assert.deepEqual(verifyCalls,["abcdefghijk","lmnopqrstuv"]);
  assert.deepEqual(result.map(item=>item.ytId),["abcdefghijk"]);
  assert.equal(result[0].height,2160);
  assert.equal(result[0].qualityVerified,true);
  assert.match(result[0].title,/2160p verified/);
});

test("unknown, unavailable, and 720p YouTube renditions are rejected", async () => {
  const fetchImpl=async()=>({ok:true,json:async()=>({results:[
    {site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Official Trailer"},
    {site:"YouTube",key:"lmnopqrstuv",type:"Trailer",name:"Another Trailer"}
  ]})});
  const provider=createTmdbProvider({apiKey:"test-key",fetchImpl,verifyYoutube:async id=>id==="abcdefghijk"?null:{verified:true,height:720}});
  assert.deepEqual(await provider.resolve({tmdbId:"603",type:"movie",season:null}),[]);
});

test("TVDB IDs are mapped through TMDB before strict trailer verification", async () => {
  const calls=[];
  const fetchImpl=async url=>{
    const value=String(url);calls.push(value);
    if(value.includes("/find/81189?external_source=tvdb_id")) return {ok:true,json:async()=>({tv_results:[{id:1399}]})};
    if(value.includes("/tv/1399/videos")) return {ok:true,json:async()=>({results:[{site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Official Trailer"}]})};
    throw new Error("unexpected URL "+value);
  };
  const provider=createTmdbProvider({apiKey:"test-key",timeoutMs:1000,fetchImpl,verifyYoutube:async()=>({verified:true,height:1080})});
  const result=await provider.resolve({tvdbId:"81189",type:"series",season:null});
  assert.equal(calls.length,2);
  assert.equal(result[0].height,1080);
  assert.equal(result[0].qualityVerified,true);
});

test("fan edits, reactions, clips and featurettes never reach verification", async () => {
  const verified=[];
  const fetchImpl=async()=>({ok:true,json:async()=>({results:[
    {site:"YouTube",key:"fanedit0001",type:"Trailer",name:"Fan Made Trailer"},
    {site:"YouTube",key:"reacts00001",type:"Trailer",name:"Official Trailer Reaction"},
    {site:"YouTube",key:"realtrail01",type:"Trailer",name:"Theatrical Trailer"},
    {site:"YouTube",key:"featurette1",type:"Trailer",name:"Behind the Scenes Featurette"}
  ]})});
  const provider=createTmdbProvider({apiKey:"test-key",fetchImpl,verifyYoutube:async id=>{verified.push(id);return {verified:true,height:1080};}});
  const result=await provider.resolve({tmdbId:"603",type:"movie",season:null});
  assert.deepEqual(verified,["realtrail01"]);
  assert.deepEqual(result.map(item=>item.ytId),["realtrail01"]);
});

test("TMDB numeric size and title text never count as verified quality", async () => {
  const fetchImpl=async()=>({ok:true,json:async()=>({results:[
    {site:"YouTube",key:"abcdefghijk",type:"Trailer",name:"Official Trailer 4K",size:1080}
  ]})});
  const provider=createTmdbProvider({apiKey:"test-key",fetchImpl});
  assert.deepEqual(await provider.resolve({tmdbId:"603",type:"movie",season:null}),[]);
});
