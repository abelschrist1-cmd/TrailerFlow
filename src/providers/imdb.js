const ENDPOINT = "https://api.graphql.imdb.com/";
const CLIENT_NAME = "nuvio-tv";
const QUERY = `query TitleTrailer($id: ID!) {
  title(id: $id) {
    primaryVideos(first: 1) {
      edges {
        node {
          id
          playbackURLs { url videoMimeType videoDefinition }
        }
      }
    }
  }
}`;

const TITLE_PAGE_BUDGET_MS = 8_000;
const VIDEO_PAGE_BUDGET_MS = 5_000;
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
    .filter(item => item.url.startsWith("https://") && (item.mp4 || item.hls));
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
  if (payload?.errors?.length) return { status: "pending", refused: true };
  const edges = payload?.data?.title?.primaryVideos?.edges;
  if (!Array.isArray(edges)) return { status: "pending" };
  if (edges.length === 0) return { status: "missing" };
  const video = parseVideoNode(edges[0]?.node);
  return video && video.encodings.length ? { status: "found", video } : { status: "pending" };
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
    const video = parseVideoNode(edges[0]?.node);
    return video ? { status: "found", video } : { status: "pending" };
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

async function requestJson(fetchImpl, url, options, timeoutMs) {
  const response = await fetchImpl(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.status === 401 || response.status === 403 || response.status === 429) {
    const error = new Error(`IMDb refused request (${response.status})`);
    error.refused = true;
    throw error;
  }
  if (!response.ok) throw new Error(`IMDb responded ${response.status}`);
  return response.json();
}

async function requestHtml(fetchImpl, url, timeoutMs) {
  const response = await fetchImpl(url, {
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36",
      "referer": "https://www.imdb.com/"
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs)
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

export async function selectPlayback(video, fetchImpl) {
  const mp4 = selectMp4(video.encodings, 720);
  // Arc skips manifest inspection when it already has a progressive 4K file.
  if (mp4 && mp4.height >= 2160) return mp4;

  let best = mp4;
  let bestHeight = mp4?.height || 0;
  let complete = true;
  const hls = video.encodings.filter(item => item.hls).filter((item,index,array) =>
    array.findIndex(other => other.url === item.url) === index
  ).slice(0, 2);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    for (const encoding of hls) {
      try {
        const response = await fetchImpl(encoding.url, { signal: controller.signal });
        if (!response.ok) { complete = false; continue; }
        const manifest = await response.text();
        if (manifest.length > 256_000) { complete = false; continue; }
        const height = highestHlsHeight(manifest);
        if (height === 0) { complete = false; continue; }
        // Keep the master URL so any separate audio rendition remains available.
        if (height >= 720 && height > bestHeight) {
          best = { ...encoding, height };
          bestHeight = height;
        }
      } catch {
        complete = false;
      }
    }
  } finally {
    clearTimeout(timer);
  }
  if (best) return best;

  // SD is eligible only after all HD candidates were conclusively inspected.
  if (complete) {
    return video.encodings.filter(item => item.mp4 && item.height > 0 && item.height < 720)
      .sort((a, b) => b.height - a.height)[0] || null;
  }
  return null;
}

export function createImdbProvider({ timeoutMs = 4000, fetchImpl = fetch, now = Date.now } = {}) {
  const backoff = createBackoff(now);

  async function lookupApi(imdbId) {
    const payload = await requestJson(fetchImpl, ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-imdb-client-name": CLIENT_NAME
      },
      body: JSON.stringify({ query: QUERY, variables: { id: imdbId } })
    }, timeoutMs);
    return parseImdbGraphql(payload);
  }

  async function lookupTitlePage(imdbId) {
    const html = await requestHtml(fetchImpl, `https://www.imdb.com/title/${imdbId}/`, TITLE_PAGE_BUDGET_MS);
    const result = parseImdbTitlePage(html, imdbId);
    if (result.status !== "found") return result;
    if (result.video.encodings.length) return result;

    // Arc follows a primary video ID to its video page when inline encodings are absent.
    const videoHtml = await requestHtml(fetchImpl, `https://www.imdb.com/video/${result.video.id}/`, VIDEO_PAGE_BUDGET_MS);
    return parseImdbVideoPage(videoHtml, result.video.id);
  }

  return {
    name: "IMDb",
    timeoutMs: 22_000,
    async resolve({ imdbId }) {
      if (!/^tt\d+$/.test(imdbId)) return [];
      let result = { status: "pending" };

      // A refused/failed data-service request pauses only the API. The public page
      // fallback remains available, just as in Arc's resolver.
      if (backoff.allowed()) {
        try {
          result = await lookupApi(imdbId);
          if (result.refused) backoff.refused();
          else if (result.status === "missing" || result.status === "found") backoff.succeeded();
        } catch (error) {
          if (error.refused) backoff.refused();
          else backoff.failed();
        }
      }

      let usedTitlePage = false;
      if (result.status === "pending") {
        try {
          result = await lookupTitlePage(imdbId);
          usedTitlePage = true;
        } catch {
          // Page fallback failures do not count as data-service failures.
          return [];
        }
      }
      if (result.status === "missing" || result.status !== "found") return [];

      let selected = await selectPlayback(result.video, fetchImpl);
      let ttl = selected ? cacheLifetimeForUrl(selected.url, now(), 1800) : 0;
      // Arc retries through the title page when the data-service answer cannot
      // yield a usable stream (for example, an unavailable HLS master).
      if ((!selected || ttl < 60) && !usedTitlePage) {
        try {
          const pageResult = await lookupTitlePage(imdbId);
          usedTitlePage = true;
          if (pageResult.status === "found") {
            const pageSelection = await selectPlayback(pageResult.video, fetchImpl);
            const pageTtl = pageSelection ? cacheLifetimeForUrl(pageSelection.url, now(), 1800) : 0;
            if (pageSelection && pageTtl >= 60) {
              selected = pageSelection;
              ttl = pageTtl;
            }
          }
        } catch {
          // Keep the result inconclusive; the TMDB provider can still answer.
        }
      }
      if (!selected || ttl < 60) return [];
      const isLowResolution = selected.height < 720;
      return [{
        name: "TrailerFlow · IMDb",
        title: `IMDb · ${selected.height >= 2160 ? "4K" : selected.height >= 1440 ? "1440p" : selected.height >= 1080 ? "1080p" : selected.height >= 720 ? "720p" : "SD"}`,
        url: selected.url,
        source: "IMDb",
        cacheTtlSeconds: Math.min(ttl, isLowResolution ? 300 : 1800),
        fallback: isLowResolution
      }];
    }
  };
}
