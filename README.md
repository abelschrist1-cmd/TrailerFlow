# TrailerFlow

**Intelligent IMDb-first trailer playback for Nuvio, with KinoCheck discovery and a smartly ranked TMDB fallback.**

TrailerFlow is a standalone stream addon that works alongside AIOMetadata. AIOMetadata remains responsible for title metadata and integration; TrailerFlow resolves trailer playback.

## Provider priority

1. **IMDb first.** Resolve primary IMDb videos and inspect actual playback encodings.
2. **IMDb strict quality gate.** Accept verified 1080p, 1440p or 4K only. Reject unknown, SD, 480p and 720p.
3. **KinoCheck additional source.** Translate IMDb/TMDB IDs directly and TVDB IDs through TMDB, retrieve official trailer IDs, and pass them to Nuvio as YouTube streams. Reject confirmed sub-HD playback; when inspection is unavailable, retain the provider's stated 1080p minimum as an unverified guarantee.
4. **TMDB flexible fallback.** Allow unknown/unverified resolution; reject explicit SD/480p-or-lower labels and confirmed low-resolution playback when observable. Use available resolution hints for ranking, never as proof.
5. **No source mixing.** A response contains candidates from one provider only.

There is no YouTube smart-search engine. TrailerFlow does not run broad YouTube searches or depend on the unofficial `youtubei.js` client.

## KinoCheck integration

KinoCheck is queried by exact IMDb or TMDB identifier. For TVDB-only requests, TrailerFlow uses its configured TMDB API key to translate the TVDB ID to a TMDB series ID before calling KinoCheck. It uses /movies for movies and /shows for series; KinoCheck does not expose season-specific filtering, so series requests use the series-level trailer collection. The provider returns YouTube video IDs, which TrailerFlow exposes through Nuvio's normal ytId stream field so playback stays inside Nuvio. Trailer candidates must be categorized as trailers; clips, featurettes, fan edits, reactions and explicit low-quality labels are filtered. A positive playback inspection below 720p is rejected. Unknown inspection is allowed only because KinoCheck advertises a 1080p minimum, and is labelled unverified. Source attribution is retained in stream metadata.

The public API documents a default limit of 1,000 requests per day. KINOCHECK_API_KEY is optional and can be added after registering for expanded access. See the [KinoCheck API](https://api.kinocheck.com/) and [KinoCheck embedding guidance](https://www.kinocheck.com/contact).

## Intelligent TMDB selection

TMDB's video list identifies candidate trailer IDs but does not establish playback quality. TrailerFlow intentionally allows unknown/unverified resolution from TMDB so useful official trailers are not discarded. A lightweight YouTube player inspection rejects confirmed 480p-or-lower playback when metadata is available, but inspection failure does not disqualify a candidate. Resolution hints help ranking only; they are never represented as verified playback quality.

Candidates are scored in this order:
1. Explicit resolution hints in the video name (4K, 1440p, 1080p, 720p); ranking hints only.
2. TMDB's official-upload flag.
3. "Official" wording in the video name.
4. Full Trailer entries over Teasers.
5. Theatrical/final trailer wording and recency as tie-breakers.

Unknown-quality trailers are allowed when they are otherwise relevant. Explicit SD, 480p/480i, 360p/360i, 240p, or 144p labels are rejected before playback. When YouTube player metadata is reachable, confirmed 480p-or-lower playback is also rejected; if resolution inspection is unavailable, the TMDB candidate remains eligible. Obvious fan edits, AMVs, reactions, reviews, recaps, explanations, parodies, compilations, gameplay, featurettes, interviews, clips, and unrelated promo material are filtered. YouTube IDs are validated and duplicate IDs are collapsed to their strongest candidate. The native Nuvio/YouTube player chooses the actual available rendition; TrailerFlow does not claim that TMDB resolution is verified.

## IMDb primary

- Uses IMDb primary video metadata for the supplied IMDb title ID.
- Inspects progressive MP4 encodings and HLS master playlists.
- Accepts verified 1080p+ only.
- Rejects 720p, SD/480p and unknown resolutions.
- Falls back to KinoCheck, then TMDB, if IMDb cannot provide an eligible playable rendition.

## Reliability and performance

- **Single-flight resolution:** concurrent requests for the same title share one upstream IMDb/KinoCheck/TMDB lookup.
- **Bounded LRU cache:** frequently requested titles stay warm while old entries are evicted at capacity.
- **Expiry-aware IMDb caching:** signed playback URLs are not cached beyond their safe expiry window.
- **Short negative cache:** missing results are cached briefly to avoid hammering providers.
- **Safe operational metrics:** `/api/status` exposes cache counters, cache capacity and in-flight resolution count without revealing secrets or signed trailer URLs.

## AIOMetadata integration

- Standard `stream` resource for movies and series.
- Accepts IMDb IDs (`tt…`), TMDB IDs (`tmdb:…`), and TVDB IDs (`tvdb:…`). KinoCheck is queried between IMDb and TMDB fallback.
- Returns `{ "streams": [...] }`, using direct `url` entries for verified-HD IMDb and `ytId` entries for KinoCheck/TMDB YouTube playback.
- No AIOMetadata fork, metadata-provider selection, catalog, or artwork configuration needs to change.

## Endpoints

- `/manifest.json` — addon manifest.
- `/stream/{type}/{videoId}.json` — Nuvio stream response.
- `/api/status` — version, provider policy and safe performance counters.
- `/` — Control Center.

## Requirements and local setup

- Node.js 20+
- TMDB API key
- Internet access to IMDb, KinoCheck and TMDB

    npm install
    cp .env.example .env
    # Add TMDB_API_KEY to .env
    npm start

Run tests with `npm test`.

## Install in Nuvio

Use the deployed manifest URL in AIOMetadata's trailer addon settings:

    https://YOUR-HOST/manifest.json

## Configuration

| Variable | Default | Description |
|---|---:|---|
| PORT | 7000 | HTTP port |
| TMDB_API_KEY | — | TMDB API key for title ID mapping, TVDB-to-TMDB translation and fallback trailer entries |
| KINOCHECK_API_KEY | — | Optional KinoCheck API key for expanded quota |
| REQUEST_TIMEOUT_MS | 6500 | Per-request provider timeout |
| RESOLUTION_TIMEOUT_MS | 4800 | Total resolution budget (kept below AIOMetadata's 6-second default) |
| CACHE_TTL_SECONDS | 21600 | Default successful-result cache duration |
| CACHE_MAX_ENTRIES | 1000 | Maximum in-memory cache entries before LRU eviction |

## References

- [Nuvio addon protocol](https://nuvio.tv/docs/addon-protocol)
- [KinoCheck API documentation](https://api.kinocheck.com/)
- [TMDB Find documentation](https://developer.themoviedb.org/docs/finding-data)
- [TMDB videos documentation](https://developer.themoviedb.org/reference/movie-videos)
- [Arc IMDb API client](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerApi.kt)
- [Arc IMDb resolver](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerResolver.kt)
- [Arc playback selector](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbStreamSelector.kt)

## Deployment

A Dockerfile is included. GitHub Actions runs the Node test suite on pushes and pull requests to main.

## License

MIT. Provider integrations remain subject to their own terms and licenses.
