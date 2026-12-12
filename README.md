# TrailerPlus 5.0.0

**Version 5.0.0 — Identity Engine & Nuvio Compatibility Release**

This major release strengthens the exact-ID bridge between AIOMetadata, anime databases, trailer providers and Nuvio. It keeps the existing manifest ID and standard Nuvio stream envelope so existing addon installations can update in place.

### 5.0.0 changes

- Full identity-engine and Nuvio/AIOMetadata compatibility review based on the Nuvio Stremio-addon reference, the current AIOMetadata ID resolver and trailer projection implementation, and Fribb's anime crosswalk schema.
- Public addon name changed to **TrailerPlus**. The stable manifest ID `com.trailerflow.nuvio` is intentionally preserved so existing Nuvio installs update in place.
- The default request deadline is now 5.5 seconds to fit inside AIOMetadata's documented 6-second trailer-addon fetch timeout, leaving time for HTTP and response handling. Set `RESOLUTION_TIMEOUT_MS` higher only for clients that allow longer requests.
- Provider windows scale to the configured overall deadline; the resolver still respects the strict IMDb → TMDB → Tenrai (confirmed anime only) → KinoCheck order.
- Nuvio-compatible video IDs retain the series `tt…:season:episode` shape and the standard `{streams: []}` response contract.
- Expanded diagnostics expose the provider attempt sequence, timings, outcomes, cache state and identity-enrichment feedback without returning internal errors to Nuvio.
- Anime mapping remains type-aware: TMDB movie and TV namespaces are distinct, and Fribb's `themoviedb_id.movie` array versus `themoviedb_id.tv` scalar distinction is explicitly respected in the mapping contract.

### 2.1.0 changes

- Reserved provider windows: 4.5s ID enrichment, 6.5s IMDb, 5s TMDB, 4s Tenrai, and 6s KinoCheck inside a 27s overall resolution deadline.
- IMDb remains the primary provider and now accepts a valid playback URL with unknown resolution, clearly labelled unverified. Verified 1080p+ remains preferred; confirmed sub-HD renditions remain rejected.
- Every provider attempt records elapsed time, allotted budget and outcome in `/api/diagnostics`.
- Empty addon results are cached for only 45 seconds, so temporary upstream outages do not suppress retries for five minutes.
- KinoCheck's IMDb-ID and TMDB-ID lookups receive separate reserved windows so one slow lookup cannot starve the other.
- Shared YouTube inspection receives a larger window for global-first and local-region availability checks.

### 2.0.0 changes

- IMDb-only AIOMetadata requests now retry anime identity resolution through the exact TMDB TV ID when a direct IMDb-to-Kitsu mapping is absent.
- Kitsu mapping normalization recognizes TMDB movie and TV mapping namespaces, including `themoviedb/movie` and `themoviedb/tv`.
- Direct TVDB-to-Kitsu anime mapping is supported for series.
- AniList IDs and MAL IDs can be crosswalked through AniList’s official GraphQL API.
- Identifier caches are bounded, expiry-aware and LRU refreshed; negative mapping results use a shorter cache lifetime.
- Regression benchmarks cover The Apothecary Diaries, Attack on Titan and Bleach, including distinct canonical IMDb IDs and anime database identities.
- Provider fallback is strictly sequential: IMDb → TMDB → Tenrai (confirmed anime only) → KinoCheck.


**An ID-aware trailer discovery and playback engine for Nuvio and AIOMetadata.**

TrailerPlus accepts the canonical identifier AIOMetadata places in the Stremio stream URL, enriches it into a cross-provider ID set, and returns one playable trailer from the first provider with a valid candidate.

## Provider order

1. **IMDb** — primary source for every supported movie and series. Verified 1080p+ playback is preferred; a valid IMDb playback URL with unknown resolution is also eligible and clearly labelled unverified. Confirmed 720p and SD encodings remain rejected.
2. **TMDB** — first fallback for every title, including anime. Explicit SD/480p-or-lower candidates and confirmed unavailable videos are rejected; unknown resolution remains eligible and is labelled unverified.
3. **Tenrai** — attempted only after IMDb and TMDB fail, and only when a positive MAL identity confirms the title is anime. Confirmed unavailable and 480p-or-lower videos are rejected; unknown resolution is allowed and verified HD is preferred.
4. **KinoCheck** — final exact-ID fallback for movies and series. Exact IMDb and TMDB lookups are attempted separately; TVDB is translated through TMDB.

The first provider in this order with one valid playable candidate wins. Providers later in the chain are not queried after a successful result. One stream is returned; provider results are never mixed.

## AIOMetadata identifier compatibility

There is an important distinction between AIOMetadata's metadata IDs and what its trailer-addon bridge actually sends.

The current AIOMetadata trailer bridge derives a title target from an IMDb ID (meta.imdb_id, meta._imdbId, or an IMDb meta.id), then requests the addon as /stream/{type}/{imdbId}.json. It does not forward the complete MetaIds object to the trailer addon. AIOMetadata's internal ID mapper can use Kitsu, MAL, AniList, AniDB, TVDB and TMDB mapping data to populate an IMDb ID before that bridge runs.

