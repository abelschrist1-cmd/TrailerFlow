import test from "node:test";
import assert from "node:assert/strict";
import { createTrailerFlowServer } from "../src/server.js";
import { MemoryCache } from "../src/cache/memory-cache.js";
import { SingleFlight } from "../src/cache/single-flight.js";
import { config } from "../src/config.js";
import { createIdentifierResolver } from "../src/matching/identifier-enrichment.js";

async function withServer(options, run) {
  const server = createTrailerFlowServer({
    appConfig: { ...config, resolutionTimeoutMs: 5700, cacheTtlSeconds: 600 },
    cacheStore: new MemoryCache(600, 20),
    singleFlightStore: new SingleFlight(),
    ...options
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    await run("http://127.0.0.1:" + server.address().port);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("manifest advertises Nuvio stream resource and supported ID prefixes", async () => {
  await withServer({}, async base => {
    const response = await fetch(base + "/manifest.json");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const manifest = await response.json();
    assert.equal(manifest.version, "5.5.0");
    assert.equal(manifest.id, "com.trailerflow.nuvio");
    assert.deepEqual(manifest.types, ["movie", "series"]);
    assert.ok(manifest.resources.some(resource =>
      resource.name === "stream" &&
      resource.types.includes("movie") &&
      resource.types.includes("series") &&
      resource.idPrefixes.includes("tt") &&
      resource.idPrefixes.includes("tmdb:") &&
      resource.idPrefixes.includes("tvdb:") && resource.idPrefixes.includes("kitsu:") && resource.idPrefixes.includes("mal:") && resource.idPrefixes.includes("anilist:") && resource.idPrefixes.includes("anidb:")
    ));
  });
});

test("control center ships a restrictive policy and baseline browser security headers", async () => {
  await withServer({}, async base => {
    const response = await fetch(base + "/");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-security-policy"), /default-src 'self'/);
    assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.match(response.headers.get("content-security-policy"), /script-src/);
    assert.match(response.headers.get("content-security-policy"), /script-src-attr/);
    assert.doesNotMatch(response.headers.get("content-security-policy"), /unsafe-inline/);
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.match(response.headers.get("permissions-policy"), /camera=\(\)/);
  });
});

test("control-center JavaScript is same-origin and no longer inline", async () => {
  await withServer({}, async base => {
    const page = await fetch(base + "/");
    const html = await page.text();
    assert.match(html, /<script src="\/app\.js" defer><\/script>/);
    assert.match(html, /<link rel="stylesheet" href="\/style\.css">/);
    assert.doesNotMatch(html, /<style>/);
    assert.doesNotMatch(html, /<script>\s*[^<]/);
    assert.doesNotMatch(html, /brandfetch\.io/);
    assert.match(html, /src="\/logos\/imdb\.png\?v=7"/);
    assert.match(html, /src="\/logos\/tmdb\.png\?v=7"/);
    assert.doesNotMatch(html, /kinocheck/i);
    const script = await fetch(base + "/app.js");
    assert.equal(script.status, 200);
    assert.match(script.headers.get("content-type"), /javascript/);
    assert.match(await script.text(), /updateStatus/);
    const stylesheet = await fetch(base + "/style.css");
    assert.equal(stylesheet.status, 200);
    assert.match(stylesheet.headers.get("content-type"), /text\/css/);
    assert.match(await stylesheet.text(), /--bg:/);
  });
});

test("CORS is limited to the public addon endpoints", async () => {
  await withServer({}, async base => {
    const manifestResponse = await fetch(base + "/manifest.json");
    assert.equal(manifestResponse.headers.get("access-control-allow-origin"), "*");
    const streamResponse = await fetch(base + "/stream/movie/not-a-valid-id.json");
    assert.equal(streamResponse.headers.get("access-control-allow-origin"), "*");
    const statusResponse = await fetch(base + "/api/status");
    assert.equal(statusResponse.headers.get("access-control-allow-origin"), null);
    const preflight = await fetch(base + "/api/status", { method: "OPTIONS" });
    assert.equal(preflight.status, 405);
  });
});

test("request throttling blocks bursts and ignores spoofed X-Forwarded-For", async () => {
  const seen = new Set();
  const rateLimiter = {
    consume(key) {
      if (key.startsWith("global:")) return { allowed: true, retryAfterSeconds: 0 };
      if (seen.has(key)) return { allowed: false, retryAfterSeconds: 2 };
      seen.add(key);
      return { allowed: true, retryAfterSeconds: 0 };
    }
  };
  await withServer({ rateLimiter }, async base => {
    const first = await fetch(base + "/manifest.json", { headers: { "x-forwarded-for": "203.0.113.10" } });
    const second = await fetch(base + "/manifest.json", { headers: { "x-forwarded-for": "203.0.113.99" } });
    assert.equal(first.status, 200);
    assert.equal(second.status, 429);
    assert.equal(second.headers.get("retry-after"), "2");
    assert.equal(second.headers.get("access-control-allow-origin"), "*");
  });
});

test("global request budget is a backstop across changing client addresses", async () => {
  let globalCalls = 0;
  const rateLimiter = {
    consume(key) {
      if (key === "global:stream") {
        globalCalls++;
        return { allowed: globalCalls === 1, retryAfterSeconds: 1 };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    }
  };
  await withServer({ rateLimiter }, async base => {
    const first = await fetch(base + "/stream/movie/not-a-valid-id.json");
    const second = await fetch(base + "/stream/movie/not-a-valid-id.json", {
      headers: { "cf-connecting-ip": "203.0.113.200" }
    });
    assert.equal(first.status, 200);
    assert.equal(second.status, 429);
    assert.equal(second.headers.get("retry-after"), "1");
  });
});

test("provider logos are served as correct SVG assets with safe content headers", async () => {
  await withServer({}, async base => {
    for (const name of ["imdb", "tmdb"]) {
      const response = await fetch(base + "/logos/" + name + ".svg");
      assert.equal(response.status, 200, name + " logo should exist");
      assert.match(response.headers.get("content-type"), /image\/svg\+xml/);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert.match(new TextDecoder().decode(bytes), /<svg[\s>]/);
    }
    for (const name of ["imdb", "tmdb"]) {
      const response = await fetch(base + "/logos/" + name + ".png");
      assert.equal(response.status, 200, name + " PNG logo should exist");
      assert.match(response.headers.get("content-type"), /image\/png/);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert.deepEqual([...bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    }
  });
});

test("brand mark is served as a cache-safe SVG asset", async () => {
  await withServer({}, async base => {
    const response = await fetch(base + "/logo.svg");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /image\/svg\+xml/);
    assert.match(await response.text(), /<svg/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  });
});

test("Nuvio movie stream route returns the exact streams envelope", async () => {
  const imdbProvider = {
    timeoutMs: 100,
    resolve: async () => [{
      name: "TrailerPlus · IMDb",
      title: "IMDb · 1080p",
      url: "https://cdn.example/trailer.mp4",
      height: 1080,
      qualityVerified: true,
      cacheTtlSeconds: 600
    }]
  };
  await withServer({ imdbProvider }, async base => {
    const response = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /application\/json/);
    const payload = await response.json();
    assert.deepEqual(payload, {
      streams: [{
        name: "TrailerPlus · IMDb",
        title: "IMDb · 1080p",
        url: "https://cdn.example/trailer.mp4"
      }]
    });
  });
});


test("YouTube Global is an exact-ID gated fallback and contributes two ordered choices", async () => {
  let searchIdentity = null;
  const appConfig = {
    ...config,
    tmdbApiKey: "tmdb-test-key",
    youtubeApiKey: "youtube-test-key",
    youtubeDailySearchLimit: 60,
    resolutionTimeoutMs: 5700,
    cacheTtlSeconds: 600
  };
  const youtubeSearchProvider = {
    timeoutMs: 100,
    getStats: () => ({ enabled: true, lastOutcome: "regional_or_worldwide_hd_candidates_found", searchesToday: 2, dailySearchLimit: 60 }),
    resolve: async parsed => {
      searchIdentity = { imdbId: parsed.imdbId, tmdbId: parsed.tmdbId, type: parsed.type };
      return [
        { source: "YouTube Global", name: "TrailerPlus · YouTube Global", title: "YouTube Global · 1080p verified · Official Trailer", ytId: "ddddddddddd" },
        { source: "YouTube Global", name: "TrailerPlus · YouTube Global", title: "YouTube Global · 720p verified · International Trailer", ytId: "eeeeeeeeeee" }
      ];
    }
  };
  await withServer({
    appConfig,
    identifierResolver: { resolve: async parsed => ({ ...parsed, tmdbId: "603" }) },
    imdbProvider: { timeoutMs: 100, resolve: async () => [] },
    tmdbProvider: { timeoutMs: 100, resolve: async () => [] },
    youtubeSearchProvider
  }, async base => {
    const response = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(payload.streams.map(item => item.ytId), ["ddddddddddd", "eeeeeeeeeee"]);
    assert.ok(payload.streams.every(item => item.name === "TrailerPlus · YouTube Global"));
    const status = await (await fetch(base + "/api/status")).json();
    assert.equal(status.providers.youtubeGlobalSearch, true);
    assert.equal(status.providerHealth.youtubeGlobalSearch.searchesToday, 2);
    assert.equal(status.resolutionPolicy.maxStreamsPerRequest, 5);
  });
  assert.deepEqual(searchIdentity, { imdbId: "tt1234567", tmdbId: "603", type: "movie" });
});

test("malformed IDs return a clean empty Nuvio stream response", async () => {
  await withServer({}, async base => {
    const response = await fetch(base + "/stream/movie/not-a-valid-id.json");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { streams: [] });
  });
});

test("status endpoint reports provider-specific resolution policy", async () => {
  await withServer({}, async base => {
    const response = await fetch(base + "/api/status");
    const status = await response.json();
    assert.equal(status.integration, "aiometadata-trailer-projection-v1");
    const manifestResponse = await fetch(base + "/manifest.json", { cache: "no-store" });
    const manifest = await manifestResponse.json();
    assert.equal(status.version, manifest.version);
    assert.equal(status.version, "5.5.0");
    assert.equal(status.resolutionPolicy.fallback, "Confirmed anime: Tenrai → TMDB → YouTube Global; regular content: TMDB → YouTube Global");
    assert.deepEqual(status.resolutionPolicy.providerOrder, ["IMDb", "Tenrai (confirmed anime only)", "TMDB", "YouTube Global"]);
    assert.equal(status.providers.tenraiAnimeTrailers, true);
    assert.equal(typeof status.providers.youtubeGlobalSearch, "boolean");
    assert.ok(status.providerHealth.youtubeGlobalSearch);
    assert.equal(status.providerHealth.youtubeGlobalSearch.lastOutcome, "not_requested");
    assert.ok(status.providerHealth.imdb);
    assert.ok(status.providerHealth.identifierEnrichment);
    assert.ok(status.providerHealth.tenrai);
    assert.equal(status.providerHealth.tenrai.lastOutcome, "not_requested");
    assert.equal(status.resolutionPolicy.tenraiAnimeRejectsConfirmedHeightAtOrBelow, 480);
    assert.equal(status.resolutionPolicy.tenraiAnimeAllowsUnknownResolution, true);
    assert.equal(status.resolutionPolicy.maxStreamsPerRequest, 5);
    assert.equal(status.resolutionPolicy.mixesProviders, true);
    assert.equal(status.resolutionPolicy.imdbPreferredVerifiedHeight, 1080);
    assert.equal(status.resolutionPolicy.imdbAllowsUnknownResolution, true);
    assert.equal(status.resolutionPolicy.tmdbAllowsUnknownResolution, true);
    assert.equal(status.resolutionPolicy.resolutionDeadlineMs, 5700);
    assert.equal(status.resolutionPolicy.emptyResultCacheTtlSeconds, 45);
    assert.equal(status.resolutionPolicy.tmdbRejectsExplicitSdAnd480pOrLower, true);
  });
});


test("AIOMetadata trailer bridge IMDb request returns its expected YouTube trailer shape", async () => {
  const calls = [];
  const identifierResolver = {
    resolve: async parsed => {
      calls.push({ ...parsed });
      return { ...parsed, malId: "28851" };
    }
  };
  const tenraiProvider = {
    timeoutMs: 100,
    resolve: async ({ malId, type }) => {
      assert.equal(malId, "28851");
      assert.equal(type, "movie");
      return [{
        source: "Tenrai",
        name: "TrailerPlus · Tenrai",
        title: "Tenrai · Official Trailer · 1080p verified",
        ytId: "abcdefghijk",
        cacheTtlSeconds: 3600
      }];
    }
  };
  const providerCalls = [];
  await withServer({
    identifierResolver,
    tenraiProvider,
    imdbProvider: { timeoutMs: 100, resolve: async () => { providerCalls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => { providerCalls.push("TMDB"); return []; } }
  }, async base => {
    // AIOMetadata's trailer projection requests /stream/{type}/{IMDb ID}.json.
    const response = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      streams: [{
        name: "TrailerPlus · Tenrai",
        title: "Tenrai · Official Trailer · 1080p verified",
        ytId: "abcdefghijk"
      }]
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].imdbId, "tt1234567");
  });
  assert.deepEqual([...providerCalls].sort(), ["IMDb", "TMDB"]);
});

test("AIOMetadata series trailer requests preserve the series resource type", async () => {
  let requestedType = null;
  const imdbProvider = {
    timeoutMs: 100,
    resolve: async ({ type }) => {
      requestedType = type;
      return [{
        name: "TrailerPlus · IMDb",
        title: "IMDb · 1080p",
        url: "https://cdn.example/series-trailer.mp4",
        height: 1080,
        qualityVerified: true
      }];
    }
  };
  await withServer({ identifierResolver: null, imdbProvider }, async base => {
    const response = await fetch(base + "/stream/series/tt0944947.json");
    assert.equal(response.status, 200);
    assert.equal(requestedType, "series");
    assert.deepEqual(await response.json(), {
      streams: [{
        name: "TrailerPlus · IMDb",
        title: "IMDb · 1080p",
        url: "https://cdn.example/series-trailer.mp4"
      }]
    });
  });
});


test("AIOMetadata IMDb-only requests fall back to TMDB using the enriched exact ID", async () => {
  let tmdbRequest = null;
  const identifierResolver = {
    resolve: async parsed => ({ ...parsed, tmdbId: "603", tvdbId: "81189" })
  };
  const tmdbProvider = {
    resolve: async parsed => {
      tmdbRequest = { ...parsed };
      return [{
        source: "TMDB", name: "TrailerPlus · TMDB",
        title: "TMDB · Official Trailer", ytId: "abcdefghijk"
      }];
    }
  };
  await withServer({
    identifierResolver,
    imdbProvider: { timeoutMs: 100, resolve: async () => [] },
    tmdbProvider
  }, async base => {
    const response = await fetch(base + "/stream/movie/tt0944947.json");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      streams: [{
        name: "TrailerPlus · TMDB",
        title: "TMDB · Official Trailer",
        ytId: "abcdefghijk"
      }]
    });
  });
  assert.equal(tmdbRequest.imdbId, "tt0944947");
  assert.equal(tmdbRequest.tmdbId, "603");
  assert.equal(tmdbRequest.tvdbId, "81189");
});

test("near-expiry IMDb URLs are returned without caching", async () => {
  let calls = 0;
  const imdbProvider = {
    timeoutMs: 100,
    resolve: async () => {
      calls++;
      return [{
        source: "IMDb",
        name: "TrailerPlus · IMDb",
        title: "IMDb · 1080p verified",
        url: "https://imdb-video.media-imdb.com/trailer.mp4",
        height: 1080,
        qualityVerified: true,
        resolutionVerified: true,
        cacheTtlSeconds: 0
      }];
    }
  };
  await withServer({ imdbProvider }, async base => {
    const first = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(first.headers.get("cache-control"), "no-store");
    assert.equal((await first.json()).streams.length, 1);
    const second = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(second.headers.get("cache-control"), "no-store");
    assert.equal((await second.json()).streams.length, 1);
  });
  assert.equal(calls, 2, "short-lived signed URLs must not enter the server cache");
});

test("cached signed stream headers use remaining TTL and diagnostics normalize provider name", async () => {
  let now = 1000;
  let calls = 0;
  const cacheStore = new MemoryCache(600, 20, () => now);
  const imdbProvider = {
    timeoutMs: 100,
    resolve: async () => {
      calls++;
      return [{
        source: "IMDb",
        name: "TrailerPlus · IMDb",
        title: "IMDb · 1080p verified",
        url: "https://imdb-video.media-imdb.com/trailer.mp4",
        height: 1080,
        qualityVerified: true,
        resolutionVerified: true,
        cacheTtlSeconds: 10
      }];
    }
  };
  await withServer({ cacheStore, imdbProvider }, async base => {
    const first = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(first.headers.get("cache-control"), "public, max-age=10");
    await first.json();

    now += 6500;
    const second = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(second.headers.get("cache-control"), "public, max-age=3");
    await second.json();

    const diagnostics = await (await fetch(base + "/api/diagnostics")).json();
    assert.equal(diagnostics.recentResolutions[0].provider, "IMDb");
    assert.equal(diagnostics.recentResolutions[0].cached, true);
  });
  assert.equal(calls, 1, "the second request should use the existing server cache entry");
});

test("provider diagnostics expose the selected source and YouTube inspection outcome", async () => {
  const imdbProvider = {
    timeoutMs: 100,
    resolve: async () => [{
      name: "TrailerPlus · IMDb",
      title: "Official Trailer · 1080p verified",
      url: "https://cdn.example/trailer.mp4",
      height: 1080,
      qualityVerified: true,
      cacheTtlSeconds: 600
    }]
  };
  await withServer({ imdbProvider }, async base => {
    const streamResponse = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(streamResponse.status, 200);
    const streamPayload = await streamResponse.json();
    assert.equal(streamPayload.streams.length, 1);
    assert.match(streamPayload.streams[0].title, /^IMDb ·/);

    const diagnosticsResponse = await fetch(base + "/api/diagnostics", { cache: "no-store" });
    assert.equal(diagnosticsResponse.status, 200);
    const diagnostics = await diagnosticsResponse.json();
    assert.equal(diagnostics.ok, true);
    assert.equal(diagnostics.recentResolutions[0].provider, "IMDb");
    assert.equal(diagnostics.recentResolutions[0].type, "movie");
    assert.equal(diagnostics.recentResolutions[0].qualityInspection.status, "verified");
    assert.equal(diagnostics.recentResolutions[0].qualityInspection.height, 1080);
  });
});

test("provider diagnostics mark unverified YouTube resolution as unknown", async () => {
  const tmdbProvider = {
    resolve: async () => [{
      name: "TrailerPlus · TMDB",
      title: "Trailer · resolution unverified",
      ytId: "abcdefghijk",
      source: "TMDB"
    }]
  };
  await withServer({
    identifierResolver: null,
    imdbProvider: { resolve: async () => [] },
    tmdbProvider
  }, async base => {
    await fetch(base + "/stream/movie/tmdb:603.json");
    const diagnostics = await (await fetch(base + "/api/diagnostics")).json();
    assert.equal(diagnostics.recentResolutions[0].provider, "TMDB");
    assert.equal(diagnostics.recentResolutions[0].qualityInspection.status, "unknown");
  });
});


test("AIOMetadata IMDb-only Apothecary Diaries request reaches Tenrai through TMDB and Kitsu", async () => {
  const calls = [];
  const identifierResolver = createIdentifierResolver({
    tmdbApiKey: "test-key",
    fetchImpl: async url => {
      const parsed = new URL(url);
      calls.push(parsed.href);
      if (parsed.hostname === "kitsu.io" && parsed.pathname === "/api/edge/mappings") {
        const site = parsed.searchParams.get("filter[externalSite]");
        if (site === "imdb") return { ok: true, json: async () => ({ data: [], included: [] }) };
        assert.equal(site, "themoviedb/tv");
        assert.equal(parsed.searchParams.get("filter[externalId]"), "220542");
        return { ok: true, json: async () => ({
          data: [{
            id: "apothecary-tmdb-map",
            type: "mappings",
            attributes: { externalSite: "themoviedb/tv", externalId: "220542" },
            relationships: { item: { data: { id: "47083", type: "anime" } } }
          }],
          included: [{ id: "47083", type: "anime" }]
        }) };
      }
      if (parsed.hostname === "api.themoviedb.org" && parsed.pathname === "/3/find/tt26743760") {
        assert.equal(parsed.searchParams.get("external_source"), "imdb_id");
        return { ok: true, json: async () => ({ tv_results: [{ id: 220542 }] }) };
      }
      if (parsed.hostname === "kitsu.io" && parsed.pathname === "/api/edge/anime/47083") {
        return { ok: true, json: async () => ({
          data: { id: "47083", type: "anime" },
          included: [
            { id: "mal", type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "54492" } },
            { id: "anilist", type: "mappings", attributes: { externalSite: "anilist/anime", externalId: "161645" } }
          ]
        }) };
      }
      if (parsed.hostname === "api.themoviedb.org" && parsed.pathname === "/3/tv/220542/external_ids") {
        return { ok: true, json: async () => ({ imdb_id: "tt26743760", tvdb_id: 900001 }) };
      }
      throw new Error("Unexpected identity request: " + parsed.href);
    }
  });
  let tenraiId = null;
  let imdbCalls = 0;
  let tmdbCalls = 0;
  const tenraiProvider = {
    timeoutMs: 100,
    resolve: async ({ malId, type }) => {
      tenraiId = malId;
      assert.equal(type, "series");
      return [{
        source: "Tenrai",
        name: "TrailerPlus · Tenrai",
        title: "Tenrai · The Apothecary Diaries Official Trailer · 1080p verified",
        ytId: "abcdefghijk",
        cacheTtlSeconds: 1800
      }];
    }
  };
  await withServer({
    identifierResolver,
    tenraiProvider,
    imdbProvider: { timeoutMs: 100, resolve: async () => { imdbCalls++; return []; } },
    tmdbProvider: { resolve: async () => { tmdbCalls++; return []; } }
  }, async base => {
    const response = await fetch(base + "/stream/series/tt26743760.json");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      streams: [{
        name: "TrailerPlus · Tenrai",
        title: "Tenrai · The Apothecary Diaries Official Trailer · 1080p verified",
        ytId: "abcdefghijk"
      }]
    });
  });
  assert.equal(tenraiId, "54492");
  assert.equal(imdbCalls, 1);
  assert.equal(tmdbCalls, 2);
  assert.ok(calls.some(url => url.includes("/3/find/tt26743760")));
  assert.ok(calls.some(url => url.includes("filter%5BexternalSite%5D=themoviedb%2Ftv")));
  const tmdbFindIndex = calls.findIndex(url => url.includes("/3/find/tt26743760"));
  const animeCrosswalkIndex = calls.findIndex(url => url.includes("filter%5BexternalSite%5D=themoviedb%2Ftv"));
  assert.ok(tmdbFindIndex >= 0 && animeCrosswalkIndex > tmdbFindIndex,
    "TMDB ID translation must happen before the anime-only Kitsu crosswalk");
});


