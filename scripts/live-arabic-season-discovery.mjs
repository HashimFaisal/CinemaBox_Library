import { mkdir, writeFile } from "node:fs/promises";

const BASE = "https://pucinema.albox.co/api/v4";
const HEADERS = {
  accept: "application/json",
  "accept-language": "ar",
  "user-agent": "CinemaBox-Library/0.1",
  "device-id": "cinemabox-library",
  "device-model": "Android",
  "device-os-version": "16",
  "device-store": "googleplay",
  "app-version": "4.6.12",
  "x-hide-sensitive-content": "true",
  "x-local-before": "false"
};
const TARGETS = [
  { title: "الدبور", fallbackId: "17950", knownSeasonIds: ["6138", "6139"] },
  { title: "عبور", fallbackId: "17714", knownSeasonIds: ["5848"] }
];
const CANDIDATE_ENDPOINTS = [
  (id) => ({ label: "shows/shows/{id}", path: `/shows/shows/${encodeURIComponent(id)}` }),
  (id) => ({ label: "shows/seasons?show_id={id}", path: `/shows/seasons?show_id=${encodeURIComponent(id)}` }),
  (id) => ({ label: "shows/seasons?showId={id}", path: `/shows/seasons?showId=${encodeURIComponent(id)}` }),
  (id) => ({ label: "shows/shows/dynamic/{id}", path: `/shows/shows/dynamic/${encodeURIComponent(id)}` })
];

