const ENDPOINT = "https://api.graphql.imdb.com/";
const CLIENT_NAME = "nuvio-tv";
const QUERY = `query TitleTrailer($id: ID!) {
  title(id: $id) {
    primaryVideos(first: 8) {
      edges {
        node {
          id
          playbackURLs { url videoMimeType videoDefinition }
        }
      }
    }
  }
}`;

const TITLE_PAGE_BUDGET_MS = 10_000;
const VIDEO_PAGE_BUDGET_MS = 7_000;
const REFUSAL_BACKOFF_MS = 30 * 60_000;
const FAILURE_BACKOFF_MS = 5 * 60_000;

export function heightOf(value = "") {
  const label = String(value).trim().toUpperCase().replace(/^DEF_/, "");
  if (["4K", "UHD"].includes(label)) return 2160;
  if (["2K", "QHD"].includes(label)) return 1440;
  if (["FHD", "FULLHD", "FULL HD"].includes(label)) return 1080;
  if (label === "HD") return 720;
  if (label === "SD") return 480;
  return Number(label.match(/\d{3,4}/)?.[0] || 0);
}

function isTrustedPlaybackUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" &&
      url.hostname === "imdb-video.media-imdb.com" &&
      (!url.port || url.port === "443") &&
      !url.username && !url.password;
  } catch {
    return false;
  }
}

