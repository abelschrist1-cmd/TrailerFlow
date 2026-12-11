/**
 * Strict quality selector: only candidates with verified 1080p+ playback
 * renditions are eligible. Unknown and provider-reported-only resolutions
 * are intentionally discarded rather than used as fallbacks.
 */
export function rankCandidates(candidates, limit = 4) {
  const unique = [];
  for (const candidate of candidates || []) {
    if (!candidate || (!candidate.url && !candidate.ytId)) continue;
    if (candidate.fallback === true || !(Number(candidate.height) >= 1080)) continue;
    const duplicate = unique.some(existing =>
      (candidate.url && existing.url === candidate.url) ||
      (candidate.ytId && existing.ytId === candidate.ytId)
    );
    if (!duplicate) unique.push(candidate);
  }
  return unique.sort((a, b) =>
    (Number(b.height) || 0) - (Number(a.height) || 0) ||
    Number(b.official === true) - Number(a.official === true) ||
    Number(b.trailer === true) - Number(a.trailer === true) ||
    Number(b.direct === true) - Number(a.direct === true)
  ).slice(0, Math.max(0, limit));
}
