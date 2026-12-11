import test from "node:test";
import assert from "node:assert/strict";
import { resolveWithDeadline } from "../src/matching/provider-deadline.js";

test("caps a slow provider below the addon timeout budget", async () => {
  const provider = {
    timeoutMs: 100,
    resolve: () => new Promise(resolve => setTimeout(() => resolve(["late"]), 100))
  };
  await assert.rejects(
    resolveWithDeadline(provider, {}, { defaultTimeoutMs: 100, deadlineMs: 20 }),
    /provider timeout after 20ms/
  );
});

test("keeps a provider result that arrives before the deadline", async () => {
  const provider = {
    timeoutMs: 100,
    resolve: async () => ["usable trailer"]
  };
  const result = await resolveWithDeadline(
    provider,
    {},
    { defaultTimeoutMs: 100, deadlineMs: 100 }
  );
  assert.deepEqual(result, ["usable trailer"]);
});

test("uses the configured default when a provider has no own timeout", async () => {
  const provider = { resolve: async () => ["TMDB result"] };
  const result = await resolveWithDeadline(
    provider,
    {},
    { defaultTimeoutMs: 100, deadlineMs: 50 }
  );
  assert.deepEqual(result, ["TMDB result"]);
});
