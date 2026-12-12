import test from "node:test";
import assert from "node:assert/strict";
import { resolveTrailer } from "../src/matching/resolve.js";
import { createImdbProvider } from "../src/providers/imdb.js";

const imdbStream = {
  name: "TrailerPlus · IMDb",
  title: "IMDb · 1080p",
  url: "https://imdb.example/trailer.mp4",
  height: 1080,
  qualityVerified: true,
  cacheTtlSeconds: 900
};
const empty = async () => [];

function parsed(overrides = {}) {
  return {
    imdbId: "tt1234567", tmdbId: "603", tvdbId: null, kitsuId: null,
    malId: null, anilistId: null, anidbId: null, season: null, episode: null,
    ...overrides
  };
}

test("IMDb is first and stops the chain when a verified trailer is found", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return [imdbStream]; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } },
    kinoCheckProvider: { resolve: async () => { calls.push("KinoCheck"); return []; } }
  });
  assert.equal(result.source, "IMDb");
  assert.deepEqual(calls, ["IMDb"]);
  assert.equal(result.streams.length, 1);
});

test("IMDb receives a full primary-provider window before TMDB fallback", async () => {
  let receivedTimeout = 0;
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    deadlineMs: 27000,
    imdbProvider: {
      timeoutMs: 6500,
      resolve: async ({ timeoutMs }) => {
        receivedTimeout = timeoutMs;
        calls.push("IMDb");
        return [imdbStream];
      }
    },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } }
  });
  assert.equal(result.source, "IMDb");
  assert.ok(receivedTimeout >= 6000, "IMDb should receive its reserved primary-provider window");
  assert.deepEqual(calls, ["IMDb"]);
});

test("real IMDb adapter is wired as the primary source and returns verified HD", async () => {
  const calls = [];
  const imdbProvider = createImdbProvider({
    timeoutMs: 2800,
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes("graphql.imdb.com")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { title: { primaryVideos: { edges: [{ node: {
              id: "vi123456789",
              playbackURLs: [{
                url: "https://imdb-video.media-imdb.com/vi123456789/DEF_1080p.mp4",
                videoMimeType: "MP4",
                videoDefinition: "DEF_1080p"
              }]
            }}] } } }
          })
        };
      }
      throw new Error("unexpected IMDb request");
    }
  });
  let tmdbCalled = false;
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    deadlineMs: 8500,
    imdbProvider,
    tmdbProvider: { resolve: async () => { tmdbCalled = true; return []; } },
    tenraiProvider: { resolve: async () => [] },
    kinoCheckProvider: { resolve: async () => [] }
  });
  assert.equal(result.source, "IMDb");
  assert.equal(result.streams.length, 1);
  assert.match(result.streams[0].url, /imdb-video\.media-imdb\.com/);
  assert.equal(tmdbCalled, false);
  assert.ok(calls.some(url => url.includes("graphql.imdb.com")));
});

test("TMDB is the first fallback after an empty IMDb result", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => {
      calls.push("TMDB");
      return [{ source: "TMDB", ytId: "tmdbfallback1", title: "TMDB official trailer" }];
    } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } },
    kinoCheckProvider: { resolve: async () => { calls.push("KinoCheck"); return []; } }
  });
  assert.equal(result.source, "TMDB");
  assert.deepEqual(calls, ["IMDb", "TMDB"]);
  assert.equal(result.streams[0].ytId, "tmdbfallback1");
});

test("confirmed anime reaches Tenrai only after both IMDb and TMDB fail", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed({ malId: "54492" }),
    type: "series",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { timeoutMs: 100, resolve: async ({ malId }) => {
      calls.push("Tenrai");
      assert.equal(malId, "54492");
      return [{ source: "Tenrai", ytId: "tenraianime01", title: "Anime trailer" }];
    } },
    kinoCheckProvider: { resolve: async () => { calls.push("KinoCheck"); return []; } }
  });
  assert.equal(result.source, "Tenrai");
  assert.deepEqual(calls, ["IMDb", "TMDB", "Tenrai"]);
  assert.equal(result.streams[0].ytId, "tenraianime01");
});

