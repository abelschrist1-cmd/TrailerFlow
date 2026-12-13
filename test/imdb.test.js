import test from "node:test";
import assert from "node:assert/strict";
import {
  heightOf,
  parseImdbGraphql,
  parseImdbTitlePage,
  parseImdbVideoPage,
  highestHlsHeight,
  selectMp4,
  cacheLifetimeForUrl,
  selectPlayback,
  createImdbProvider
} from "../src/providers/imdb.js";

const isImdbGraphqlRequest = value => {
  try { return new URL(String(value)).hostname === "api.graphql.imdb.com"; }
  catch { return false; }
};

const enc = (definition, ext = "mp4", mime = "MP4") => ({
  url: "https://imdb-video.media-imdb.com/vi123456789/" + definition + "." + ext,
  videoMimeType: mime,
  videoDefinition: definition,
  height: heightOf(definition),
  mp4: true,
  hls: false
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

test("IMDb uses partial GraphQL video data when unrelated fields report errors", () => {
  const result = parseImdbGraphql({
    errors: [{ message: "nonessential field failed" }],
    data: { title: { primaryVideos: { edges: [
      { node: { id: "vi123456789", playbackURLs: [enc("DEF_1080p")] } }
    ] } } }
  });
  assert.equal(result.status, "found");
  assert.equal(result.video.id, "vi123456789");
});

test("GraphQL operation errors remain pending so the public-page fallback can run", () => {
  assert.deepEqual(parseImdbGraphql({errors:[{message:"field unavailable"}]}), {status:"pending"});
});

test("GraphQL retains video IDs even when playback encodings are omitted", () => {
  const result = parseImdbGraphql({data:{title:{primaryVideos:{edges:[{node:{id:"vi123456789",playbackURLs:[]}}]}}}});
  assert.equal(result.status,"found");
  assert.equal(result.video.id,"vi123456789");
  assert.deepEqual(result.video.encodings,[]);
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

test("4K progressive MP4 is selected immediately without an HLS request", async () => {
  const video = {id:"vi123456789",encodings:[enc("DEF_2160p"),{url:"https://cdn.example/master.m3u8",hls:true,mp4:false,height:0}]};
  const selected = await selectPlayback(video, async () => { throw new Error("should not fetch HLS"); });
  assert.equal(selected.height,2160);
  assert.match(selected.url,/2160p\.mp4$/);
});

test("higher-resolution HLS master beats a lower-resolution MP4", async () => {
  const video = {id:"vi123456789",encodings:[enc("DEF_1080p"),{url:"https://cdn.example/master.m3u8",hls:true,mp4:false,height:0}]};
  const selected = await selectPlayback(video, async () => ({
    ok:true,
    text:async()=>"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=10000000,RESOLUTION=3840x2160\n2160.m3u8"
  }));
  assert.equal(selected.url,"https://cdn.example/master.m3u8");
  assert.equal(selected.height,2160);
});

test("equal-resolution HLS keeps the faster progressive MP4", async () => {
  const video = {id:"vi123456789",encodings:[enc("DEF_1080p"),{url:"https://cdn.example/master.m3u8",hls:true,mp4:false,height:0}]};
  const selected = await selectPlayback(video, async () => ({
    ok:true,
    text:async()=>"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\n1080.m3u8"
  }));
  assert.match(selected.url,/1080p\.mp4$/);
});

test("SD MP4 is never selected, even when it is the only encoding", async () => {
  const sd = {id:"vi123456789",encodings:[enc("DEF_SD")]};
  const selected = await selectPlayback(sd, fetch);
  assert.equal(selected,null);
  const uncertain = {id:"vi123456789",encodings:[enc("DEF_SD"),{url:"https://cdn.example/master.m3u8",hls:true,mp4:false,height:0}]};
  const noFallback = await selectPlayback(uncertain, async () => { throw new Error("manifest unavailable"); });
  assert.equal(noFallback,null);
});

test("IMDb refusal triggers backoff and immediately yields to TMDB without HTML probing", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (isImdbGraphqlRequest(url)) return {ok:false,status:403};
    throw new Error("IMDb HTML should not be requested after refusal");
  };
  const provider = createImdbProvider({fetchImpl});
  assert.deepEqual(await provider.resolve({imdbId:"tt1234567"}), []);
  assert.deepEqual(await provider.resolve({imdbId:"tt1234568"}), []);
  assert.equal(calls.length,1);
  assert.ok(isImdbGraphqlRequest(calls[0]));
});
test("IMDb hydrates GraphQL video IDs directly through their video pages", async () => {
  const titleHtml = '<script id="__NEXT_DATA__">' + JSON.stringify({
    props:{pageProps:{aboveTheFoldData:{primaryVideos:{edges:[{node:{id:"vi123456789",playbackURLs:[]}}]}}}}
  }) + '</script>';
  const videoHtml = '<script id="__NEXT_DATA__">' + JSON.stringify({
    props:{pageProps:{videoPlaybackData:{video:{id:"vi123456789",playbackURLs:[enc("DEF_1080p")]}}}}
  }) + '</script>';
  const calls = [];
  const fetchImpl = async (url) => {
    const value = String(url);
    calls.push(value);
    if (isImdbGraphqlRequest(value)) return {ok:true,status:200,json:async()=>({data:{title:{primaryVideos:{edges:[{node:{id:"vi123456789",playbackURLs:[]}}]}}}})};
    if (value.includes("/title/tt1234567/")) return {ok:true,status:200,text:async()=>titleHtml};
    if (value.includes("/video/vi123456789/")) return {ok:true,status:200,text:async()=>videoHtml};
    throw new Error("unexpected request: " + value);
  };
  const provider = createImdbProvider({fetchImpl});
  const result = await provider.resolve({imdbId:"tt1234567"});
  assert.equal(result[0].source,"IMDb");
  assert.match(result[0].url,/1080p\.mp4$/);
  assert.ok(calls.some(url => url.includes("/video/vi123456789/")));
  assert.equal(calls.some(url => url.includes("/title/tt1234567/")), false,
    "a playback URL should be recovered without requiring the title page");
});

test("IMDb signed URL expiry supports path-style expiry markers", () => {
  const now = 1_800_000_000_000;
  const expiry = Math.floor((now + 40 * 60_000) / 1000);
  assert.equal(cacheLifetimeForUrl("https://cdn.example/expire/"+expiry+"/trailer.mp4",now,1800),1500);
});

test("two transient API failures pause API calls while title-page fallback stays active", async () => {
  let now = 1_800_000_000_000;
  let apiCalls = 0;
  let pageCalls = 0;
  const fetchImpl = async (url) => {
    if (isImdbGraphqlRequest(url)) {
      apiCalls += 1;
      return {ok:false,status:500};
    }
    pageCalls += 1;
    return {ok:true,status:200,text:async()=>"<html>challenge</html>"};
  };
  const provider = createImdbProvider({fetchImpl,now:()=>now});
  await provider.resolve({imdbId:"tt1234567"});
  await provider.resolve({imdbId:"tt1234568"});
  await provider.resolve({imdbId:"tt1234569"});
  assert.equal(apiCalls,2);
  assert.equal(pageCalls,2);
  now += 5 * 60_000;
  await provider.resolve({imdbId:"tt1234570"});
  assert.equal(apiCalls,3);
  assert.equal(pageCalls,3);
});

test("IMDb CloudFront Policy expiry is decoded with its custom Base64 alphabet", () => {
  const now = 1_800_000_000_000;
  const expiry = Math.floor((now + 50 * 60_000) / 1000);
  const policy = Buffer.from(JSON.stringify({
    Statement:[{Condition:{DateLessThan:{"AWS:EpochTime":expiry}}}]
  })).toString("base64").replace(/\+/g,"-").replace(/=/g,"_").replace(/\//g,"~");
  assert.equal(cacheLifetimeForUrl("https://cdn.example/trailer.mp4?Policy="+encodeURIComponent(policy),now,1800),1800);
});

test("IMDb retries title-page lookup when GraphQL playback URLs cannot be resolved", async () => {
  const pageHtml = '<script id="__NEXT_DATA__">' + JSON.stringify({
    props:{pageProps:{aboveTheFoldData:{primaryVideos:{edges:[{node:{
      id:"vi123456789",playbackURLs:[enc("DEF_1080p")]
    }}]}}}}
  }) + '</script>';
  const fetchImpl = async (url) => {
    const value = String(url);
    if (isImdbGraphqlRequest(value)) return {ok:true,status:200,json:async()=>({
      data:{title:{primaryVideos:{edges:[{node:{id:"vi123456789",playbackURLs:[{
        url:"https://cdn.example/master.m3u8",videoMimeType:"M3U8",videoDefinition:"DEF_AUTO"
      }]}}]}}}
    })};
    if (value === "https://cdn.example/master.m3u8") return {ok:false,status:503};
    if (value.includes("/title/tt1234567/")) return {ok:true,status:200,text:async()=>pageHtml};
    throw new Error("unexpected request: " + value);
  };
  const provider = createImdbProvider({fetchImpl});
  const result = await provider.resolve({imdbId:"tt1234567"});
  assert.equal(result[0].source,"IMDb");
  assert.match(result[0].url,/1080p\.mp4$/);
});


test("IMDb GraphQL parser retains multiple primary video candidates", () => {
  const result = parseImdbGraphql({
    data: { title: { primaryVideos: { edges: [
      { node: { id: "vi123456789", playbackURLs: [enc("DEF_720p")] } },
      { node: { id: "vi123456790", playbackURLs: [enc("DEF_1080p")] } },
      { node: { id: "vi123456791", playbackURLs: [enc("DEF_2160p")] } }
    ] } } }
  });
  assert.equal(result.status, "found");
  assert.equal(result.videos.length, 3);
  assert.equal(result.video.id, "vi123456789");
});


test("IMDb 720p-only playback is accepted as verified HD", async () => {
  const payload = {data:{title:{primaryVideos:{edges:[{node:{
    id:"vi123456789",playbackURLs:[enc("DEF_720p")]
  }}]}}}};
  const fetchImpl = async url => {
    if (isImdbGraphqlRequest(url)) return {ok:true,status:200,json:async()=>payload};
    if (String(url).includes("/title/tt1234567/")) return {ok:true,status:200,text:async()=>"<html>no additional videos</html>"};
    throw new Error("unexpected request");
  };
  const provider = createImdbProvider({fetchImpl});
  const result = await provider.resolve({imdbId:"tt1234567"});
  assert.equal(result.length,1);
  assert.equal(result[0].height,720);
  assert.equal(result[0].qualityVerified,true);
});

test("IMDb provider returns multiple candidates ordered by verified resolution", async () => {
  const payload = {
    data: { title: { primaryVideos: { edges: [
      { node: { id: "vi123456789", playbackURLs: [enc("DEF_720p")] } },
      { node: { id: "vi123456790", playbackURLs: [enc("DEF_1080p")] } },
      { node: { id: "vi123456791", playbackURLs: [enc("DEF_2160p")] } }
    ] } } }
  };
  const fetchImpl = async (url) => {
    if (isImdbGraphqlRequest(url)) {
      return { ok: true, status: 200, json: async () => payload };
    }
    throw new Error("unexpected network request");
  };
  const provider = createImdbProvider({ fetchImpl });
  const result = await provider.resolve({ imdbId: "tt1234567" });
  assert.deepEqual(result.map(item => item.height), [2160, 1080, 720]);
  assert.equal(result[0].fallback, false);
  assert.equal(result.length, 3);
  assert.equal(result[1].fallback, false);
});


test("IMDb GraphQL lookup propagates the resolver abort signal upstream", async () => {
  let receivedSignal = null;
  const provider = createImdbProvider({
    fetchImpl: async (_url, options) => {
      receivedSignal = options.signal;
      return { ok: true, status: 200, json: async () => ({
        data: { title: { primaryVideos: { edges: [] } } }
      }) };
    }
  });
  const controller = new AbortController();
  await provider.resolve({ imdbId: "tt1234567", signal: controller.signal });
  assert.ok(receivedSignal instanceof AbortSignal);
  controller.abort(new Error("test cancellation"));
  assert.equal(receivedSignal.aborted, true);
});

test("IMDb drops untrusted playback hosts but retains the video ID for recovery", () => {
  const result = parseImdbGraphql({
    data: { title: { primaryVideos: { edges: [{ node: {
      id: "vi123456789",
      playbackURLs: [
        { url: "https://127.0.0.1:443/private.m3u8", videoMimeType: "application/x-mpegURL" },
        { url: "https://imdb-video.media-imdb.com.attacker.invalid/master.m3u8", videoMimeType: "application/x-mpegURL" },
        { url: "http://imdb-video.media-imdb.com/master.m3u8", videoMimeType: "application/x-mpegURL" }
      ]
    }}] } } }
  });
  assert.equal(result.status, "found");
  assert.equal(result.video.id, "vi123456789");
  assert.deepEqual(result.video.encodings, [], "untrusted playback URLs must not survive parsing");
});

test("IMDb HLS inspection refuses redirects outside its trusted CDN", async () => {
  let requestOptions;
  const selected = await selectPlayback({
    id: "vi123456789",
    encodings: [{ url: "https://imdb-video.media-imdb.com/master.m3u8", hls: true, mp4: false, height: 0 }]
  }, async (_url, options) => {
    requestOptions = options;
    return {
      ok: true,
      text: async () => "#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\n1080.m3u8"
    };
  });
  assert.equal(requestOptions.redirect, "error");
  assert.equal(selected.height, 1080);
});


test("verified IMDb trailer results are reused across repeated title and episode requests", async () => {
  let fetchCalls = 0;
  let now = 1_800_000_000_000;
  const payload = {
    data: { title: { primaryVideos: { edges: [{ node: {
      id: "vi123456789",
      playbackURLs: [enc("DEF_2160p")]
    }}] } } }
  };
  const provider = createImdbProvider({
    now: () => now,
    fetchImpl: async () => {
      fetchCalls++;
      return { ok: true, status: 200, json: async () => payload };
    }
  });

  const first = await provider.resolve({ imdbId: "tt1234567" });
  const second = await provider.resolve({ imdbId: "tt1234567" });
  assert.equal(first[0].height, 2160);
  assert.deepEqual(second, first);
  assert.equal(fetchCalls, 2, "GraphQL plus one ranged MP4 accessibility probe");
  assert.deepEqual(provider.getStats(), { cachedTitles: 1, cacheHits: 1 });

  now += 30 * 60_000;
  await provider.resolve({ imdbId: "tt1234567" });
  assert.equal(fetchCalls, 4, "expired playback results must be fetched again");
});


test("IMDb keeps a still-valid signed URL even when its cache safety window is short", async () => {
  const now = 1_800_000_000_000;
  const expiry = Math.floor((now + 5 * 60_000) / 1000);
  const payload = { data: { title: { primaryVideos: { edges: [{ node: {
    id: "vi123456789",
    playbackURLs: [{
      url: "https://imdb-video.media-imdb.com/vi123456789/trailer.mp4?Expires=" + expiry,
      videoMimeType: "MP4", videoDefinition: "DEF_1080p"
    }]
  }}] } } } };
  const provider = createImdbProvider({
    now: () => now,
    fetchImpl: async url => {
      if (isImdbGraphqlRequest(url)) return { ok: true, status: 200, json: async () => payload };
      throw new Error("unexpected IMDb request");
    }
  });
  const result = await provider.resolve({ imdbId: "tt1234567" });
  assert.equal(result.length, 1);
  assert.equal(result[0].height, 1080);
  assert.equal(result[0].cacheTtlSeconds, 0);
});

test("IMDb keeps a valid playback URL when its resolution metadata is unknown", async () => {
  const payload = { data: { title: { primaryVideos: { edges: [{ node: {
    id: "vi123456789",
    playbackURLs: [{
      url: "https://imdb-video.media-imdb.com/vi123456789/DEF_AUTO.mp4",
      videoMimeType: "MP4", videoDefinition: "DEF_AUTO"
    }]
  }}] } } } };
  const provider = createImdbProvider({
    fetchImpl: async url => {
      if (isImdbGraphqlRequest(url)) return { ok: true, status: 200, json: async () => payload };
      throw new Error("unexpected IMDb request");
    }
  });
  const result = await provider.resolve({ imdbId: "tt1234567" });
  assert.equal(result.length, 1);
  assert.match(result[0].title, /resolution unverified/i);
  assert.equal(result[0].qualityVerified, false);
  assert.equal(result[0].resolutionVerified, false);
  assert.match(result[0].url, /DEF_AUTO\.mp4$/);
});

test("IMDb accepts verified 720p HD but rejects confirmed SD", async () => {
  const hd = await selectPlayback({ id: "vi123456789", encodings: [enc("DEF_720p")] }, async () => { throw new Error("no HLS"); });
  assert.equal(hd.height,720);
  const sd = await selectPlayback({ id: "vi123456790", encodings: [enc("DEF_SD")] }, async () => { throw new Error("no HLS"); });
  assert.equal(sd,null);
});


test("IMDb title-page fallback skips a broken first video page and finds the next usable trailer", async () => {
  const titleHtml = '<script id="__NEXT_DATA__">' + JSON.stringify({
    props: { pageProps: { aboveTheFoldData: { primaryVideos: { edges: [
      { node: { id: "vi123456789", playbackURLs: [] } },
      { node: { id: "vi123456790", playbackURLs: [] } }
    ] } } } }
  }) + '</script>';
  const goodVideoHtml = '<script id="__NEXT_DATA__">' + JSON.stringify({
    props: { pageProps: { videoPlaybackData: { video: {
      id: "vi123456790", playbackURLs: [enc("DEF_1080p")]
    } } } }
  }) + '</script>';
  const calls = [];
  const fetchImpl = async url => {
    const value = String(url);
    calls.push(value);
    if (isImdbGraphqlRequest(value)) return {
      ok: true, status: 200,
      json: async () => ({ data: { title: { primaryVideos: { edges: [
        { node: { id: "vi123456789", playbackURLs: [] } }
      ] } } } })
    };
    if (value.includes("/title/tt1234567/")) return {
      ok: true, status: 200, text: async () => titleHtml
    };
    if (value.includes("/video/vi123456789/")) return { ok: false, status: 404 };
    if (value.includes("/video/vi123456790/")) return {
      ok: true, status: 200, text: async () => goodVideoHtml
    };
    throw new Error("unexpected URL " + value);
  };
  const provider = createImdbProvider({ fetchImpl });
  const result = await provider.resolve({ imdbId: "tt1234567" });
  assert.equal(result[0].source, "IMDb");
  assert.match(result[0].url, /1080p\.mp4$/);
  assert.ok(calls.some(url => url.includes("/video/vi123456790/")));
});


test("IMDb skips a direct MP4 rejected by its ranged access check and tries the next HD rendition", async () => {
  const requests = [];
  const high = enc("DEF_2160p");
  const lower = enc("DEF_1080p");
  const selected = await selectPlayback({
    id: "vi123456789",
    encodings: [high, lower]
  }, async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url).includes("2160p")) {
      return { ok: false, status: 403, body: { cancel: async () => {} } };
    }
    return { ok: true, status: 206, body: { cancel: async () => {} } };
  });
  assert.equal(selected.height, 1080);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.headers.range, "bytes=0-1");
  assert.equal(requests[0].options.redirect, "error");
});
