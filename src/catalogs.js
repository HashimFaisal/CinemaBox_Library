// Catalog resolution. Each catalog request performs a single upstream list
// request, except collections (at most MAX_COLLECTION_PAGES requests) and the
// year filter (a binary search over the release-date list, cached in the store).
// The cards of the page are then completed from the details of each title
// (cards.js: year, poster fallbacks, background, logo, description, genres).

import {
  CACHE,
  DISCOVER_CATALOGS,
  discoverOptions,
  HOME_CATALOGS,
  PAGE_SIZE,
  SEARCH_CATALOGS,
  YEAR_SEARCH_MAX_PAGE,
} from "./config.js";
import { loadCards } from "./cards.js";
import { addonType, toCatalogItems, upstreamType } from "./mappers.js";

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
const ofType = (type) => (raw) => addonType(raw?.type) === type;

// Every source below returns raw CinemaBox items (already sliced to the page);
// resolveCatalog completes them with the details records (cards.js) and maps
// them to Nuvio metas.

// Fetch one upstream page that contains `skip` and return the items from `skip` on.
async function pagedSlice(skip, fetchPage) {
  const page = Math.floor(skip / PAGE_SIZE) + 1;
  const offset = skip % PAGE_SIZE;
  const data = await fetchPage(page, PAGE_SIZE);
  const total = Number(data?.pagination?.total_pages);
  if (Number.isFinite(total) && total === 0) return [];
  return resultsOf(data).slice(offset);
}

function releaseDateSlice(client, type, skip, extra = {}) {
  return pagedSlice(skip, (page, pageSize) => client.search({ type: upstreamType(type), sort: "release_date", ...extra, page, pageSize }))
    .then((items) => items.filter(ofType(type)));
}

// Collections carry no release date: every title of the collection is completed
// from its details, then the collection is ordered newest release year first
// (CinemaBox order for equal or unknown years).
async function collectionSlice(client, collectionId, type, skip, ctx) {
  const items = dedupe((await client.collectionAll(collectionId)).filter(ofType(type)));
  const { cards, complete } = await loadCards(client, items, ctx);
  const yearOf = (raw) => Number(cards.get(Number(raw.id))?.year) || 0;
  const sorted = items.map((raw, i) => [raw, i]).sort((x, y) => yearOf(y[0]) - yearOf(x[0]) || x[1] - y[1]).map(([raw]) => raw);
  return { raw: sorted.slice(skip, skip + PAGE_SIZE), cards, complete };
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((raw) => {
    const id = Number(raw?.id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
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

// New titles are added at the top of the release-date list, which shifts every
// position. A stored start is used only while the list still has the year
// boundary there: item[start] is of year Y and item[start - 1] is newer.
async function isYearStart(client, type, year, start, pages) {
  const at = async (index) => {
    const page = Math.floor(index / YEAR_PAGE_SIZE) + 1;
    if (!pages.has(page)) pages.set(page, await yearPage(client, type, page));
    return pages.get(page)[index % YEAR_PAGE_SIZE];
  };
  if (itemYear(await at(start)) !== year) return false;
  return start === 0 || itemYear(await at(start - 1)) > year;
}

async function yearSlice(client, store, type, year, skip) {
  const key = `year3:${type}:${year}`;
  const pages = new Map();
  let start = await store.get(key);
  if (Number.isInteger(start) && start >= 0 && !(await isYearStart(client, type, year, start, pages))) start = null;
  if (!Number.isInteger(start)) {
    start = await locateYearStart(client, type, year);
    // A miss may come from a transient upstream hiccup: keep it only briefly.
    await store.put(key, start, start < 0 ? 600 : CACHE.yearIndex);
  }
  if (start < 0) return [];

  const from = start + skip;
  const firstPage = Math.floor(from / YEAR_PAGE_SIZE) + 1;
  const offset = from % YEAR_PAGE_SIZE;
  const pageAt = async (page) => (pages.has(page) ? pages.get(page) : yearPage(client, type, page));
  const raw = (await pageAt(firstPage)).slice(offset);
  if (raw.length < PAGE_SIZE && raw.length > 0 && itemYear(raw[raw.length - 1]) === year) {
    raw.push(...(await pageAt(firstPage + 1)));
  }
  const out = [];
  for (const item of raw) {
    if (itemYear(item) !== year) break;
    out.push(item);
    if (out.length >= PAGE_SIZE) break;
  }
  return out.filter(ofType(type));
}

// ---- catalogs ----------------------------------------------------------------

// Fixed /home sections (featured, must-watch, top anime) have no "more" endpoint:
// the whole section is the first page and later pages are empty.
async function homeSection(client, def, skip) {
  if (skip > 0) return [];
  const home = await client.home();
  const sections = Array.isArray(home?.sections) ? home.sections : [];
  const section = sections.find((s) => Number(s?.id) === def.value);
  return (Array.isArray(section?.data) ? section.data : []).filter(ofType(def.type));
}

function homeCatalog(client, def, skip, ctx) {
  if (def.kind === "latest") return releaseDateSlice(client, def.type, skip);
  if (def.kind === "category") return releaseDateSlice(client, def.type, skip, { categoryId: def.value });
  if (def.kind === "genre") return releaseDateSlice(client, def.type, skip, { genre: def.value });
  if (def.kind === "collection") return collectionSlice(client, def.value, def.type, skip, ctx);
  return homeSection(client, def, skip);
}

function discoverCatalog(client, store, def, genre, skip, ctx) {
  const options = discoverOptions(def.type);
  // Nuvio sends the first option when the user has not chosen one.
  const option = genre ? options.find((o) => o.label === genre) : options[0];
  if (!option) return [];

  if (option.kind === "collection") return collectionSlice(client, option.value, def.type, skip, ctx);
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
  return items.filter(ofType(def.type));
}

// Returns { kind, metas, complete } or null for an unknown catalog.
// complete = false when some cards could not be completed (short cache).
export async function resolveCatalog(client, store, type, id, extra = {}, { fanout = null } = {}) {
  const found = findCatalog(type, id);
  if (!found) return null;
  const skip = parseSkip(extra.skip);
  const { kind, def } = found;
  const ctx = { fanout };
  let result;
  if (kind === "home") result = await homeCatalog(client, def, skip, ctx);
  else if (kind === "discover") result = await discoverCatalog(client, store, def, extra.genre, skip, ctx);
  else result = await searchCatalog(client, def, extra.search, skip);

  let raw;
  let cards;
  let complete;
  if (Array.isArray(result)) {
    raw = dedupe(result).slice(0, PAGE_SIZE);
    ({ cards, complete } = await loadCards(client, raw, ctx));
  } else {
    ({ raw, cards, complete } = result);
  }
  return { kind, metas: toCatalogItems(raw, cards), complete };
}
