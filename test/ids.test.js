import test from "node:test";
import assert from "node:assert/strict";
import { parseVideoId } from "../src/matching/ids.js";

test("parses an IMDb ID", () => {
  const parsed = parseVideoId("tt0133093");
  assert.equal(parsed.imdbId, "tt0133093");
  assert.equal(parsed.tmdbId, null);
});

test("parses an encoded IMDb series episode ID", () => {
  const parsed = parseVideoId("tt0944947%3A1%3A2");
  assert.equal(parsed.imdbId, "tt0944947");
  assert.equal(parsed.season, 1);
  assert.equal(parsed.episode, 2);
});

test("parses a direct TMDB movie or series ID", () => {
  assert.equal(parseVideoId("tmdb%3A1399").tmdbId, "1399");
});

test("parses a TVDB series ID with season and episode", () => {
  const parsed = parseVideoId("tvdb%3A81189%3A2%3A4");
  assert.equal(parsed.tvdbId, "81189");
  assert.equal(parsed.season, 2);
  assert.equal(parsed.episode, 4);
});

test("parses AIOMetadata anime namespaces", () => {
  assert.equal(parseVideoId("kitsu%3A12345").kitsuId, "12345");
  assert.equal(parseVideoId("mal%3A16498").malId, "16498");
  assert.equal(parseVideoId("anilist%3A1").anilistId, "1");
  assert.equal(parseVideoId("anidb%3A23").anidbId, "23");
});

test("rejects malformed, unsupported and unsafe IDs", () => {
  for (const id of ["not-an-imdb-id","tmdb:abc","tvdb:123/../../etc","tmdb:0","kitsu:0","tmdb%ZZ","tvdb:999999999999999999999","tt0133093:"+ "9".repeat(10)+":1"]) {
    assert.equal(parseVideoId(id), null, id);
  }
});
