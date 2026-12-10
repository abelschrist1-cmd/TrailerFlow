const IMDB_ID = /^tt\d{7,10}$/;

export function parseVideoId(raw) {
  const decoded = decodeURIComponent(raw);
  const match = decoded.match(/^(tt\d{7,10})(?::(\d+):(\d+))?$/);
  if (!match) return null;
  return {
    imdbId: match[1],
    season: match[2] === undefined ? null : Number(match[2]),
    episode: match[3] === undefined ? null : Number(match[3])
  };
}

export function isImdbId(value) {
  return IMDB_ID.test(value);
}
