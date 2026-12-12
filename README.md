# TrailerPlus

**An ID-aware trailer discovery and playback addon for Nuvio and AIOMetadata.**

TrailerPlus 5.3.0 returns one playable trailer using a strict, sequential provider chain:

1. **IMDb — primary.** Uses the incoming IMDb title ID and returns a direct IMDb MP4/HLS playback URL when available.
2. **TMDB — first fallback.** Resolves the exact title ID and returns a valid YouTube trailer ID when IMDb has no usable playback result.
3. **Tenrai — anime-only final fallback.** Runs only when the title has a positively resolved MyAnimeList ID, and only after both IMDb and TMDB have no usable result.

There is no KinoCheck integration, request, fallback, website card, status entry, logo, or API key.

## Playback contract

The addon responds to `/stream/{type}/{videoId}.json` with the standard Stremio/Nuvio stream envelope:

```json
{
  "streams": [
    {
      "name": "TrailerPlus · TMDB",
      "title": "TMDB · Official Trailer",
      "ytId": "abcdefghijk"
    }
  ]
}
```

A direct file result uses `url` instead of `ytId`. YouTube IDs are passed in the protocol's native `ytId` field so Nuvio can resolve and play them in its own player; the addon does not return temporary, IP-bound YouTube media URLs.

A provider is considered successful only when it returns a valid HTTPS playback URL or an 11-character YouTube video ID. Empty, malformed, or unusable candidates trigger the next provider. A later provider is never queried after a valid earlier result. Exactly one stream is returned.

## Series and episode matching

For series requests with both season and episode numbers, TMDB is queried in relevance order: episode videos first, then season videos, then series-level videos. An empty, unavailable, or unusable episode result does not block broader trailer discovery. IMDb remains title-level because its primary video collection is attached to the title.

IMDb title-page fallback inspects multiple exposed video IDs instead of giving up after the first unusable video page. A private, missing, or malformed first video no longer hides a valid later trailer.

## AIOMetadata compatibility

AIOMetadata's trailer projection normally calls the addon with an IMDb ID:

`/stream/{type}/{imdbId}.json`

TrailerPlus therefore tries IMDb immediately, before spending time on ID enrichment. If IMDb has no playable result, it enriches the exact IMDb ID through TMDB to recover TMDB/TVDB and anime crosswalk identifiers, then tries TMDB, followed by Tenrai only when a MAL ID confirms anime identity.

If AIOMetadata cannot resolve an IMDb ID for a title, its current trailer bridge may not call the trailer addon at all. That is an upstream identity-mapping limitation.

## Quality and selection

YouTube availability inspection is region-independent: TrailerPlus does not send a region code or perform a regional retry. A geo/account restriction seen by the server is treated as unknown, not as proof that the viewer cannot play the video. Nuvio performs the final YouTube resolution on the playback device.

- Prefer verified 1080p and higher where the provider exposes quality information.
- Accept verified 720p HD.
- Reject confirmed SD / 480p-or-lower candidates.
- Keep genuinely unknown resolution eligible when the playback identifier is valid; label it as unverified rather than inventing a resolution.
- Reject definitively unavailable YouTube videos and invalid playback identifiers; treat geo- or account-dependent inspection results as inconclusive because the viewer device resolves final playback.
- Never substitute a trailer from a different provider after a valid higher-priority result has been selected.

## Time budget

The default resolution deadline is **5.7 seconds**, leaving a small margin under AIOMetadata's documented 6-second trailer-addon request timeout. The resolver prioritizes IMDb, translates exact IDs before TMDB fallback, and reserves a larger inspection window for TMDB before Tenrai. For direct Nuvio installations with a longer request window, `RESOLUTION_TIMEOUT_MS` can be increased up to 28 seconds.

The addon keeps empty results for only 45 seconds so transient upstream failures can be retried quickly. AIOMetadata may maintain its own trailer cache; clear its cached result for a title when retesting a newly deployed version.

## Configuration

Required for TMDB discovery and ID enrichment:

- `TMDB_API_KEY`

Optional:

- `PORT` (default `7000`)
- `REQUEST_TIMEOUT_MS` (default `6500`)
- `RESOLUTION_TIMEOUT_MS` (default `5700`)
- `CACHE_TTL_SECONDS` (default `21600`)
- `CACHE_MAX_ENTRIES` (default `1000`)

There is no KinoCheck API key or provider configuration.

## Development

```sh
npm ci
npm test
npm start
```

Install the addon in Nuvio or AIOMetadata using:

`https://trailerflow.onrender.com/manifest.json`

The manifest ID remains `com.trailerflow.nuvio` so existing installations can update in place.
