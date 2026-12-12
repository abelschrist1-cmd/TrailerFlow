/**
 * Prefer verified HD playback. 1080p+ ranks above 720p, while genuinely
 * unknown resolutions remain eligible below verified HD. Confirmed SD fails.
 */
export function rankCandidates(candidates, limit = 4) {
  const unique = new Map();
  for (const candidate of candidates || []) {
    if (!candidate || (!candidate.url && !candidate.ytId)) continue;
    const height = Number(candidate.height) || 0;
    const verifiedHd = candidate.qualityVerified === true && height >= 720;
    const unknownPlayable = candidate.resolutionVerified === false && height === 0;
    if (!verifiedHd && !unknownPlayable) continue;
    const key = candidate.url ? "url:" + candidate.url : "yt:" + candidate.ytId;
    const previous = unique.get(key);
    if (!previous || height > Number(previous.height || 0)) unique.set(key, { ...candidate, height });
  }
  return [...unique.values()].sort((a, b) =>
    Number(b.height >= 1080) - Number(a.height >= 1080) ||
    b.height - a.height ||
    Number(b.official === true) - Number(a.official === true) ||
    Number(b.trailer === true) - Number(a.trailer === true) ||
    Number(b.direct === true) - Number(a.direct === true)
  ).slice(0, Math.max(0, Number(limit) || 0));
}
