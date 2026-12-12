/**
 * Prefer verified 1080p+ candidates. A provider may also offer a playable
 * rendition with genuinely unknown resolution; that remains eligible but
 * ranks below every verified HD candidate. Known sub-1080p sources do not pass.
 */
export function rankCandidates(candidates, limit = 4) {
  const unique = new Map();

  for (const candidate of candidates || []) {
    if (!candidate || (!candidate.url && !candidate.ytId)) continue;
    const height = Number(candidate.height) || 0;
    const verifiedHd = candidate.qualityVerified === true && height >= 1080;
    const unknownPlayable = candidate.resolutionVerified === false && height === 0;
    if (!verifiedHd && !unknownPlayable) continue;

    const key = candidate.url
      ? "url:" + candidate.url
      : "yt:" + candidate.ytId;
    const previous = unique.get(key);
    if (!previous || height > Number(previous.height || 0)) {
      unique.set(key, { ...candidate, height });
    }
  }

  const eligible = [...unique.values()];
  const preferred = eligible;

  return preferred.sort((a, b) =>
    b.height - a.height ||
    Number(b.official === true) - Number(a.official === true) ||
    Number(b.trailer === true) - Number(a.trailer === true) ||
    Number(b.direct === true) - Number(a.direct === true)
  ).slice(0, Math.max(0, Number(limit) || 0));
}
