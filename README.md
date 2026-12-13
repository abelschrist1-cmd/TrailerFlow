# TrailerPlus

**An ID-aware trailer discovery and playback addon for Nuvio and AIOMetadata.**

TrailerPlus 5.4.3 returns one eligible trailer using an identity-aware, playback-region-aware provider chain:

1. **IMDb — primary for all content.** Uses the incoming IMDb title ID and returns a direct IMDb MP4/HLS playback URL when available.
2. **Tenrai — first fallback for confirmed anime.** TrailerPlus translates exact provider-ID crosswalks to a MyAnimeList ID, then searches Tenrai before TMDB.
3. **TMDB — fallback for regular content and second fallback for confirmed anime.** Regular movies and series retain IMDb → TMDB. Anime uses IMDb → Tenrai → TMDB.

Tenrai candidates are selected in language tiers: explicit English-dub / English-trailer metadata first, metadata-ambiguous candidates second, and clearly original-language candidates last. Every candidate is preflight-inspected; definitively unavailable, private, non-embeddable, or confirmed SD / 480p-or-lower videos are rejected before selection. If no English candidate survives, an eligible original-language trailer can be selected. Tenrai's API does not expose a guaranteed audio-language field for each video, so language classification is conservative and based on provider metadata/title text, not a claim about the actual audio track.

There is no KinoCheck integration, request, fallback, website card, status entry, logo, or API key.

## Playback contract

The addon responds to `/stream/{type}/{videoId}.json` with the standard Stremio/Nuvio stream envelope and returns up to three ordered stream choices: IMDb first, Tenrai for exact-mapped anime only, then TMDB. Each provider contributes at most one playable candidate, and duplicate YouTube IDs or direct URLs are removed. YouTube IDs use the native `ytId` field; direct file results use `url`. Nuvio resolves YouTube playback on the device.

A server-side preflight cannot guarantee that a video will play in the viewer's country/account/device. If a local playback restriction appears only after Nuvio starts playback, the addon cannot observe that failure because the current stream contract provides no playback-failure callback. In that case the server cannot automatically switch trailers after playback has begun.

## Exact anime identity

AIOMetadata normally calls the addon with an IMDb ID. TrailerPlus attempts IMDb immediately, then enriches the exact incoming ID through provider crosswalks. A positively resolved MAL ID is the only signal that activates the Tenrai anime route. No title-only anime guessing is used.

## Series and episode matching

For series requests with both season and episode numbers, TMDB is queried in relevance order: episode videos first, then season videos, then series-level videos. An empty, unavailable, or unusable episode result does not block broader trailer discovery. IMDb remains title-level because its primary video collection is attached to the title.

## Quality and selection

- Prefer verified 1080p and higher where provider metadata exposes quality.
- Accept verified 720p HD.
- Reject confirmed SD / 480p-or-lower candidates.
- Keep genuinely unknown resolution eligible when the playback identifier is valid; label it as unverified.
- Inspect YouTube candidates for the configured playback region before selecting them. Geo restrictions for that region are rejected; age/account checks remain inconclusive.
- Treat final player/device playback as authoritative; a server-side preflight cannot guarantee playback after the device opens a stream.
- Return a compact, ordered fallback pack (maximum three choices); never return duplicate video IDs or URLs.

## Time budget

The default resolution deadline is **5.7 seconds**, leaving a margin under AIOMetadata's documented 6-second trailer-addon timeout. IMDb now receives up to 2.5 seconds, identity enrichment up to 0.8 seconds, and TMDB up to 2.3 seconds. Confirmed anime reserve up to 0.9 seconds for Tenrai while preserving at least 1.5 seconds for the TMDB fallback. Regular titles no longer reserve unused Tenrai time, so that time stays available to IMDb/TMDB. For direct Nuvio installations with a longer request window, `RESOLUTION_TIMEOUT_MS` can be increased up to 28 seconds.

Provider preflight is deliberately bounded under catalog bursts: TMDB inspects at most three YouTube candidates, Tenrai at most four, and IMDb resolves at most three primary candidates per lookup. Valid candidates beyond the inspection window remain eligible only as unverified fallbacks. This prevents a single title lookup from fanning out into dozens of upstream requests while retaining fallback coverage.\n\nThe addon keeps empty results for only 45 seconds. AIOMetadata may maintain its own trailer cache; clear its cached result for a title when retesting a newly deployed version.

## Configuration

Required for TMDB discovery and ID enrichment: `TMDB_API_KEY`.

Optional: `PORT` (7000), `REQUEST_TIMEOUT_MS` (6500), `RESOLUTION_TIMEOUT_MS` (5700), `CACHE_TTL_SECONDS` (21600), `CACHE_MAX_ENTRIES` (1000), `PLAYBACK_REGION` (two-letter ISO country code; `RO` for Romania).

When configured, Tenrai's explicit `region_restriction.allowed/blocked` metadata and YouTube's country-scoped availability response are used to reject trailers unavailable in that market. Country-scoped verification is cached separately per region. IMDb direct CDN URLs receive a small ranged accessibility check; explicit access-denied or missing responses are rejected so the resolver can continue to Tenrai/TMDB. Identity enrichment runs alongside IMDb and identical mapping requests are coalesced during catalog bursts.

## Development

```sh
npm ci
npm test
npm start
```

Install using `https://trailerflow.onrender.com/manifest.json`. The manifest ID remains `com.trailerflow.nuvio` so existing installations can update in place.
