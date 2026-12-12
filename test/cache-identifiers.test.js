import test from "node:test";
import assert from "node:assert/strict";
import { createTrailerFlowServer } from "../src/server.js";
import { MemoryCache } from "../src/cache/memory-cache.js";
import { SingleFlight } from "../src/cache/single-flight.js";
import { config } from "../src/config.js";

test("distinct AIOMetadata anime IDs never share a stream cache entry", async () => {
  const server = createTrailerFlowServer({
    appConfig: { ...config, resolutionTimeoutMs: 1200, cacheTtlSeconds: 600 },
    cacheStore: new MemoryCache(600, 20),
    singleFlightStore: new SingleFlight(),
    identifierResolver: { resolve: async parsed => parsed },
    imdbProvider: { resolve: async () => [] },
    kinoCheckProvider: {
      resolve: async parsed => [{
        source: "KinoCheck", name: "Trailer+ · KinoCheck",
        title: "Exact anime mapping", ytId: parsed.kitsuId === "1" ? "aaaaaaaaaaa" : "bbbbbbbbbbb"
      }]
    },
    tmdbProvider: { resolve: async () => [] }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const base = "http://127.0.0.1:" + server.address().port;
    const first = await (await fetch(base + "/stream/series/kitsu%3A1.json")).json();
    const second = await (await fetch(base + "/stream/series/kitsu%3A2.json")).json();
    assert.equal(first.streams[0].ytId, "aaaaaaaaaaa");
    assert.equal(second.streams[0].ytId, "bbbbbbbbbbb");
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
