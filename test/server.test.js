import test from "node:test";
import assert from "node:assert/strict";
import { createTrailerFlowServer } from "../src/server.js";
import { MemoryCache } from "../src/cache/memory-cache.js";
import { SingleFlight } from "../src/cache/single-flight.js";
import { config } from "../src/config.js";

async function withServer(options, run) {
  const server = createTrailerFlowServer({
    appConfig: { ...config, resolutionTimeoutMs: 800, cacheTtlSeconds: 600 },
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
    assert.equal(manifest.version, "1.1.0");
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

test("brand mark is served as a cache-safe SVG asset", async () => {
  await withServer({}, async base => {
    const response = await fetch(base + "/logo.svg");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /image\\/svg\\+xml/);
    assert.match(await response.text(), /<svg/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  });
});

test("Nuvio movie stream route returns the exact streams envelope", async () => {
  const imdbProvider = {
    timeoutMs: 100,
    resolve: async () => [{
      name: "Trailer+ · IMDb",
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
        name: "Trailer+ · IMDb",
        title: "IMDb · 1080p",
        url: "https://cdn.example/trailer.mp4"
      }]
    });
  });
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
    assert.equal(status.integration, "aiometadata-stream-v2");
    const manifestResponse = await fetch(base + "/manifest.json", { cache: "no-store" });
    const manifest = await manifestResponse.json();
    assert.equal(status.version, manifest.version);
    assert.equal(status.version, "1.1.0");
    assert.equal(status.providers.kinoCheck, true);
    assert.equal(status.resolutionPolicy.fallback, "KinoCheck → TMDB");
    assert.deepEqual(status.resolutionPolicy.providerOrder, ["Tenrai (confirmed anime only)", "IMDb", "KinoCheck", "TMDB"]);
    assert.equal(status.providers.tenraiAnimeTrailers, true);
    assert.ok(status.providerHealth.identifierEnrichment);
    assert.ok(status.providerHealth.tenrai);
    assert.equal(status.providerHealth.tenrai.lastOutcome, "not_requested");
    assert.equal(status.resolutionPolicy.tenraiAnimeRejectsConfirmedHeightAtOrBelow, 480);
    assert.equal(status.resolutionPolicy.tenraiAnimeAllowsUnknownResolution, true);
    assert.equal(status.resolutionPolicy.maxStreamsPerRequest, 1);
    assert.equal(status.resolutionPolicy.mixesProviders, false);
    assert.equal(typeof status.providerHealth.kinoCheck.cooldownActive, "boolean");
    assert.equal(status.resolutionPolicy.imdbMinimumVerifiedHeight, 1080);
    assert.equal(status.resolutionPolicy.tmdbAllowsUnknownResolution, true);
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
        name: "Trailer+ · Tenrai",
        title: "Tenrai · Official Trailer · 1080p verified",
        ytId: "abcdefghijk",
        cacheTtlSeconds: 3600
      }];
    }
  };
  await withServer({ identifierResolver, tenraiProvider }, async base => {
    // AIOMetadata's trailer projection requests /stream/{type}/{IMDb ID}.json.
    const response = await fetch(base + "/stream/movie/tt1234567.json");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      streams: [{
        name: "Trailer+ · Tenrai",
        title: "Tenrai · Official Trailer · 1080p verified",
        ytId: "abcdefghijk"
      }]
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].imdbId, "tt1234567");
  });
});

test("AIOMetadata series trailer requests preserve the series resource type", async () => {
  let requestedType = null;
  const imdbProvider = {
    timeoutMs: 100,
    resolve: async ({ type }) => {
      requestedType = type;
      return [{
        name: "Trailer+ · IMDb",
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
        name: "Trailer+ · IMDb",
        title: "IMDb · 1080p",
        url: "https://cdn.example/series-trailer.mp4"
      }]
    });
  });
});
