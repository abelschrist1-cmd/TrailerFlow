# TrailerFlow architecture

## Nuvio and AIOMetadata contract

TrailerFlow implements:

- `GET /manifest.json`
- `GET /stream/{type}/{videoId}.json`

Responses use the standard `{ "streams": [...] }` envelope. Direct IMDb files use `url`; YouTube choices use native `ytId` values so Nuvio resolves playback on the client. The manifest identifier remains `com.trailerflow.nuvio`.

## Ordered provider pipeline

The resolver starts independent provider work concurrently where possible, then assembles results in a deterministic order:

1. **IMDb** — primary for all content, using the exact incoming IMDb title ID when available.
2. **Tenrai** — only after an exact ID crosswalk confirms a MAL identity. English-dub / English-trailer metadata ranks ahead of ambiguous candidates, then original-language candidates.
3. **TMDB** — external-ID mapping and video metadata. Series episode videos are tried before season and series videos.
4. **YouTube Global** — additional fallback, gated by an exact, resolved TMDB ID. It contributes up to two results, after canonical identity and playback checks.

The output includes at most five unique streams: one each from IMDb, Tenrai and TMDB, plus up to two from YouTube Global. Duplicate video IDs and direct URLs are removed.

## Exact identity mapping

Incoming IDs can be IMDb, TMDB, TVDB, Kitsu, MAL, AniList or AniDB. The existing identifier resolver uses exact provider crosswalks through TMDB, Kitsu and AniList. YouTube Global waits for identity enrichment and requires the resolved TMDB ID. It does not perform an unconstrained title-to-title mapping. TMDB canonical title, original title and release year are used to validate YouTube search results. Conflicting external-ID mappings quarantine the candidate TMDB identity.

## YouTube Global discovery

The provider uses the official YouTube Data API v3 and the configured `YOUTUBE_API_KEY`.

### Regional-first search

With `PLAYBACK_REGION` configured, the provider calls `search.list` with:

- `regionCode` set to the target country
- `type=video`
- `videoEmbeddable=true`
- `videoDefinition=high`
- a canonical title, release year and official-trailer query

The Data API documents `regionCode` as returning search results that can be viewed in that country. Candidate IDs are hydrated with `videos.list`, checking embeddability, HD definition, duration, video title and channel metadata. A target-region YouTube player preflight rejects explicit unavailability and confirmed SD. An inconclusive player result can remain eligible only in the regional path, where the search itself was country-scoped and the Data API marked the video HD.

### Worldwide replacement search

If the regional path has no acceptable candidate, the provider repeats the search without `regionCode`. A global result is not presumed to be playable in the viewer's country: when a playback region is configured, it must pass a positive player inspection scoped to that region and report at least 720p. This selects an alternate upload that is already viewable in the market; it does not bypass geographic rights restrictions.

### Candidate ranking

The provider rejects non-embeddable or non-HD uploads, confirmed SD, very short/long videos, conflicting title years, and obvious reviews, reactions, recaps, fan edits, compilations, music videos, clips and KinoCheck uploads. Remaining candidates rank by canonical title match, studio/channel metadata, official-trailer wording, inspected resolution and YouTube relevance order. Resolution is labelled verified only when the player inspection reports a height; API HD metadata is not mislabeled as verified 1080p.

### Quota and cache

The YouTube search endpoint has a separate default quota of 100 search calls per day. TrailerPlus uses a configurable process-local cap (default 60, maximum 100) and resets it at midnight America/Los_Angeles. The counter protects this Render instance; it is not a shared quota ledger across independent deployments or other applications using the same Google Cloud project. Candidate results are cached in memory; restart clears that cache and the process-local counter.

## Quality and availability

- IMDb prefers verified 1080p or higher; it inspects MP4/HLS renditions and falls back when missing, inaccessible or unsuitable.
- TMDB and Tenrai reject confirmed SD / 480p-or-lower results while retaining their existing unknown-resolution behavior.
- YouTube Global only returns API-classified HD videos; a positively inspected resolution is labelled as verified.
- Region and account behavior can change between preflight and actual playback. Player/device playback remains authoritative.

## Known playback limitation

The addon can preflight-check a candidate but cannot know whether a user's device or account later fails to play it. Nuvio's current stream contract does not send playback-failure events back to the addon. TrailerPlus therefore returns ordered alternative stream choices but cannot guarantee automatic switching after playback starts.

## References

- Nuvio addon protocol: https://nuvio.tv/docs/addon-protocol
- YouTube `search.list`: https://developers.google.com/youtube/data/reference/rest/v3/search/list
- YouTube `videos.list`: https://developers.google.com/youtube/data/reference/rest/v3/videos/list
- YouTube Data API quota: https://developers.google.com/youtube/data/determine_quota_cost
- TMDB external-ID lookup: https://developer.themoviedb.org/docs/finding-data
- TMDB movie video list: https://developer.themoviedb.org/reference/movie-videos
