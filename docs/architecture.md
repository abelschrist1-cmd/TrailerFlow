# TrailerFlow architecture

## Nuvio contract

TrailerFlow implements the Nuvio stream resource:

- GET /manifest.json
- GET /stream/{type}/{videoId}.json

The manifest declares movie and series types, IMDb tt IDs, and a stream resource. Responses use the standard streams array. A stream can expose either ytId or a direct url. Every response includes CORS and HTTP cache headers.

Reference: https://nuvio.tv/docs/addon-protocol

## Provider pipeline

Provider adapters expose a resolve method accepting imdbId, season, and episode. Providers are queried in declared order: IMDb first, TMDB second.

### IMDb

The IMDb adapter queries the undocumented IMDb GraphQL data service for a title's primaryVideos. It selects the highest available progressive MP4 at HD or above; if none exists, it checks up to two HLS master playlists for HD variants; SD MP4 is a final fallback. Direct media URLs are passed to Nuvio as stream URLs.

The adapter uses a short timeout and returns no result on malformed or inconclusive data. The endpoint is not an official public API contract and may change.

### TMDB

TMDB maps the IMDb ID with its Find endpoint and requests movie, show, or season video metadata. Official YouTube trailers rank above teasers and unofficial results. TMDB video results are returned as Nuvio YouTube IDs.

## Matching rules

- Accept IMDb title IDs in the tt######## form.
- Accept Nuvio episode IDs in the tt########:season:episode form.
- Reject malformed IDs rather than guessing a title.
- Prefer official trailers, then trailers over teasers, then larger video sizes and newer uploads.
- Deduplicate identical YouTube IDs and direct URLs.

## Cache and reliability

- Successful YouTube results use the configured cache TTL (default six hours).
- IMDb direct URLs use a shorter cache lifetime; known signed URL expiry is respected with a safety margin.
- Empty results are cached for five minutes.
- Each provider has a timeout.
- Provider errors are isolated; one failing provider does not prevent later providers from running.

## Arc research and boundaries

Arc's public source shows an IMDb GraphQL client requesting primaryVideos(first: 1) from https://api.graphql.imdb.com/ using the x-imdb-client-name: nuvio-tv header. It parses playback URLs and ranks progressive MP4 and HLS encodings. When the data service gives no clear answer, Arc can inspect the public title/video page in an in-app WebView. TrailerFlow currently implements the GraphQL data-service path only; it does not automate a browser or reproduce the app-side WebView fallback.

Arc's release-note workflow for home previews is separate: it tries YouTube and uses IMDb if YouTube refuses playback. TrailerFlow's addon order is IMDb first, then TMDB.

References:
- https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerApi.kt
- https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerResolver.kt
- https://github.com/ysosrs123/NuvioTV-Fork/releases
- https://nuvio.tv/docs/addon-protocol

## Known limitations in v0.1

- IMDb's GraphQL service is undocumented and may refuse requests.
- The addon does not yet implement Arc's title-page WebView fallback.
- TMDB requires a user-provided API key.
- Episode IDs currently resolve to show/season-level trailer metadata; they do not search episode-specific clips.
- Cache is process-local and resets on restart.