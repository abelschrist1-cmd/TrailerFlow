/**
 * Select only candidates whose playable video rendition was inspected.
 * 1080p+ is preferred. Verified 720p is a fallback only when no 1080p+
 * candidate exists. Unknown, unverified, and sub-720p sources never pass.
 */
export function rankCandidates(candidates, limit = 4) {
  const unique = new Map();

  for (const candidate of candidates || []) {
    if (!candidate || (!candidate.url && !candidate.ytId)) continue;
    if (candidate.qualityVerified !== true) continue;

    const height = Number(candidate.height);
    if (!Number.isFinite(height) || height < 720) continue;

    const key = candidate.url
      ? "url:" + candidate.url
      : "yt:" + candidate.ytId;
    const previous = unique.get(key);
    if (!previous || height > Number(previous.height || 0)) {
      unique.set(key, { ...candidate, height });
    }
  }

  const eligible = [...unique.values()];
  const preferred = eligible.some(item => item.height >= 1080)
    ? eligible.filter(item => item.height >= 1080)
    : eligible.filter(item => item.height >= 720 && item.height < 1080);

  return preferred.sort((a, b) =>
    b.height - a.height ||
    Number(b.official === true) - Number(a.official === true) ||
    Number(b.trailer === true) - Number(a.trailer === true) ||
    Number(b.direct === true) - Number(a.direct === true)
  ).slice(0, Math.max(0, Number(limit) || 0));
}
