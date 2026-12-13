import test from "node:test";
import assert from "node:assert/strict";
import { MemoryCache } from "../src/cache/memory-cache.js";

test("cache expires entries using its configured clock", () => {
  let now = 1000;
  const cache = new MemoryCache(60, 10, () => now);
  cache.set("a", ["trailer"], 2);
  assert.deepEqual(cache.get("a"), ["trailer"]);
  now += 2001;
  assert.equal(cache.get("a"), undefined);
});

test("cache evicts the least recently used entry at its size limit", () => {
  const cache = new MemoryCache(60, 2);
  cache.set("a", 1); cache.set("b", 2);
  assert.equal(cache.get("a"), 1);
  cache.set("c", 3);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.get("c"), 3);
  assert.equal(cache.getStats().evictions, 1);
});

test("cache reports the remaining TTL without changing its value", () => {
  let now = 1000;
  const cache = new MemoryCache(60, 10, () => now);
  cache.set("a", ["signed-url"], 10);
  assert.deepEqual(cache.getWithTtl("a"), { value: ["signed-url"], ttlSeconds: 10 });
  now += 6500;
  assert.deepEqual(cache.getWithTtl("a"), { value: ["signed-url"], ttlSeconds: 3 });
  assert.deepEqual(cache.getStats(), { entries: 1, maxEntries: 10, hits: 2, misses: 0, evictions: 0 });
});

test("cache tracks hits and misses without exposing cached values", () => {
  const cache = new MemoryCache(60, 2);
  cache.set("a", ["private-url"], 60);
  cache.get("a"); cache.get("missing");
  assert.deepEqual(cache.getStats(), { entries: 1, maxEntries: 2, hits: 1, misses: 1, evictions: 0 });
});

test("zero and invalid TTL values are not cached", () => {
  const cache = new MemoryCache(60, 2);
  cache.set("zero", 1, 0); cache.set("invalid", 2, Number.NaN);
  assert.equal(cache.get("zero"), undefined);
  assert.equal(cache.get("invalid"), undefined);
});
