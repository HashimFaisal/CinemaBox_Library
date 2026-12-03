import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "../src/cinemabox.js";
import { withTransientRetry } from "./retry-transient.mjs";
import { addonType, buildVideos, extractSeasons, toCatalogItems, toMeta } from "../src/mappers.js";
import { HOME_CATALOGS } from "../src/config.js";

const ROOT = new URL("../static-library/", import.meta.url);
const STATE_PATH = new URL("sync-state.json", ROOT);
const PAGE_SIZE = clampEnv("STATIC_PAGE_SIZE", 100, 20, 100);
const LIST_PAGES_PER_RUN = clampEnv("STATIC_LIST_PAGES_PER_RUN", 40, 1, 100);
const LIST_CONCURRENCY = clampEnv("STATIC_LIST_PAGE_CONCURRENCY", 6, 1, 12);
const MOVIE_BATCH = clampEnv("STATIC_MOVIE_BATCH", 150, 1, 500);
const SERIES_BATCH = clampEnv("STATIC_SERIES_BATCH", 30, 1, 100);
const RETRY_BATCH = clampEnv("STATIC_RETRY_BATCH", 50, 1, 200);
const CONCURRENCY = clampEnv("STATIC_METADATA_CONCURRENCY", 6, 1, 12);
const MAX_PAGES = clampEnv("STATIC_MAX_PAGES", 2000, 1, 5000);
const client = createClient({ budget: 5000, timeoutMs: 20000 });

function clampEnv(name, fallback, min, max) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

export function normalizePageRows(data, type) {
  if (!Array.isArray(data?.results)) throw new Error("cinemabox_search_missing_results");
  const expected = type === "movie" ? "MOVIE" : "SERIES";
  return data.results.filter((row) => String(row?.type || "").toUpperCase() === expected);
}

export function shouldStopAfterPage(data, rows, page, pageSize) {
  const totalPages = Number(data?.pagination?.total_pages);
  const rawCount = Array.isArray(data?.results) ? data.results.length : rows.length;
  if (rawCount === 0 || rawCount < pageSize) return true;
  return Number.isInteger(totalPages) && totalPages > 0 && page >= totalPages;
}

