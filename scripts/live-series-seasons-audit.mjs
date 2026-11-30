import { mkdir, writeFile } from "node:fs/promises";

const base = "https://pucinema.albox.co/api/v4";
const origin = new URL(base).origin;
const headers = {
  accept: "application/json",
  "accept-language": "ar",
  "user-agent": "CinemaBox-Library/0.1",
  "device-id": "cinemabox-library",
  "device-model": "Android",
  "device-os-version": "16",
  "device-store": "googleplay",
  "app-version": "4.6.12",
  "x-hide-sensitive-content": "true",
  "x-local-before": "false",
  referer: origin + "/",
  origin
};

async function get(path) {
  const response = await fetch(base + path, {
    headers,
    signal: AbortSignal.timeout(20000)
  });
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch (_) {}
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    json,
    raw: json === null ? raw : null
  };
}

const paths = [
  "/shows/shows/dynamic/17950",
  "/shows/shows/dynamic/6139",
  "/shows/seasons/player/6138",
  "/shows/seasons/player/6139"
];
const [d17950, d6139, p6138, p6139] = await Promise.all(paths.map(get));


const arabicCategory = await get("/categories/34/shows/more?page_size=20&page_number=1");
function findRows(value, depth = 0) {
  if (depth > 5 || value == null) return [];
  if (Array.isArray(value)) {
    if (value.some(x => x && typeof x === "object" && x.id != null)) return value;
    return value.flatMap(x => findRows(x, depth + 1));
  }
  if (typeof value === "object") {
    for (const key of ["results", "items", "shows", "posts", "data", "content"]) {
      if (key in value) {
        const rows = findRows(value[key], depth + 1);
        if (rows.length) return rows;
      }
    }
  }
  return [];
}
const categoryRows = findRows(arabicCategory.json);
const extraCategoryPages = await Promise.all([2, 5, 10].map(page =>
  get("/categories/34/shows/more?page_size=20&page_number=" + page)
));
const candidateRows = [
  ...categoryRows.slice(0, 9),
  ...extraCategoryPages.flatMap(result => findRows(result.json).slice(0, 9))
];
const arabicCandidates = candidateRows
  .filter(row => row && row.id != null && String(row.type || row.show_type || "SERIES").toUpperCase() === "SERIES")
  .filter((row, index, all) => all.findIndex(other => String(other.id) === String(row.id)) === index);
const arabicDynamicResults = await Promise.all(arabicCandidates.map(async row => {
  const result = await get("/shows/shows/dynamic/" + encodeURIComponent(String(row.id)));
  const payload = result.json;
  const info = payload?.post_info ?? payload?.data?.post_info ?? null;
  const sections = payload?.sections ?? payload?.data?.sections ?? [];
  return {
    categoryItem: {
      id: row.id,
      title: row.title || row.name || null,
      type: row.type || row.show_type || null
    },
    status: result.status,
    postInfo: info ? {
      id: info.id ?? null,
      title: info.title ?? null,
      type: info.type ?? null,
      currentSeasonId: info.current_season_id ?? null,
      seasonNumber: info.season_number ?? null
    } : null,
    sections: Array.isArray(sections) ? sections.map(section => ({
      id: section.id ?? null,
      title: section.title ?? section.name ?? null,
      sectionType: section.section_type ?? section.sectionType ?? null,
      keys: Object.keys(section || {}),
      more: section.more ?? null,
      linker: section.linker ?? null,
      postInfo: section.postInfo ?? section.post_info ?? null,
      dataCount: Array.isArray(section.data) ? section.data.length : null,
      dataTypes: Array.isArray(section.data) ? [...new Set(section.data.map(x => x?.card_type || x?.type).filter(Boolean))] : []
    })) : [],
    payloadKeys: payload && typeof payload === "object" ? Object.keys(payload) : [],
    raw: payload ? null : result.raw
  };
}));

const legacyArabicCandidates = await Promise.all(["13669", "17714"].map(async id => {
  const result = await get("/shows/shows/dynamic/" + id);
  const payload = result.json;
  const info = payload?.post_info ?? payload?.data?.post_info ?? null;
  const sections = payload?.sections ?? payload?.data?.sections ?? [];
  return {
    requestedId: id,
    status: result.status,
    postInfo: info ? {
      id: info.id ?? null,
      title: info.title ?? null,
      type: info.type ?? null,
      currentSeasonId: info.current_season_id ?? null,
      seasonNumber: info.season_number ?? null
    } : null,
    sections: Array.isArray(sections) ? sections.map(section => ({
      title: section.title ?? section.name ?? null,
      sectionType: section.section_type ?? section.sectionType ?? null,
      keys: Object.keys(section || {}),
      more: section.more ?? null,
      linker: section.linker ?? null,
      postInfo: section.postInfo ?? section.post_info ?? null
    })) : [],
    raw: payload ? null : result.raw
  };
}));
const report = {
  generatedAt: new Date().toISOString(),
  base,
  arabicSeriesCategory34: { status: arabicCategory.status, payload: arabicCategory.json, raw: arabicCategory.raw, extraPages: extraCategoryPages.map((x, i) => ({ page: [2,5,10][i], status: x.status, pagination: x.json?.pagination ?? null, rowCount: findRows(x.json).length })) },
  arabicSeriesDynamicAudit: arabicDynamicResults,
  legacyArabicDynamicAudit: legacyArabicCandidates,
  requests: Object.fromEntries(paths.map((path, i) => [
    path, [d17950, d6139, p6138, p6139][i]
  ])),
  dynamic_17950_FULL: d17950.json,
  dynamic_6139: d6139.json,
  player_6138_firstEpisode_FULL: p6138.json?.episodes?.[0] ?? null,
  player_6139_firstEpisode_FULL: p6139.json?.episodes?.[0] ?? null,
  player_6139_lastEpisode_FULL: p6139.json?.episodes?.at(-1) ?? null
};

await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/cinemabox-season-list-audit.json",
  JSON.stringify(report, null, 2) + "\n");

console.log("LEGACY_ARABIC_AUDIT " + JSON.stringify(legacyArabicCandidates));
console.log("ARABIC_SERIES_AUDIT " + JSON.stringify({ categoryStatus: arabicCategory.status, categoryKeys: arabicCategory.json && typeof arabicCategory.json === "object" ? Object.keys(arabicCategory.json) : null, candidateCount: arabicCandidates.length, extraPages: report.arabicSeriesCategory34.extraPages, results: arabicDynamicResults }));

console.log(JSON.stringify({
  generatedAt: report.generatedAt,
  dynamic17950: {
    status: d17950.status,
    post_info: d17950.json?.post_info ?? d17950.json?.data?.post_info ?? null,
    sections: d17950.json?.sections ?? d17950.json?.data?.sections ?? null
  },
  dynamic6139: {
    status: d6139.status,
    post_info: d6139.json?.post_info ?? d6139.json?.data?.post_info ?? null,
    payloadKeys: d6139.json && typeof d6139.json === "object" ? Object.keys(d6139.json) : null
  },
  player6138: {
    status: p6138.status,
    episodeCount: p6138.json?.episodes?.length ?? null,
    firstEpisode: p6138.json?.episodes?.[0] ?? null
  },
  player6139: {
    status: p6139.status,
    episodeCount: p6139.json?.episodes?.length ?? null,
    firstEpisode: p6139.json?.episodes?.[0] ?? null,
    lastEpisode: p6139.json?.episodes?.at(-1) ?? null
  }
}, null, 2));
