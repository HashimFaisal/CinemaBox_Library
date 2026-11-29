import { mkdir, writeFile } from "node:fs/promises";
import { HOME_CATALOGS, VERIFIED_SOURCE_CATALOGS } from "../src/catalog/catalog-definitions.js";
import { extractHomeSections, extractSectionItems, matchesHomeSection, normalizeMediaType } from "../src/catalog/catalog-parser.js";

const hosts = [
  { name: "pucinema", base: "https://pucinema.albox.co/api/v4" },
  { name: "cinema", base: "https://cinema.albox.co/api/v4" }
];
const catalogs = [...HOME_CATALOGS, ...VERIFIED_SOURCE_CATALOGS];
const pageSize = 25;
const maxPages = Math.min(40, Math.max(1, Number(process.env.AUDIT_MAX_PAGES) || 40)); // Per-catalog safety cap; pageLimitReached is reported explicitly.

function normalizeTitle(value) {
  return String(value || "").toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .trim().replace(/\s+/g, " ");
}
async function getJson(url) {
  const origin = new URL(url).origin;
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "CinemaBox-Library-Live-Audit/1.0", referer: origin + "/", origin },
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}
function getPath(c) {
  if (c.source === "search") return "/search";
  if (c.source === "category") return "/categories/" + c.categoryId + "/shows/more";
  if (c.source === "genre") return "/shows/genres/" + c.genreId + "/shows/more";
  if (c.source === "collection") return "/shows/collections/" + c.collectionId + "/more";
  return null;
}
function summarize(rows, c) {
  const seen = new Set(), duplicates = new Set();
  const missing = { title: 0, poster: 0, year: 0, description: 0, imdbRating: 0 };
  let matching = 0, unknown = 0, mismatch = 0;
  for (const item of rows) {
    const kind = normalizeMediaType(item);
    if (!kind) unknown++;
    else if (kind === c.type) matching++;
    else mismatch++;
    const accepted = c.source === "home" ? (!kind || kind === c.type) : kind === c.type;
    if (!accepted) continue;
    if (!(item.title || item.name || item.original_name || item.original_title)) missing.title++;
    if (!(item.poster || item.poster_url || item.posterUrl || item.poster_path ||
      item.posterImage || item.poster_image || item.image || item.image_url || item.imageUrl ||
      item.thumbnail || item.thumb || item.thumb_url || item.cover || item.cover_url ||
      item.cover_image || item.coverImage || item.style?.image)) missing.poster++;
    if (!(item.release_date || item.releaseDate || item.release_year || item.releaseYear ||
      item.first_air_date || item.firstAirDate || item.air_date || item.airDate ||
      item.premiere_date || item.premiereDate || item.premiered || item.year ||
      item.release_info || item.releaseInfo || item.release || item.released ||
      item.year_of_release)) missing.year++;
    if (!(item.description || item.overview || item.plot || item.synopsis || item.summary)) missing.description++;
    const ratingSources = [
      ...(Array.isArray(item.rating?.sources) ? item.rating.sources : []),
      ...(Array.isArray(item.ratings) ? item.ratings : []),
      ...(Array.isArray(item.rating_sources) ? item.rating_sources : [])
    ];
    const hasImdbRating = item.imdbRating != null || item.imdb_rating != null ||
      ratingSources.some(source => /\\bimdb\\b/i.test(String(
        source?.title || source?.name || source?.source || source?.provider || ""
      )) && (source?.value != null || source?.rating != null));
    if (!hasImdbRating) missing.imdbRating++;
    if (item.id != null) {
      const id = String(item.id);
      if (seen.has(id)) duplicates.add(id);
      seen.add(id);
    }
  }
  return { rawRows: rows.length, uniqueIds: seen.size, duplicateIds: duplicates.size,
    matchingType: matching, unknownType: unknown, mismatchedType: mismatch, missingFields: missing,
    ids: [...seen],
    sampleFields: rows.slice(0, 2).map(item => ({
      keys: Object.keys(item || {}),
      styleKeys: Object.keys(item?.style || {}),
      title: item?.title || item?.name || null,
      imageFields: {
        image: item?.image || null, poster: item?.poster || null,
        poster_url: item?.poster_url || null, image_url: item?.image_url || null,
        styleImage: item?.style?.image || null
      },
      yearFields: {
        release_date: item?.release_date || null, release_info: item?.release_info || null,
        releaseInfo: item?.releaseInfo || null, year: item?.year || null
      }
    })) };
}
async function auditOne(host, home, c) {
  const out = { id: c.id, name: c.name, type: c.type, source: c.source,
    sourceId: c.categoryId ?? c.genreId ?? c.collectionId ?? null, host: host.name,
    pagesFetched: 0, declaredTotalPages: 0, fallbackPreview: false, status: "ok", error: null };
  try {
    let path = getPath(c), section = null;
    if (c.source === "home") {
      section = extractHomeSections(home).find(s => c.sectionId != null && String(s?.id) === String(c.sectionId)) ||
        extractHomeSections(home).find(s => matchesHomeSection(s, c, normalizeTitle));
      if (!section || section.id == null) throw new Error("matching home shelf not found");
      path = "/home/section/" + encodeURIComponent(section.id) + "/more";
    }
    const rows = [];
    let declared = 0;
    for (let page = 1; page <= maxPages; page++) {
      let data;
      try {
        const params = new URLSearchParams({
          page_size: String(pageSize),
          page_number: String(page)
        });
        if (c.source === "search") {
          params.set("q", "");
          params.set("category_id", String(c.categoryId));
        }
        data = await getJson(host.base + path + "?" + params.toString());
      } catch (e) {
        if (c.source === "home" && page === 1) {
          const preview = extractSectionItems(section);
          if (preview.length) { rows.push(...preview); out.fallbackPreview = true; break; }
        }
        if (rows.length) break;
        throw e;
      }
      const pageRows = c.source === "home" ? extractSectionItems(data) : (Array.isArray(data.results) ? data.results : []);
      out.pagesFetched++;
      const current = Number(data.pagination?.current_page) || page;
      const total = Number(data.pagination?.total_pages) || 0;
      if (total) declared = Math.max(declared, total);
      if (page === 1 && c.source === "home" && pageRows.length === 0) {
        const preview = extractSectionItems(section);
        if (preview.length) { rows.push(...preview); out.fallbackPreview = true; break; }
      }
      if (!pageRows.length) break;
      rows.push(...pageRows);
      if (total && current >= total) break;
    }
    out.declaredTotalPages = declared;
    out.pageLimitReached = out.pagesFetched >= maxPages && (!declared || out.pagesFetched < declared);
    out.metrics = summarize(rows, c);
    if (!rows.length) out.status = "empty";
    out._ids = out.metrics.ids;
    delete out.metrics.ids;
  } catch (e) {
    out.status = "error";
    out.error = String(e?.message || e);
    out.metrics = summarize([], c);
    out._ids = [];
  }
  return out;
}
async function auditHost(host) {
  let home = null, homeError = null;
  const probePaths = ["/home", "/search?page_size=5&page_number=1&q=matrix&category_id=18",
    "/search?page_size=5&page_number=1&term=matrix&category_id=18",
    "/categories/39/shows/more?page_size=5&page_number=1",
    "/shows/shows/dynamic/11861"];
  const probes = await Promise.all(probePaths.map(async path => {
    try {
      const response = await fetch(host.base + path, {
        headers: { accept: "application/json", "user-agent": "CinemaBox-Library-Live-Audit/1.1",
          referer: new URL(host.base).origin + "/", origin: new URL(host.base).origin },
        signal: AbortSignal.timeout(20000)
      });
      const body = await response.text();
      let payload = null;
      try { payload = JSON.parse(body); } catch (_) {}
      const info = payload?.post_info || payload?.data?.post_info || null;
      return { path, status: response.status, contentType: response.headers.get("content-type"),
        bodyPreview: body.slice(0, 350),
        payloadKeys: payload && typeof payload === "object" ? Object.keys(payload) : [],
        postInfoKeys: info ? Object.keys(info) : [],
        postInfoSample: info ? {
          id: info.id, title: info.title, type: info.type,
          year: info.year, release_date: info.release_date,
          release_info: info.release_info, description: info.description,
          overview: info.overview, image: info.image, poster: info.poster,
          style: info.style
        } : null };
    } catch (error) { return { path, error: String(error?.message || error) }; }
  }));
  try { home = await getJson(host.base + "/home"); }
  catch (e) { homeError = String(e?.message || e); }
  const homeSections = extractHomeSections(home).map(section => ({
    id: section?.id == null ? null : String(section.id),
    title: String(section?.title || section?.name || ""),
    sectionType: section?.section_type || section?.sectionType || null,
    itemCount: extractSectionItems(section).length,
    sampleItems: extractSectionItems(section).slice(0, 4).map(item => ({
      id: item?.id ?? null,
      title: item?.title || item?.name || null,
      type: item?.type || item?.media_type || item?.content_type || null,
      cardType: item?.card_type || item?.cardType || null,
      keys: item && typeof item === "object" ? Object.keys(item).slice(0, 24) : []
    }))
  }));
  hostDiagnostics.push({ host: host.name, probes, homeError, homeSections });
  const results = new Array(catalogs.length);
  let next = 0;
  async function runPool() {
    while (next < catalogs.length) {
      const i = next++;
      const c = catalogs[i];
      if (c.source === "home" && !home) {
        results[i] = { id: c.id, name: c.name, type: c.type, source: c.source,
          sourceId: null, host: host.name, status: "error", error: "home endpoint: " + homeError,
          pagesFetched: 0, declaredTotalPages: 0, metrics: summarize([], c), _ids: [] };
      } else results[i] = await auditOne(host, home, c);
    }
  }
  await Promise.all(Array.from({ length: 4 }, runPool));
  return results;
}
const startedAt = new Date().toISOString();
const hostDiagnostics = [];
const results = await Promise.all(hosts.map(auditHost));
const right = new Map(results[1].map(x => [x.id, x]));
const comparison = results[0].map(a => {
  const b = right.get(a.id);
  const ai = new Set(a._ids), bi = new Set(b?._ids || []);
  let shared = 0;
  for (const id of ai) if (bi.has(id)) shared++;
  return { id: a.id, type: a.type, source: a.source, sourceId: a.sourceId,
    pucinema: { status: a.status, count: a.metrics.uniqueIds, pages: a.pagesFetched,
      duplicates: a.metrics.duplicateIds, mismatches: a.metrics.mismatchedType,
      unknownTypes: a.metrics.unknownType, missing: a.metrics.missingFields,
      fallbackPreview: a.fallbackPreview, pageLimitReached: Boolean(a.pageLimitReached),
      error: a.error },
    cinema: { status: b?.status || "missing", count: b?.metrics.uniqueIds || 0,
      pages: b?.pagesFetched || 0, duplicates: b?.metrics.duplicateIds || 0,
      mismatches: b?.metrics.mismatchedType || 0, unknownTypes: b?.metrics.unknownType || 0,
      missing: b?.metrics.missingFields || null, fallbackPreview: Boolean(b?.fallbackPreview),
      pageLimitReached: Boolean(b?.pageLimitReached), error: b?.error || null },
    sharedIds: shared, onlyPucinema: ai.size - shared, onlyCinema: bi.size - shared };
});
const report = { startedAt, completedAt: new Date().toISOString(), pageSize, maxPages,
  catalogCount: catalogs.length, hosts: hosts.map(x => x.name), hostDiagnostics, comparison,
  hostResults: results.map((list, i) => ({ host: hosts[i].name,
    catalogs: list.map(({ _ids, ...item }) => item) })) };
await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/live-catalog-audit.json", JSON.stringify(report, null, 2) + "\n");
const summary = {
  catalogs: catalogs.length,
  pucinemaErrors: results[0].filter(x => x.status === "error").length,
  cinemaErrors: results[1].filter(x => x.status === "error").length,
  emptyOnBoth: comparison.filter(x => x.pucinema.status === "empty" && x.cinema.status === "empty").length,
  totalMismatchedRows: comparison.reduce((n, x) => n + x.pucinema.mismatches + x.cinema.mismatches, 0),
  totalDuplicateIds: comparison.reduce((n, x) => n + x.pucinema.duplicates + x.cinema.duplicates, 0),
  oneHostOnly: comparison.filter(x => (x.pucinema.count > 0) !== (x.cinema.count > 0)).length
};
console.log("LIVE_CATALOG_AUDIT_SUMMARY=" + JSON.stringify(summary));
for (const c of comparison) console.log(c.id + " | pucinema " + c.pucinema.count + " (" + c.pucinema.status + ")" +
  " | cinema " + c.cinema.count + " (" + c.cinema.status + ")" +
  " | shared " + c.sharedIds + " | only " + c.onlyPucinema + "/" + c.onlyCinema);