async function getJson(path) {
  const response = await fetch(BASE + path, {
    headers: HEADERS,
    signal: AbortSignal.timeout(18000)
  });
  const body = await response.text();
  let payload = null;
  try { payload = JSON.parse(body); } catch {}
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    payload,
    bodyPreview: payload ? null : body.slice(0, 180)
  };
}
function rowsOf(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.results)) return value.results;
  if (Array.isArray(value?.data)) return value.data;
  if (Array.isArray(value?.items)) return value.items;
  return [];
}
function seasonHints(root) {
  const found = [];
  const visited = new Set();
  function walk(value, path, depth) {
    if (!value || typeof value !== "object" || depth > 7 || visited.has(value)) return;
    visited.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, path + "[" + index + "]", depth + 1));
      return;
    }
    const keys = Object.keys(value);
    const seasonKeys = keys.filter(key => /season/i.test(key));
    if (seasonKeys.length) {
      const safe = {};
      for (const key of seasonKeys) {
        const item = value[key];
        if (item == null || ["string", "number", "boolean"].includes(typeof item)) safe[key] = item;
        else if (Array.isArray(item)) safe[key] = {
          arrayLength: item.length,
          sample: item.slice(0, 8).map(row => row && typeof row === "object" ? {
            id: row.id ?? row.seasonId ?? null,
            seasonId: row.seasonId ?? null,
            seasonNumber: row.seasonNumber ?? row.season_number ?? null,
            title: row.title ?? row.name ?? null
          } : row)
        };
        else if (typeof item === "object") safe[key] = {
          id: item.id ?? item.seasonId ?? null,
          seasonId: item.seasonId ?? null,
          seasonNumber: item.seasonNumber ?? item.season_number ?? null,
          title: item.title ?? item.name ?? null,
          keys: Object.keys(item).filter(k => !/video|stream|url|source/i.test(k))
        };
      }
      found.push({ path, fields: safe });
    }
    for (const [key, child] of Object.entries(value)) {
      if (/video|stream|subtitle|source|url/i.test(key)) continue;
      walk(child, path + "." + key, depth + 1);
    }
  }
  walk(root, "$", 0);
  return found;
}
function episodeRows(payload) {
  for (const value of [
    payload?.episodes, payload?.Episodes, payload?.data?.episodes,
    payload?.data?.Episodes, payload?.results, payload?.items
  ]) if (Array.isArray(value)) return value;
  return [];
}
function safeSeasonList(payload) {
  const candidates = [
    payload?.seasons, payload?.Seasons, payload?.Season,
    payload?.data?.seasons, payload?.data?.Seasons, payload?.data?.Season,
    payload?.post_info?.seasons, payload?.post_info?.Seasons, payload?.post_info?.Season
  ];
  const rows = candidates.flatMap(rowsOf);
  const unique = new Map();
  for (const row of rows) {
    const id = row?.seasonId ?? row?.id;
    if (id == null) continue;
    unique.set(String(id), {
      id: String(id),
      seasonNumber: row.seasonNumber ?? row.season_number ?? row.number ?? null,
      title: row.title ?? row.name ?? null,
      posterPresent: Boolean(row.seasonPoster || row.poster || row.image)
    });
  }
  return [...unique.values()];
}
function normalizeEpisode(episode, seriesId, seasonId, seasonNumber, index) {
  const episodeId = episode?.episodeId ?? episode?.id;
  const episodeNumber = Number(episode?.episodeNumber ?? episode?.episode_number ?? episode?.number);
  if (episodeId == null || !Number.isFinite(episodeNumber)) return null;
  const overview = episode?.episodeTitle ?? episode?.overview ?? episode?.description ?? episode?.plot ?? null;
  return {
    id: `albox:${seriesId}:${episodeId}`,
    title: episode?.title && !/^Episode\\s+\\d+.*\\.mp4$/i.test(String(episode.title))
      ? String(episode.title) : `الحلقة ${episodeNumber}`,
    season: Number(seasonNumber) || 1,
    episode: episodeNumber,
    released: episode?.release_date ?? episode?.releaseDate ?? episode?.released ?? null,
    thumbnail: episode?.image ?? episode?.thumbnail ?? null,
    overview: overview == null ? null : String(overview),
    runtime: Number(episode?.length ?? episode?.runtime ?? episode?.duration) || null,
    sourceSeasonId: String(seasonId),
    _sourceIndex: index
  };
}
async function inspectTarget(target) {
  const search = await getJson("/search?q=" + encodeURIComponent(target.title));
  const searchRows = rowsOf(search.payload);
  const match = searchRows.find(row =>
    String(row?.title ?? row?.name ?? "").trim() === target.title &&
    String(row?.type ?? "").toUpperCase().includes("SERIES")
  ) || searchRows.find(row => String(row?.type ?? "").toUpperCase().includes("SERIES"));
  const seriesId = String(match?.id ?? target.fallbackId);
  const details = await getJson("/shows/shows/dynamic/" + encodeURIComponent(seriesId));
  const info = details.payload?.post_info ?? details.payload?.postInfo ?? details.payload?.data?.post_info ?? {};
  const candidateResults = await Promise.all(CANDIDATE_ENDPOINTS.map(async make => {
    const endpoint = make(seriesId);
    const response = await getJson(endpoint.path);
    return {
      endpoint: endpoint.label,
      status: response.status,
      contentType: response.contentType,
      topLevelKeys: response.payload && typeof response.payload === "object"
        ? Object.keys(response.payload).filter(key => !/video|stream|subtitle|source/i.test(key)) : [],
      seasonHints: seasonHints(response.payload),
      seasonRows: safeSeasonList(response.payload),
      bodyPreview: response.bodyPreview
    };
  }));
  const seasonIds = new Map();
  for (const row of safeSeasonList(details.payload)) seasonIds.set(row.id, row.seasonNumber);
  for (const result of candidateResults) {
    for (const row of result.seasonRows) seasonIds.set(row.id, row.seasonNumber);
  }
  const currentSeasonId = info.current_season_id ?? info.currentSeasonId;
  if (currentSeasonId != null && !seasonIds.has(String(currentSeasonId))) {
    seasonIds.set(String(currentSeasonId), info.season_number ?? info.seasonNumber ?? 1);
  }
  for (const id of target.knownSeasonIds) if (!seasonIds.has(String(id))) {
    seasonIds.set(String(id), id === "6139" ? 2 : null);
  }
  const playerResults = await Promise.all([...seasonIds.entries()].map(async ([seasonId, number]) => {
    const player = await getJson("/shows/seasons/player/" + encodeURIComponent(seasonId));
    const episodes = episodeRows(player.payload);
    const seasonNumber = number ?? episodes[0]?.seasonNumber ?? episodes[0]?.season_number ?? 1;
    const videos = episodes.map((episode, index) =>
      normalizeEpisode(episode, seriesId, seasonId, seasonNumber, index)).filter(Boolean);
    return {
      seasonId,
      seasonNumber,
      status: player.status,
      episodeCount: episodes.length,
      normalizedMetadataVideoCount: videos.length,
      episodeKeys: episodes[0] && typeof episodes[0] === "object"
        ? Object.keys(episodes[0]).filter(key => !/video|stream|subtitle|source|url/i.test(key)) : [],
      sampleMetadataVideos: videos.slice(0, 3)
    };
  }));
  return {
    requestedTitle: target.title,
    search: {
      status: search.status,
      resultCount: searchRows.length,
      matchedId: match?.id == null ? null : String(match.id),
      matchedTitle: match?.title ?? match?.name ?? null,
      matchedType: match?.type ?? null,
      matchedYear: match?.year ?? null,
      matchedPosterPresent: Boolean(match?.style?.image)
    },
    seriesId,
    details: {
      status: details.status,
      title: info.title ?? null,
      type: info.type ?? null,
      currentSeasonId: currentSeasonId == null ? null : String(currentSeasonId),
      seasonNumber: info.season_number ?? info.seasonNumber ?? null,
      releaseDate: info.release_date ?? info.releaseDate ?? null,
      seasonHints: seasonHints(details.payload),
      seasonRows: safeSeasonList(details.payload)
    },
    candidateResults,
    playerResults
  };
}
const results = await Promise.all(TARGETS.map(inspectTarget));
const report = {
  checkedAt: new Date().toISOString(),
  host: BASE,
  authorization: "No Authorization token was available; these requests test the public/header-only access path.",
  purpose: "Read-only Arabic-series season discovery audit. Only metadata fields are retained; videos, streams, subtitles and playback URLs are excluded.",
  results
};
await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/cinemabox-arabic-season-discovery.json", JSON.stringify(report, null, 2) + "\n");
for (const result of results) {
  console.log("ARABIC_SEASON_AUDIT=" + JSON.stringify({
    title: result.requestedTitle,
    searchStatus: result.search.status,
    seriesId: result.seriesId,
    detailsStatus: result.details.status,
    currentSeasonId: result.details.currentSeasonId,
    candidates: result.candidateResults.map(item => ({
      endpoint: item.endpoint, status: item.status,
      seasonIds: item.seasonRows.map(row => row.id)
    })),
    players: result.playerResults.map(item => ({
      seasonId: item.seasonId, status: item.status,
      episodeCount: item.episodeCount, metadataCount: item.normalizedMetadataVideoCount
    }))
  }));
}
