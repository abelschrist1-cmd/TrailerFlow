const ENDPOINT = "https://api.graphql.imdb.com/";
const QUERY = `query TitleTrailer($id: ID!) {
  title(id: $id) {
    primaryVideos(first: 1) {
      edges {
        node {
          id
          playbackURLs { url videoMimeType videoDefinition }
        }
      }
    }
  }
}`;

function heightOf(value = "") {
  const label = String(value).trim().toUpperCase().replace(/^DEF_/, "");
  if (["4K", "UHD"].includes(label)) return 2160;
  if (["2K", "QHD"].includes(label)) return 1440;
  if (["FHD", "FULLHD", "FULL HD"].includes(label)) return 1080;
  if (label === "HD") return 720;
  if (label === "SD") return 480;
  return Number(label.match(/\d{3,4}/)?.[0] || 0);
}

function classify(encoding) {
  const url = String(encoding.url || "").replaceAll("&amp;", "&");
  const mime = String(encoding.videoMimeType || "").toLowerCase();
  const definition = encoding.videoDefinition || encoding.definition || "";
  const hls = mime.includes("mpegurl") || mime.includes("m3u8") || /\.m3u8(?:[?#]|$)/i.test(url);
  const mp4 = !hls && (mime.includes("mp4") || /\.mp4(?:[?#]|$)/i.test(url));
  return { url, height: heightOf(definition), hls, mp4 };
}

async function getJson(url, options, timeoutMs) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`IMDb responded ${response.status}`);
  return response.json();
}

async function bestHls(encoding, timeoutMs) {
  try {
    const response = await fetch(encoding.url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    const body = await response.text();
    if (body.length > 256_000 || !body.trimStart().startsWith("#EXTM3U")) return null;
    const heights = [...body.matchAll(/RESOLUTION=\d+x(\d+)/g)]
      .map(match => Number(match[1]))
      .filter(height => height >= 720);
    return heights.length ? { ...encoding, height: Math.max(...heights) } : null;
  } catch {
    return null;
  }
}

export function createImdbProvider({ timeoutMs = 4000 } = {}) {
  return {
    name: "IMDb",
    async resolve({ imdbId }) {
      const payload = await getJson(ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-imdb-client-name": "nuvio-tv"
        },
        body: JSON.stringify({ query: QUERY, variables: { id: imdbId } })
      }, timeoutMs);

      if (payload.errors?.length) throw new Error("IMDb data service returned GraphQL errors");
      const edges = payload.data?.title?.primaryVideos?.edges || [];
      const video = edges[0]?.node;
      if (!video?.id || !Array.isArray(video.playbackURLs)) return [];

      const encodings = video.playbackURLs.map(classify).filter(item => item.url.startsWith("https://"));
      const mp4s = encodings.filter(item => item.mp4 && item.height >= 720);
      let selected = mp4s.sort((a, b) => b.height - a.height)[0];

      if (!selected) {
        const hls = encodings.filter(item => item.hls).slice(0, 2);
        const checked = await Promise.all(hls.map(item => bestHls(item, Math.min(timeoutMs, 2000))));
        selected = checked.filter(Boolean).sort((a, b) => b.height - a.height)[0];
      }

      if (!selected) {
        selected = encodings
          .filter(item => item.mp4 && item.height > 0 && item.height < 720)
          .sort((a, b) => b.height - a.height)[0];
      }
      if (!selected) return [];

      return [{
        name: "TrailerFlow · IMDb",
        title: `IMDb · ${selected.height >= 2160 ? "4K" : selected.height >= 1440 ? "1440p" : selected.height >= 1080 ? "1080p" : selected.height >= 720 ? "720p" : "SD"}`,
        url: selected.url,
        source: "IMDb",
        cacheTtlSeconds: 1800
      }];
    }
  };
}
