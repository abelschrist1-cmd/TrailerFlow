# Trailer+

**An ID-aware trailer discovery and playback engine for Nuvio and AIOMetadata.**

Trailer+ accepts the canonical identifier AIOMetadata places in the Stremio stream URL, enriches it into a cross-provider ID set, and returns one playable trailer from the first provider with a valid candidate.

## Provider order

1. **IMDb** — primary provider. Only independently verified 1080p or higher playback is accepted.
2. **KinoCheck** — official-trailer provider. Exact IMDb and TMDB lookups are attempted separately; TVDB and anime IDs are translated before lookup.
3. **TMDB** — final fallback. Explicit SD/480p-or-lower candidates and confirmed unavailable videos are rejected. Unknown resolution remains eligible and is labelled unverified.

One provider wins; one trailer is returned. Provider results are never mixed.

## AIOMetadata identifier compatibility

The Stremio stream protocol gives an addon one content ID in the request path, even when the metadata record has multiple external IDs. AIOMetadata can use different canonical namespaces depending on its selected metadata provider and anime configuration.

Trailer+ accepts IMDb, TMDB, TVDB, Kitsu, MyAnimeList, AniList and AniDB identifiers, including season/episode suffixes for series.

Before provider selection, Trailer+ enriches the incoming ID:
- TMDB IDs are expanded through TMDB external IDs to retrieve IMDb and TVDB IDs.
- IMDb and TVDB IDs are crosswalked through TMDB's /find endpoint.
- Kitsu IDs are expanded through Kitsu's public JSON:API mappings, then TVDB/IMDb/TMDB mappings are used where present.
- MAL, AniList and AniDB IDs are resolved through Kitsu's external mapping index before the same crosswalk.
- Successful anime mappings are cached for 24 hours.

No title-only search is used. Mapping results must be exact; absent or contradictory external IDs remain absent.

## KinoCheck lookup and candidate policy

KinoCheck requires exactly one identifier per /movies or /shows request. Trailer+ therefore tries the strongest available exact ID, then retries with a second distinct exact ID if the first lookup has no valid candidate.

- Reads the dedicated trailer resource and the videos array. KinoCheck documents that trailer may be null when no default trailer exists.
- If the entity lookup has no usable candidate, retries the ID-filtered /trailers catalog endpoint before falling back to TMDB.
- Requests the Trailer category for the video list. The category filter applies to videos, not the separate trailer property.
- Requires a valid 11-character YouTube ID and Trailer category.
- Rejects clips, featurettes, obvious fan edits, recaps, reviews, promo spots and unrelated content.
- Checks resource type and embedded IMDb/TMDB IDs against the requested title.
- Inspects candidate availability and observed resolution. Confirmed unavailable and sub-HD candidates are rejected; unknown inspection remains eligible but is labelled unverified.
- Pre-ranks candidates and inspects a wider pool of up to 12 videos, then ranks eligible candidates using observed quality, provider default selection, official wording and popularity.

KinoCheck's published catalog guarantee is a minimum of 1080p, but Trailer+ does not mislabel an uninspected YouTube playback rendition as verified.

## Nuvio playback contract

Trailer+ responds with the standard Stremio stream envelope and uses ytId for YouTube playback. This is the protocol's native YouTube-video identifier field; it is not replaced with a server-resolved YouTube media URL because those URLs can be short-lived and IP-bound.

Only one stream object is returned. Nuvio remains responsible for resolving and playing the YouTube ID in its own player.

## Resolution rules

| Provider | Acceptance |
|---|---|
| IMDb | Verified 1080p+ only |
| KinoCheck | Reject unavailable and confirmed below 720p; unknown remains eligible under the provider catalog guarantee and is labelled unverified |
| TMDB | Reject explicit SD/480p-or-lower and confirmed 480p-or-lower; allow unknown resolution and label it unverified |

## Reliability and diagnostics

- Single-flight resolution for concurrent requests to the same title.
- Bounded in-memory result cache.
- 24-hour anime mapping cache and six-hour TVDB translation cache.
- Provider deadlines and cancellation signals.
- KinoCheck cooldown after rate limiting and upstream server errors.
- Safe /api/status diagnostics without API keys or signed URLs.
- Invalid IDs and upstream failures return a clean empty streams array.

## Endpoints

- /manifest.json — addon manifest.
- /stream/{type}/{videoId}.json — Nuvio-compatible stream response.
- /api/status — version, provider policy, health and cache metrics.
- / — Control Center.

## Setup

- Node.js 20.3+
- TMDB API key (recommended; enables external-ID enrichment and TMDB fallback)
- KinoCheck API key (optional; public API quota is available without one)

Set TMDB_API_KEY and optionally KINOCHECK_API_KEY as Render environment variables. Run tests with npm test.

## Install

Use the deployed manifest URL in AIOMetadata's trailer addon settings:

https://YOUR-HOST/manifest.json

Existing AIOMetadata catalogs, artwork and metadata-provider choices do not need to be changed.

## References

- https://api.kinocheck.com/
- https://hummingbird-me.github.io/api-docs/
- https://developer.themoviedb.org/docs/finding-data
- https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/protocol.md
- https://nuvio.tv/docs/addon-protocol

