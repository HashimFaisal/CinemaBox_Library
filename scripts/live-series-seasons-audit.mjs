import { mkdir, writeFile } from "node:fs/promises";

const hosts = [
  { name: "pucinema", base: "https://pucinema.albox.co/api/v4" },
  { name: "cinema", base: "https://cinema.albox.co/api/v4" }
];
const series = [
  { id: "17950", expectedTitle: "الدبور" },
  { id: "17714", expectedTitle: "عبور" }
];

async function inspect(host, item) {
  const url = host.base + "/shows/shows/dynamic/" + encodeURIComponent(item.id);
  const origin = new URL(host.base).origin;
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
  try {
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(15000)
    });
    const body = await response.text();
    let payload = null;
    try { payload = JSON.parse(body); } catch (_) {}
    const info = payload?.post_info || payload?.data?.post_info || null;
    const sections = Array.isArray(payload?.sections) ? payload.sections :
      Array.isArray(payload?.data?.sections) ? payload.data.sections : [];
    const seasonCards = [];
    for (const section of sections) {
      const rows = [
        ...(Array.isArray(section?.data) ? section.data : []),
        ...(Array.isArray(section?.items) ? section.items : []),
        ...(Array.isArray(section?.results) ? section.results : [])
      ];
      for (const row of rows) {
        const marker = String(row?.card_type || row?.cardType || row?.item_type ||
          row?.itemType || row?.type || "").toLowerCase();
        if (row?.id != null && marker.includes("season")) {
          seasonCards.push({
            id: String(row.id),
            title: row.title || row.name || null,
            cardType: row.card_type || row.cardType || row.item_type || row.type || null,
            seasonNumber: row.season_number ?? row.seasonNumber ?? row.number ?? null
          });
        }
      }
    }
    return {
      host: host.name,
      seriesId: item.id,
      expectedTitle: item.expectedTitle,
      status: response.status,
      contentType: response.headers.get("content-type"),
      postInfo: info ? {
        id: info.id ?? null,
        title: info.title ?? null,
        type: info.type ?? null,
        currentSeasonId: info.current_season_id ?? null,
        seasonNumber: info.season_number ?? null
      } : null,
      sections: sections.map(section => ({
        id: section.id ?? null,
        title: section.title || section.name || null,
        sectionType: section.section_type || section.sectionType || null,
        dataCount: Array.isArray(section.data) ? section.data.length :
          Array.isArray(section.items) ? section.items.length :
          Array.isArray(section.results) ? section.results.length : 0
      })),
      seasonCards,
      payloadKeys: payload && typeof payload === "object" ? Object.keys(payload) : [],
      bodyPreview: payload ? null : body.slice(0, 500)
    };
  } catch (error) {
    return {
      host: host.name,
      seriesId: item.id,
      expectedTitle: item.expectedTitle,
      error: String(error?.message || error)
    };
  }
}

async function inspectCatalogSearch(host, query) {
  const origin = new URL(host.base).origin;
  const params = new URLSearchParams({
    term: query.term,
    category_id: query.categoryId,
    genre: query.genre,
    page_size: "5",
    page_number: "1"
  });
  try {
    const response = await fetch(host.base + "/search?" + params.toString(), {
      headers: {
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
      },
      signal: AbortSignal.timeout(15000)
    });
    const body = await response.text();
    let payload = null;
    try { payload = JSON.parse(body); } catch (_) {}
    const rows = Array.isArray(payload?.results) ? payload.results : [];
    return {
      host: host.name,
      query,
      status: response.status,
      resultCount: rows.length,
      sample: rows.slice(0, 3).map(row => ({
        id: row.id ?? null,
        title: row.title || row.name || null,
        type: row.type || row.show_type || null
      })),
      pagination: payload?.pagination || null,
      payloadKeys: payload && typeof payload === "object" ? Object.keys(payload) : [],
      bodyPreview: payload ? null : body.slice(0, 350)
    };
  } catch (error) {
    return { host: host.name, error: String(error?.message || error) };
  }
}

async function inspectSearchSettings(host) {
  const origin = new URL(host.base).origin;
  try {
    const response = await fetch(host.base + "/search/settings", {
      headers: {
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
      },
      signal: AbortSignal.timeout(15000)
    });
    const body = await response.text();
    let payload = null;
    try { payload = JSON.parse(body); } catch (_) {}
    const filters = Array.isArray(payload?.filters) ? payload.filters :
      Array.isArray(payload?.data?.filters) ? payload.data.filters : [];
    return {
      host: host.name,
      status: response.status,
      // Only retain the filter definitions used by this catalog contract.
      filters: filters.filter(filter => ["category_id", "genre"].includes(filter.param))
        .map(filter => ({
        title: filter.title || null,
        param: filter.param || null,
        type: filter.type || null,
        values: Array.isArray(filter.data) ? filter.data.map(item => ({
          title: item.title || null,
          value: item.value ?? null,
          param: item.param || null
        })) : [],
        min: filter.min ?? null,
        max: filter.max ?? null
      })),
      payloadKeys: payload && typeof payload === "object" ? Object.keys(payload) : [],
      bodyPreview: payload ? null : body.slice(0, 350)
    };
  } catch (error) {
    return { host: host.name, error: String(error?.message || error) };
  }
}

const results = await Promise.all(hosts.flatMap(host =>
  series.map(item => inspect(host, item))
));
const searchQueries = [
  { type: "movie", term: "Matrix", categoryId: "18", genre: "Action" },
  { type: "series", term: "Gonul Dagi", categoryId: "20", genre: "Drama" }
];
const searchResults = await Promise.all(hosts.flatMap(host =>
  searchQueries.map(query => inspectCatalogSearch(host, query))
));
const searchSettingsResults = await Promise.all(hosts.map(inspectSearchSettings));
const report = {
  checkedAt: new Date().toISOString(),
  purpose: "Read-only audit of season metadata, native search, and CinemaBox search filter definitions; no playback endpoints are requested.",
  results,
  searchResults,
  searchSettingsResults
};
await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/cinemabox-season-list-audit.json",
  JSON.stringify(report, null, 2) + "\n");
for (const result of results) {
  console.log(JSON.stringify({
    host: result.host,
    seriesId: result.seriesId,
    status: result.status ?? null,
    title: result.postInfo?.title ?? null,
    seasonCardCount: result.seasonCards?.length ?? 0,
    seasonCards: result.seasonCards ?? [],
    error: result.error ?? null
  }));
}

for (const result of searchResults) {
  console.log("SEARCH " + JSON.stringify(result));
}

for (const result of searchSettingsResults) {
  console.log("SEARCH_SETTINGS " + JSON.stringify(result));
}
