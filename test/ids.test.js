import test from "node:test";
import assert from "node:assert/strict";
import { parseVideoId } from "../src/matching/ids.js";

test("parses a movie IMDb ID", () => {
  assert.deepEqual(parseVideoId("tt0133093"), {
    imdbId: "tt0133093", season: null, episode: null
  });
});

test("parses an encoded series episode ID", () => {
  assert.deepEqual(parseVideoId("tt0944947%3A1%3A2"), {
    imdbId: "tt0944947", season: 1, episode: 2
  });
});

test("rejects malformed IDs", () => {
  assert.equal(parseVideoId("not-an-imdb-id"), null);
});