export function uniqueRows(rows, type) {
  const seen = new Set();
  const expected = type === "movie" ? "movie" : "series";
  return rows.filter((row) => {
    const id = Number(row?.id);
    if (!Number.isSafeInteger(id) || id <= 0 || addonType(row?.type) !== expected || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

async function readJson(url, fallback = null) {
  try {
    return JSON.parse(await readFile(url, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

async function saveJson(path, value) {
  const url = new URL(path, ROOT);
  await mkdir(new URL(".", url), { recursive: true });
  const temporary = new URL(path + ".tmp", ROOT);
  await writeFile(temporary, JSON.stringify(value) + "\n");
  await rename(temporary, url);
}

async function loadState() {
  return await readJson(STATE_PATH, {
    schema: 1,
    stage: "inventory",
    inventory: {
      movie: { nextPage: 1, done: false, count: 0 },
      series: { nextPage: 1, done: false, count: 0 },
    },
    metadata: { movie: 0, series: 0 },
    metadataSaved: { movie: 0, series: 0 },
    failures: [],
    terminalErrors: [],
    startedAt: new Date().toISOString(),
  });
}

async function inventoryType(type, state) {
  const progress = state.inventory[type];
  if (progress.done) return;
  const pageDir = "work/catalog-pages/" + type + "/";
  let processed = 0;
  while (processed < LIST_PAGES_PER_RUN && !progress.done) {
    const batchSize = Math.min(LIST_CONCURRENCY, LIST_PAGES_PER_RUN - processed);
    const firstPage = progress.nextPage;
    const pageNumbers = Array.from({ length: batchSize }, (_, index) => firstPage + index);
    if (pageNumbers.some((page) => page > MAX_PAGES)) throw new Error("catalog_page_safety_limit:" + type);
    const results = await mapLimit(pageNumbers, LIST_CONCURRENCY, async (page) => {
      const data = await withTransientRetry(() => client.search({
        type: type === "movie" ? "MOVIE" : "SERIES",
        sort: "release_date",
        page,
        pageSize: PAGE_SIZE,
      }));
      const rows = normalizePageRows(data, type);
      return { page, data, rows, stop: shouldStopAfterPage(data, rows, page, PAGE_SIZE) };
    });
    for (const result of results) {
      if (result.rows.length) {
        await saveJson(pageDir + "page-" + String(result.page).padStart(5, "0") + ".json", {
          page: result.page,
          rows: result.rows,
        });
        progress.count += result.rows.length;
      }
      progress.nextPage = result.page + 1;
      processed += 1;
      if (result.stop) {
        progress.done = true;
        break;
      }
    }
  }
}

async function readInventoryRows(type) {
  const dir = new URL("work/catalog-pages/" + type + "/", ROOT);
  let names = [];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  names = names.filter((name) => /^page-\\d{5}\\.json$/.test(name)).sort();
  const rows = [];
  for (const name of names) {
    const page = await readJson(new URL(name, dir));
    if (Array.isArray(page?.rows)) rows.push(...page.rows);
  }
  // Include section-only titles in the metadata queue as well.
  const homeDir = new URL("work/home-catalogs/", ROOT);
  let homeNames = [];
  try {
    homeNames = await readdir(homeDir);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  for (const name of homeNames.filter((value) => /^cbx-[a-z0-9-]+\\.json$/.test(value)).sort()) {
    const snapshot = await readJson(new URL(name, homeDir));
    if (Array.isArray(snapshot?.rows)) rows.push(...snapshot.rows);
  }
  return uniqueRows(rows, type);
}
export function mergeStaticRows(sources, mode = "rank") {
  const lists = (Array.isArray(sources) ? sources : []).map((rows) => Array.isArray(rows) ? rows : []);
  if (mode === "year") {
    return lists.flat().map((row, index) => ({ row, index }))
      .sort((a, b) => (Number(b.row?.year) || 0) - (Number(a.row?.year) || 0) || a.index - b.index)
      .map(({ row }) => row);
  }
  const output = [];
  const max = Math.max(0, ...lists.map((rows) => rows.length));
  for (let index = 0; index < max; index++) {
    for (const rows of lists) if (rows[index]) output.push(rows[index]);
  }
  return output;
}

export function filterStaticRows(rows, type, params = {}, now = new Date()) {
  let output = uniqueRows(Array.isArray(rows) ? rows : [], type);
  if (Number(params.years) > 0) {
    const cutoff = now.getUTCFullYear() - Number(params.years) + 1;
    output = output.filter((row) => {
      const year = Number(row?.year);
      return !Number.isInteger(year) || year <= 1900 || year >= cutoff;
    });
  }
  if (params.newest) {
    output = output.map((row, index) => ({ row, index }))
      .sort((a, b) => (Number(b.row?.year) || 0) - (Number(a.row?.year) || 0) || a.index - b.index)
      .map(({ row }) => row);
  }
  return output;
}

async function fetchStaticList(type, params = {}) {
  const requested = Number(params.pages) > 0 ? Number(params.pages) : 3;
  // Static preview caps each section; the primary addon retains live search
  // and full pagination.
  const pageLimit = Math.max(1, Math.min(requested, 3));
  const collected = [];
  for (let page = 1; page <= pageLimit; page++) {
    const data = await withTransientRetry(() => client.search({
      type: type === "movie" ? "MOVIE" : "SERIES",
      categoryId: params.categoryId,
      genre: params.genre,
      sort: params.sort || "release_date",
      page,
      pageSize: PAGE_SIZE,
    }));
    const rows = normalizePageRows(data, type);
    collected.push(...rows);
    if (shouldStopAfterPage(data, rows, page, PAGE_SIZE)) break;
  }
  return filterStaticRows(collected, type, params);
}

async function fetchStaticCollection(type, collectionId, order = "year") {
  const collected = [];
  for (let page = 1; page <= 6; page++) {
    const data = await withTransientRetry(() => client.collectionPage(collectionId, page, PAGE_SIZE));
    const results = Array.isArray(data?.results) ? data.results : [];
    collected.push(...results.filter((row) => addonType(row?.type) === type));
    const total = Number(data?.pagination?.total_pages);
    if (!results.length || (Number.isInteger(total) && total > 0 && page >= total)) break;
  }
  let rows = uniqueRows(collected, type);
  if (order !== "source") {
    rows = rows.map((row, index) => ({ row, index }))
      .sort((a, b) => (Number(b.row?.year) || 0) - (Number(a.row?.year) || 0) || a.index - b.index)
      .map(({ row }) => row);
  }
  return rows;
}

async function fetchHomeCatalog(def) {
  if (def.kind === "list") return fetchStaticList(def.type, def.params || {});
  if (def.kind === "collection") return fetchStaticCollection(def.type, def.value, def.order);
  if (def.kind === "mixed") {
    const sources = await Promise.all((def.sources || []).map(({ type, params }) => fetchStaticList(type, params || {})));
    return mergeStaticRows(sources, def.mode);
  }
  throw new Error("unsupported_home_catalog_kind:" + def.id);
}

async function publishCatalogs(state) {
  for (const type of ["movie", "series"]) {
    const rows = await readInventoryRows(type);
    if (!rows.length) throw new Error("empty_full_catalog:" + type);
    const metas = toCatalogItems(rows);
    if (!metas.length) throw new Error("catalog_mapping_empty:" + type);
    const file = type === "movie" ? "catalog/movie/static-latest-movies.json" : "catalog/series/static-latest-series.json";
    await saveJson(file, { metas });
    state.inventory[type].count = rows.length;
  }
  const manifest = {
    id: "tv.hashimfaisal.cinemabox.library.static",
    version: "0.2.0",
    name: "CinemaBox Library (Static Preview)",
    description: "معاينة ثابتة لأقسام CinemaBox الرئيسية. البحث والصفحات الديناميكية تبقى في المكتبة الأساسية.",
    types: ["movie", "series"],
    idPrefixes: ["cbx_"],
    resources: ["catalog", { name: "meta", types: ["movie", "series"], idPrefixes: ["cbx_"] }],
    catalogs: HOME_CATALOGS.map(({ type, id, name }) => ({ type, id, name })),
    behaviorHints: { configurable: false, configurationRequired: false },
  };
  await saveJson("manifest.json", manifest);
  state.homeCatalogCursor = 0;
  state.homeCatalogsDone = false;
  state.stage = "home";
}

async function processHomeCatalogs(state) {
  const batchSize = 4;
  const start = Number(state.homeCatalogCursor) || 0;
  const end = Math.min(HOME_CATALOGS.length, start + batchSize);
  for (let index = start; index < end; index++) {
    const def = HOME_CATALOGS[index];
    const rows = await fetchHomeCatalog(def);
    if (!rows.length) throw new Error("home_catalog_empty:" + def.id);
    const metas = toCatalogItems(rows);
    if (!metas.length) throw new Error("home_catalog_mapping_empty:" + def.id);
    await saveJson("work/home-catalogs/" + def.id + ".json", { rows });
    await saveJson("catalog/" + def.type + "/" + def.id + ".json", { metas });
    state.homeCatalogCursor = index + 1;
  }
  if (state.homeCatalogCursor >= HOME_CATALOGS.length) {
    state.homeCatalogsDone = true;
    state.stage = "metadata";
  }
}
async function mapLimit(items, limit, fn) {
  const output = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      output[index] = await fn(items[index], index);
    }
  }));
  return output;
}

async function makeMetadata(type, row) {
  const id = Number(row?.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("invalid_" + type + "_id");
  const details = await withTransientRetry(() => client.details(id));
  if (!details?.post_info || Number(details.post_info.id) !== id) throw new Error("invalid_details_" + id);
  let videos = [];
  let seasons = [];
  if (type === "series") {
    seasons = extractSeasons(details);
    const seasonPayloads = await mapLimit(seasons, 2, async (season) => {
      const payload = await withTransientRetry(() => client.seasonPlayer(season.id));
      return { season, episodes: Array.isArray(payload?.episodes) ? payload.episodes : [] };
    });
    videos = buildVideos("cbx_" + id, seasonPayloads);
    if (seasons.length && !videos.length) throw new Error("series_has_seasons_but_no_episodes_" + id);
  }
  const meta = toMeta(details, type, videos, seasons);
  if (!meta || meta.id !== "cbx_" + id) throw new Error("meta_mapping_failed_" + id);
  return meta;
}

async function writeMeta(type, row) {
  const meta = await makeMetadata(type, row);
  await saveJson("meta/" + type + "/" + meta.id + ".json", { meta });
  return meta.id;
}

async function processMetadataType(type, state) {
  const rows = await readInventoryRows(type);
  const start = state.metadata[type];
  const batchSize = type === "movie" ? MOVIE_BATCH : SERIES_BATCH;
  const batch = rows.slice(start, start + batchSize);
  const results = await mapLimit(batch, CONCURRENCY, async (row) => {
    try {
      await writeMeta(type, row);
      return { saved: true };
    } catch (error) {
      return { type, id: Number(row?.id) || null, error: String(error?.message || error), attempts: 1 };
    }
  });
  state.metadataSaved[type] += results.filter((result) => result?.saved).length;
  state.failures.push(...results.filter((result) => result && !result.saved));
  state.metadata[type] = Math.min(rows.length, start + batch.length);
}

async function retryFailures(state) {
  const batch = state.failures.splice(0, RETRY_BATCH);
  const results = await mapLimit(batch, CONCURRENCY, async (failure) => {
    try {
      await writeMeta(failure.type, { id: failure.id });
      return { saved: true, type: failure.type };
    } catch (error) {
      return {
        ...failure,
        error: String(error?.message || error),
        attempts: (failure.attempts || 1) + 1,
      };
    }
  });
  for (const result of results) {
    if (result?.saved) {
      state.metadataSaved[result.type] += 1;
      continue;
    }
    if (!result) continue;
    if (result.attempts >= 3) state.terminalErrors.push(result);
    else state.failures.push(result);
  }
}

async function writeSummary(state) {
  const summary = {
    generatedAt: new Date().toISOString(),
    stage: state.stage,
    pageSize: PAGE_SIZE,
    inventory: state.inventory,
    metadataCursor: state.metadata,
    metadataSaved: state.metadataSaved,
    pendingRetries: state.failures.length,
    terminalErrors: state.terminalErrors.length,
    errors: state.terminalErrors,
    startedAt: state.startedAt,
    completedAt: state.stage === "complete" ? (state.completedAt || new Date().toISOString()) : null,
  };
  if (state.stage === "complete" && !state.completedAt) state.completedAt = summary.completedAt;
  await saveJson("sync-manifest.json", summary);
  await saveJson("sync-state.json", state);
  console.log(JSON.stringify(summary, null, 2));
}

async function main() {
  const state = await loadState();
  if (state.stage === "metadata" && state.homeCatalogsDone !== true) state.stage = "home";
  if (state.stage === "inventory") {
    await inventoryType("movie", state);
    await inventoryType("series", state);
    if (state.inventory.movie.done && state.inventory.series.done) await publishCatalogs(state);
  } else if (state.stage === "home") {
    await processHomeCatalogs(state);
  } else if (state.stage === "metadata") {
    await processMetadataType("movie", state);
    await processMetadataType("series", state);
    const movieRows = await readInventoryRows("movie");
    const seriesRows = await readInventoryRows("series");
    if (state.metadata.movie >= movieRows.length && state.metadata.series >= seriesRows.length) {
      state.stage = state.failures.length ? "retry" : "complete";
    }
  } else if (state.stage === "retry") {
    await retryFailures(state);
    if (!state.failures.length) state.stage = "complete";
  }
  await writeSummary(state);
  if (client.used() > 4900) throw new Error("sync_request_safety_limit");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