test("request-correlated diagnostics expose the incoming and enriched identifiers", async () => {
  const identifierResolver = {
    resolve: async parsed => ({ ...parsed, tmdbId: "12345", tvdbId: "67890" })
  };
  const tmdbProvider = {
    resolve: async () => [{
      source: "TMDB",
      name: "TrailerPlus · TMDB",
      title: "Official Trailer · resolution unverified",
      ytId: "abcdefghijk"
    }]
  };
  await withServer({
    identifierResolver,
    imdbProvider: { timeoutMs: 100, resolve: async () => [] },
    tmdbProvider
  }, async base => {
    const response = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(response.status, 200);
    const diagnostics = await (await fetch(base + "/api/diagnostics", { cache: "no-store" })).json();
    const entry = diagnostics.recentResolutions[0];
    assert.match(entry.requestId, /^[0-9a-f-]{36}$/i);
    assert.equal(entry.requestedId, "tt1234567");
    assert.equal(entry.type, "movie");
    assert.equal(entry.identifiers.imdbId, "tt1234567");
    assert.equal(entry.identifiers.tmdbId, "12345");
    assert.equal(entry.identifiers.tvdbId, "67890");
    assert.equal(entry.cached, false);
    assert.equal(entry.outcome, "trailer_choices_returned");
    assert.ok(Number.isFinite(entry.durationMs));
    assert.ok(entry.attempts.some(attempt => attempt.provider === "ID enrichment"));
  });
});
