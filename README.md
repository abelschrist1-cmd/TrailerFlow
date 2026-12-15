# TrailerPlus

**Version 5.5.0 · An ID-aware, region-aware trailer discovery addon for Nuvio and AIOMetadata.**

TrailerPlus returns a compact, ordered fallback pack of up to **five** trailer choices. The existing manifest ID remains `com.trailerflow.nuvio`, so installations can update in place.

## Provider order

1. **IMDb** — primary source for all movies and series. Exact incoming IMDb IDs are resolved first; direct playback URLs are inspected for usable HD renditions.
2. **Tenrai** — first fallback for positively identified anime only. TrailerPlus maps exact provider IDs to a MyAnimeList ID; English-dub / English-trailer metadata is preferred before ambiguous and original-language candidates.
3. **TMDB** — metadata-linked YouTube trailer fallback. For series episode requests, episode videos are tried before season and series videos.
4. **YouTube Global** — an additional search-based fallback for movies and series. It uses the exact TMDB identity obtained from the incoming IMDb, TMDB, TVDB, Kitsu, MAL, AniList or AniDB ID crosswalks. It does not guess the movie from an unverified title.

IMDb, Tenrai and TMDB contribute at most one candidate each. YouTube Global can contribute up to two independently ranked candidates. Duplicate YouTube IDs and direct URLs are removed.

## Global search and regional replacement

YouTube Global uses the official YouTube Data API:

- Search the configured playback country first (Render is configured for `RO`).
- Require embeddable, HD search results.
- Hydrate candidate IDs and verify their title, year, duration and embeddability.
- Rank by canonical-title match, release-year consistency, production-company / channel relevance, official-trailer wording and inspected playback resolution.
- Reject reviews, reactions, recaps, fan edits, unrelated clips, duplicate trailers, non-embeddable videos and confirmed SD candidates.
- If the regional search has no acceptable candidate, perform a worldwide search. A worldwide result is only accepted when the player preflight positively confirms that it is viewable in the configured playback country at 720p or higher.

A worldwide search is a search for a different upload that is available in the viewer's region. It does **not** bypass a studio's country restriction, remove rights restrictions, or unlock the original video.

The YouTube Data API's `search.list` filters support region-specific results, embeddability and HD definition. TrailerPlus caps daily search calls to protect the API's separate search quota. The default cap is 60 searches per Pacific calendar day; the configured maximum is 100. A process-local counter resets at midnight America/Los_Angeles. Search results are cached, and a short negative cache avoids repeatedly searching titles with no suitable result.

## Identity and quality rules

- Exact incoming IDs are cross-referenced before YouTube Global runs. If identity enrichment detects a conflicting external-ID mapping, the conflicting TMDB identity is quarantined.
- Canonical TMDB title and release year are used for matching; title similarity alone is not enough to map an unrelated upload.
- YouTube Global requires the Data API to classify the candidate as embeddable and HD. A positive player inspection is used to verify observed resolution.
- Regional search results may remain eligible when player resolution metadata is inconclusive, because the search itself was scoped to the playback country and HD. They are never represented as verified 1080p unless the player inspection actually reports that resolution.
- Worldwide replacements in a configured region require a positive target-region playback inspection and at least 720p.
- IMDb prefers verified 1080p or higher; TMDB and Tenrai preserve their existing rules of rejecting confirmed SD / 480p-or-lower results while allowing unknown resolution where appropriate.
- Tenrai remains gated by an exact MAL ID; no title-only anime guessing is used.
- KinoCheck is not used as a provider or accepted as a global-search channel.

## Nuvio playback contract and limitation

The addon responds to `/stream/{type}/{videoId}.json` using the standard `{ "streams": [...] }` envelope. YouTube videos are returned as native `ytId` streams; IMDb direct files use `url`. Nuvio resolves YouTube playback on the device.

A server-side availability check cannot guarantee playback for every device, logged-in account or later rights change. The current Nuvio stream contract does not send a playback-failure callback to the addon, so TrailerPlus cannot automatically observe a failure after playback starts. Returning ordered alternate choices gives the client other options, but it does not promise automatic switching.

## Timeouts and caching

The resolver retains its bounded provider deadlines under AIOMetadata's six-second trailer-addon window. YouTube Global receives up to 2.2 seconds after exact ID enrichment. Successful result caching remains bounded by the shortest provider cache TTL; empty stream packs are cached briefly. Search-provider metadata and candidate caches are process-local and are reset on service restart.

## Configuration

Required for the existing metadata fallback: `TMDB_API_KEY`.

Required to enable the new global search source: `YOUTUBE_API_KEY`.

Optional:

| Variable | Default | Purpose |
| --- | ---: | --- |
| `PLAYBACK_REGION` | `RO` on Render | Two-letter playback country |
| `YOUTUBE_DAILY_SEARCH_LIMIT` | `60` | Maximum YouTube `search.list` calls per Pacific day (0 disables search; max 100) |
| `PORT` | `7000` | HTTP port |
| `REQUEST_TIMEOUT_MS` | `6500` | Upstream request timeout |
| `RESOLUTION_TIMEOUT_MS` | `5700` | Resolver deadline |
| `CACHE_TTL_SECONDS` | `21600` | Main stream cache |
| `CACHE_MAX_ENTRIES` | `1000` | Main cache size |

The Render service already has `YOUTUBE_API_KEY` and `YOUTUBE_DAILY_SEARCH_LIMIT` environment-variable names configured; the key value is never returned by diagnostics.

## Development

```sh
npm ci
npm test
npm start
```

Install using `https://trailerflow.onrender.com/manifest.json`.
