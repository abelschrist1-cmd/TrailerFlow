# TrailerFlow

**Intelligent multi-ID trailer discovery and quality selection for Nuvio.**

TrailerFlow is a standalone stream addon. It adds trailer playback options without replacing metadata supplied by AIOMetadata, Cinemeta, or other metadata addons.

## Status

Early development. The Nuvio protocol foundation, IMDb resolver, and TMDB fallback are implemented with regression tests. IMDb discovery follows the publicly visible resolver flow in Nuvio Arc as closely as a server-side addon can. The underlying IMDb GraphQL endpoint is undocumented and is not an official public API, so compatibility cannot be guaranteed.

## AIOMetadata integration

TrailerFlow is designed to sit behind AIOMetadata's existing trailer-addon integration. AIOMetadata remains responsible for metadata, title identity, and passing trailer information into Nuvio; TrailerFlow only resolves and ranks trailer streams.

- The manifest exposes the standard `stream` resource for movies and series and accepts IMDb IDs (`tt…`), matching AIOMetadata's IMDb-ID request flow.
- The stream endpoint returns the standard `{ "streams": [...] }` response, with direct `url` entries for IMDb MP4/HLS and `ytId` entries for TMDB YouTube fallbacks.
- No AIOMetadata fork, metadata-provider selection, catalog, or artwork configuration needs to be replaced.
- AIOMetadata's documented default trailer-addon timeout is 6 seconds. TrailerFlow therefore has a separate 4.8-second resolution deadline, leaving time for network and response overhead. IMDb and TMDB are queried concurrently; a slow provider is abandoned while any completed provider results are retained.
- If TrailerFlow has no usable candidate, AIOMetadata can continue using its metadata-provider trailer fallback.

The AIOMetadata integration currently supplies an IMDb ID to the trailer addon; it does not send every metadata-provider ID as a bundle. TrailerFlow uses that IMDb ID to discover IMDb candidates and map the title through TMDB. Direct TMDB and TVDB IDs are also supported when another client calls TrailerFlow directly.

## Global YouTube discovery

When `YOUTUBE_API_KEY` is configured, TrailerFlow also resolves the supplied IMDb/TMDB/TVDB identity to a title through TMDB and searches YouTube worldwide using the title, release year, and trailer intent. It uses a configurable per-instance daily search budget (80 searches by default to protect the standard YouTube API quota), and requests embeddable, syndicated, public HD videos; checks video details and duration; removes obvious reactions, reviews, AMVs, recaps, and unrelated clips; then ranks title relevance and official-channel/title signals. Results are returned to AIOMetadata using its existing `ytId` stream field.

The Control Center at `/` provides provider health, a manual title-search test, setup guidance, and the AIOMetadata manifest URL. `/api/status` exposes only whether providers are configured; it never returns secrets. `/api/search?title=...` is a diagnostic search endpoint and is not required for AIOMetadata playback.

**YouTube quality limitation:** YouTube Data API exposes `videoDefinition=high`, not a guaranteed 1080p rendition. TrailerFlow therefore marks these candidates as HD with resolution unverified and keeps them as fallbacks. Verified IMDb 1080p/1440p/4K playback candidates remain preferred. It does not invent a 1080p label or upscale YouTube video.

The setup page intentionally does not collect or persist API secrets. Add `TMDB_API_KEY` and `YOUTUBE_API_KEY` as private Render environment variables; never paste keys into AIOMetadata JSON or a public manifest. A TVDB key is not currently used: TVDB IDs are mapped through TMDB when provided. AIOMetadata's current integration sends an IMDb ID, so the TVDB key would not improve that path.

## Intelligent resolution engine

TrailerFlow acts as the resolution and selection engine while AIOMetadata remains the metadata and integration layer.

1. **Identity normalization** — accepts IMDb IDs (tt…), direct TMDB IDs (tmdb:…), and TVDB IDs (tvdb:…). IMDb and TVDB identifiers are mapped through TMDB's external-ID Find endpoint; direct TMDB identifiers skip that lookup.
2. **Multi-candidate IMDb discovery** — asks IMDb for up to eight primary video candidates instead of blindly accepting the first result.
3. **Verified playback inspection** — evaluates available progressive MP4 and HLS master renditions, preserving the HLS master URL when it offers a higher resolution.
4. **Cross-provider ranking** — compares returned candidates using resolution, official status, trailer-vs-teaser classification, and direct-playback availability.
5. **1080p target policy** — 1080p and higher candidates are preferred. If none exist, TrailerFlow retains the best available lower/unknown-quality fallback instead of returning an empty result.
6. **Bounded fallback** — the public IMDb title/video-page path remains available, and TMDB can supply YouTube trailer IDs when IMDb has no usable candidate.

Resolution labels are evidence-based: IMDb quality is inspected from playback encodings and HLS manifests; TMDB's YouTube size field is provider-reported metadata, not a live YouTube stream probe. TrailerFlow does not upscale a source or claim that a 720p source is 1080p. The addon does not invent trailer IDs or label unrelated clips as official trailers.

## IMDb resolver: findings and implementation

The public Nuvio Arc source documents this flow:

