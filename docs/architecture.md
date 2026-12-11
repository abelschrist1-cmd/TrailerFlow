# TrailerFlow architecture

## Nuvio contract

TrailerFlow implements the Nuvio stream resource:

- GET /manifest.json
- GET /stream/{type}/{videoId}.json

The manifest declares movie and series types, IMDb tt IDs, and a stream resource. Responses use the { "streams": [...] } shape. A stream can expose a direct url or a YouTube ytId. Every response includes CORS and HTTP cache headers.

Reference: https://nuvio.tv/docs/addon-protocol.

## Provider pipeline

IMDb, TMDB, and YouTube are queried concurrently under the addon resolution deadline. The final selector accepts only candidates marked `qualityVerified` by a provider that inspected an actual video rendition. It prefers 1080p+ across the complete pool and permits 720p only when no 1080p+ candidate exists. TMDB metadata-only YouTube records are never treated as quality evidence.

Provider adapter contract:
- name: provider name
- timeoutMs: provider budget
- resolve({ imdbId, season, episode }): returns url or ytId stream objects

## IMDb resolver

### Data-service request

Arc's public source shows a POST to https://api.graphql.imdb.com/ with the header x-imdb-client-name: nuvio-tv. Its GraphQL operation requests title(id: $id), primaryVideos(first: 1), and the primary node's id and playbackURLs (url, videoMimeType, videoDefinition).

The parser distinguishes three states:

- **Found**: a primary video with usable playback encodings.
- **Missing**: IMDb answered with an explicit empty primary-video edge list.
- **Pending**: network refusal/failure, GraphQL error, changed schema, challenge page, or incomplete data.

This distinction matters: an inconclusive request must not be cached as a permanent "no trailer" result.

### Public-page fallback

When the data service is inconclusive, Arc creates an in-app WebView and loads the public title page. It reads the __NEXT_DATA__ JSON script and recursively locates primaryVideos. If the primary video node has an ID but no inline encodings, it loads /video/{videoId}/ and reads props.pageProps.videoPlaybackData.video.

TrailerFlow implements a server-side HTML version of that data extraction using a normal HTTPS request, a browser user-agent, and a Referer. It does not create a WebView, persist cookies, solve challenges, bypass access controls, or automate an authenticated session. IMDb may block server-side HTML requests; a blocked page remains a pending result and TMDB is allowed to supply a fallback.

### Playback selection

- Classify each playback URL from MIME type, file extension, and IMDb's definition label.
- Recognize 4K/UHD, 2K/QHD, FHD/1080p, HD/720p, and SD/480p labels.
- A progressive 4K MP4 is selected immediately.
- Otherwise, start with the best progressive MP4 at 720p or above.
- Inspect at most two distinct HLS master URLs under a shared two-second budget.
- Parse EXT-X-STREAM-INF variant resolutions; a variant must have a following URI.
- Keep the master URL, not a child rendition URL, so separate audio groups remain available.
- HLS replaces MP4 only when its verified height is higher. At equal resolution, progressive MP4 wins for faster startup.
- 720p is the minimum eligible resolution. SD and unknown resolutions are never selected, regardless of whether all HLS requests completed.

### Backoff and cache

- HTTP 401/403/429 or GraphQL errors pause the IMDb data-service request for 30 minutes. The title-page fallback remains eligible.
- Two consecutive transient data-service failures pause data-service requests for five minutes.
- IMDb HD success cache: up to 30 minutes.
- Verified 720p fallback cache: up to five minutes.
- Negative results: five minutes.
- Signed URL expiry is read from Expires, expires, expire, /expire/{epoch}/, or CloudFront Policy JSON. A 15-minute margin is applied so the addon does not hand out nearly expired links.

## YouTube discovery and diagnostics

- Manual title searches resolve the canonical TMDB title, release year, and production-company/network names when TMDB is configured. If that lookup fails, the diagnostic search continues with the supplied title and reports the identity-resolution failure.
- Search uses several title-aware query variants and deduplicates results by YouTube video ID.
- Diagnostics report query success/failure, raw and unique result counts, title/trailer matches, trusted-channel matches, format-inspection successes, rejected candidates, verified 1080p/720p counts, and the tier returned.
- Each search and format-inspection request has a timeout. A failed client initialization is not permanently cached; later requests may retry.
- A candidate is quality-eligible only when YouTube exposes a video format with a parsed height of at least 720p. 1080p+ wins globally; 720p is retained only when no 1080p+ candidate exists.

## TMDB fallback

TMDB's /find/{external_id} flow maps the IMDb ID to a movie or TV record. TrailerFlow then requests the relevant movie, show, or season video list. Official trailers rank above teasers and unofficial uploads. The addon returns YouTube IDs rather than pretending TMDB has IMDb's direct MP4/HLS source.

References: https://developer.themoviedb.org/docs/finding-data and https://developer.themoviedb.org/docs/append-to-response.

## Matching rules

- Decode the URL-encoded path segment before parsing.
- Accept IMDb title IDs and Nuvio episode IDs in the tt…:season:episode form.
- Use the root IMDb title ID for an episode request; IMDb Arc's resolver likewise resolves the title's primary trailer rather than an episode-specific clip.
- Reject malformed IDs rather than guessing a title.
- Deduplicate identical YouTube IDs and direct URLs.

## Known limitations

- IMDb's GraphQL service is undocumented and may change or refuse requests.
- YouTube's internal interfaces used by youtubei.js may change or be challenged; diagnostics make search and format-inspection failures distinguishable, but cannot guarantee the upstream service is available.
- Server-side public-page parsing cannot reproduce Arc's in-app WebView behavior against WAF/bot challenges.
- Nuvio documents ytId, but some app builds have reported that ytId-only stream items do not launch. TrailerFlow cannot solve YouTube's IP-bound playback extraction from a server without breaking client-side playback assumptions.
- TMDB requires a user-provided API key.
- The cache is process-local and resets on restart.
