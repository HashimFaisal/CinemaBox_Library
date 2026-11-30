// Catalog resolution. Each catalog request performs a single upstream request,
// except collections (at most MAX_COLLECTION_PAGES requests) and the year filter
// (a binary search over the release-date list, cached in the store).

import {
  CACHE,
  DISCOVER_CATALOGS,
  discoverOptions,
  HOME_CATALOGS,
  PAGE_SIZE,
  SEARCH_CATALOGS,
  YEAR_SEARCH_MAX_PAGE,
} from "./config.js";
import { toCatalogItems, upstreamType } from "./mappers.js";

const homeById = new Map(HOME_CATALOGS.map((c) => [c.id, c]));
const discoverById = new Map(DISCOVER_CATALOGS.map((c) => [c.id, c]));
const searchById = new Map(SEARCH_CATALOGS.map((c) => [c.id, c]));

// Page size used for the year index (larger pages = fewer binary-search steps).
const YEAR_PAGE_SIZE = 100;

export function findCatalog(type, id) {
  for (const [kind, map] of [["home", homeById], ["discover", discoverById], ["search", searchById]]) {
    const def = map.get(id);
    if (def && def.type === type) return { kind, def };
  }
  return null;
}

export function parseSkip(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

const resultsOf = (data) => (Array.isArray(data?.results) ? data.results : []);

// Fetch one upstream page that contains `skip` and return the items from `skip` on.
async function pagedSlice(skip, fetchPage) {
  const page = Math.floor(skip / PAGE_SIZE) + 1;
  const offset = skip % PAGE_SIZE;
  const data = await fetchPage(page, PAGE_SIZE);
  const total = Number(data?.pagination?.total_pages);
  if (Number.isFinite(total) && total === 0) return [];
  return toCatalogItems(resultsOf(data).slice(offset));
}

const releaseYear = (meta) => Number(meta.releaseInfo) || 0;

// Collections are returned newest release year first (stable for equal years).
async function collectionSlice(client, collectionId, type, skip) {
  const items = toCatalogItems(await client.collectionAll(collectionId)).filter((m) => m.type === type);
  const sorted = items.map((m, i) => [m, i]).sort((a, b) => releaseYear(b[0]) - releaseYear(a[0]) || a[1] - b[1]).map(([m]) => m);
  return sorted.slice(skip, skip + PAGE_SIZE);
}

function releaseDateSlice(client, type, skip, extra = {}) {
  return pagedSlice(skip, (page, pageSize) => client.search({ type: upstreamType(type), sort: "release_date", ...extra, page, pageSize }))
    .then((items) => items.filter((m) => m.type === type));
}

// ---- year filter -------------------------------------------------------------
// /search?type=&sort=release_date is ordered by release date, newest first, with
// unknown dates (year 0 / 1900) at the end. Locate the first item whose year is
// <= Y with a binary search over pages, then read forward while year === Y.

const itemYear = (raw) => {
  const y = Number(raw?.year);
  return Number.isInteger(y) && y > 1900 ? y : 0;
};

async function yearPage(client, type, page) {
  return resultsOf(await client.search({ type: upstreamType(type), sort: "release_date", page, pageSize: YEAR_PAGE_SIZE }));
}

// Last known year of a page. Pages made only of unknown years (titles without a
// date sort at 1970-01-01, year 0) take the first known year of the following
// pages, which keeps the predicate monotonic. Empty page (end of list) -> -1.
async function lastKnownYear(client, type, page, pages) {
  for (let p = page; p < page + 4; p++) {
    if (!pages.has(p)) pages.set(p, await yearPage(client, type, p));
    const items = pages.get(p);
    if (!items.length) return -1;
    const known = (p === page ? [...items].reverse() : items).map(itemYear).find((y) => y > 0);
    if (known) return known;
  }
  return -1;
}

async function locateYearStart(client, type, year) {
  // Smallest page whose last known year is <= Y.
  let lo = 1;
  let hi = YEAR_SEARCH_MAX_PAGE;
  const pages = new Map();
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await lastKnownYear(client, type, mid, pages)) <= year) hi = mid;
    else lo = mid + 1;
  }
  // First item with a known year <= Y, scanning forward over unknown-year items.
  for (let p = lo; p < lo + 4; p++) {
    if (!pages.has(p)) pages.set(p, await yearPage(client, type, p));
    const items = pages.get(p);
    if (!items.length) return -1;
    const index = items.findIndex((it) => itemYear(it) > 0 && itemYear(it) <= year);
    if (index === -1) continue;
    return itemYear(items[index]) === year ? (p - 1) * YEAR_PAGE_SIZE + index : -1;
  }
  return -1;
}

