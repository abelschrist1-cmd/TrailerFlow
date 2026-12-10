# TrailerFlow architecture

## Nuvio contract

TrailerFlow implements the Nuvio stream resource:

- GET /manifest.json
- GET /stream/{type}/{videoId}.json

The manifest declares movie and series types, IMDb tt IDs, and a stream resource. Responses use the { "streams": [...] } shape. A stream can expose a direct url or a YouTube ytId. Every response includes CORS and HTTP cache headers.

Reference: https://nuvio.tv/docs/addon-protocol.

## Provider pipeline

IMDb and TMDB are queried concurrently so the response remains inside Nuvio's 30-second target. The returned array preserves the configured order: IMDb first, TMDB second. IMDb SD results are separated and only appended when no normal-quality provider returns a stream.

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
- If there is no HD MP4/HLS, SD MP4 is eligible only when every HLS check completed conclusively. The server defers this SD item until all normal-quality providers have been checked.

### Backoff and cache

- HTTP 401/403/429 or GraphQL errors pause the IMDb data-service request for 30 minutes. The title-page fallback remains eligible.
- Two consecutive transient data-service failures pause data-service requests for five minutes.
- IMDb HD success cache: up to 30 minutes.
- IMDb SD fallback cache: up to five minutes.
- Negative results: five minutes.
- Signed URL expiry is read from Expires, expires, expire, /expire/{epoch}/, or CloudFront Policy JSON. A 15-minute margin is applied so the addon does not hand out nearly expired links.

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
- Server-side public-page parsing cannot reproduce Arc's in-app WebView behavior against WAF/bot challenges.
- Nuvio documents ytId, but some app builds have reported that ytId-only stream items do not launch. TrailerFlow cannot solve YouTube's IP-bound playback extraction from a server without breaking client-side playback assumptions.
- TMDB requires a user-provided API key.
- The cache is process-local and resets on restart.
