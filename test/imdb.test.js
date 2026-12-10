import test from "node:test";
import assert from "node:assert/strict";
import {
  heightOf,
  parseImdbGraphql,
  parseImdbTitlePage,
  parseImdbVideoPage,
  highestHlsHeight,
  selectMp4,
  cacheLifetimeForUrl
} from "../src/providers/imdb.js";

const enc = (definition, ext = "mp4", mime = "MP4") => ({
  url: "https://imdb-video.media-imdb.com/vi123456789/" + definition + "." + ext,
  videoMimeType: mime,
  videoDefinition: definition
});

test("IMDb GraphQL query response parses the primary trailer and playback encodings", () => {
  const result = parseImdbGraphql({
    data: { title: { primaryVideos: { edges: [{ node: {
      id: "vi123456789",
      playbackURLs: [enc("DEF_SD"), enc("DEF_1080p"), enc("DEF_2160p")]
    }}] } } }
  });
  assert.equal(result.status, "found");
  assert.equal(selectMp4(result.video.encodings)?.height, 2160);
});

test("empty primaryVideos is a definitive missing result", () => {
  assert.deepEqual(parseImdbGraphql({data:{title:{primaryVideos:{edges:[]}}}}), {status:"missing"});
});

test("GraphQL errors remain pending and are marked as a refusal", () => {
  assert.deepEqual(parseImdbGraphql({errors:[{message:"field unavailable"}]}), {status:"pending",refused:true});
});

test("GraphQL video without playback encodings falls through to title-page lookup", () => {
  assert.equal(parseImdbGraphql({data:{title:{primaryVideos:{edges:[{node:{id:"vi123456789",playbackURLs:[]}}]}}}}).status,"pending");
});

test("height labels cover IMDb definitions", () => {
  assert.equal(heightOf("DEF_2160p"),2160);
  assert.equal(heightOf("UHD"),2160);
  assert.equal(heightOf("FHD"),1080);
  assert.equal(heightOf("HD"),720);
  assert.equal(heightOf("SD"),480);
  assert.equal(heightOf("AUTO"),0);
});

test("title-page JSON projection finds the primary video in nested page props", () => {
  const html = '<script id="__NEXT_DATA__" type="application/json">' +
    JSON.stringify({props:{pageProps:{aboveTheFoldData:{id:"tt1234567",primaryVideos:{edges:[{node:{
      id:"vi123456789",playbackURLs:[enc("DEF_1080p")]
    }}]}}}}}) +
    '</script>';
  const result = parseImdbTitlePage(html,"tt1234567");
  assert.equal(result.status,"found");
  assert.equal(result.video.id,"vi123456789");
});

test("video-page JSON is matched to the requested video id", () => {
  const html = '<script id="__NEXT_DATA__">' + JSON.stringify({
    props:{pageProps:{videoPlaybackData:{video:{id:"vi123456789",playbackURLs:[enc("DEF_720p")]}}}}
  }) + '</script>';
  assert.equal(parseImdbVideoPage(html,"vi123456789").video.encodings[0].height,720);
  assert.equal(parseImdbVideoPage(html,"vi999999999").status,"pending");
});

test("HLS master resolution is read only from valid stream variants", () => {
  const manifest = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio\"\n" +
    "#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO=\"audio\"\n1080.m3u8\n" +
    "#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=3840x2160,AUDIO=\"audio\"\n2160.m3u8\n";
  assert.equal(highestHlsHeight(manifest),2160);
  assert.equal(highestHlsHeight("#EXTM3U\n#EXTINF:4\nsegment.ts"),0);
});

test("signed IMDb URLs are cached only up to expiry minus the safety margin", () => {
  const now = 1_800_000_000_000;
  const expiry = Math.floor((now + 20 * 60_000) / 1000);
  assert.equal(cacheLifetimeForUrl("https://cdn.example/trailer.mp4?Expires="+expiry,now,1800),300);
  assert.equal(cacheLifetimeForUrl("https://cdn.example/trailer.mp4",now,1800),1800);
});

test("MP4 selection prefers the highest available progressive encoding", () => {
  const chosen = selectMp4([enc("DEF_720p"),enc("DEF_2160p"),enc("DEF_1080p")]);
  assert.equal(chosen.height,2160);
});
