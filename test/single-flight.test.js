import test from "node:test";
import assert from "node:assert/strict";
import { SingleFlight } from "../src/cache/single-flight.js";

test("concurrent requests for the same key share one resolution", async () => {
  const flight = new SingleFlight();
  let calls = 0, release;
  const task = () => { calls += 1; return new Promise(resolve => { release = resolve; }); };
  const first = flight.run("movie:tt1234567", task);
  const second = flight.run("movie:tt1234567", task);
  await Promise.resolve();
  assert.equal(calls, 1);
  release(["same result"]);
  assert.deepEqual(await first, ["same result"]);
  assert.deepEqual(await second, ["same result"]);
  assert.equal(flight.size, 0);
});

test("different keys resolve independently", async () => {
  const flight = new SingleFlight();
  const [a, b] = await Promise.all([
    flight.run("movie:a", async () => "A"),
    flight.run("movie:b", async () => "B")
  ]);
  assert.equal(a, "A"); assert.equal(b, "B");
});

test("failed requests are removed so a later request can retry", async () => {
  const flight = new SingleFlight();
  await assert.rejects(flight.run("movie:a", async () => { throw new Error("failed"); }), /failed/);
  assert.equal(flight.size, 0);
  assert.equal(await flight.run("movie:a", async () => "retry"), "retry");
});
