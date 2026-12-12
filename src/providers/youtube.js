const PLAYER_ENDPOINT = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const CLIENT_VERSION = "2.20261210.01.00";

function reportedHeight(format) {
  const numeric = Number(format?.height);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const match = String(format?.qualityLabel || "").match(/(\d{3,4})p/i);
  return match ? Number(match[1]) : 0;
}

export function inspectPlayerResponse(payload) {
  const status = payload?.playabilityStatus?.status;
  if (!status) return { available: null, height: 0, reason: "missing-playability-status" };
  if (status !== "OK") return { available: false, height: 0, reason: status, ...(status === "UNPLAYABLE" && payload?.playabilityStatus?.reason ? { detail: String(payload.playabilityStatus.reason).slice(0, 160) } : {}) };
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
    ? { available: true, height }
    : { available: null, height: 0, reason: "playable-but-resolution-unreported" };
}

/**
 * YouTube inspection is shared by every discovery provider. A small bounded
 * TTL cache avoids repeatedly calling the player endpoint for the same
 * candidate when requests are retried or different providers return it.
 * Unknown results get a short TTL; confirmed availability is cached longer.
 */
export function createYoutubeVerifier({
  fetchImpl = fetch,
  timeoutMs = 1600,
  cacheTtlMs = 5 * 60_000,
  unknownCacheTtlMs = 30_000,
  unavailableCacheTtlMs = 60_000,
  maxCacheEntries = 2000,
  now = Date.now,
  regionCode = process.env.YOUTUBE_REGION_CODE || "RO"
} = {}) {
  const cache = new Map();
  const normalizedRegionCode = /^[A-Za-z]{2}$/.test(String(regionCode)) ? String(regionCode).toUpperCase() : "RO";
  const stats = { requests: 0, upstreamRequests: 0, cacheHits: 0, invalidIds: 0, globalChecks: 0, localFallbackChecks: 0, regionCode: normalizedRegionCode };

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

  async function verifyYoutube(videoId, { signal: externalSignal } = {}) {
    stats.requests++;
    if (!/^[A-Za-z0-9_-]{11}$/.test(String(videoId || ""))) {
      stats.invalidIds++;
      return null;
    }
    const cached = readCache(videoId);
    if (cached) return cached;

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
    async function inspectInRegion(localRegion) {
      stats.upstreamRequests++;
      if (localRegion) stats.localFallbackChecks++;
      else stats.globalChecks++;
      const client = {
        clientName: "WEB",
        clientVersion: CLIENT_VERSION,
        hl: "en"
      };
      // Omitting gl performs the default/global availability check.
      if (localRegion) client.gl = normalizedRegionCode;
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
      return inspectPlayerResponse(await response.json());
    }

    let result = await inspectInRegion(false);
    // If the default/global check is inconclusive or geo-blocked, retry in
    // the configured local playback region before rejecting the candidate.
    if (result.available !== true && !signal.aborted) {
      try {
        const localResult = await inspectInRegion(true);
        if (localResult.available === true || result.reason === "GEO_RESTRICTED" || result.reason === "AGE_CHECK_REQUIRED") {
          result = { ...localResult, checkedRegion: normalizedRegionCode, fallbackFrom: "global" };
        } else {
          result = { ...result, localFallback: localResult };
        }
      } catch (error) {
        if (result.available === false) result = { ...result, localFallbackError: String(error?.message || error).slice(0, 120) };
      }
    }
    if (!signal.aborted) writeCache(videoId, result);
    return result;
  }

  verifyYoutube.getStats = () => ({ ...stats, cachedEntries: cache.size });
  verifyYoutube.regionCode = normalizedRegionCode;
  verifyYoutube.availabilityStrategy = "global-first-local-fallback";
  return verifyYoutube;
}
