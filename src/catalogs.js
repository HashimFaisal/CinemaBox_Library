// Catalog resolution. Lists are served from the catalog index (catindex.js);
// without internal invocations (tests) a page is one upstream list request.
// Collections take at most MAX_COLLECTION_PAGES requests and the live year
// filter a binary search over the release-date list (cached in the store).
// The cards of the page are then completed from the details of each title
// (cards.js: year, poster fallbacks, background, logo, description, genres).

import {
  CACHE,
  cardHasGenre,
  DISCOVER_CATALOGS,
  discoverOptions,
  HOME_CATALOGS,
  hiddenSources,
  LINK_BATCH,
  LINK_ENRICH_PER_PAGE,
  PAGE_SIZE,
  ROW_GENRE_WAIT_MS,
  rowGenre,
  rowHasGenreFilter,
  SEARCH_CARDS_WAIT_MS,
  SEARCH_CATALOGS,
  SITE_CATALOGS,
  SECTION_SEARCH,
  YEAR_SEARCH_MAX_PAGE,
} from "./config.js";
import { cardsBatch, loadCards } from "./cards.js";
import { addHoles, indexedEntries, indexedIds, isRanked, mixedEntries, reportGone } from "./catindex.js";
import { canonicalId } from "./ids.js";
import { addonType, applyImdbPoster, parseContentId, toCatalogItem, toCatalogItems, upstreamType } from "./mappers.js";
import { annotateLinks } from "./posters.js";
import { storeParts } from "./store.js";
import { smartSearchPage } from "./smartsearch.js";
import { filledYears, seriesSpan } from "./searchdata.js";
import { seriesYears } from "./text.js";
import { SIMILAR_CATALOGS, similarItems } from "./similar.js";
import { listItems, parseListCatalogId } from "./tmdblists.js";
import { parseMyCatalogId } from "./mylist.js";
import { DIRECT_CATALOG_PAGE_SIZE, directNuvioSlice, directProviderSlice, loadAsset, providerSlice } from "./providers.js";
import { WORLD_CATEGORY, WORLD_SECTIONS, assignWorld, worldGenres } from "./worldsections.js";
import { DEFAULT_NUVIO_REGION, filterNuvioItems } from "./nuvio-catalogs.js";
import { tonightSlice } from "./tonight.js";

const homeById = new Map(HOME_CATALOGS.map((c) => [c.id, c]));
const discoverById = new Map(DISCOVER_CATALOGS.map((c) => [c.id, c]));
const searchById = new Map(SEARCH_CATALOGS.map((c) => [c.id, c]));
const siteById = new Map(SITE_CATALOGS.map((c) => [c.id, c]));
const similarByKey = new Map(SIMILAR_CATALOGS.map((c) => [`${c.type}:${c.id}`, c]));

// Page size used for the year index (larger pages = fewer binary-search steps).
const YEAR_PAGE_SIZE = 100;

