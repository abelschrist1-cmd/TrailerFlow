import test from "node:test";
import assert from "node:assert/strict";
import { parseVideoId } from "../src/matching/ids.js";

test("parses an IMDb ID", () => {
  assert.deepEqual(parseVideoId("tt0133093"), {
    imdbId: "tt0133093", tmdbId: null, tvdbId: null, season: null, episode: null
  });
});

test("parses an encoded IMDb series episode ID", () => {
  assert.deepEqual(parseVideoId("tt0944947%3A1%3A2"), {
    imdbId: "tt0944947", tmdbId: null, tvdbId: null, season: 1, episode: 2
  });
});

test("parses a direct TMDB movie or series ID", () => {
  assert.deepEqual(parseVideoId("tmdb%3A1399"), {
    imdbId: null, tmdbId: "1399", tvdbId: null, season: null, episode: null
  });
});

test("parses a TVDB series ID with season and episode", () => {
  assert.deepEqual(parseVideoId("tvdb%3A81189%3A2%3A4"), {
    imdbId: null, tmdbId: null, tvdbId: "81189", season: 2, episode: 4
  });
});

test("rejects malformed or unsupported IDs", () => {
  assert.equal(parseVideoId("not-an-imdb-id"), null);
  assert.equal(parseVideoId("tmdb:abc"), null);
  assert.equal(parseVideoId("tvdb:123/../../etc"), null);
});

test("rejects malformed percent escapes, unsafe numbers and oversized IDs", () => {
  assert.equal(parseVideoId("tmdb%ZZ"), null);
  assert.equal(parseVideoId("tmdb:0"), null);
  assert.equal(parseVideoId("tvdb:999999999999999999999"), null);
  assert.equal(parseVideoId("tt0133093:" + "9".repeat(10) + ":1"), null);
});