async function yearSlice(client, store, type, year, skip) {
  const key = `year2:${type}:${year}`;
  let start = await store.get(key);
  if (!Number.isInteger(start)) {
    start = await locateYearStart(client, type, year);
    // A miss may come from a transient upstream hiccup: keep it only briefly.
    await store.put(key, start, start < 0 ? 600 : CACHE.yearIndex);
  }
  if (start < 0) return [];

  const from = start + skip;
  const firstPage = Math.floor(from / YEAR_PAGE_SIZE) + 1;
  const offset = from % YEAR_PAGE_SIZE;
  const raw = (await yearPage(client, type, firstPage)).slice(offset);
  if (raw.length < PAGE_SIZE && raw.length > 0 && itemYear(raw[raw.length - 1]) === year) {
    raw.push(...(await yearPage(client, type, firstPage + 1)));
  }
  const out = [];
  for (const item of raw) {
    if (itemYear(item) !== year) break;
    out.push(item);
    if (out.length >= PAGE_SIZE) break;
  }
  return toCatalogItems(out).filter((m) => m.type === type);
}

// ---- catalogs ----------------------------------------------------------------

async function homeCatalog(client, def, skip) {
  if (def.kind === "latest") return releaseDateSlice(client, def.type, skip);
  if (def.kind === "category") return releaseDateSlice(client, def.type, skip, { categoryId: def.value });
  if (def.kind === "collection") return collectionSlice(client, def.value, def.type, skip);
  // Fixed /home section (no "more" endpoint).
  if (skip > 0) return [];
  const home = await client.home();
  const sections = Array.isArray(home?.sections) ? home.sections : [];
  const section = sections.find((s) => Number(s?.id) === def.value);
  return toCatalogItems(section?.data).filter((m) => m.type === def.type);
}

async function discoverCatalog(client, store, def, genre, skip) {
  const options = discoverOptions(def.type);
  // Nuvio sends the first option when the user has not chosen one.
  const option = genre ? options.find((o) => o.label === genre) : options[0];
  if (!option) return [];

  if (option.kind === "collection") return collectionSlice(client, option.value, def.type, skip);
  if (option.kind === "year") return yearSlice(client, store, def.type, option.value, skip);

  const extra = {};
  if (option.kind === "sort") extra.sort = option.value;
  if (option.kind === "category") extra.categoryId = option.value;
  if (option.kind === "genre") extra.genre = option.value;
  return releaseDateSlice(client, def.type, skip, extra);
}

async function searchCatalog(client, def, query, skip) {
  const q = String(query || "").trim();
  if (!q) return [];
  const type = upstreamType(def.type);
  const items = await pagedSlice(skip, (page, pageSize) => client.search({ q, type, page, pageSize }));
  return items.filter((m) => m.type === def.type);
}

export async function resolveCatalog(client, store, type, id, extra = {}) {
  const found = findCatalog(type, id);
  if (!found) return null;
  const skip = parseSkip(extra.skip);
  const { kind, def } = found;
  let metas;
  if (kind === "home") metas = await homeCatalog(client, def, skip);
  else if (kind === "discover") metas = await discoverCatalog(client, store, def, extra.genre, skip);
  else metas = await searchCatalog(client, def, extra.search, skip);
  return { kind, metas };
}