function classifyEncoding(encoding) {
  const url = String(encoding?.url || "").replaceAll("&amp;", "&");
  const mime = String(encoding?.videoMimeType || encoding?.mimeType || "").toLowerCase();
  const definition = encoding?.videoDefinition || encoding?.displayName?.value || encoding?.definition || "";
  const hls = mime.includes("mpegurl") || mime.includes("m3u8") || /\.m3u8(?:[?#]|$)/i.test(url);
  const mp4 = !hls && (mime.includes("mp4") || /\.mp4(?:[?#]|$)/i.test(url));
  return { url, height: heightOf(definition), hls, mp4 };
}

function parseVideoNode(node) {
  if (!node || typeof node !== "object" || !/^vi\d{6,}$/.test(node.id || "")) return null;
  const encodings = (Array.isArray(node.playbackURLs) ? node.playbackURLs : [])
    .map(classifyEncoding)
    .filter(item => isTrustedPlaybackUrl(item.url) && (item.mp4 || item.hls));
  return { id: node.id, encodings };
}

function findPrimaryVideos(value) {
  if (!value || typeof value !== "object") return null;
  if (value.primaryVideos && typeof value.primaryVideos === "object") return value.primaryVideos;
  for (const child of Object.values(value)) {
    const found = findPrimaryVideos(child);
    if (found) return found;
  }
  return null;
}

export function parseImdbGraphql(payload) {
  // GraphQL operation errors can indicate schema drift, not an access refusal.
  // HTTP 401/403/429 are classified separately by requestJson(). Preserve
  // partial video data when the failing field is unrelated to primaryVideos.
  const edges = payload?.data?.title?.primaryVideos?.edges;
  if (!Array.isArray(edges)) return { status: "pending" };
  if (payload?.errors?.length && edges.length === 0) return { status: "pending" };
  if (edges.length === 0) return { status: "missing" };
  // Keep valid video IDs even when GraphQL omits playbackURLs. Those IDs can
  // still be hydrated through IMDb's dedicated video page.
  const videos = edges
    .slice(0, 8)
    .map(edge => parseVideoNode(edge?.node))
    .filter(Boolean);
  return videos.length ? { status: "found", video: videos[0], videos } : { status: "pending" };
}

export function parseImdbTitlePage(html, imdbId) {
  const match = String(html).match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return { status: "pending" };
  try {
    const root = JSON.parse(match[1]);
    const primary = findPrimaryVideos(root);
    const edges = primary?.edges;
    if (!Array.isArray(edges)) return { status: "pending" };
    if (edges.length === 0) return { status: "missing" };
    const videos = edges
      .slice(0, 8)
      .map(edge => parseVideoNode(edge?.node))
      .filter(Boolean);
    return videos.length ? { status: "found", video: videos[0], videos } : { status: "pending" };
  } catch {
    return { status: "pending" };
  }
}

export function parseImdbVideoPage(html, expectedVideoId) {
  const match = String(html).match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return { status: "pending" };
  try {
    const root = JSON.parse(match[1]);
    const video = root?.props?.pageProps?.videoPlaybackData?.video;
    if (!video || (video.id && video.id !== expectedVideoId)) return { status: "pending" };
    const parsed = parseVideoNode({ ...video, id: video.id || expectedVideoId });
    return parsed ? { status: "found", video: parsed } : { status: "pending" };
  } catch {
    return { status: "pending" };
  }
}

export function highestHlsHeight(manifest) {
  const text = String(manifest || "");
  if (!text.trimStart().startsWith("#EXTM3U")) return 0;
  const lines = text.split(/\r?\n/).map(line => line.trim());
  let highest = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue;
    const variant = lines[i + 1];
    if (!variant || variant.startsWith("#")) continue;
    const height = Number(/(?:^|[:,])RESOLUTION=\d+x(\d+)(?:,|$)/.exec(lines[i])?.[1] || 0);
    if (height > highest) highest = height;
  }
  return highest;
}
export function selectMp4(encodings, minimumHeight = 720) {
  return encodings.filter(item => item.mp4 && item.height >= minimumHeight)
    .sort((a, b) => b.height - a.height)[0] || null;
}

function expiryFromUrl(url) {
  try {
    const parsed = new URL(url);
    const params = parsed.searchParams;
    let value = params.get("Expires") || params.get("expires") || params.get("expire") || /\/expire\/(\d+)(?:\/|$)/i.exec(parsed.pathname)?.[1];
    if (!value && params.has("Policy")) {
      const encoded = params.get("Policy").replace(/-/g, "+").replace(/_/g, "=").replace(/~/g, "/");
      const decoded = Buffer.from(encoded, "base64").toString("utf8");
      const policy = JSON.parse(decoded);
      value = policy?.Statement?.map(s => s?.Condition?.DateLessThan?.["AWS:EpochTime"])
        .filter(Number.isFinite).sort((a, b) => a - b)[0];
    }
    const epoch = Number(value);
    if (!Number.isFinite(epoch) || epoch <= 0) return null;
    return epoch > 100_000_000_000 ? epoch : epoch * 1000;
  } catch {
    return null;
  }
}

export function cacheLifetimeForUrl(url, now = Date.now(), fallbackSeconds = 1800) {
  const expiresAt = expiryFromUrl(url);
  if (!expiresAt) return fallbackSeconds;
  return Math.max(0, Math.min(fallbackSeconds, Math.floor((expiresAt - now - 15 * 60_000) / 1000)));
}

// A short cache lifetime does not make a still-valid signed URL unplayable.
// Keep a small playback safety margin, while letting the HTTP layer skip caching it.
function playbackUrlIsFresh(url, now = Date.now(), safetyMarginMs = 30_000) {
  const expiresAt = expiryFromUrl(url);
  return !expiresAt || expiresAt > now + safetyMarginMs;
}

function createBackoff(now = Date.now) {
  let failures = 0;
  let pausedUntil = 0;
  return {
    allowed: () => now() >= pausedUntil,
    succeeded: () => { failures = 0; },
    refused: () => { failures = 0; pausedUntil = now() + REFUSAL_BACKOFF_MS; },
    failed: () => {
      failures += 1;
      if (failures >= 2) {
        failures = 0;
        pausedUntil = now() + FAILURE_BACKOFF_MS;
      }
    }
  };
}

async function requestJson(fetchImpl, url, options, timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
  const response = await fetchImpl(url, {
    ...options,
    signal
  });
  if (response.status === 401 || response.status === 403 || response.status === 429) {
    const error = new Error(`IMDb refused request (${response.status})`);
    error.refused = true;
    throw error;
  }
  if (!response.ok) throw new Error(`IMDb responded ${response.status}`);
  return response.json();
}

async function requestHtml(fetchImpl, url, timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
  const response = await fetchImpl(url, {
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36",
      "referer": "https://www.imdb.com/"
    },
    redirect: "follow",
    signal
  });
  if (response.status === 401 || response.status === 403 || response.status === 429) {
    const error = new Error(`IMDb title page refused request (${response.status})`);
    error.refused = true;
    throw error;
  }
  if (!response.ok) throw new Error(`IMDb title page responded ${response.status}`);
  const html = await response.text();
  if (html.length > 12_000_000) throw new Error("IMDb page exceeded size limit");
  return html;
}

async function inspectDirectPlaybackUrl(url, fetchImpl, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(700);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { range: "bytes=0-1" },
      redirect: "error",
      signal
    });
    const unavailable = [401, 403, 404, 410, 451].includes(response.status);
    try { await response.body?.cancel(); } catch { /* best-effort response cleanup */ }
    return unavailable ? false : true;
  } catch {
    return null;
  }
}

