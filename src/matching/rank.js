/**
 * Rank trailer candidates across providers.
 *
 * A source only enters the preferred pool when its provider reports at least
 * 1080p and does not mark it as a fallback. If no such source exists, retain
 * the best available lower/unknown-quality option instead of returning empty.
 */
export function rankCandidates(candidates, limit = 4) {
  const unique = [];
  for (const candidate of candidates || []) {
    if (!candidate || (!candidate.url && !candidate.ytId)) continue;
    const duplicate = unique.some(existing =>
      (candidate.url && existing.url === candidate.url) ||
      (candidate.ytId && existing.ytId === candidate.ytId)
    );
    if (!duplicate) unique.push(candidate);
  }

  const preferred = unique.filter(item =>
    item.fallback !== true && Number(item.height) >= 1080
  );
  const pool = preferred.length ? preferred : unique;
  return pool.sort((a, b) =>
    (Number(b.height) || 0) - (Number(a.height) || 0) ||
    Number(b.official === true) - Number(a.official === true) ||
    Number(b.trailer === true) - Number(a.trailer === true) ||
    Number(b.direct === true) - Number(a.direct === true)
  ).slice(0, Math.max(0, limit));
}
