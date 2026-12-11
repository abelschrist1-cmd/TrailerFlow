# TrailerFlow

**IMDb-first trailer playback for Nuvio, with TMDB as a complete fallback.**

TrailerFlow is a standalone stream addon that works alongside AIOMetadata. AIOMetadata remains responsible for title metadata and integration; TrailerFlow resolves trailer playback.

## Provider priority

TrailerFlow uses a sequential source policy:

1. **IMDb first.** Resolve the title's primary IMDb videos and inspect actual playback encodings.
2. **Accept IMDb only at 1080p or 720p.** Prefer 1080p or higher (including 1440p and 4K). Use verified 720p only when no 1080p+ rendition is available.
3. **Fall back to TMDB if IMDb has no usable HD trailer.** This includes an IMDb miss, inaccessible playback URL, failed format inspection, or only SD/unknown renditions.
4. **TMDB takes over completely.** Once fallback begins, IMDb candidates are discarded. TMDB's associated YouTube Trailer/Teaser entries are accepted without requiring trusted-channel verification or exact resolution metadata, provided they are not explicitly labelled SD/480p or lower.

There is no YouTube smart-search engine. TrailerFlow does not run broad YouTube searches, search channel names, inspect search-result candidates, or depend on the unofficial `youtubei.js` client.

## Resolution rules

### IMDb primary

- Uses IMDb's primary video metadata for the supplied IMDb title ID.
- Inspects progressive MP4 encodings and HLS master playlists.
- Accepts verified 1080p+ and verified 720p only.
- Rejects SD/480p and unknown resolutions.
- If IMDb cannot provide an eligible playable rendition, it is treated as unavailable and TMDB fallback begins.

### TMDB fallback

- Maps IMDb and TVDB IDs through TMDB's external-ID Find endpoint.
- Supports direct TMDB IDs.
- Uses TMDB's associated YouTube Trailer and Teaser entries.
- Does not require the channel to be on a trusted list.
- Does not require exact resolution metadata or live format inspection. TMDB's `size` field is not presented as verified playback quality.
- Accepts unknown resolution so Nuvio's native YouTube player can select the best available rendition.
- Rejects entries explicitly labelled SD, 480p/480i, 360p/360i, 240p, or 144p in their video name.
- Ranks explicit quality hints first, then official uploads, full trailers over teasers, and newer entries. A name-based quality hint is only a ranking hint, never a verified-resolution claim.
- Filters obvious fan-made edits, AMVs, reactions, reviews, recaps, explanations, parodies, compilations, gameplay videos, and unrelated uploads.
- Keeps unofficial entries eligible when they otherwise match; `official=false` is not a rejection criterion.

TMDB fallback results remain labelled **resolution unverified**. The native Nuvio/YouTube player chooses the rendition it can play; TrailerFlow does not claim that a TMDB video is 1080p or 720p based on metadata alone.

## No source mixing

The provider decision is per title:

- If IMDb returns at least one usable 1080p/720p playback source, only IMDb results are returned.
- If IMDb returns no usable source, only TMDB results are returned.
- TMDB is not queried after IMDb success.
- IMDb is not retried or merged after TMDB fallback begins.

## AIOMetadata integration

- The manifest exposes the standard `stream` resource for movies and series.
- It accepts IMDb IDs (`tt…`), TMDB IDs (`tmdb:…`), and TVDB IDs (`tvdb:…`).
- The stream endpoint returns `{ "streams": [...] }`, using direct `url` entries for IMDb and `ytId` entries for TMDB.
- AIOMetadata's current trailer integration supplies an IMDb ID; TrailerFlow uses that as the primary lookup key.
- No AIOMetadata fork, metadata-provider selection, catalog, or artwork configuration needs to be replaced.

## Control Center

The root route `/` serves a status page showing the active provider order and installation URL.

- `/api/status` exposes provider availability and the resolution policy without exposing secrets.
- The previous manual YouTube smart-search diagnostic endpoint has been removed.

## Requirements

- Node.js 20+
- TMDB API key
- Internet access to IMDb and TMDB

## Run locally

    npm install
    cp .env.example .env
    # Add TMDB_API_KEY to .env
    npm start

Open `http://localhost:7000/manifest.json`.

Run tests with:

    npm test

## Install in Nuvio

Deploy the service to an HTTPS host, then add its manifest URL in Settings → Content & Discovery → Addons:

    https://YOUR-HOST/manifest.json

## Configuration

| Variable | Default | Description |
|---|---:|---|
| PORT | 7000 | HTTP port |
| TMDB_API_KEY | — | TMDB API key for title ID mapping and fallback trailer entries |
| REQUEST_TIMEOUT_MS | 6500 | Per-request provider timeout |
| RESOLUTION_TIMEOUT_MS | 4800 | Total resolution budget, below AIOMetadata's documented 6-second default |
| CACHE_TTL_SECONDS | 21600 | Default successful-result cache duration |

## Research references

- [Nuvio addon protocol](https://nuvio.tv/docs/addon-protocol)
- [TMDB Find documentation](https://developer.themoviedb.org/docs/finding-data)
- [TMDB videos documentation](https://developer.themoviedb.org/reference/movie-videos)
- [Arc IMDb API client](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerApi.kt)
- [Arc IMDb resolver](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerResolver.kt)
- [Arc playback selector](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbStreamSelector.kt)

## Deployment

A Dockerfile is included. GitHub Actions runs the Node test suite on pushes and pull requests to main.

## License

MIT. Provider integrations remain subject to their own terms and licenses.