TrailerPlus therefore treats the incoming IMDb ID as the primary AIO contract and expands it through TMDB's exact /find and /external_ids endpoints. This recovers the associated TMDB and TVDB identifiers, allowing KinoCheck to be queried by IMDb first and TMDB second. It never uses a title-only guess.

For direct addon clients that send their own canonical IDs, TrailerPlus also accepts TMDB, TVDB, Kitsu, MyAnimeList, AniList and AniDB namespaces, including season/episode suffixes. Kitsu-family IDs are translated through Kitsu mappings and then TMDB where possible. These direct prefixes do not change AIOMetadata's current IMDb-only trailer bridge.

**AIO limitation:** if AIOMetadata cannot resolve an IMDb ID for a title, its current trailer bridge does not call the trailer addon for that title. That is an upstream bridge/mapping limitation, not something TrailerPlus can repair after the request was never made.


## KinoCheck lookup and candidate policy

KinoCheck requires exactly one identifier per /movies or /shows request. TrailerPlus therefore tries the strongest available exact ID, then retries with a second distinct exact ID if the first lookup has no valid candidate.

- Reads the dedicated trailer resource and the videos array. KinoCheck documents that trailer may be null when no default trailer exists.
- If the entity lookup returns no candidate records at all, retries the ID-filtered /trailers catalog endpoint before falling back to TMDB. Rejected records are not re-counted or silently bypassed.
- Requests the Trailer category for the video list. The category filter applies to videos, not the separate trailer property.
- Requires a valid 11-character YouTube ID and Trailer category.
- Rejects clips, featurettes, obvious fan edits, recaps, reviews, promo spots and unrelated content.
- Checks resource type and embedded IMDb/TMDB IDs against the requested title.
- Inspects candidate availability and observed resolution. Confirmed unavailable and sub-HD candidates are rejected; unknown inspection remains eligible but is labelled unverified.
- Pre-ranks candidates and inspects a wider pool of up to 12 videos, then ranks eligible candidates using observed quality, provider default selection, official wording and popularity.

KinoCheck's published catalog guarantee is a minimum of 1080p, but TrailerPlus does not mislabel an uninspected YouTube playback rendition as verified.

## Nuvio playback contract

TrailerPlus responds with the standard Stremio stream envelope and uses ytId for YouTube playback. This is the protocol's native YouTube-video identifier field; it is not replaced with a server-resolved YouTube media URL because those URLs can be short-lived and IP-bound.

Only one stream object is returned. Nuvio remains responsible for resolving and playing the YouTube ID in its own player.

## Resolution rules

| Provider | Acceptance |
|---|---|
| IMDb | Verified 1080p+ only |
| KinoCheck | Reject unavailable and confirmed below 720p; unknown remains eligible under the provider catalog guarantee and is labelled unverified |
| TMDB | Reject explicit SD/480p-or-lower and confirmed 480p-or-lower; allow unknown resolution and label it unverified |

## Reliability and diagnostics

The default resolution deadline is 5.5 seconds (AIOMetadata's trailer projection defaults to a 6-second upstream timeout). For direct Nuvio installations or AIO instances configured with a larger `TRAILER_ADDON_TIMEOUT_MS`, `RESOLUTION_TIMEOUT_MS` can be increased up to 28 seconds. Within it, the resolver reserves approximately 4.5 seconds for ID enrichment, 6.5 seconds for IMDb, 5 seconds for TMDB, 4 seconds for confirmed-anime Tenrai, and 6 seconds for KinoCheck. The resolver remains sequential and skips Tenrai unless a MAL ID positively confirms anime identity. Actual durations and outcomes are recorded in `/api/diagnostics`; these timings are measured from live requests, not predicted from the configured limits.

- Single-flight resolution for concurrent requests to the same title.
- Bounded in-memory result cache.
- Bounded 1,000-entry LRU crosswalk cache; positive mappings live for 24 hours and negative lookups for 15 minutes.
- Provider deadlines and cancellation signals, with per-provider reserved budgets and per-attempt elapsed-time diagnostics.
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

Existing AIOMetadata catalogs, artwork and metadata-provider choices do not need to be changed. After replacing the addon, clear AIOMetadata's cached trailer result for a test title. AIOMetadata caches successful empty answers for 24 hours by default (configurable with `TRAILER_ADDON_EMPTY_TTL`), so an earlier empty response can hide a newly working trailer until that cache expires.

## References

- https://api.kinocheck.com/
- https://hummingbird-me.github.io/api-docs/
- https://github.com/cedya77/aiometadata/blob/dev/addon/lib/trailerProjection.ts
- https://github.com/cedya77/aiometadata/blob/dev/addon/utils/metaIds.ts
- https://github.com/cedya77/aiometadata/blob/dev/addon/lib/id-mapper.js
- https://developer.themoviedb.org/docs/finding-data
- https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/protocol.md
- https://nuvio.tv/docs/addon-protocol

