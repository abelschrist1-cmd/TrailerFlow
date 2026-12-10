# TrailerFlow architecture

## Nuvio contract

TrailerFlow implements the Nuvio stream resource:

- `GET /manifest.json`
- `GET /stream/{type}/{videoId}.json`

The manifest declares `movie` and `series`, IMDb `tt` IDs, and a stream resource. Responses use the standard `{ "streams": [...] }` shape. A stream can expose either `ytId` or a direct `url`. Every response includes permissive CORS and HTTP cache headers.

Reference: [Nuvio addon protocol](https://nuvio.tv/docs/addon-protocol).

## Provider pipeline

Provider adapters expose:

```js
{
  name: "Provider name",
  async resolve({ imdbId, season, episode }) {
    return [{ name, title, ytId }]; // or { name, title, url }
  }
}
```

Providers are queried in declared order. TrailerFlow currently places the IMDb adapter first, followed by TMDB. The IMDb adapter queries IMDb's undocumented GraphQL data service for a title's primary video and chooses the best available playback encoding (HD MP4 first, then an HLS master with HD variants, then SD MP4). TMDB maps IMDb IDs with its Find endpoint and requests movie, show, or season video metadata. TMDB-hosted YouTube IDs are returned as Nuvio playback items.

## Matching rules

- Accept IMDb title IDs in the `tt########` form.
- Accept Nuvio episode IDs in the `tt########:season:episode` form.
- Reject malformed IDs rather than guessing a title.
- Prefer official trailers, then trailers over teasers, then larger video sizes and newer uploads.
- Deduplicate identical YouTube IDs and direct URLs.

## Cache and reliability

- Successful lookups are cached in memory for the configured TTL (default six hours).
- Empty results are cached for five minutes to avoid hammering providers.
- Each provider has a timeout.
- Provider errors are isolated; one failing provider does not prevent later providers from running.

## IMDb / Arc research

Nuvio Arc's release notes describe an app-side fallback: YouTube is tried, and IMDb trailer playback is used when YouTube rejects playback with a sign-in / bot-check response. Later Arc notes mention SD IMDb trailers for older films when no HD version is found. This is useful behavioral evidence, but it does not document a public IMDb API or a server-side third-party addon contract.

TrailerFlow's product goal is IMDb-first discovery. The implementation must not pretend Arc's private app-side resolver is a public service. The IMDb adapter stays fail-closed until a stable and permitted source is confirmed. No authentication bypass, protected-session scraping, or fabricated media URLs are allowed.

References:
- [Nuvio Arc releases](https://github.com/ysosrs123/NuvioTV-Fork/releases)
- [Nuvio Arc source repository](https://github.com/ysosrs123/NuvioTV-Fork)
- [Nuvio addon protocol](https://nuvio.tv/docs/addon-protocol)

## Known limitations in v0.1

- IMDb provider is a placeholder pending resolver research.
- TMDB requires a user-supplied API key.
- TMDB's video metadata is YouTube-based; it is not the same thing as an IMDb-hosted MP4.
- Episode IDs currently resolve to show/season-level trailer metadata; they do not yet search episode-specific clips.
- Cache is process-local and resets on restart.
