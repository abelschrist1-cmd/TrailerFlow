# TrailerFlow

**An IMDb-first trailer discovery addon for Nuvio.**

TrailerFlow is a standalone Stremio-compatible stream addon. It is designed to add trailer playback options without replacing the metadata supplied by AIOMetadata, Cinemeta, or other metadata addons.

## Status

Early development. The protocol foundation and both provider adapters are now in place. IMDb discovery uses the same publicly reachable IMDb GraphQL data-service shape documented in Nuvio Arc's source; it is undocumented and may change or refuse requests, so it is treated as an experimental integration rather than an official IMDb API.

## Planned resolution order

1. **IMDb** — preferred source once a lawful, stable resolver is implemented.
2. **TMDB** — trailer metadata fallback, resolved to YouTube IDs.
3. **Additional sources** — optional providers can be added behind the same interface.

The addon never fabricates a trailer ID or silently treats a teaser, clip, or unrelated video as an official trailer.

## Current implementation

- Nuvio/Stremio `manifest.json` and `stream` endpoint.
- Movie and series IMDb ID parsing, including episode IDs in `tt…:season:episode` form.
- IMDb GraphQL primary-video lookup, with HD-first MP4/HLS selection and SD as a last resort.\n- TMDB `/find/{imdb_id}` mapping and YouTube trailer lookup.
- CORS and HTTP cache headers.
- Provider interface, timeouts, safe error handling, and test coverage.
- No metadata or catalog resources, so TrailerFlow does not compete with metadata addons.

## Requirements

- Node.js 20+
- A TMDB API key (optional; required for the TMDB fallback)

## Run locally

```bash
npm install
cp .env.example .env
# Add TMDB_API_KEY to .env
npm start
```

Open `http://localhost:7000/manifest.json`.

## Install in Nuvio

Deploy the service to an HTTPS host, then add:

```
https://YOUR-HOST/manifest.json
```

## Configuration

| Variable | Default | Description |
|---|---:|---|
| `PORT` | `7000` | HTTP port |
| `TMDB_API_KEY` | — | TMDB v3 API key; enables fallback |
| `REQUEST_TIMEOUT_MS` | `6500` | Per-provider request timeout |
| `CACHE_TTL_SECONDS` | `21600` | Successful result cache duration |

## IMDb research notes

Arc's public release notes describe an IMDb trailer source looked up by IMDb ID, with a studio-provided MP4, no pre-roll, and YouTube fallback. They also document later behavior where YouTube is tried first and IMDb is used when YouTube refuses playback. These are app-side behaviors; they do not establish a public IMDb API or a drop-in addon endpoint. See [Arc's repository](https://github.com/ysosrs123/NuvioTV-Fork) and its [release notes](https://github.com/ysosrs123/NuvioTV-Fork/releases).

IMDb's own help pages explain that title-page videos are supplied by studios, distributors, publicists, and other partners. TrailerFlow will not bypass access controls or scrape protected playback sessions. The resolver must use a stable, permitted source and return a playable URL or a Nuvio-supported YouTube ID.

## License

MIT. Provider integrations remain subject to their own terms and licenses.
