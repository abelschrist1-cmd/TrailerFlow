import test from "node:test";
import assert from "node:assert/strict";
import { TokenBucketRateLimiter } from "../src/security/rate-limiter.js";

test("token bucket allows a normal burst then enforces its refill rate", () => {
  let now = 10_000;
  const limiter = new TokenBucketRateLimiter({ now: () => now });
  const policy = { capacity: 2, refillPerSecond: 1 };
  assert.equal(limiter.consume("client-a", policy).allowed, true);
  assert.equal(limiter.consume("client-a", policy).allowed, true);
  const blocked = limiter.consume("client-a", policy);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 1);
  now += 1_000;
  assert.equal(limiter.consume("client-a", policy).allowed, true);
});

test("rate limiter bounds stored client keys", () => {
  let now = 0;
  const limiter = new TokenBucketRateLimiter({ maxEntries: 100, now: () => now });
  for (let index = 0; index < 150; index++) {
    limiter.consume("client-" + index, { capacity: 2, refillPerSecond: 1 });
  }
  assert.ok(limiter.size <= 100);
});
