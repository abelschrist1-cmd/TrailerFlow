const IMDB_ID = /^tt\d{7,10}$/;
const NUMERIC_ID = /^[1-9]\d{0,11}$/;

function parseInteger(value, max) {
  if (!/^\d+$/.test(String(value))) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= max ? parsed : null;
}

export function parseVideoId(raw) {
  if (typeof raw !== "string" || raw.length > 128) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const match = decoded.match(/^(tt\d{7,10}|tmdb:[1-9]\d{0,11}|tvdb:[1-9]\d{0,11})(?::(\d{1,4}):(\d{1,5}))?$/);
  if (!match) return null;

  const identifier = match[1];
  const season = match[2] === undefined ? null : parseInteger(match[2], 999);
  const episode = match[3] === undefined ? null : parseInteger(match[3], 99999);
  if (match[2] !== undefined && (season === null || episode === null)) return null;

  const result = { imdbId: null, tmdbId: null, tvdbId: null, season, episode };
  if (IMDB_ID.test(identifier)) result.imdbId = identifier;
  else if (identifier.startsWith("tmdb:")) result.tmdbId = identifier.slice(5);
  else if (identifier.startsWith("tvdb:")) result.tvdbId = identifier.slice(5);
  return result;
}

export function isImdbId(value) {
  return typeof value === "string" && IMDB_ID.test(value);
}

export function isNumericExternalId(value) {
  return NUMERIC_ID.test(String(value));
}
