# TrailerFlow architecture

## Nuvio contract

TrailerFlow implements the Nuvio stream resource:

- GET /manifest.json
- GET /stream/{type}/{videoId}.json

The manifest declares movie and series types, IMDb tt IDs, and a stream resource. Responses use the { "streams": [...] } shape. IMDb returns direct playable URLs; TMDB fallback returns YouTube `ytId` entries. Every response includes CORS and HTTP cache headers.

Reference: https://nuvio.tv/docs/addon-protocol.

## Provider pipeline

Provider resolution is sequential, never concurrent:

1. If an IMDb ID is present, resolve IMDb first.
2. Inspect the returned MP4/HLS playback data and keep only verified renditions at 1080p+.
3. If at least one eligible IMDb rendition exists, return IMDb only and stop.
4. If IMDb is missing, inaccessible, too slow, or only exposes SD/480p/unknown formats, discard its candidates and query TMDB.
5. TMDB returns associated YouTube Trailer/Teaser candidate IDs after filtering obvious fan edits/unrelated content and explicit SD/480p-or-lower labels.
6. TMDB candidates do not require independent resolution verification. Unknown/unverified resolution is allowed; explicit SD, 480p/480i, 360p/360i, 240p and 144p labels are rejected. A best-effort YouTube player inspection also rejects confirmed 480p-or-lower playback; inspection failures are fail-open and leave the candidate eligible. Available quality hints influence ranking only.
7. No IMDb and TMDB candidates are ever mixed in one response.

For direct TMDB/TVDB IDs, TMDB is used directly because no IMDb ID is available.

## IMDb resolver

### Data-service request

Arc's public source shows a POST to https://api.graphql.imdb.com/ with the header x-imdb-client-name: nuvio-tv. Its GraphQL operation requests title(id: $id), primaryVideos(first: 8), and the primary nodes' ids and playbackURLs (url, videoMimeType, videoDefinition).

The parser distinguishes three states:

- **Found**: primary video entries with playback encodings.
- **Missing**: IMDb answered with an explicit empty primary-video edge list.
- **Pending**: network refusal/failure, GraphQL error, changed schema, challenge page, or incomplete data.

An inconclusive request is not treated as a permanent missing result; it activates TMDB fallback.

### Public-page fallback

When the data service is inconclusive, TrailerFlow parses the public IMDb title page's `__NEXT_DATA__` JSON and, if necessary, the individual video page. This is a server-side public-page request; it does not create a WebView, persist cookies, solve challenges, bypass access controls, or automate an authenticated session. If IMDb blocks the request, TMDB fallback is allowed.

### Playback selection

- Classify each playback URL from MIME type, file extension, and IMDb's definition label.
- Recognize 4K/UHD, 2K/QHD, FHD/1080p, HD/720p, and SD/480p labels.
- A progressive 4K MP4 is selected immediately.
- Otherwise, start with the best progressive MP4 at 1080p or above.
- Inspect at most two distinct HLS master URLs under a shared two-second budget.
- Parse EXT-X-STREAM-INF variant resolutions; a variant must have a following URI.
- Keep the HLS master URL, not a child rendition URL, so separate audio groups remain available.
- HLS replaces MP4 only when its verified height is higher. At equal resolution, progressive MP4 wins for faster startup.
- 1080p is the minimum eligible resolution. 720p, SD/480p and unknown resolutions are never selected.

### Backoff and cache

- HTTP 401/403/429 or GraphQL errors pause the IMDb data-service request for 30 minutes. The title-page fallback remains eligible.
- Two consecutive transient data-service failures pause data-service requests for five minutes.
- IMDb HD success cache: up to 30 minutes.
- Successful cache entries contain only verified 1080p+ streams.
- Negative results: five minutes.
- Signed URL expiry is read from Expires, expires, expire, /expire/{epoch}/, or CloudFront Policy JSON. A 15-minute margin is applied.

## TMDB fallback

TMDB's /find/{external_id} flow maps the IMDb ID to a movie or TV record. TrailerFlow then requests the relevant movie, show, or season video list. Video entries are deduplicated by YouTube ID. Explicit quality hints in the TMDB video name are used only to rank candidates; they do not establish verified resolution. Entries labelled SD, 480p/480i, 360p/360i, 240p, or 144p are rejected. Unknown resolution remains eligible so Nuvio's native YouTube player can choose its best available rendition. Remaining entries rank by name-based quality hint, official status, full trailer over teaser, then publication date. `official=false` is not a rejection criterion.

The adapter intentionally ignores TMDB's numeric `size` field because it does not prove the actual YouTube playback rendition.

References: https://developer.themoviedb.org/docs/finding-data and https://developer.themoviedb.org/reference/movie-videos.

## Matching rules

- Decode the URL-encoded path segment before parsing.
- Accept IMDb title IDs and Nuvio episode IDs in the tt…:season:episode form.
- Use the root IMDb title ID for an episode request; IMDb Arc's resolver likewise resolves the title's primary trailer rather than an episode-specific clip.
- Accept direct TMDB and TVDB IDs.
- Reject malformed IDs rather than guessing a title.

## Known limitations

- IMDb's GraphQL service is undocumented and may change or refuse requests.
- IMDb public-page parsing cannot reproduce Arc's in-app WebView behavior against WAF/bot challenges.
- TMDB's video list is a candidate index. Unlike IMDb, TMDB candidates do not require independent 1080p verification. Best-effort YouTube inspection only rejects confirmed 480p-or-lower playback; unknown resolution is permitted.
- A name-based TMDB quality label is only a ranking hint and is never represented as verified playback resolution.
- YouTube player metadata is queried with a short timeout only to detect confirmed SD/480p playback. Failure to inspect is not a rejection reason.
- TMDB requires a user-provided API key.
- The cache is process-local and resets on restart.