1. POST to https://api.graphql.imdb.com/.
2. Send the x-imdb-client-name: nuvio-tv header.
3. Query title(id: $id) with primaryVideos(first: 1), then read each node's id and playbackURLs (url, videoMimeType, videoDefinition).
4. If the data service refuses, times out, returns GraphQL errors, or has no usable encodings, Arc falls back to the public IMDb title page in an in-app WebView.
5. The title page's __NEXT_DATA__ contains primaryVideos. If it provides a video ID but no inline playback URLs, Arc opens /video/{videoId}/ and reads props.pageProps.videoPlaybackData.video.
6. The playback selector compares progressive MP4 files and HLS master playlists. A 4K progressive MP4 can be used immediately. Otherwise it checks up to two distinct HLS masters within a short budget, keeps the master URL (preserving separate audio groups), chooses HLS only when its verified resolution is higher than the best progressive MP4, and prefers MP4 at equal resolution.
7. SD MP4 is held as a last resort only after the HD candidates have been conclusively inspected.

TrailerFlow implements steps 1–3, a bounded server-side version of steps 4–5, and the encoding-selection rules in step 6. The WebView itself cannot be reproduced in a generic server addon. IMDb may serve a bot challenge or refuse server-side page requests; TrailerFlow does not evade that protection. In that case the provider returns no IMDb result and TMDB can take over.

### Backoff and cache behavior

- IMDb data-service refusal (HTTP 401/403/429 or GraphQL errors): pause data-service calls for 30 minutes, but still permit the public-page fallback.
- Two consecutive transient data-service failures: pause data-service calls for five minutes.
- IMDb success cache: up to 30 minutes.
- IMDb SD fallback cache: up to five minutes.
- Empty lookups: five minutes.
- Signed media URL expiry is recognized from common query/path expiry fields and CloudFront policy data, with a 15-minute safety margin.

## TMDB fallback

TMDB maps the supplied IMDb title ID using its Find endpoint, then asks for the movie, TV-show, or season video list. Official trailers rank ahead of teasers and unofficial results. TMDB video records are returned as YouTube IDs; they are not IMDb-hosted MP4 files.

Nuvio's protocol documents ytId, but a recent app issue reports that ytId-only stream entries may not launch in some builds. This is a Nuvio client compatibility issue rather than a trailer lookup failure. Direct IMDb MP4/HLS URLs are the preferred path.

## Current implementation

- Nuvio manifest and stream endpoint.
- Movie and series IMDb, TMDB, and TVDB identifiers, including encoded episode IDs (ID:season:episode).
- IMDb GraphQL multi-video lookup (up to eight primary candidates) and public-page fallback.
- MP4/HLS quality selection, global cross-provider ranking, and signed-URL-aware caching.
- TMDB IMDb-ID mapping and YouTube fallback.\n- Global YouTube search provider and responsive Control Center with secret-safe provider diagnostics.
- AIOMetadata-compatible stream response and bounded resolution deadline.
- CORS, provider timeouts, in-memory cache, Dockerfile, and Node test suite.
- No catalog or metadata resources; TrailerFlow does not compete with metadata addons.

## Requirements

- Node.js 20+
- TMDB API key (required for ID-to-title mapping and TMDB fallback)\n- YouTube Data API v3 key (optional; enables global title-based search)

## Run locally

    npm install
    cp .env.example .env
    # Add TMDB_API_KEY and YOUTUBE_API_KEY to .env to enable metadata mapping and global YouTube search
    npm start

Open http://localhost:7000/manifest.json.

Run tests with npm test.

## Install in Nuvio

Deploy the service to an HTTPS host, then add its manifest URL in Settings → Content & Discovery → Addons:

    https://YOUR-HOST/manifest.json

## Configuration

| Variable | Default | Description |
|---|---:|---|
| PORT | 7000 | HTTP port |
| TMDB_API_KEY | — | TMDB v3 API key |\n| YOUTUBE_API_KEY | — | YouTube Data API v3 key for global title search |
| YOUTUBE_DAILY_SEARCH_LIMIT | 80 | Per-instance daily search.list budget (keeps default Google quota safe) |
| REQUEST_TIMEOUT_MS | 6500 | Per-request TMDB timeout |
| RESOLUTION_TIMEOUT_MS | 4800 | Total per-provider deadline; kept below AIOMetadata's documented 6-second default |
| CACHE_TTL_SECONDS | 21600 | Default successful-result cache duration |

## Research references

- [Arc IMDb API client](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerApi.kt)
- [Arc IMDb resolver](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerResolver.kt)
- [Arc playback selector](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbStreamSelector.kt)
- [Arc video data parser](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerData.kt)
- [Arc signed URL expiry handling](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/TrailerLinkExpiry.kt)
- [Nuvio addon protocol](https://nuvio.tv/docs/addon-protocol)
- [TMDB Find documentation](https://developer.themoviedb.org/docs/finding-data)

## Deployment

A Dockerfile is included. GitHub Actions is configured to run the Node test suite on pushes and pull requests to main.

## License

MIT. Provider integrations remain subject to their own terms and licenses.