export function findCatalog(type, id) {
  for (const [kind, map] of [["home", homeById], ["discover", discoverById], ["search", searchById], ["home", siteById]]) {
    const def = map.get(id);
    if (def && def.type === type) return { kind, def };
  }
  const similar = similarByKey.get(`${type}:${id}`);
  if (similar) return { kind: "similar", def: similar };
  const listId = type === "movie" ? parseListCatalogId(id) : null;
  if (listId) return { kind: "tmdblist", def: { id, type, listId } };
  const my = type === "movie" ? parseMyCatalogId(id) : null;
  return my ? { kind: "mylist", def: { id, type, items: my } } : null;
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

// Build the logical, type-filtered list before applying Nuvio's skip.
// CinemaBox category pages can contain both MOVIE and SERIES even when a type
// was requested. Applying skip to the raw page first shifts the cursor whenever
// the other type is present, which silently loses titles while scrolling.
export async function filteredPagedSlice(skip, fetchPage, predicate, {
  sourcePageSize = 400,
  resultPageSize = PAGE_SIZE,
  maxPages = 1500,
} = {}) {
  const start = Math.max(0, Number(skip) || 0);
  const end = start + resultPageSize;
  const matched = [];
  const seen = new Set();
  let provisional = false;

  for (let page = 1; page <= maxPages && matched.length < end; page++) {
    let data;
    try {
      data = await fetchPage(page, sourcePageSize);
    } catch {
      provisional = true;
      break;
    }
    if (!data || !Array.isArray(data.results)) {
      provisional = true;
      break;
    }
    const rows = data.results;
    for (const raw of rows) {
      if (!predicate(raw)) continue;
      const id = raw?.id;
      const type = addonType(raw?.type) || String(raw?.type || "");
      const key = id == null ? null : `${type}:${String(id)}`;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      matched.push(raw);
      if (matched.length >= end) break;
    }

    const totalPages = Number(data?.pagination?.total_pages);
    if (Number.isFinite(totalPages) && totalPages >= 0) {
      if (totalPages === 0 || page >= totalPages) break;
    } else if (rows.length < sourcePageSize || rows.length === 0) {
      break;
    }
  }

  const out = matched.slice(start, end);
  if (provisional) out.provisional = true;
  return out;
}

// Collection membership changes much less often than search queries. Keep the
// compact id/type list at the edge so each search query does not re-download all
// pages of the same collection. A short TTL keeps new additions visible promptly.
const COLLECTION_MEMBERS_TTL = 300;
const collectionFlights = new Map();

async function collectionMembers(client, store, collectionId) {
  const { edge } = storeParts(store);
  const key = `col-members:v1:${collectionId}`;
  const cached = await edge?.get(key);
  if (Array.isArray(cached)) return cached;

  let pending = collectionFlights.get(key);
  if (!pending) {
    pending = (async () => {
      const items = await client.collectionAll(collectionId);
      const members = items
        .filter((raw) => Number.isInteger(Number(raw?.id)) && Number(raw.id) > 0)
        .map((raw) => ({ id: Number(raw.id), type: addonType(raw?.type) }))
        .filter((raw) => raw.type === "movie" || raw.type === "series");
      if (edge) await edge.put(key, members, COLLECTION_MEMBERS_TTL);
      return members;
    })().finally(() => collectionFlights.delete(key));
    collectionFlights.set(key, pending);
  }
  return pending;
}

// Collections carry no release date: every title of the collection is completed
// from its details, then the collection is ordered newest release date first
// (year when the details have no date; CinemaBox order for equal or unknown
// dates, unknown last), or kept in CinemaBox's order
// (order "source": ranked collections such as the top 250).
async function collectionSlice(client, collectionId, type, skip, ctx, order = "year") {
  const items = dedupe((await client.collectionAll(collectionId)).filter(ofType(type)));
  const { cards, complete } = await loadCards(client, items, ctx);
  const ordered = order === "source" ? items.filter((raw) => !cards.get(Number(raw.id))?.gone) : byYear(items, cards);
  return { raw: ordered.slice(skip, skip + PAGE_SIZE), cards, complete };
}

// Newest release date first: by year, then by the release date inside a year
// (dated titles before the undated ones of the same year; CinemaBox order for
// equal dates, unknown years last). Titles CinemaBox reports as gone are
// removed before the page is cut, so pages stay full and do not repeat titles
// of the previous page.
export function byYear(items, cards) {
  const yearOf = (raw) => Number(cards.get(Number(raw.id))?.year) || 0;
  const dateOf = (raw) => Number(cards.get(Number(raw.id))?.released) || 0;
  return items
    .filter((raw) => !cards.get(Number(raw.id))?.gone)
    .map((raw, i) => [raw, i])
    .sort((x, y) => yearOf(y[0]) - yearOf(x[0]) || dateOf(y[0]) - dateOf(x[0]) || x[1] - y[1])
    .map(([raw]) => raw);
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((raw) => {
    const rawId = raw?.id;
    const id = typeof rawId === "string" && /^tmdb:\d+$/.test(rawId) ? rawId : Number(rawId);
    if (!(typeof id === "string" || (Number.isInteger(id) && id > 0))) return false;
    const type = addonType(raw?.type) || String(raw?.type || "");
    const key = type + ":" + id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Index entries carry no title: a card that could not be loaded (temporary
// upstream error) would drop the title and shorten the page. Missing cards are
// read again inside this invocation (within its subrequest budget).
async function cardsFor(client, raw, ctx) {
  const got = await loadCards(client, raw, ctx);
  const missing = raw.filter((r) => !got.cards.has(Number(r.id))).map((r) => Number(r.id));
  if (!missing.length || !ctx.fanout) return got;
  const retry = await cardsBatch(client, missing.slice(0, 25), { reserve: 4 }).catch(() => null);
  for (const [id, card] of Object.entries(retry?.cards || {})) got.cards.set(Number(id), card);
  return { cards: got.cards, complete: raw.every((r) => got.cards.has(Number(r.id))) };
}

export async function directWorldSlice(client, def, skip, ctx) {
  const key = String(def.key || "").split("/").pop().replace(/^(movie|series)-/, "");
  const section = WORLD_SECTIONS[def.type]?.find((x) => x.key === key);
  if (!section) return { raw: [], cards: new Map(), complete: true };

  // CinemaBox can mix MOVIE and SERIES inside a category page. Therefore the
  // Nuvio skip is a position in the filtered section, not a source-page offset.
  // Walk source pages in order, classify each page, then slice the completed
  // logical section. This also keeps sparse genre shelves from ending early.
  const upstreamPageSize = 400;
  const start = Math.max(0, Number(skip) || 0);
  const target = start + PAGE_SIZE;
  const genres = section.key === "more"
    ? worldGenres(def.type)
    : [...new Set(WORLD_SECTIONS[def.type].filter((row) => row.rank <= section.rank).flatMap((row) => row.genres))];
  const collected = [];
  const seen = new Set();
  const cards = new Map();
  let complete = true;

  for (let page = 1; page <= 1500 && collected.length < target; page++) {
    const categoryPromise = client.search({
      type: upstreamType(def.type),
      categoryId: WORLD_CATEGORY[def.type],
      page,
      pageSize: upstreamPageSize,
      sort: "release_date",
    }).catch(() => null);
    const genrePages = [];
    for (let i = 0; i < genres.length; i += 5) {
      const batch = await Promise.all(genres.slice(i, i + 5).map((genre) => client.search({
        type: upstreamType(def.type),
        categoryId: WORLD_CATEGORY[def.type],
        genre,
        page,
        pageSize: upstreamPageSize,
        sort: "release_date",
      }).catch(() => null)));
      genrePages.push(...batch);
    }
    const category = await categoryPromise;
    if (!category || !Array.isArray(category.results)) {
      complete = false;
      break;
    }

    const categoryItems = resultsOf(category).filter(ofType(def.type));
    const rawById = new Map();
    const order = [];
    for (const item of categoryItems) {
      const id = Number(item.id);
      if (!Number.isInteger(id) || id <= 0 || rawById.has(id)) continue;
      order.push(id);
      rawById.set(id, item);
    }

    const genreIds = {};
    for (let i = 0; i < genrePages.length; i++) {
      const body = genrePages[i];
      if (!body || !Array.isArray(body.results)) {
        complete = false;
        continue;
      }
      const genre = genres[i];
      genreIds[genre] = new Set();
      for (const item of resultsOf(body).filter(ofType(def.type))) {
        const id = Number(item.id);
        if (!Number.isInteger(id) || id <= 0) continue;
        genreIds[genre].add(id);
        if (!rawById.has(id)) rawById.set(id, item);
      }
    }

    if (ctx?.fanout && categoryItems.length) {
      for (let i = 0; i < categoryItems.length; i += 100) {
        const got = await cardsFor(client, categoryItems.slice(i, i + 100), ctx);
        for (const [id, card] of got.cards) cards.set(Number(id), card);
        if (!got.complete) complete = false;
      }
      // CinemaBox's genre endpoint misses many recent titles. Details override
      // membership for every item on this category page.
      for (const item of categoryItems) {
        const id = Number(item.id);
        const card = cards.get(id);
        if (!card) continue;
        for (const genre of genres) {
          if (!genreIds[genre]) genreIds[genre] = new Set();
          if (cardHasGenre(card, genre)) genreIds[genre].add(id);
          else genreIds[genre].delete(id);
        }
      }
    }

    const assigned = assignWorld(def.type, order, genreIds);
    for (const id of assigned[key] || []) {
      const numeric = Number(id);
      if (seen.has(numeric)) continue;
      const raw = rawById.get(numeric);
      if (!raw) continue;
      seen.add(numeric);
      collected.push(raw);
    }

    const totalPages = Number(category.pagination?.total_pages);
    if (Number.isFinite(totalPages) && totalPages >= 0) {
      if (totalPages === 0 || page >= totalPages) break;
    } else if (category.results.length < upstreamPageSize || category.results.length === 0) {
      break;
    }
  }

  return { raw: collected.slice(start, target), cards, complete };
}
// ---- indexed lists -----------------------------------------------------------
// Category / genre / latest lists (and the year filter) are served from the
// catalog index (catindex.js) when internal invocations are available: the
// complete list, newest release year first, without duplicates or gone titles.
// Returns { raw, cards, complete, params } or null (no index: live path).
async function indexedSlice(client, store, type, params, skip, ctx, year = null) {
  // Direct API deployments have no cross-request index store. Use the full
  // CinemaBox search records (title + artwork) instead of building an
  // id-only index in an isolate that disappears after the request.
  if (ctx.directCatalog || !ctx.fanout) return null;
  const up = upstreamType(type);
  // A title CinemaBox reports as gone (found while loading the cards) is
  // remembered by position and the page is read again, so it stays full.
  for (let attempt = 0; attempt < 3; attempt++) {
    const got = await indexedEntries({ store, fanout: ctx.fanout, background: ctx.background, type, params, skip, year });
    if (!got) return null;
    // A partial index (a build step failed: CinemaBox slow, D1 limit) that
    // ends before this page (3.47.9): CinemaBox's own list answers the page
    // instead of an empty page, which ended the row in the apps (Arabic
    // movies stopped at 800 of 1,313).
    if (!got.entries.length && got.head?.complete === false) return null;
    // The year in the index is the one the order is based on (list year, or the
    // details year when the list has none): the card shows the same year.
    const raw = got.entries.map(([id, y]) => ({ id, type: up, year: y || 0 }));
    const { cards, complete } = await cardsFor(client, raw, ctx);
    const gone = [];
    const offGenre = [];
    // Gone titles, and titles whose details are of the other type (they would
    // open to nothing), are skipped by position. Strict genre lists also skip
    // titles whose details do not carry the genre (not reported as gone).
    raw.forEach((r, i) => {
      const card = cards.get(r.id);
      if (card?.gone || (card?.type && card.type !== type)) gone.push(i);
      else if (params.strict && card && !cardHasGenre(card, params.genre)) offGenre.push(i);
    });
    if ((gone.length || offGenre.length) && attempt < 2) {
      await addHoles(store, type, params, got.head, [...gone, ...offGenre].map((i) => got.positions[i]));
      if (gone.length && ctx.background) ctx.background(reportGone(store, type, params, gone.map((i) => raw[i].id)));
      continue;
    }
    const drop = new Set(offGenre);
    return { raw: raw.filter((_, i) => !drop.has(i)), cards, complete: complete && got.head.complete !== false };
  }
  return null;
}

// Generic source-page slicing for unfiltered endpoints such as addon search.
// Keep this separate from filteredPagedSlice: search intentionally returns
// mixed media types and its cursor is the upstream search cursor.
async function pagedSlice(skip, fetchPage) {
  const page = Math.floor(skip / PAGE_SIZE) + 1;
  const offset = skip % PAGE_SIZE;
  const data = await fetchPage(page, PAGE_SIZE);
  const total = Number(data?.pagination?.total_pages);
  if (Number.isFinite(total) && total === 0) return [];
  return resultsOf(data).slice(offset);
}

// Live CinemaBox request of a list (no index: tests without internal
// invocations). Year windows and page limits only apply to the index.
const liveQuery = (type, params) => ({
  type: upstreamType(type),
  sort: params.sort || "release_date",
  ...(params.categoryId !== undefined ? { categoryId: params.categoryId } : {}),
  ...(params.genre ? { genre: params.genre } : {}),
});

function liveSlice(client, type, params, skip) {
  return filteredPagedSlice(
    skip,
    (page, pageSize) => client.search({ ...liveQuery(type, params), page, pageSize }),
    ofType(type),
    { sourcePageSize: 400, resultPageSize: PAGE_SIZE },
  );
}

// Rows mixing movies and series (config.js mixedRow). Without an index (tests
// without internal invocations): both lists from CinemaBox, half a page each.
async function mixedSlice(client, store, def, skip, ctx) {
  const got = ctx.directCatalog ? null : await mixedEntries({ store, fanout: ctx.fanout, background: ctx.background, sources: def.sources, mode: def.mode, skip });
  if (got) {
    const raw = got.entries.map(([id, y, t]) => ({ id, type: upstreamType(t), year: y || 0 }));
    const { cards, complete } = await cardsFor(client, raw, ctx);
    const gone = raw.filter((r) => cards.get(r.id)?.gone);
    if (gone.length && ctx.background) {
      for (const src of def.sources) ctx.background(reportGone(store, src.type, src.params, gone.filter((r) => addonType(r.type) === src.type).map((r) => r.id)));
    }
    return { raw, cards, complete: complete && got.complete };
  }
  const half = Math.floor(skip / 2);
  const lists = await Promise.all(def.sources.map(({ type, params }) => liveSlice(client, type, params, half)));
  const out = [];
  for (let i = 0; out.length < PAGE_SIZE && (i < lists[0].length || i < lists[1].length); i++) {
    if (lists[0][i]) out.push(lists[0][i]);
    if (lists[1][i]) out.push(lists[1][i]);
  }
  return provisional(out, ctx);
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
  // "Before" ranges need the release-date index (no live fallback).
  if (typeof year !== "number") return [];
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

// Without a ready index (being built) the page comes straight from CinemaBox:
// it is marked provisional and cached briefly (the index answers soon).
const provisional = (list, ctx) => {
  if (ctx?.fanout && Array.isArray(list)) list.provisional = true;
  return list;
};

async function listSlice(client, store, type, params, skip, ctx) {
  return (await indexedSlice(client, store, type, params, skip, ctx)) || provisional(await liveSlice(client, type, params, skip), ctx);
}

// Optional genre filter of a home row: the row's titles (its index, in its
// order) that are also in the genre's list (its complete index). Without
// indexes (tests): CinemaBox's own list with both filters.
async function rowGenreSlice(client, store, def, genre, skip, ctx) {
  const params = { ...def.params, genre };
  if (ctx.fanout && !ctx.directCatalog) {
    // Both indexes are usually ready; one that is being built (after a
    // deploy) is not waited for: CinemaBox's list with both filters answers
    // meanwhile (short cache) and the build goes on in the background.
    const both = Promise.all([
      indexedIds({ store, fanout: ctx.fanout, background: ctx.background, type: def.type, params: def.params }),
      indexedIds({ store, fanout: ctx.fanout, background: ctx.background, type: def.type, params: { genre } }),
    ]).catch(() => [null, null]);
    const got = await withDeadline(both, ROW_GENRE_WAIT_MS);
    if (!got && ctx.background) ctx.background(both);
    const [rowIds, genreIds] = got || [null, null];
    if (rowIds && genreIds) {
      const up = upstreamType(def.type);
      const raw = [...rowIds.ids].filter((id) => genreIds.ids.has(id)).slice(skip, skip + PAGE_SIZE).map((id) => ({ id, type: up, year: 0 }));
      const { cards, complete } = await cardsFor(client, raw, ctx);
      return { raw: raw.filter((r) => { const c = cards.get(r.id); return !c?.gone && (!c?.type || c.type === def.type); }), cards, complete: complete && rowIds.complete && genreIds.complete };
    }
  }
  return provisional(await liveSlice(client, def.type, params, skip), ctx);
}

function homeCatalog(client, store, def, skip, ctx, genreLabel = null, query = "") {
  if (def.nuvio) return discoverCatalog(client, store, def, genreLabel, skip, ctx, query);
  const genre = rowHasGenreFilter(def) ? rowGenre(def.type, genreLabel) : null;
  if (genre) return rowGenreSlice(client, store, def, genre, skip, ctx);
  if (def.kind === "list") return listSlice(client, store, def.type, def.params, skip, ctx);
  if (def.kind === "collection") return collectionSlice(client, def.value, def.type, skip, ctx, def.order);
  if (def.kind === "mixed") return mixedSlice(client, store, def, skip, ctx);
  if (def.kind === "provider") {
    if (ctx.directCatalog && def.world) return directWorldSlice(client, def, skip, ctx);
    if (ctx.directCatalog) return directProviderSlice({ client, tmdb: ctx.tmdb, key: def.key, type: def.type, skip, region: ctx.region });
    return providerSlice(def, skip);
  }
  if (def.kind === "tonight") return tonightSlice(genreLabel, skip, new Date(), ctx.exclude || null);
  return [];
}

async function discoverCatalog(client, store, def, genre, skip, ctx, query = "") {
  const options = discoverOptions(def.id);
  if (def.nuvio) {
    const option = genre ? options.find((o) => o.label === genre) : null;
    if (genre && !option) return [];
    if (ctx.directCatalog) {
      if (String(query || "").trim()) return smartSearchPage({ store, skip, pageSize: DIRECT_CATALOG_PAGE_SIZE, maxResults: 150, tmdbHitLimit: 20, cbxPageLimit: 2, background: ctx.background, client, tmdb: ctx.tmdb, registry: ctx.registry, type: def.type, query: String(query).trim() });
      return directNuvioSlice({ client, tmdb: ctx.tmdb, id: def.id, type: def.type, genre, skip, now: new Date() });
    }
    if (String(query || "").trim()) {
      const data = await loadAsset(def.key);
      if (!Array.isArray(data?.items)) {
        const pending = [];
        pending.provisional = true;
        return pending;
      }
      const shelf = filterNuvioItems(data.items, option?.filter || {});
      const allowed = new Set(shelf.map(([t, id]) => titleKey(t === "s" ? "series" : "movie", id)));
      const allowedByTmdb = new Map();
      for (const [, id, , , , , , , , , tmdbId] of shelf) {
        const parsedId = typeof id === "string" ? Number(id.match(/^tmdb:(\d+)$/)?.[1]) : 0;
        const sourceId = Number(tmdbId) || parsedId;
        if (sourceId > 0) allowedByTmdb.set(sourceId, id);
      }
      const queryText = String(query).trim();
      const tmdbMatches = [];
      let tmdbPartial = false;
      if (ctx.tmdb && allowedByTmdb.size) {
        const endpoint = def.type === "series" ? "search/tv" : "search/movie";
        const pagesNeeded = Math.max(1, Math.ceil((skip + PAGE_SIZE) / 20));
        const genreNames = new Map(options.filter((entry) => Number.isFinite(Number(entry.filter?.genreId))).map((entry) => [Number(entry.filter.genreId), entry.label]));
        for (let pageNo = 1; pageNo <= pagesNeeded; pageNo++) {
          let body;
          try { body = await ctx.tmdb.get(endpoint, { query: queryText, page: pageNo, include_adult: "false" }); }
          catch { tmdbPartial = true; break; }
          const results = Array.isArray(body?.results) ? body.results : [];
          for (const result of results) {
            const id = allowedByTmdb.get(Number(result?.id));
            if (!id) continue;
            const tmdbOnly = typeof id === "string" && /^tmdb:\d+$/.test(id);
            const item = { id, type: def.type };
            if (tmdbOnly) {
              const date = String(result.release_date || result.first_air_date || "");
              const style = {};
              if (typeof result.poster_path === "string" && result.poster_path.startsWith("/")) style.image = `https://image.tmdb.org/t/p/w500${result.poster_path}`;
              if (typeof result.backdrop_path === "string" && result.backdrop_path.startsWith("/")) style.background_image = `https://image.tmdb.org/t/p/w1280${result.backdrop_path}`;
              const genres = [...new Set((Array.isArray(result.genre_ids) ? result.genre_ids : []).map((genreId) => genreNames.get(Number(genreId))).filter(Boolean))];
              Object.assign(item, { title: result.title || result.name || "", year: Number(date.slice(0, 4)) || 0, ...(genres.length ? { genres } : {}), ...(result.overview ? { description: result.overview } : {}), ...(Number(result.vote_average) > 0 ? { rating: String(result.vote_average) } : {}), ...(Object.keys(style).length ? { style } : {}) });
            }
            tmdbMatches.push(item);
          }
          if (!results.length || (Number(body?.total_pages) > 0 && pageNo >= Number(body.total_pages))) break;
        }
      }
      const found = await smartSearchPage({ store, skip: 0, pageSize: 400, maxResults: 400, tmdbHitLimit: 80, cbxPageLimit: 6, background: ctx.background, client, tmdb: ctx.tmdb, registry: ctx.registry, type: def.type, query: queryText });
      const matches = [];
      const seen = new Set();
      for (const item of [...tmdbMatches, ...found]) {
        const key = titleKey(item.type, item.id);
        if (!allowed.has(key) || seen.has(key)) continue;
        seen.add(key);
        matches.push(item);
      }
      const page = matches.slice(skip, skip + DIRECT_CATALOG_PAGE_SIZE);
      if (found.partial || tmdbPartial) page.provisional = true;
      return page;
    }
    const source = option || def;
    const regional = def.regionScoped ? { ...source, key: `pv/nuvio/regions/${ctx.region || DEFAULT_NUVIO_REGION}/${def.id}` } : source;
    return providerSlice(regional, skip, { allowTmdbOnly: Boolean(ctx.tmdb), pageSize: DIRECT_CATALOG_PAGE_SIZE });
  }
  // Existing CinemaBox browse catalogs default to their first option.
  const option = genre ? options.find((o) => o.label === genre) : options[0];
  if (!option) return [];
  if (option.kind === "collection") return collectionSlice(client, option.value, def.type, skip, ctx, option.order);
  if (option.kind === "provider") {
    if (ctx.directCatalog && String(option.key || "").startsWith("ws/")) return directWorldSlice(client, { ...option, type: def.type, world: true }, skip, ctx);
    if (ctx.directCatalog) return directProviderSlice({ client, tmdb: ctx.tmdb, key: option.key, type: def.type, skip, region: ctx.region });
    return providerSlice({ ...option, type: def.type }, skip);
  }
  if (option.kind === "year") {
    return (await indexedSlice(client, store, def.type, {}, skip, ctx, option.value)) || yearSlice(client, store, def.type, option.value, skip);
  }
  return listSlice(client, store, def.type, option.params, skip, ctx);
}

function withDeadline(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]).finally(() => clearTimeout(timer));
}

async function searchCatalog(client, store, def, query, skip, ctx = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  // Smart search (TMDB results turned back into CinemaBox titles) when TMDB
  // is available; people catalogs exist only for it.
  if (def.unified) return smartSearchPage({ store, skip, pageSize: PAGE_SIZE, background: ctx.background, client, tmdb: ctx.tmdb, registry: ctx.registry, query: q, unified: true });
  if (ctx.tmdb) return smartSearchPage({ store, skip, pageSize: PAGE_SIZE, background: ctx.background, client, tmdb: ctx.tmdb, registry: ctx.registry, type: def.type, query: q, people: Boolean(def.people) });
  if (def.people) return [];
  const type = upstreamType(def.type);
  const items = await pagedSlice(skip, (page, pageSize) => client.search({ q, type, page, pageSize }));
  return items.filter(ofType(def.type));
}

// ---- search inside a home row -------------------------------------------------
// Every home row accepts an optional "search" extra: the titles of that row
// whose name matches, over the whole row (not only its first page). Nuvio's
// search screen asks every catalog that supports search and shows one row of
// results per section.
//   list (category / genre / latest) -> CinemaBox search with the same
//        category / genre filter: exactly the titles of the list.
//   ranked list (trending, most viewed, recently added) -> the same search,
//        kept only for titles of the row's index (its page / year window).
//   mixed row -> both lists (movies and series), alternating.
//   collection -> CinemaBox search kept only for titles of the collection.
// Order: CinemaBox's search relevance. Returns { raw, complete }.

const searchFilters = (params = {}) => ({
  ...(params.categoryId !== undefined ? { categoryId: params.categoryId } : {}),
  ...(params.genre ? { genre: params.genre } : {}),
});

// CinemaBox search results for one query and filter, all pages up to
// SECTION_SEARCH.pages; kept briefly at the edge so the rows that share a
// filter (latest, trending, collections...) read CinemaBox once per query.
async function searchCandidates(client, store, type, q, filters) {
  // Edge layer only: one KV write per query would use the KV write allowance.
  const parts = storeParts(store);
  const edge = parts.edge && parts.edge !== parts.kv ? parts.edge : null;
  const key = `ssq1:${type}:${filters.categoryId ?? ""}:${filters.genre ?? ""}:${q.toLowerCase()}`;
  const cached = edge ? await edge.get(key) : null;
  if (Array.isArray(cached)) return { items: cached, complete: true };
  const items = [];
  let complete = true;
  let first;
  try {
    first = await client.search({ q, type: upstreamType(type), ...filters, page: 1, pageSize: SECTION_SEARCH.pageSize });
  } catch (err) {
    throw err;
  }
  const firstResults = resultsOf(first);
  items.push(...firstResults.filter(ofType(type)));
  const total = Number(first?.pagination?.total_pages);
  if (firstResults.length && Number.isFinite(total)) {
    // The total is known after page 1: fetch the remaining bounded pages in
    // parallel instead of paying one upstream round-trip per page.
    const lastPage = Math.min(SECTION_SEARCH.pages, Math.max(1, total));
    const rest = await Promise.all(Array.from({ length: lastPage - 1 }, (_, i) =>
      client.search({ q, type: upstreamType(type), ...filters, page: i + 2, pageSize: SECTION_SEARCH.pageSize })
        .then((data) => ({ data }))
        .catch(() => ({ data: null })),
    ));
    for (const entry of rest) {
      if (!entry.data) {
        complete = false;
        break;
      }
      const results = resultsOf(entry.data);
      if (!results.length) break;
      items.push(...results.filter(ofType(type)));
    }
  } else if (firstResults.length && !Number.isFinite(total)) {
    // Older upstream responses without pagination metadata retain the safe
    // sequential stop-on-empty behavior.
    for (let page = 2; page <= SECTION_SEARCH.pages; page++) {
      try {
        const data = await client.search({ q, type: upstreamType(type), ...filters, page, pageSize: SECTION_SEARCH.pageSize });
        const results = resultsOf(data);
        if (!results.length) break;
        items.push(...results.filter(ofType(type)));
      } catch {
        complete = false;
        break;
      }
    }
  }
  if (complete && edge) await edge.put(key, items, SECTION_SEARCH.ttl);
  return { items, complete };
}

async function sourceMatches(client, store, source, q, ctx) {
  if (source.collection !== undefined) {
    const [found, members] = await Promise.all([
      searchCandidates(client, store, source.type, q, {}),
      collectionMembers(client, store, source.collection),
    ]);
    const ids = new Set(members.filter(ofType(source.type)).map((r) => Number(r.id)));
    return { items: found.items.filter((r) => ids.has(Number(r.id))), complete: found.complete };
  }
  const params = source.params || {};
  // Genre rows: CinemaBox's genre filter misses the recently added titles (see
  // GENRE_GAP), so the search is not filtered by genre and the row's own
  // titles (its index, completed from the details) are kept.
  const filters = searchFilters(params);
  if (params.genre) delete filters.genre;
  const found = await searchCandidates(client, store, source.type, q, filters);
  if (!params.genre && !isRanked(params) && !params.pages && !params.years && !params.strict) return found;
  // Ranked rows hold only part of the filtered list, strict rows leave some of
  // its titles out: keep the row's titles.
  const members = await indexedIds({
    store, fanout: ctx.fanout, background: ctx.background,
    type: source.type, params, waitForIndex: false,
  });
  if (!members) {
    // Index not ready yet: CinemaBox's own genre filter (without the recent
    // titles) rather than unfiltered results.
    if (!params.genre) return { items: found.items, complete: false };
    const listed = await searchCandidates(client, store, source.type, q, searchFilters(params));
    return { items: listed.items, complete: false };
  }
  return { items: found.items.filter((r) => members.ids.has(Number(r.id))), complete: found.complete && members.complete };
}

function rowSources(def) {
  if (def.kind === "mixed") return def.sources;
  if (def.kind === "collection") return [{ type: def.type, collection: def.value }];
  return [{ type: def.type, params: def.params }];
}

async function sectionSearch(client, store, def, query, skip, ctx) {
  const q = String(query || "").trim();
  if (!q) return { raw: [], complete: true };
  const lists = await Promise.all(rowSources(def).map((src) => sourceMatches(client, store, src, q, ctx)));
  const merged = [];
  const longest = Math.max(0, ...lists.map((l) => l.items.length));
  for (let i = 0; i < longest; i++) for (const l of lists) if (l.items[i]) merged.push(l.items[i]);
  return { raw: dedupe(merged).slice(skip, skip + PAGE_SIZE), complete: lists.every((l) => l.complete) };
}

// Hidden sections (3.32.0, config.js hiddenSources): the titles of the rows
// the user turned off, as "m123" / "s456" keys. Every list is read from its
// index (CinemaBox's own list, a bounded number of pages, without one) and
// kept a few minutes in memory and at the edge.
export const titleKey = (type, id) => `${/series/i.test(String(type)) ? "s" : "m"}${typeof id === "string" && /^tmdb:\d+$/.test(id) ? id : Number(id)}`;
const HIDE_TTL_S = 600;
// A hidden source's copy is kept a day; a failed read is tried again soon.
const HIDE_KEEP_S = 24 * 60 * 60;
const HIDE_RETRY_S = 30;
const HIDE_LIVE_PAGES = 10;
// Pages read to fill one page of a row once hidden titles are taken out.
export const HIDE_FILL_PAGES = 6;
const hideMemo = new Map();

// The titles of one hidden source. complete: false when a read failed (the
// list may miss titles): never kept long, and the answer is cached briefly.
async function hiddenSourceKeys(client, store, src, ctx) {
  if (src.provider) {
    const data = await loadAsset(src.provider);
    if (!Array.isArray(data?.items)) return { keys: [], complete: false };
    return { keys: data.items.map(([t, id]) => titleKey(t === "s" ? "series" : "movie", id)), complete: true };
  }
  if (src.collection !== undefined) {
    const members = await collectionMembers(client, store, src.collection);
    return { keys: members.map((r) => titleKey(r.type, r.id)), complete: members.length > 0 };
  }
  const got = ctx.fanout
    ? await indexedIds({ store, fanout: ctx.fanout, background: ctx.background, type: src.type, params: src.params }).catch(() => null)
    : null;
  if (got && got.complete && got.ids.size) return { keys: [...got.ids].map((id) => titleKey(src.type, id)), complete: true };
  // No index yet, or one still being built: what it has, plus the section's
  // first pages read live.
  const out = got ? [...got.ids].map((id) => titleKey(src.type, id)) : [];
  let complete = true;
  for (let s = 0, n = 0; n < HIDE_LIVE_PAGES; s += PAGE_SIZE, n++) {
    let page;
    try { page = await liveSlice(client, src.type, src.params, s); } catch { complete = false; break; }
    for (const r of page) out.push(titleKey(src.type, r.id));
    if (page.length < PAGE_SIZE) break;
  }
  return { keys: out, complete: complete && out.length > 0 };
}

// Hidden titles of the hidden sections ("m123" / "s456"). Each source is kept
// a day (edge + KV) and refreshed after 10 minutes in the background
// (stale-while-revalidate), so the first visit after a refresh is as fast and
// as complete as the others. The set has incomplete = true when a source could
// not be read: the answer is then cached seconds, not minutes.
export async function hiddenTitles(client, store, defs, ctx = {}) {
  const sources = defs.flatMap((d) => hiddenSources(d));
  if (!sources.length) return null;
  const { edge, kv } = storeParts(store);
  const keepers = [edge, kv && kv !== edge ? kv : null].filter(Boolean);
  const save = async (key, entry) => { for (const k of keepers) await k.put(key, entry, HIDE_KEEP_S).catch(() => {}); };
  let incomplete = false;
  const lists = await Promise.all(sources.map(async (src) => {
    const key = `hide-ids:v2:${JSON.stringify(src)}`;
    const now = Date.now();
    const hit = hideMemo.get(key);
    if (hit && now - hit.at < (hit.complete ? HIDE_TTL_S : HIDE_RETRY_S) * 1000) { if (!hit.complete) incomplete = true; return hit.keys; }
    let kept = null;
    for (const k of keepers) {
      const v = await k.get(key).catch(() => null);
      if (v && Array.isArray(v.keys) && v.keys.length) { kept = v; break; }
    }
    const build = async () => {
      const got = await hiddenSourceKeys(client, store, src, ctx).catch(() => ({ keys: [], complete: false }));
      const entry = { at: Date.now(), keys: got.keys, complete: got.complete };
      // A failed read never replaces a good copy.
      if (got.complete) await save(key, entry);
      return entry;
    };
    if (kept) {
      hideMemo.set(key, { at: now, keys: kept.keys, complete: true });
      if (now - Number(kept.at || 0) > HIDE_TTL_S * 1000) {
        const refresh = build().then((e) => { if (e.complete) hideMemo.set(key, { at: Date.now(), keys: e.keys, complete: true }); }).catch(() => {});
        if (ctx.background) ctx.background(refresh);
      }
      return kept.keys;
    }
    const entry = await build();
    hideMemo.set(key, { at: Date.now(), keys: entry.keys, complete: entry.complete });
    if (!entry.complete) incomplete = true;
    return entry.keys;
  }));
  const set = new Set(lists.flat());
  if (incomplete) set.incomplete = true;
  return set;
}
export function clearHiddenCache() {
  hideMemo.clear();
}

// The whole row in its order, ids only (its index, or a service's daily
// file): hidden titles are taken out before any card is read, so a page costs
// what it costs without hidden sections. null: not available (the row is then
// read page by page, fillPage).
async function orderedRow(store, def, kind, extra, ctx) {
  let src = null;
  if (kind === "home") {
    if (def.nuvio) {
      if (extra.search) return null;
      const options = discoverOptions(def.id);
      const option = extra.genre ? options.find((o) => o.label === extra.genre) : null;
      if (extra.genre && !option) return [];
      src = { key: def.regionScoped ? `pv/nuvio/regions/${ctx.region || DEFAULT_NUVIO_REGION}/${def.id}` : def.key, filter: option?.filter || {} };
    } else if (rowHasGenreFilter(def) && rowGenre(def.type, extra.genre)) return null;
    else if (def.kind === "provider") src = { key: def.key };
    else if (def.kind === "list" && !def.params?.strict) src = { type: def.type, params: def.params };
  } else if (kind === "discover") {
    const options = discoverOptions(def.id);
    const option = extra.genre ? options.find((o) => o.label === extra.genre) : (def.nuvio ? null : options[0]);
    if (def.nuvio) {
      if (extra.search || (extra.genre && !option)) return null;
      src = { key: def.regionScoped ? `pv/nuvio/regions/${ctx.region || DEFAULT_NUVIO_REGION}/${def.id}` : def.key, filter: option?.filter || {} };
    } else if (option?.kind === "provider") src = { key: option.key, filter: option.filter || {} };
    else if (option?.kind === "list" && !option.params?.strict) src = { type: def.type, params: option.params };
  }
  if (!src) return null;
  if (src.key) {
    const data = await loadAsset(src.key);
    const items = filterNuvioItems(data?.items, src.filter || {});
    if (!Array.isArray(data?.items)) return null;
    // Titles of the daily file CinemaBox no longer has (3.47.3): left out
    // before the page is cut, so pages stay full and the next one does not
    // start with a title already shown.
    const goneKey = `xgone:${src.key}`;
    const gone = new Set(((await store.get(goneKey).catch(() => null))?.ids || []).map(Number));
    const list = items.filter(([, id]) => (typeof id === "string" && /^tmdb:\d+$/.test(id)) || !gone.has(Number(id))).map(([t, id, , year, , backdrop, poster, title, overview, rating]) => {
      const tmdbOnly = typeof id === "string" && /^tmdb:\d+$/.test(id);
      const item = { id: tmdbOnly ? id : Number(id), type: t === "s" ? "SERIES" : "MOVIE" };
      if (tmdbOnly) {
        if (title) item.title = title;
        if (year) item.year = Number(year);
        if (overview) item.description = overview;
        if (Number(rating) > 0) item.rating = String(rating);
        const style = {};
        if (typeof poster === "string" && poster.startsWith("/")) style.image = "https://image.tmdb.org/t/p/w500" + poster;
        if (typeof backdrop === "string" && backdrop.startsWith("/")) style.background_image = "https://image.tmdb.org/t/p/w1280" + backdrop;
        if (Object.keys(style).length) item.style = style;
      }
      return item;
    });
    list.goneKey = goneKey;
    list.gone = gone;
    return list;
  }
  if (!ctx.fanout) return null;
  const got = await indexedIds({ store, fanout: ctx.fanout, background: ctx.background, type: src.type, params: src.params }).catch(() => null);
  if (!got) return null;
  const up = upstreamType(src.type);
  return [...got.ids].map((id) => ({ id, type: up, year: 0 }));
}

// A row read whole from a static daily file (streaming, world and Nuvio
// rows; Discover options of those), without a search.
function staticRow(def, kind, extra, ctx = {}) {
  if (ctx.directCatalog) return false;
  if (String(extra.search || "").trim()) return false;
  if (kind === "home") return Boolean(def.nuvio || def.kind === "provider");
  if (kind !== "discover") return false;
  if (def.nuvio) return true;
  const options = discoverOptions(def.id);
  const option = extra.genre ? options.find((o) => o.label === extra.genre) : options[0];
  return option?.kind === "provider";
}

// Titles of a daily file found gone: kept a day (the file is rebuilt daily).
const GONE_TTL = 86400;

// One page of an ordered whole list (static daily files): hidden and repeated
// titles out before the page is cut; the list is kept to cut it again.
function orderedPage(ordered, keep, skip, pageSize = PAGE_SIZE) {
  const list = dedupe(ordered.filter(keep));
  const page = list.slice(skip, skip + pageSize);
  if (ordered.goneKey) Object.assign(page, { goneKey: ordered.goneKey, gone: ordered.gone, list });
  return page;
}

// One page of a row without the hidden titles: the row is read from its start
// until the page is full, so pages stay full and do not repeat (very deep
// pages: the row's own page, filtered).
async function fillPage(fetchAt, skip, keep, client, ctx) {
  const start = skip >= HIDE_FILL_PAGES * PAGE_SIZE ? skip : 0;
  const kept = [];
  const cards = new Map();
  let objectForm = false;
  let complete = true;
  let provisional = false;
  let searchComplete = true;
  for (let s = start, n = 0; n < HIDE_FILL_PAGES; s += PAGE_SIZE, n++) {
    let got;
    try {
      got = await fetchAt(s);
    } catch (err) {
      // A later page that fails (budget, upstream): the page so far, briefly cached.
      if (!n) throw err;
      complete = false;
      provisional = true;
      break;
    }
    if (got.searchComplete === false) searchComplete = false;
    const r = got.result;
    let items = [];
    if (Array.isArray(r)) {
      items = r;
      if (r.provisional) provisional = true;
    } else if (r) {
      objectForm = true;
      items = r.raw || [];
      for (const [k, v] of r.cards || []) cards.set(k, v);
      if (r.complete === false) complete = false;
    }
    if (!items.length) break;
    for (const it of items) if (keep(it)) kept.push(it);
    if (start !== 0 || dedupe(kept).length >= skip + PAGE_SIZE) break;
  }
  const all = dedupe(kept);
  const raw = start === 0 ? all.slice(skip, skip + PAGE_SIZE) : all.slice(0, PAGE_SIZE);
  if (!objectForm) {
    if (provisional) raw.provisional = true;
    return { result: raw, searchComplete };
  }
  const missing = raw.filter((r) => !cards.has(Number(r.id)));
  if (missing.length) {
    const more = await loadCards(client, missing, ctx).catch(() => null);
    for (const [k, v] of more?.cards || []) cards.set(k, v);
    if (!more || more.complete === false) complete = false;
  }
  return { result: { raw, cards, complete: complete && !provisional }, searchComplete };
}

// Returns { kind, metas, complete } or null for an unknown catalog.
// complete = false when some cards could not be completed (short cache).
// ---- universal ids -----------------------------------------------------------
// Cards of titles with a verified TMDB/IMDb link are published under that id
// (ids.js), so subtitle addons and other sources work on them. The ids come
// from the identity registry (registry.js), read in internal invocations
// (LINK_BATCH titles each); titles the registry does not know yet (or knows
// from an old check) get their enrichment started in the background, bounded
// per request, and use the universal id from the next catalog refresh on.
// keys: [[type, cbxId], ...] -> { links: Map, stale: Set }. Never rejects.
async function loadLinks(keys, ctx) {
  const links = new Map();
  const stale = new Set();
  if (ctx.fanout) {
    const chunks = [];
    for (let i = 0; i < keys.length; i += LINK_BATCH) chunks.push(keys.slice(i, i + LINK_BATCH));
    await Promise.all(
      chunks.map(async (chunk) => {
        try {
          const res = await ctx.fanout(`/_cbx/links/${chunk.map(([t, n]) => `${t === "movie" ? "m" : "s"}${n}`).join(",")}.json`);
          const body = res && res.ok ? await res.json() : null;
          for (const [k, v] of Object.entries(body?.links || {})) links.set(k, v);
          for (const k of Array.isArray(body?.stale) ? body.stale : []) stale.add(k);
        } catch {
          // ids stay cbx_ for this page
        }
      }),
    );
  } else if (ctx.registry) {
    const got = await ctx.registry.ownedMany(keys);
    for (const [k, v] of got.links) links.set(k, v);
    for (const k of got.stale) stale.add(k);
    if (ctx.posterFetch) await annotateLinks(links, { registry: ctx.registry, fetchImpl: ctx.posterFetch }).catch(() => null);
  }
  return { links, stale };
}

const linkKeys = (metas) => {
  const keys = [];
  for (const m of metas) {
    const n = parseContentId(m.id);
    if (n) keys.push([m.type, n]);
  }
  return keys;
};

// preloaded: loadLinks result started earlier (search: in parallel with the cards).
async function applyLinks(metas, store, ctx, preloaded = null) {
  const keys = linkKeys(metas);
  if (!keys.length) return 0;
  const { links, stale } = preloaded ? await preloaded : await loadLinks(keys, ctx).catch(() => ({ links: new Map(), stale: new Set() }));
  const missing = [];
  const seen = new Set();
  let posterPending = 0;
  for (const m of metas) {
    const n = parseContentId(m.id);
    if (!n) continue;
    const key = `${m.type}:${n}`;
    const link = links.get(key);
    if (!link || stale.has(key)) missing.push([m.type, n]);
    // IMDb poster only where the source has an image (link.poster, posters.js);
    // otherwise the library poster stays. Unchecked ids: short page cache.
    if (link?.imdb) {
      if (!ctx.posterFetch || link.poster === true) applyImdbPoster(m, link.imdb);
      else if (link.poster === undefined) posterPending++;
    }
    const id = canonicalId(n, link);
    // One card per id (a stale link could repeat an id on the same page).
    m.id = seen.has(id) ? `cbx_${n}` : id;
    seen.add(m.id);
  }
  if (ctx.fanout && ctx.background) {
    for (const [t, n] of missing.slice(0, LINK_ENRICH_PER_PAGE)) {
      ctx.background(ctx.fanout(`/_cbx/enrich/${t}/${n}.json`).catch(() => null));
    }
  }
  // Titles the registry does not know yet (not "no match"): their link is
  // being made now, so the page is cached briefly and shows the tt id soon.
  // Same for posters not checked yet.
  return missing.length + posterPending;
}

export async function resolveCatalog(client, store, type, id, extra = {}, { fanout = null, background = null, linking = false, registry = null, posterFetch = null, tmdb = null, exclude = null, directCatalog = false } = {}) {
  const found = findCatalog(type, id);
  if (!found) return null;
  const skip = parseSkip(extra.skip);
  const { def } = found;
  const pageSize = def.nuvio ? DIRECT_CATALOG_PAGE_SIZE : PAGE_SIZE;
  const hide = exclude && exclude.size ? exclude : null;
  const keep = (r) => !hide || !hide.has(titleKey(r?.type, r?.id));
  const ctx = { fanout, background, registry, posterFetch, tmdb: (linking || directCatalog) ? tmdb : null, exclude: hide, directCatalog };
  // A home row with a search: the matching titles of that row (answered and
  // cached like a search).
  const rowSearch = found.kind === "home" && !def.nuvio && String(extra.search || "").trim() !== "";
  const kind = rowSearch ? "search" : found.kind;
  let result;
  let ordered0 = null;
  let searchComplete = true;
  // Whole lists (similar, my list, TMDB lists): hidden titles out, then the page.
  const onlyShown = (list) => {
    if (!hide) return list;
    const out = list.filter(keep);
    if (list.provisional) out.provisional = true;
    return out;
  };
  // One page of a paged catalog at a skip.
  const fetchAt = async (at) => {
    if (rowSearch) {
      const got = await sectionSearch(client, store, def, extra.search, at, ctx);
      return { result: got.raw, searchComplete: got.complete };
    }
    if (kind === "home") return { result: await homeCatalog(client, store, def, at, ctx, extra.genre, extra.search) };
    if (kind === "discover") return { result: await discoverCatalog(client, store, def, extra.genre, at, ctx, extra.search) };
    const got = await searchCatalog(client, store, def, extra.search, at, ctx);
    // Partial or empty search (a source failed): cached seconds, not minutes.
    return { result: got, searchComplete: !got?.provisional };
  };
  if (kind === "similar") {
    const got = await similarItems({ registry, tmdb, type, similar: extra.similar });
    result = onlyShown(got.raw);
    if (!got.complete) result.provisional = true;
  } else if (kind === "mylist") {
    result = onlyShown(def.items.map((x) => ({ id: x.id, type: upstreamType(x.type) }))).slice(skip, skip + PAGE_SIZE);
  } else if (kind === "tmdblist") {
    const got = await listItems({ registry, tmdb, listId: def.listId });
    result = onlyShown(got.raw).slice(skip, skip + PAGE_SIZE);
    if (!got.complete) result.provisional = true;
  } else if (hide && def.kind !== "tonight") {
    const ordered = rowSearch ? null : await orderedRow(store, def, kind, extra, ctx);
    // Repeated ids out before the page is cut (3.47.2): a title listed twice
    // in a daily file left page 1 one short and repeated it on page 2.
    if (ordered) result = orderedPage(ordered, keep, skip, pageSize);
    else ({ result, searchComplete = true } = await fillPage(fetchAt, skip, keep, client, ctx));
  } else if (staticRow(def, kind, extra, ctx) && (ordered0 = await orderedRow(store, def, kind, extra, ctx))?.goneKey) {
    result = orderedPage(ordered0, keep, skip, pageSize);
  } else {
    ({ result, searchComplete = true } = await fetchAt(skip));
  }

  let raw;
  let cards;
  let complete;
  let links = null;
  if (Array.isArray(result)) {
    raw = dedupe(result).slice(0, pageSize);
    // Ids are known: the universal ids are read in parallel with the cards.
    if (linking) {
      const keys = raw.map((it) => [addonType(it?.type), Number(it?.id)]).filter(([t, n]) => t && Number.isInteger(n) && n > 0);
      links = loadLinks(keys, ctx).catch(() => ({ links: new Map(), stale: new Set() }));
    }
    const loading = loadCards(client, raw, ctx);
    if (kind === "search" && ctx.fanout) {
      // Search answers fast: CinemaBox search results already carry the title,
      // poster and year. Cards that take longer finish in the background (their
      // batches are cached) and complete the next answer (short cache).
      const got = await withDeadline(loading.catch(() => null), SEARCH_CARDS_WAIT_MS);
      if (got) ({ cards, complete } = got);
      else {
        if (ctx.background) ctx.background(loading.catch(() => null));
        cards = new Map();
        complete = false;
      }
    } else ({ cards, complete } = await loading);
    if (result.goneKey) {
      // A title of the daily file CinemaBox reports as gone (or as the other
      // type): remembered for this file, and the page is cut again without it.
      const type0 = (r) => addonType(r?.type);
      const found = raw.filter((r) => { const c = cards.get(Number(r.id)); return c?.gone || (c?.type && c.type !== type0(r)); }).map((r) => Number(r.id));
      if (found.length) {
        const ids = [...new Set([...result.gone, ...found])];
        await store.put(result.goneKey, { ids }, GONE_TTL).catch(() => {});
        const drop = new Set(found);
        raw = dedupe(result.list.filter((r) => !drop.has(Number(r.id)))).slice(skip, skip + PAGE_SIZE);
        ({ cards, complete } = await loadCards(client, raw, ctx));
      }
    }
    if (result.provisional) complete = false;
  } else {
    ({ raw, cards, complete } = result);
  }
  if (!searchComplete) complete = false;
  // Strict genre row: a match whose details lack the genre is left out (as in
  // the row itself).
  if (rowSearch && def.params?.strict) raw = raw.filter((r) => { const card = cards.get(Number(r.id)); return !card || card.gone || cardHasGenre(card, def.params.genre); });
  // A partial page (3.47.6): Nuvio and Stremio ask for the next page at the
  // number of titles received, so a card left out in the middle (not loaded:
  // CinemaBox slow) made the next page repeat titles. The page now ends at the
  // first card that did not load; the next page starts there.
  if (!complete && kind !== "search") raw = loadedPrefix(raw, cards);
  const metas = toCatalogItems(raw, cards);
  // "ماذا أشاهد الليلة؟": every card says why it was chosen (tonight.js).
  if (def.kind === "tonight") {
    const reasons = new Map(raw.filter((r) => r.reason).map((r) => [Number(r.id), r.reason]));
    for (const m of metas) {
      const reason = reasons.get(Number(/(\d+)$/.exec(String(m.id || ""))?.[1]));
      if (reason) m.description = reason;
    }
  }
  // Similar titles: the CinemaBox id stays readable after linking (title.html).
  if (kind === "similar") for (const m of metas) if (parseContentId(m.id)) m.cinemaboxId = m.id;
  // Series by year (3.47.1): a card keeps the year it is listed under when its
  // run (TMDB) does not include that year (CinemaBox dates it a year apart).
  const listedYear = def.id === "cbx-browse-series-year" && /^\d{4}$/.test(String(extra.genre || "")) ? Number(extra.genre) : null;
  await applySeriesYears(metas, { year: listedYear });
  await applyFilledYears(metas);
  const unlinked = linking ? await applyLinks(metas, store, ctx, links) : 0;
  return { kind, metas, complete, searchComplete, linksPending: unlinked > 0 };
}

// The titles of a page up to the first one whose card did not load (titles
// CinemaBox reports as gone are left out, not a stop). The whole page when
// the first card is missing (an empty page would end the row).
export function loadedPrefix(raw, cards) {
  const list = Array.isArray(raw) ? raw : [];
  const at = list.findIndex((r) => {
    const card = cards instanceof Map ? cards.get(Number(r?.id)) : null;
    return !card?.gone && !toCatalogItem(r, card || null);
  });
  return at > 0 ? list.slice(0, at) : list;
}

// Cards CinemaBox gives no year (3.47.1): the TMDB release year of the
// linked title from the deployed data (searchdata.js), as on the title page.
export async function applyFilledYears(metas) {
  const missing = (metas || []).filter((m) => m && !m.releaseInfo && /^cbx_\d+$/.test(String(m.id || "")));
  if (!missing.length) return metas;
  const byType = new Map();
  for (const m of missing) {
    if (!byType.has(m.type)) byType.set(m.type, await filledYears(m.type).catch(() => null));
    const year = Number(byType.get(m.type)?.[String(m.id).slice(4)]);
    if (Number.isInteger(year) && year > 1900) m.releaseInfo = String(year);
  }
  return metas;
}

// Series cards show the years they ran ("2020 - 2026", "2020 - مستمر") from
// the daily /sd/spans data; cards without it keep their first year.
export async function applySeriesYears(metas, { year = null, now = new Date() } = {}) {
  await Promise.all((metas || []).map(async (m) => {
    if (m?.type !== "series") return;
    const id = /^cbx_(\d+)$/.exec(String(m.id || ""))?.[1];
    if (!id) return;
    let span = null;
    try { span = await seriesSpan(id); } catch { return; }
    if (!span) return;
    if (year) {
      const end = span[2] ? Math.max(Number(span[1]) || 0, now.getUTCFullYear()) : Number(span[1]) || Number(span[0]);
      if (!(Number(span[0]) <= year && year <= end)) return;
    }
    const label = seriesYears(span[0], span[1], span[2]);
    if (label) m.releaseInfo = label;
  }));
  return metas;
}
