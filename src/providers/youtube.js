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
  if (status !== "OK") return { available: false, height: 0, reason: status };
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

export function createYoutubeVerifier({ fetchImpl = fetch, timeoutMs = 1600 } = {}) {
  return async function verifyYoutube(videoId, { signal: externalSignal } = {}) {
    if (!/^[A-Za-z0-9_-]{11}$/.test(String(videoId || ""))) return null;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
    const response = await fetchImpl(PLAYER_ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "origin": "https://www.youtube.com",
        "user-agent": "Mozilla/5.0"
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: "WEB",
            clientVersion: CLIENT_VERSION,
            hl: "en",
            gl: "US"
          }
        }
      }),
      signal
    });
    if (!response.ok) throw new Error("YouTube player verification responded " + response.status);
    const payload = await response.json();
    return inspectPlayerResponse(payload);
  };
}
