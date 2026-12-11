# TrailerFlow

**A deterministic, ID-aware trailer engine for Nuvio and AIOMetadata.**

AIOMetadata remains responsible for title metadata. TrailerFlow accepts the identifiers passed by Nuvio, resolves the correct title through provider-native IDs, and returns one playable trailer stream in Nuvio's normal stream response.

## Provider selection

TrailerFlow queries providers sequentially and stops as soon as one provider returns a valid candidate:

1. **IMDb** — primary source. Only independently verified 1080p or higher playback is accepted.
2. **KinoCheck** — exact IMDb/TMDB lookup; TVDB identifiers are translated to TMDB first. Official trailer metadata is converted into a YouTube ID for playback inside Nuvio.
3. **TMDB** — final fallback. Explicit SD/480p-or-lower and confirmed unavailable videos are rejected; unknown resolution is allowed and labelled unverified.

Only one provider contributes to a response, and only its single best candidate is returned. TrailerFlow never merges results from competing providers or exposes a list of unrelated alternatives. A fallback is called only when the earlier provider has no valid playable candidate, errors, or times out.

## Identifier translation

Supported incoming IDs:

- IMDb: `tt0133093`
- TMDB: `tmdb:603`
- TVDB: `tvdb:81189`
- Series episodes: `tt0944947:1:2`, `tmdb:1399:2:4`, or `tvdb:81189:2:4`

The parser validates and normalizes encoded identifiers, rejects malformed percent escapes and unsafe numeric values, and preserves season/episode values for providers that support them.

KinoCheck accepts exactly one of its own ID, a TMDB ID, or an IMDb ID. TrailerFlow therefore:
- Sends IMDb IDs directly as `imdb_id`.
- Sends TMDB IDs directly as `tmdb_id`.
- Translates TVDB IDs using TMDB's `/find/{id}?external_source=tvdb_id` endpoint, then sends the resulting TMDB ID to KinoCheck.
- Uses the movie endpoint for movies and the show endpoint for series.
- Checks any external IDs echoed in the KinoCheck entity and each individual video resource, rejecting contradictory IDs or media types.
- Checks the returned resource type before selecting a video.

No title-only search is used for KinoCheck matching. This avoids fuzzy title collisions and remakes being mistaken for the requested title.

## KinoCheck trailer selection

TrailerFlow follows the documented KinoCheck response structure:
- Requests only the Trailer category for the video list.
- Treats KinoCheck's automatically selected `trailer` resource as the preferred candidate when quality is equivalent.
- Validates YouTube video IDs and requires the Trailer category.
- Rejects entries also categorized as clips or featurettes, obvious fan edits/reactions/recaps, and explicit low-quality labels.
- Inspects a bounded candidate pool using YouTube player metadata.
- Rejects videos reported as unavailable/private/blocked and rejects confirmed playback below 720p.
- Prefers the highest observed resolution, then KinoCheck's selected trailer, official/theatrical wording and view count.
- If inspection cannot establish resolution, keeps the official KinoCheck candidate under its published minimum-1080p catalog guarantee but clearly labels playback resolution as unverified.

KinoCheck does not expose season-specific filtering or season metadata. Anime and other series therefore receive a correctly matched series-level trailer, not a guaranteed trailer for the exact requested season. The series ID is still validated.

## Playback inside Nuvio

KinoCheck returns a YouTube video ID, not a direct MP4 file. TrailerFlow returns that ID using Nuvio's standard `ytId` stream field, allowing Nuvio's own player to handle playback. IMDb's verified direct playback URL remains supported. TMDB uses its YouTube video ID in the same Nuvio stream envelope.

The stream endpoint returns the standard shape:

```json
{ "streams": [{ "name": "TrailerFlow · KinoCheck", "title": "KinoCheck · Official Trailer", "ytId": "abcdefghijk" }] }
```

## Reliability

- **Sequential fallback:** no parallel provider race and no mixed-source results.
- **One winner:** exactly one best stream per request.
- **Single-flight:** simultaneous requests for the same title share one resolution.
- **Bounded cache:** successful results are cached, with short negative caching for missing results.
- **TVDB mapping cache:** successful TVDB-to-TMDB translations are cached for six hours.
- **Provider circuit cooldown:** KinoCheck 429 responses trigger a 60-second cooldown; upstream 5xx responses trigger a 15-second cooldown.
- **Deadlines and cancellation:** provider calls receive an abort signal and share the overall resolution budget.
- **Stable Nuvio contract:** malformed IDs and transient provider failures return a clean `{ "streams": [] }` response rather than an HTML error.
- **Safe diagnostics:** `/api/status` exposes provider order, selection policy, cache counters and KinoCheck cooldown state without exposing API keys.

KinoCheck documents a default daily limit of 1,000 requests per client. Successful results and ID translations are cached to reduce calls. A registered API key can be configured for expanded access.

## Endpoints

- `/manifest.json` — Nuvio addon manifest.
- `/stream/{type}/{videoId}.json` — Nuvio-compatible stream response.
- `/api/status` — version, provider policy and safe health diagnostics.
- `/` — Control Center.

## Requirements and setup

- Node.js 20.3+
- TMDB API key (required for TVDB translation and TMDB fallback)
- KinoCheck API key (optional; for expanded quota)
- Internet access to IMDb, KinoCheck, TMDB and YouTube

```bash
npm install
cp .env.example .env
# Set TMDB_API_KEY; optionally set KINOCHECK_API_KEY
npm start
```

Run the test suite:

```bash
npm test
```

## Configuration

| Variable | Default | Description |
|---|---:|---|
| PORT | 7000 | HTTP port |
| TMDB_API_KEY | — | TMDB lookup, TVDB translation and fallback |
| KINOCHECK_API_KEY | — | Optional KinoCheck key for expanded quota |
| REQUEST_TIMEOUT_MS | 6500 | Maximum provider request timeout |
| RESOLUTION_TIMEOUT_MS | 4800 | Total resolution budget |
| CACHE_TTL_SECONDS | 21600 | Successful-result cache duration |
| CACHE_MAX_ENTRIES | 1000 | Maximum in-memory cache entries |

## Install in Nuvio

Use the deployed manifest URL in AIOMetadata's trailer addon settings:

```
https://YOUR-HOST/manifest.json
```

No AIOMetadata metadata provider, catalog, artwork or library settings need to be changed.

## References

- [KinoCheck API documentation](https://api.kinocheck.com/)
- [TMDB Find documentation](https://developer.themoviedb.org/docs/finding-data)
- [TMDB movie videos](https://developer.themoviedb.org/reference/movie-videos)
- [Nuvio addon protocol](https://nuvio.tv/docs/addon-protocol)

## License

MIT. Third-party provider services remain subject to their own terms and limits.
