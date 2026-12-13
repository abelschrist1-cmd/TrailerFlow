const PLAYER_ENDPOINT = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const CLIENT_VERSION = "2.20261210.01.00";
const REGION_OR_ACCOUNT_SENSITIVE = new Set([
  "GEO_RESTRICTED",
  "AGE_CHECK_REQUIRED",
  "LOGIN_REQUIRED",
  "CONTENT_CHECK_REQUIRED"
]);

function reportedHeight(format) {
  const numeric = Number(format?.height);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const match = String(format?.qualityLabel || "").match(/(\d{3,4})p/i);
  return match ? Number(match[1]) : 0;
}

/**
 * Server-side YouTube checks are only a discovery hint. Geo- and
 * account-dependent statuses are inconclusive because the viewer's device,
 * not this server, performs the final YouTube playback resolution.
 */
function normalizeRegionCode(value) {
  const code = String(value || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : "";
}

export function inspectPlayerResponse(payload, { regionCode = "" } = {}) {
  const targetRegion = normalizeRegionCode(regionCode);
  const status = payload?.playabilityStatus?.status;
  const videoDetails = payload?.videoDetails || {};
  const identity = {
    ...(typeof videoDetails.author === "string" && videoDetails.author.trim()
      ? { authorName: videoDetails.author.trim().slice(0, 160) } : {}),
    ...(typeof videoDetails.channelId === "string" && /^UC[A-Za-z0-9_-]{20,}$/.test(videoDetails.channelId)
      ? { channelId: videoDetails.channelId } : {})
  };
  if (!status) return { available: null, height: 0, reason: "missing-playability-status", ...identity };
  if (status !== "OK") {
    if (status === "GEO_RESTRICTED" && targetRegion) {
      return { available: false, height: 0, reason: status, regionCode: targetRegion, ...identity };
    }
    if (REGION_OR_ACCOUNT_SENSITIVE.has(status)) {
      return { available: null, height: 0, reason: status, ...identity };
    }
    return {
      available: false,
      height: 0,
      reason: status,
      ...identity,
      ...(status === "UNPLAYABLE" && payload?.playabilityStatus?.reason
        ? { detail: String(payload.playabilityStatus.reason).slice(0, 160) }
        : {})
    };
  }
  const formats = [
    ...(Array.isArray(payload?.streamingData?.formats) ? payload.streamingData.formats : []),
    ...(Array.isArray(payload?.streamingData?.adaptiveFormats) ? payload.streamingData.adaptiveFormats : [])
  ];
  const heights = formats
    .filter(format => String(format?.mimeType || "").toLowerCase().startsWith("video/"))
    .map(reportedHeight)
    .filter(height => Number.isFinite(height) && height > 0);
  const height = Math.max(0, ...heights);
  return height > 0
    ? { available: true, height, ...identity }
    : { available: null, height: 0, reason: "playable-but-resolution-unreported", ...identity };
}

/**
 * Best-effort YouTube inspection scoped to an optional playback country.
 * Account-dependent failures remain inconclusive; the viewer's device still
 * performs final playback resolution.
 */
export function createYoutubeVerifier({
  fetchImpl = fetch,
  timeoutMs = 1800,
  cacheTtlMs = 5 * 60_000,
  unknownCacheTtlMs = 30_000,
  unavailableCacheTtlMs = 60_000,
  maxCacheEntries = 2000,
  now = Date.now,
  regionCode = ""
} = {}) {
  const defaultRegionCode = normalizeRegionCode(regionCode);
  const cache = new Map();
  const stats = { requests: 0, upstreamRequests: 0, cacheHits: 0, invalidIds: 0 };

  function readCache(videoId) {
    const entry = cache.get(videoId);
    if (!entry || entry.expiresAt <= now()) {
      if (entry) cache.delete(videoId);
      return null;
    }
    cache.delete(videoId);
    cache.set(videoId, entry);
    stats.cacheHits++;
    return { ...entry.value };
  }

  function writeCache(videoId, value) {
    const ttl = value?.available === false ? unavailableCacheTtlMs :
      value?.available === true ? cacheTtlMs : unknownCacheTtlMs;
    if (!Number.isFinite(ttl) || ttl <= 0) return;
    cache.delete(videoId);
    cache.set(videoId, { value: { ...value }, expiresAt: now() + ttl });
    while (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value);
  }

  async function verifyYoutube(videoId, { signal: externalSignal, regionCode: requestedRegionCode } = {}) {
    stats.requests++;
    if (!/^[A-Za-z0-9_-]{11}$/.test(String(videoId || ""))) {
      stats.invalidIds++;
      return null;
    }
    const targetRegion = normalizeRegionCode(requestedRegionCode) || defaultRegionCode;
    const cacheKey = (targetRegion || "GLOBAL") + ":" + videoId;
    const cached = readCache(cacheKey);
    if (cached) return cached;

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
    stats.upstreamRequests++;
    const client = { clientName: "WEB", clientVersion: CLIENT_VERSION, hl: "en" };
    if (targetRegion) client.gl = targetRegion;
    const response = await fetchImpl(PLAYER_ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "origin": "https://www.youtube.com",
        "user-agent": "Mozilla/5.0"
      },
      body: JSON.stringify({ videoId, context: { client } }),
      signal
    });
    if (!response.ok) throw new Error("YouTube player verification responded " + response.status);
    const result = inspectPlayerResponse(await response.json(), { regionCode: targetRegion });
    if (!signal.aborted) writeCache(cacheKey, result);
    return result;
  }

  verifyYoutube.getStats = () => ({ ...stats, cachedEntries: cache.size });
  return verifyYoutube;
}
