const IMDB_ID = /^tt\\d{7,10}$/;
const NUMERIC_ID = /^\\d+$/;

export function parseVideoId(raw) {
  const decoded = decodeURIComponent(raw);
  const match = decoded.match(/^(tt\\d{7,10}|tmdb:\\d+|tvdb:\\d+)(?::(\\d+):(\\d+))?$/);
  if (!match) return null;

  const identifier = match[1];
  const result = {
    imdbId: null,
    tmdbId: null,
    tvdbId: null,
    season: match[2] === undefined ? null : Number(match[2]),
    episode: match[3] === undefined ? null : Number(match[3])
  };

  if (identifier.startsWith("tt")) result.imdbId = identifier;
  else if (identifier.startsWith("tmdb:")) result.tmdbId = identifier.slice(5);
  else if (identifier.startsWith("tvdb:")) result.tvdbId = identifier.slice(5);

  return result;
}

export function isImdbId(value) {
  return IMDB_ID.test(value);
}

export function isNumericExternalId(value) {
  return NUMERIC_ID.test(String(value));
}
