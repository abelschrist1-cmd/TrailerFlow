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
  try { decoded = decodeURIComponent(raw); } catch { return null; }
  const match = decoded.match(/^(tt\d{7,10}|(?:tmdb|tvdb|kitsu|mal|anilist|anidb):[1-9]\d{0,11})(?::(\d{1,4}):(\d{1,5}))?$/);
  if (!match) return null;

  const identifier = match[1];
  const season = match[2] === undefined ? null : parseInteger(match[2], 999);
  const episode = match[3] === undefined ? null : parseInteger(match[3], 99999);
  if (match[2] !== undefined && (season === null || episode === null)) return null;

  const result = {
    imdbId: null, tmdbId: null, tvdbId: null, kitsuId: null,
    malId: null, anilistId: null, anidbId: null, season, episode
  };
  if (IMDB_ID.test(identifier)) result.imdbId = identifier;
  else {
    const [namespace, id] = identifier.split(":");
    if (!NUMERIC_ID.test(id)) return null;
    if (namespace === "tmdb") result.tmdbId = id;
    else if (namespace === "tvdb") result.tvdbId = id;
    else if (namespace === "kitsu") result.kitsuId = id;
    else if (namespace === "mal") result.malId = id;
    else if (namespace === "anilist") result.anilistId = id;
    else if (namespace === "anidb") result.anidbId = id;
    else return null;
  }
  return result;
}

export function isImdbId(value) {
  return typeof value === "string" && IMDB_ID.test(value);
}

export function isNumericExternalId(value) {
  return NUMERIC_ID.test(String(value));
}