test("Tenrai is never queried for non-anime titles", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } },
    kinoCheckProvider: { resolve: async () => {
      calls.push("KinoCheck");
      return [{ source: "KinoCheck", ytId: "kinocheck01", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.deepEqual(calls, ["IMDb", "TMDB", "KinoCheck"]);
});

test("KinoCheck is the final fallback after IMDb, TMDB and anime-only Tenrai fail", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed({ malId: "16498" }),
    type: "series",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { timeoutMs: 100, resolve: async () => { calls.push("Tenrai"); return []; } },
    kinoCheckProvider: { resolve: async () => {
      calls.push("KinoCheck");
      return [{ source: "KinoCheck", ytId: "kinocheck02", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.deepEqual(calls, ["IMDb", "TMDB", "Tenrai", "KinoCheck"]);
});

test("provider exceptions do not prevent the next fallback from being tried", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => { calls.push("IMDb"); throw new Error("IMDb unavailable"); } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); throw new Error("TMDB unavailable"); } },
    kinoCheckProvider: { resolve: async () => {
      calls.push("KinoCheck");
      return [{ source: "KinoCheck", ytId: "kinocheck03", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.deepEqual(calls, ["IMDb", "TMDB", "KinoCheck"]);
});

test("KinoCheck retries with the exact TMDB ID when its IMDb lookup has no candidate", async () => {
  const requests = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: empty },
    tmdbProvider: { resolve: empty },
    kinoCheckProvider: { resolve: async ids => {
      requests.push({ ...ids });
      if (ids.imdbId) return [];
      return [{ source: "KinoCheck", ytId: "kinocheck04", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].imdbId, "tt1234567");
  assert.equal(requests[1].imdbId, null);
  assert.equal(requests[1].tmdbId, "603");
});

test("KinoCheck still retries the TMDB ID when its IMDb-ID request errors", async () => {
  const requests = [];
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: empty },
    tmdbProvider: { resolve: empty },
    kinoCheckProvider: { resolve: async ids => {
      requests.push({ ...ids });
      if (ids.imdbId) throw new Error("IMDb-ID lookup failed");
      return [{ source: "KinoCheck", ytId: "kinocheck07", title: "Official trailer" }];
    } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.equal(result.streams[0].ytId, "kinocheck07");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].imdbId, null);
  assert.equal(requests[1].tmdbId, "603");
});

test("a successful provider returns exactly one stream and never mixes sources", async () => {
  const result = await resolveTrailer({
    parsed: parsed(),
    type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: empty },
    tmdbProvider: { resolve: empty },
    kinoCheckProvider: { resolve: async () => [
      { source: "KinoCheck", ytId: "kinocheck05", title: "Official trailer" },
      { source: "KinoCheck", ytId: "kinocheck06", title: "Another trailer" }
    ] }
  });
  assert.equal(result.streams.length, 1);
  assert.equal(result.streams[0].ytId, "kinocheck05");
});


test("provider timeouts preserve the full fallback chain and reserve later windows", async () => {
  const calls = [], received = { kino: 0 };
  const never = () => new Promise(() => {});
  const result = await resolveTrailer({
    parsed: parsed({ malId: "54492" }), type: "series", deadlineMs: 27000,
    identifierResolver: { timeoutMs: 4500, resolve: async () => never() },
    imdbProvider: { timeoutMs: 6500, resolve: async ({ timeoutMs }) => { calls.push("IMDb"); received.imdb = timeoutMs; return never(); } },
    tmdbProvider: { timeoutMs: 5000, resolve: async ({ timeoutMs }) => { calls.push("TMDB"); received.tmdb = timeoutMs; return never(); } },
    tenraiProvider: { timeoutMs: 4000, resolve: async ({ timeoutMs }) => { calls.push("Tenrai"); received.tenrai = timeoutMs; return never(); } },
    kinoCheckProvider: { timeoutMs: 6000, resolve: async ({ timeoutMs, imdbId }) => { calls.push(imdbId ? "KinoCheck IMDb" : "KinoCheck TMDB"); received.kino += timeoutMs; return imdbId ? never() : [{ source: "KinoCheck", ytId: "kinotimeout1" }]; } }
  });
  assert.equal(result.source, "KinoCheck");
  assert.deepEqual(calls, ["IMDb", "TMDB", "Tenrai", "KinoCheck IMDb", "KinoCheck TMDB"]);
  assert.ok(received.imdb >= 6000);
  assert.ok(received.tmdb >= 4500);
  assert.ok(received.tenrai >= 3500);
  assert.ok(received.kino >= 5000);
  assert.equal(result.attempts.filter(item => item.outcome === "timeout").length, 5);
  assert.equal(result.attempts[0].provider, "ID enrichment");
  assert.equal(result.attempts[0].outcome, "timeout");
});

test("non-anime requests skip Tenrai and preserve its time for KinoCheck", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(), type: "movie", deadlineMs: 27000,
    imdbProvider: { timeoutMs: 6500, resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { timeoutMs: 5000, resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async () => { calls.push("Tenrai"); return []; } },
    kinoCheckProvider: { timeoutMs: 6000, resolve: async ({ timeoutMs, imdbId }) => {
      calls.push(imdbId ? "KinoCheck IMDb" : "KinoCheck TMDB");
      assert.ok(timeoutMs >= 2500); return imdbId ? [] : [{ source: "KinoCheck", ytId: "kinotimeout2" }];
    } }
  });
  assert.deepEqual(calls, ["IMDb", "TMDB", "KinoCheck IMDb", "KinoCheck TMDB"]);
  assert.equal(result.source, "KinoCheck");
});

test("provider attempts report elapsed time, allotted budget and result", async () => {
  const result = await resolveTrailer({
    parsed: parsed(), type: "movie",
    imdbProvider: { timeoutMs: 100, resolve: async () => [] },
    tmdbProvider: { timeoutMs: 100, resolve: async () => [{ source: "TMDB", ytId: "tmdbtiming01" }] }
  });
  assert.equal(result.attempts[0].provider, "IMDb");
  assert.equal(result.attempts[0].outcome, "empty");
  assert.ok(result.attempts[0].budgetMs >= 6000);
  assert.equal(result.attempts[1].provider, "TMDB");
  assert.equal(result.attempts[1].outcome, "candidate_found");
  assert.ok(result.attempts[1].durationMs >= 0);
});


test("IMDb-only AIOMetadata requests reserve Tenrai time for anime identity enrichment", async () => {
  const calls = [];
  const result = await resolveTrailer({
    parsed: parsed(), type: "series", deadlineMs: 5500,
    identifierResolver: { resolve: async value => ({ ...value, malId: "54492" }) },
    imdbProvider: { resolve: async () => { calls.push("IMDb"); return []; } },
    tmdbProvider: { resolve: async () => { calls.push("TMDB"); return []; } },
    tenraiProvider: { resolve: async ({ malId }) => { calls.push("Tenrai"); assert.equal(malId, "54492"); return [{ source: "Tenrai", ytId: "tenraiaio001" }]; } },
    kinoCheckProvider: { resolve: async () => { calls.push("KinoCheck"); return []; } }
  });
  assert.equal(result.source, "Tenrai");
  assert.deepEqual(calls, ["IMDb", "TMDB", "Tenrai"]);
  assert.ok(result.attempts.every(item => item.budgetMs > 0));
});