export async function selectPlayback(video, fetchImpl, externalSignal) {
  // Prefer the highest direct MP4 that passes a quick accessibility probe.
  // Timeouts are inconclusive; a clear access denial activates provider fallback.
  const mp4Candidates = video.encodings
    .filter(item => item.mp4 && item.height >= 720)
    .sort((a, b) => b.height - a.height)
    .slice(0, 3);
  const mp4Checks = await Promise.all(mp4Candidates.map(async candidate => ({
    candidate,
    available: await inspectDirectPlaybackUrl(candidate.url, fetchImpl, externalSignal)
  })));
  const best = mp4Checks.find(item => item.available !== false)?.candidate || null;
  const bestHeight = best?.height || 0;
  let unknownFallback = video.encodings.find(item => item.height === 0 && item.mp4) || null;
  if (!best && unknownFallback) {
    const available = await inspectDirectPlaybackUrl(unknownFallback.url, fetchImpl, externalSignal);
    if (available === false) unknownFallback = null;
  }
  if (best && best.height >= 2160) return best;
  const hls = video.encodings.filter(item => item.hls).filter((item,index,array) =>
    array.findIndex(other => other.url === item.url) === index
  ).slice(0, 2);
  const controller = new AbortController();
  const hlsSignal = externalSignal ? AbortSignal.any([externalSignal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    for (const encoding of hls) {
      try {
        const response = await fetchImpl(encoding.url, { signal: hlsSignal, redirect: "error" });
        if (!response.ok) continue;
        const manifest = await response.text();
        if (manifest.length > 256_000) continue;
        const height = highestHlsHeight(manifest);
        if (height >= 720 && height > bestHeight) {
          best = { ...encoding, height };
          bestHeight = height;
        } else if (height === 0 && !unknownFallback) {
          unknownFallback = encoding;
        }
      } catch {
        // Ignore this manifest; only a separately verified MP4 may survive.
      }
    }
  } finally {
    clearTimeout(timer);
  }
  return best || unknownFallback;
}

export function createImdbProvider({ timeoutMs = 6000, fetchImpl = fetch, now = Date.now } = {}) {
  const backoff = createBackoff(now);
  // IMDb trailer data is title-level, so reuse verified results across
  // separate season/episode requests for the same IMDb title.
  const resultCache = new Map();
  let cacheHits = 0;
  const maxCacheEntries = 500;

  async function lookupApi(imdbId, signal) {
    const payload = await requestJson(fetchImpl, ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-imdb-client-name": CLIENT_NAME
      },
      body: JSON.stringify({ query: QUERY, variables: { id: imdbId } })
    }, timeoutMs, signal);
    return parseImdbGraphql(payload);
  }

  async function resolveVideoPages(sourceVideos, signal) {
    const videoTimeoutMs = Math.max(250, Math.min(timeoutMs, VIDEO_PAGE_BUDGET_MS));
    // Hydrate up to three candidate IDs concurrently; a dead first result
    // should not prevent a later valid trailer from being selected.
    const resolved = await Promise.all(sourceVideos.slice(0, 3).map(async candidate => {
      if (candidate.encodings?.length) return candidate;
      try {
        // Treat IDs parsed from IMDb's remote response as untrusted input.
        // Keep the origin fixed and encode the path segment before fetching.
        const videoId = String(candidate.id || "");
        if (!/^vi\d{6,}$/.test(videoId)) return null;
        const videoUrl = new URL("https://www.imdb.com/");
        videoUrl.pathname = "/video/" + encodeURIComponent(videoId) + "/";
        const videoHtml = await requestHtml(fetchImpl, videoUrl.href, videoTimeoutMs, signal);
        const videoPage = parseImdbVideoPage(videoHtml, candidate.id);
        return videoPage.status === "found" && videoPage.video.encodings.length
          ? videoPage.video
          : null;
      } catch {
        return null;
      }
    }));
    const videos = resolved.filter(Boolean);
    return videos.length
      ? { status: "found", video: videos[0], videos }
      : { status: "pending" };
  }

  async function lookupTitlePage(imdbId, signal) {
    const pageTimeoutMs = Math.max(250, Math.min(timeoutMs, TITLE_PAGE_BUDGET_MS));
    const html = await requestHtml(fetchImpl, `https://www.imdb.com/title/${imdbId}/`, pageTimeoutMs, signal);
    const result = parseImdbTitlePage(html, imdbId);
    if (result.status !== "found") return result;
    return resolveVideoPages(result.videos || (result.video ? [result.video] : []), signal);
  }

  return {
    name: "IMDb",
    timeoutMs: Math.min(timeoutMs + 500, 7000),
    getStats() {
      return { cachedTitles: resultCache.size, cacheHits };
    },
    async resolve({ imdbId, signal }) {
      if (!/^tt\d+$/.test(imdbId)) return [];
      const cached = resultCache.get(imdbId);
      if (cached && cached.expiresAt > now()) {
        resultCache.delete(imdbId);
        resultCache.set(imdbId, cached);
        cacheHits++;
        const remainingSeconds = Math.max(0, Math.floor((cached.expiresAt - now()) / 1000));
        return cached.results.map(item => ({
          ...item,
          cacheTtlSeconds: Math.min(Number(item.cacheTtlSeconds) || remainingSeconds, remainingSeconds)
        }));
      }
      if (cached) resultCache.delete(imdbId);
      let result = { status: "pending" };

      // Query IMDb once for several primary videos instead of assuming its first
      // result is the best trailer. The public-page fallback remains available.
      const apiAllowed = backoff.allowed();
      if (!apiAllowed) return [];
      try {
        result = await lookupApi(imdbId, signal);
        if (result.refused) backoff.refused();
        else if (result.status === "missing" || result.status === "found") backoff.succeeded();
      } catch (error) {
        if (error.refused) {
          backoff.refused();
          result = { status: "pending", refused: true };
        } else {
          backoff.failed();
        }
      }

      // A refusal is a signal to stop probing IMDb, not to immediately retry
      // through its HTML endpoint. During backoff we let TMDB take over.
      if (result.refused) return [];

      // GraphQL can return primary video IDs without their playback encodings.
      // Resolve those IDs directly instead of throwing them away and depending
      // on the title page to repeat the same data.
      if (result.status === "found") {
        const sourceVideos = result.videos || (result.video ? [result.video] : []);
        if (sourceVideos.some(video => !video.encodings?.length)) {
          const hydrated = await resolveVideoPages(sourceVideos, signal);
          result = hydrated.status === "found" ? hydrated : { status: "pending" };
        }
      }

      let usedTitlePage = false;
      if (result.status === "pending") {
        try {
          result = await lookupTitlePage(imdbId, signal);
          usedTitlePage = true;
        } catch {
          return [];
        }
      }
      if (result.status === "missing" || result.status !== "found") return [];

      const candidates = result.videos || (result.video ? [result.video] : []);
      const evaluate = async (video) => {
        let selected = await selectPlayback(video, fetchImpl, signal);
        const checkedAt = now();
        let ttl = selected ? cacheLifetimeForUrl(selected.url, checkedAt, 1800) : 0;
        return { video, selected, ttl, playable: Boolean(selected && playbackUrlIsFresh(selected.url, checkedAt)) };
      };
      let evaluated = await Promise.all(candidates.slice(0, 3).map(evaluate));

      // If the GraphQL candidates did not produce any usable HD rendition,
      // re-check the public title page once; it can expose a different video set.
      // Do not sacrifice a valid HD or unknown-resolution candidate to an
      // optional page re-check. That secondary request can consume the whole
      // addon deadline and turn an otherwise playable result into an empty one.
      if (!usedTitlePage && !evaluated.some(item => item.selected && item.playable)) {
        try {
          const pageResult = await lookupTitlePage(imdbId, signal);
          usedTitlePage = true;
          if (pageResult.status === "found") {
            const pageCandidates = pageResult.videos || (pageResult.video ? [pageResult.video] : []);
            const pageEvaluated = await Promise.all(pageCandidates.slice(0, 3).map(evaluate));
            evaluated = [...evaluated, ...pageEvaluated];
          }
        } catch {
          // Keep the GraphQL candidates; TMDB can still provide a fallback.
        }
      }

      const unique = new Map();
      for (const item of evaluated) {
        if (!item.selected || !item.playable || (item.selected.height > 0 && item.selected.height < 720)) continue;
        const key = item.selected.url;
        const previous = unique.get(key);
        if (!previous || item.selected.height > previous.selected.height) unique.set(key, item);
      }
      const ranked = [...unique.values()].sort((a, b) =>
        b.selected.height - a.selected.height ||
        b.ttl - a.ttl ||
        String(a.video.id).localeCompare(String(b.video.id))
      ).slice(0, 4);

      const output = ranked.map(({ selected, ttl }) => {
        const height = selected.height || 0;
        const label = height >= 2160 ? "4K verified" : height >= 1440 ? "1440p verified" : height >= 1080 ? "1080p verified" : height >= 720 ? "720p verified" : "resolution unverified";
        return {
          name: "Trailer+ · IMDb",
          title: `IMDb · ${label}`,
          url: selected.url,
          source: "IMDb",
          height,
          cacheTtlSeconds: Math.min(ttl, 1800),
          // Unknown resolution remains playable but is explicitly not labelled verified.
          qualityVerified: height >= 720,
          resolutionVerified: height >= 720,
          fallback: false
        };
      });

      // Never retain a signed playback URL beyond its computed safe lifetime.
      const ttlSeconds = output.length
        ? Math.min(...output.map(item => Number(item.cacheTtlSeconds) || 0))
        : 0;
      if (ttlSeconds >= 60) {
        resultCache.set(imdbId, {
          results: output.map(item => ({ ...item })),
          expiresAt: now() + ttlSeconds * 1000
        });
        while (resultCache.size > maxCacheEntries) {
          resultCache.delete(resultCache.keys().next().value);
        }
      }
      return output;
    }
  };
}
