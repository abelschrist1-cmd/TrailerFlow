# TrailerFlow

**Verified 1080p-preferred original-trailer discovery for Nuvio, with a strict 720p fallback floor.**

TrailerFlow is a standalone stream addon that works alongside AIOMetadata. AIOMetadata remains responsible for title metadata and integration; TrailerFlow discovers and ranks trailer playback sources.

## Strict quality policy

TrailerFlow now applies a hard minimum:

- **Preferred:** a candidate must expose an actual video rendition at **1080p or higher**. 1440p and 4K qualify.
- **Fallback:** verified 720p is allowed only when the complete eligible candidate pool contains no 1080p+ candidate.
- **Never allowed:** below 720p, SD, unknown resolution, audio-only formats, and provider-reported-only quality.
- Every accepted candidate must pass live format inspection; a missing or inaccessible format response is not treated as proof of quality.
- **There is no upload-age cutoff.** A genuine original trailer uploaded many years ago remains eligible if its actual formats meet the quality policy.

IMDb playback URLs are inspected from their MP4 encodings and HLS master playlists. YouTube discovery uses the open-source `youtubei.js` client to inspect the candidate's actual playback format metadata. The YouTube Data API's generic HD flag and TMDB's reported video size are not accepted as proof of 1080p.

## Original-trailer matching

The YouTube discovery engine:

1. Resolves the supplied IMDb/TMDB/TVDB identity through TMDB to the canonical title, year, and production-company/network names.
2. Searches globally for the title and official-trailer intent, without restricting results to a region.
3. Requires a strong title match, official-trailer wording, and credible official-channel evidence (verified channel metadata, an official channel name, or a matching production company/network).
4. Rejects reactions, reviews, ending explanations, recaps, AMVs, fan-made videos, gameplay, parody, compilations, and unrelated edits.
5. Inspects the actual video formats and keeps only verified 1080p+ renditions, using verified 720p only when no 1080p+ result exists.

Search and format inspection are performed on the server. No Google YouTube API key or daily Google search quota is required. TMDB API access is still required for resolving addon IDs and matching studio/network names.

These checks are deliberately conservative. Some genuine trailers may be omitted if YouTube does not expose enough channel or format metadata to verify them. That is preferable to returning a dubious, SD, or unverified match.

## Important playback limitation

A verified rendition means YouTube exposes an actual video format at the selected resolution for that video. TrailerFlow currently returns the YouTube video ID using Nuvio's standard `ytId` stream field. **The final YouTube player may still adapt to a lower rendition** because of device capability, network conditions, or player policy. TrailerFlow can strictly filter the candidates it returns, but it cannot force Nuvio's embedded YouTube player to lock to the highest verified quality through the `ytId` field alone.

For a hard playback lock, Nuvio would need to support a direct adaptive stream/manifest path and TrailerFlow would need to supply a compatible manifest or direct stream. That is a separate player-compatibility step, not something the addon can truthfully guarantee with a video ID.

## AIOMetadata integration

- The manifest exposes the standard `stream` resource for movies and series.
- It accepts IMDb IDs (`tt…`), TMDB IDs (`tmdb:…`), and TVDB IDs (`tvdb:…`).
- The stream endpoint returns `{ "streams": [...] }`, using direct `url` entries for inspected IMDb playback and `ytId` entries for verified YouTube candidates.
- AIOMetadata's current trailer integration supplies an IMDb ID; TrailerFlow maps that identity through TMDB.
- No AIOMetadata fork, metadata-provider selection, catalog, or artwork configuration needs to be replaced.
- TrailerFlow keeps its resolution deadline below AIOMetadata's documented six-second default.

## Providers

### IMDb
- Queries multiple primary video candidates.
- Inspects progressive MP4 encodings and HLS master playlists.
- Retains the HLS master URL when it offers the best verified resolution.
- Accepts verified 1080p+ first; verified 720p is the fallback tier.\n- Never selects SD or unverified formats.

IMDb's GraphQL endpoint is undocumented and may change or refuse server-side requests. If IMDb cannot be inspected, the other provider may still return a verified YouTube candidate.

### TMDB
- Maps IMDb and TVDB IDs through TMDB's external-ID Find endpoint.
- Supports direct TMDB IDs.
- TMDB YouTube records are not treated as verified playback quality. Their reported `size` value is not a live rendition check, so they are excluded from the eligible stream pool unless a separate provider independently verifies the same video.

### YouTube
- Uses `youtubei.js` (MIT-licensed, unofficial YouTube client).
- No Google API key or Google search quota required.
- Checks actual `formats` and `adaptive_formats` metadata.
- Prefers 1080p+ and permits verified 720p only as a fallback.\n- Rejects SD, unknown, and uninspectable formats.
- Returns up to three top verified candidates.

The unofficial YouTube client depends on YouTube's internal interfaces. Those interfaces can change, and server IPs may occasionally be challenged or blocked. If the engine cannot inspect a candidate, diagnostics record the failure and the candidate is rejected rather than guessing its quality.

## Control Center

The root route `/` serves a responsive Control Center with provider health, a manual title-search test, setup guidance, and the AIOMetadata manifest URL.

- `/api/status` exposes provider availability and the strict quality policy without exposing secrets.
- `/api/search?title=...&year=...&type=movie|series` is a diagnostic title search and is not required for AIOMetadata playback. It returns stage-by-stage counters, search errors, and the selected quality tier alongside results.
- Manual search is rate-limited.

## Requirements

- Node.js 20+
- TMDB API key
- Internet access to YouTube's public client endpoints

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
| TMDB_API_KEY | — | TMDB v3 API key for title identity and studio/network matching |
| REQUEST_TIMEOUT_MS | 6500 | Per-request TMDB timeout |
| RESOLUTION_TIMEOUT_MS | 4800 | Total provider deadline, kept below AIOMetadata's documented 6-second default |
| CACHE_TTL_SECONDS | 21600 | Default successful-result cache duration |

## Research references

- [youtubei.js on npm](https://www.npmjs.com/package/youtubei.js)
- [youtubei.js documentation](https://ytjs.dev/guide/getting-started)
- [Nuvio addon protocol](https://nuvio.tv/docs/addon-protocol)
- [TMDB Find documentation](https://developer.themoviedb.org/docs/finding-data)
- [Arc IMDb API client](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerApi.kt)
- [Arc IMDb resolver](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerResolver.kt)
- [Arc playback selector](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbStreamSelector.kt)

## Deployment

A Dockerfile is included. GitHub Actions runs the Node test suite on pushes and pull requests to main.

## License

MIT. Provider integrations remain subject to their own terms and licenses.
