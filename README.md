# TrailerFlow

**IMDb-first trailer discovery for Nuvio.**

TrailerFlow is a standalone stream addon. It adds trailer playback options without replacing metadata supplied by AIOMetadata, Cinemeta, or other metadata addons.

## Status

Early development. The Nuvio protocol foundation, IMDb GraphQL adapter, and TMDB fallback are in place. The IMDb integration uses an undocumented IMDb data-service endpoint observed in Nuvio Arc's public source code. It is experimental, not an official IMDb API, and may change or refuse requests.

## Resolution order

1. **IMDb** — primary trailer source, preferring the highest verified HD encoding.
2. **TMDB** — fallback trailer metadata, returned as YouTube playback IDs.
3. **Future providers** — optional adapters can be added without changing the Nuvio route.

The addon does not invent trailer IDs or label unrelated clips as official trailers.

## Current implementation

- Nuvio manifest and stream endpoint.
- Movie and series IMDb IDs, including encoded episode IDs (tt…:season:episode).
- IMDb primary-video GraphQL lookup, HD MP4/HLS selection, and SD last resort.
- TMDB IMDb-ID mapping and YouTube trailer fallback.
- CORS, provider timeouts, in-memory caching, and signed-URL-aware cache limits.
- No catalog or metadata resources; TrailerFlow does not compete with metadata addons.

## Requirements

- Node.js 20+
- TMDB API key (optional; required only for the fallback)

## Run locally

```bash
npm install
cp .env.example .env
# Add TMDB_API_KEY to .env if you want TMDB fallback
npm start
```

Open http://localhost:7000/manifest.json.

## Install in Nuvio

Deploy the service to an HTTPS host, then add its manifest URL in Settings → Content & Discovery → Addons:

```
https://YOUR-HOST/manifest.json
```

## Configuration

| Variable | Default | Description |
|---|---:|---|
| PORT | 7000 | HTTP port |
| TMDB_API_KEY | — | TMDB v3 API key |
| REQUEST_TIMEOUT_MS | 6500 | Provider request timeout |
| CACHE_TTL_SECONDS | 21600 | Default successful-result cache duration |

## IMDb research

Nuvio Arc's public source shows a GraphQL request to https://api.graphql.imdb.com/ for a title's primaryVideos, followed by selection of the available playback encodings. Arc can also fall back to reading the public IMDb title/video page in an in-app WebView when the data-service answer is inconclusive. TrailerFlow currently implements the GraphQL path only; it does not reproduce that WebView fallback.

Arc's home-preview behavior is separate: its release notes describe trying YouTube first and using IMDb when YouTube refuses playback. TrailerFlow's addon resolution order is intentionally IMDb first, then TMDB.

The GraphQL endpoint is undocumented and is not an official public IMDb API contract. It may change, rate-limit, or refuse third-party requests. TrailerFlow uses bounded requests and fails closed; it does not bypass authentication, scrape protected sessions, or fabricate media URLs.

Research references:
- [Arc IMDb API client](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerApi.kt)
- [Arc IMDb resolver](https://github.com/ysosrs123/NuvioTV-Fork/blob/main/app/src/main/java/com/nuvio/tv/data/trailer/ImdbTrailerResolver.kt)
- [Arc release notes](https://github.com/ysosrs123/NuvioTV-Fork/releases)
- [Nuvio addon protocol](https://nuvio.tv/docs/addon-protocol)

## Deployment

A Dockerfile is included. The GitHub Actions workflow runs the Node test suite on pushes and pull requests to main.

## License

MIT. Provider integrations remain subject to their own terms and licenses.