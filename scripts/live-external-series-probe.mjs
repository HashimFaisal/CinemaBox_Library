import { mkdir, writeFile } from "node:fs/promises";

const targets = [
  { id: "17950", title: "الدبور" },
  { id: "17714", title: "عبور" }
];
async function getJson(url) {
  try {
    const response = await fetch(url, {
      headers: { "user-agent": "CinemaBox-Library-External-Metadata-Audit/1.0" },
      signal: AbortSignal.timeout(15000)
    });
    const text = await response.text();
    let payload = null;
    try { payload = JSON.parse(text); } catch (_) {}
    return { status: response.status, payload };
  } catch (error) {
    return { error: String(error?.message || error) };
  }
}
function norm(value) {
  return String(value || "").toLowerCase().normalize("NFKD")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim().replace(/\s+/g, " ");
}
async function inspect(target) {
  const q = encodeURIComponent(target.title);
  const cinemetaSearch = await getJson(
    "https://v3-cinemeta.strem.io/catalog/series/top/search=" + q + ".json"
  );
  const candidates = Array.isArray(cinemetaSearch.payload?.metas)
    ? cinemetaSearch.payload.metas.slice(0, 5) : [];
  const cinemetaDetails = await Promise.all(candidates.slice(0, 3).map(async item => {
    const result = await getJson("https://v3-cinemeta.strem.io/meta/series/" +
      encodeURIComponent(item.id) + ".json");
    const videos = result.payload?.meta?.videos || [];
    return {
      id: item.id, name: item.name, releaseInfo: item.releaseInfo || null,
      exactTitle: norm(item.name) === norm(target.title),
      metaStatus: result.status,
      episodeCount: videos.length,
      seasons: [...new Set(videos.map(video => video.season).filter(value => value != null))].sort((a,b)=>a-b)
    };
  }));
  const nuvioSearch = await getJson(
    "https://catalog.nuvio.tv/catalog/series/popular-series/search=" + q +
    ".json?language=ar-IQ&region=IQ"
  );
  const nuvioCandidates = Array.isArray(nuvioSearch.payload?.metas)
    ? nuvioSearch.payload.metas.slice(0, 5) : [];
  const nuvioExact = nuvioCandidates.filter(meta => norm(meta.name) === norm(target.title));
  const nuvioDetails = await Promise.all(nuvioExact.slice(0, 2).map(async meta => {
    const result = await getJson("https://catalog.nuvio.tv/meta/series/" +
      encodeURIComponent(meta.id) + ".json?language=ar-IQ&region=IQ");
    const videos = result.payload?.meta?.videos || [];
    return {
      id: meta.id, name: meta.name, releaseInfo: meta.releaseInfo || null,
      metaStatus: result.status, episodeCount: videos.length,
      seasons: [...new Set(videos.map(video => video.season).filter(value => value != null))].sort((a,b)=>a-b)
    };
  }));
  const tvmazeSearch = await getJson("https://api.tvmaze.com/search/shows?q=" + q);
  const tvmazeCandidates = Array.isArray(tvmazeSearch.payload)
    ? tvmazeSearch.payload.slice(0, 5).map(row => row.show).filter(Boolean) : [];
  const exactTvmaze = tvmazeCandidates.filter(show => norm(show.name) === norm(target.title));
  const tvmazeDetails = await Promise.all(exactTvmaze.slice(0, 2).map(async show => {
    const [seasons, episodes] = await Promise.all([
      getJson("https://api.tvmaze.com/shows/" + show.id + "/seasons"),
      getJson("https://api.tvmaze.com/shows/" + show.id + "/episodes?specials=1")
    ]);
    return {
      id: show.id, name: show.name, premiered: show.premiered || null,
      seasonCount: Array.isArray(seasons.payload) ? seasons.payload.length : 0,
      episodeCount: Array.isArray(episodes.payload) ? episodes.payload.length : 0
    };
  }));
  return {
    seriesId: target.id, title: target.title,
    cinemetaSearchStatus: cinemetaSearch.status,
    cinemetaCandidates: candidates.map(item => ({
      id: item.id, name: item.name, releaseInfo: item.releaseInfo || null,
      exactTitle: norm(item.name) === norm(target.title)
    })),
    cinemetaDetails,
    nuvioSearchStatus: nuvioSearch.status,
    nuvioCandidates: nuvioCandidates.map(meta => ({
      id: meta.id, name: meta.name, releaseInfo: meta.releaseInfo || null,
      exactTitle: norm(meta.name) === norm(target.title)
    })),
    nuvioExactDetails: nuvioDetails,
    tvmazeSearchStatus: tvmazeSearch.status,
    tvmazeCandidates: tvmazeCandidates.map(show => ({
      id: show.id, name: show.name, premiered: show.premiered || null,
      exactTitle: norm(show.name) === norm(target.title)
    })),
    tvmazeExactDetails: tvmazeDetails
  };
}
const results = await Promise.all(targets.map(inspect));
const nuvioControlTargets = [
  { type: "series", title: "Breaking Bad", catalogId: "popular-series" },
  { type: "movie", title: "The Matrix", catalogId: "popular-movies" }
];
const nuvioControls = await Promise.all(nuvioControlTargets.map(async target => {
  const base = "https://catalog.nuvio.tv/catalog/" + target.type + "/" + target.catalogId;
  const [defaultFeed, searchNoSkip, searchWithSkip] = await Promise.all([
    getJson(base + ".json?language=en-US&region=US"),
    getJson(base + "/search=" + encodeURIComponent(target.title) + ".json?language=en-US&region=US"),
    getJson(base + "/search=" + encodeURIComponent(target.title) + "&skip=0.json?language=en-US&region=US")
  ]);
  const summarize = result => ({
    status: result.status,
    count: Array.isArray(result.payload?.metas) ? result.payload.metas.length : 0,
    candidates: Array.isArray(result.payload?.metas)
      ? result.payload.metas.slice(0, 5).map(meta => ({
          id: meta.id, name: meta.name, releaseInfo: meta.releaseInfo || null
        })) : []
  });
  return {
    type: target.type, title: target.title,
    defaultFeed: summarize(defaultFeed),
    searchNoSkip: summarize(searchNoSkip),
    searchWithSkip: summarize(searchWithSkip)
  };
}));
const report = {
  checkedAt: new Date().toISOString(),
  purpose: "Read-only check for exact-title external metadata matches and available episode coverage; no playback data is requested or stored.",
  results,
  nuvioControls
};
await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/cinemabox-external-series-probe.json", JSON.stringify(report, null, 2) + "\n");
for (const result of results) console.log("EXTERNAL_SERIES_PROBE=" + JSON.stringify(result));
for (const result of nuvioControls) console.log("NUVIO_CONTROL_PROBE=" + JSON.stringify(result));
