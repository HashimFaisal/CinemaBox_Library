// Catalog index: the complete, cleaned and ordered list of one CinemaBox list
// (a category, a genre or the "latest" list of a type).
//
// Why: CinemaBox's /search?sort=release_date orders by the release date it has
// in the list, but many titles (mostly series) have no date in the list while
// their details carry one, and some titles are duplicated or reported as gone.
// Serving every page straight from CinemaBox therefore left dated titles at the
// end of the row (after the undated ones), produced short pages and duplicates
// between pages. The index reads the whole list once, completes the missing
// years from the details of the same title, removes duplicates and gone titles
// and orders everything newest release year first (unknown years last). Pages
// are then exact slices of the index.
//
// Work is split over internal invocations (each with its own subrequest budget):
//   /_cbx/index/{type}/{key}.json?seg=a,b   build (or reuse) + return header and segments
//   /_cbx/ixpages/{type}/{key}/{from}-{to}.json   read upstream pages from..to
//   /_cbx/ixyears/{type}/{id,id,...}.json         years / gone flags from the details
//   /_cbx/ixinfo/{type}/{key}.json               header only (audit)

import { filledYears } from "./searchdata.js";
import { CARD_BATCH, cardHasGenre, DISCOVER_CATALOGS, DISCOVER_OPTIONS, GENRE_GAP, HOME_CATALOGS, INDEX, PAGE_SIZE } from "./config.js";
import { cardsBatch } from "./cards.js";
import { addonType, upstreamType } from "./mappers.js";
import { storeParts } from "./store.js";
import { globalBuilt, readGlobal, writeGlobal } from "./ixglobal.js";

// ix4 (3.4.0): genre lists completed with the recently added titles (GENRE_GAP).
// ix5 (3.4.3): verified CinemaBox genre names in the details (GENRE_DETAILS).
// ix6 (3.5.0): entries carry the release date ([id, year, releasedMs]); every
//   release-ordered list (and the "newest" ranked rows) is ordered by the full
//   release date from the details, not only by year.
const V = "ix7";

// ---- keys ---------------------------------------------------------------------

// params (config.js): { categoryId?, genre?, sort?, pages?, years? }
//   {}                                  -> "all"
//   { categoryId: 34 }                  -> "c34"
//   { genre: "Horror" }                 -> "gHorror"
//   { categoryId: 24, genre: "Comedy" } -> "c24.gComedy"
//   { genre: "Horror", strict: true }   -> "gHorror.x"
//   { sort: "views", pages: 10, years: 2 } -> "sviews.p10.w2"
//   { sort: "views", pages: 10, years: 2, newest: true } -> "sviews.p10.w2.n"
export function indexKey(params = {}) {
  const parts = [];
  if (params.categoryId !== undefined && params.categoryId !== null) parts.push(`c${Number(params.categoryId)}`);
  if (params.genre) parts.push(`g${String(params.genre).replace(/[^A-Za-z0-9-]/g, "")}`);
  // Strict genre list: its own index (positions of titles whose details lack
  // the genre are skipped there, not in the plain genre list).
  if (params.genre && params.strict) parts.push("x");
  if (params.sort && params.sort !== "release_date") parts.push(`s${String(params.sort).replace(/[^a-z_]/g, "")}`);
  if (params.pages) parts.push(`p${Number(params.pages)}`);
  if (params.years) parts.push(`w${Number(params.years)}`);
  if (params.newest && isRanked(params)) parts.push("n");
  return parts.length ? parts.join(".") : "all";
}

// Ranked lists keep CinemaBox's order (views, date added); the others are
// ordered newest release year first.
export const isRanked = (params = {}) => Boolean(params.sort && params.sort !== "release_date");

// Lists that may be indexed: every list used by a home row or a browse option,
// plus the release-date list of each type (year filter). Collections and
// search are not indexed.
function indexableLists() {
  const out = new Map();
  const add = (type, params) => out.set(`${type}/${indexKey(params)}`, { type, params });
  for (const c of HOME_CATALOGS) {
    if (c.kind === "mixed") for (const src of c.sources) add(src.type, src.params);
    else if (c.kind === "list") add(c.type, c.params);
  }
  for (const c of DISCOVER_CATALOGS) {
    for (const o of DISCOVER_OPTIONS[c.id] || []) if (o.kind === "list") add(c.type, o.params);
  }
  for (const type of ["movie", "series"]) {
    add(type, {});
    // Registry backfill scans wider ranked lists before the full library:
    // the newest and most-viewed 5,000 titles get linked promptly.
    add(type, { sort: "created_at", pages: 50 });
    add(type, { sort: "views", pages: 50 });
  }
  // Recently added list read by every genre list (see genreGap).
  for (const { type, params } of [...out.values()]) if (params.genre) add(type, gapParams(params));
  return out;
}
// Recently added list of the same type (and category) as a genre list.
export const gapParams = (params) => ({
  ...(params.categoryId !== undefined && params.categoryId !== null ? { categoryId: params.categoryId } : {}),
  sort: "created_at",
});
const LISTS = indexableLists();

export function lookupList(type, key) {
  return LISTS.get(`${type}/${key}`) || null;
}

export function allLists() {
  return [...LISTS.values()];
}

const searchParams = (type, params, page) => ({
  type: upstreamType(type),
  sort: params.sort || "release_date",
  ...(params.categoryId !== undefined ? { categoryId: params.categoryId } : {}),
  ...(params.genre ? { genre: params.genre } : {}),
  page,
  pageSize: INDEX.pageSize,
});

// Year as listed by CinemaBox; 0 = unknown (1900 placeholder, missing, invalid).
export function listYear(value) {
  const y = Number(value);
  return Number.isInteger(y) && y > 1900 && y <= 2100 ? y : 0;
}

// List years that must be confirmed from the details: unknown, the epoch year
// (CinemaBox stores date 0 for undated titles) and impossible future years.
const needsDetails = (year, now) => year === 0 || year === 1970 || year > now + 1;

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// ---- children -----------------------------------------------------------------

// Reads upstream pages from..to. Stops at the first empty page (end of list).
// Returns { ids, years, raw, end, totalPages, complete }.
export async function indexPages(client, type, params, from, to) {
  const pages = [];
  for (let p = from; p <= to; p++) pages.push(p);
  const results = await mapLimit(pages, INDEX.pageConcurrency, async (page) => {
    try {
      return { data: await client.search(searchParams(type, params, page)) };
    } catch (err) {
      return { error: String(err?.message || err) };
    }
  });
  const out = { ids: [], years: [], raw: 0, end: false, totalPages: null, complete: true };
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const page = pages[i];
    if (r.error) {
      out.complete = false;
      break;
    }
    const total = Number(r.data?.pagination?.total_pages);
    if (Number.isFinite(total)) out.totalPages = total;
    const list = Array.isArray(r.data?.results) ? r.data.results : [];
    if (!list.length) {
      out.end = true;
      // An empty first page is a valid empty list only when CinemaBox
      // explicitly reports zero pages. Missing/contradictory pagination on
      // page 1 is an upstream shape/outage error, not a complete empty index.
      if (page === 1 && !(Number.isFinite(total) && total === 0)) out.complete = false;
      break;
    }
    out.raw += list.length;
    for (const item of list) {
      if (addonType(item?.type) !== type) continue;
      const id = Number(item?.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      out.ids.push(id);
      out.years.push(listYear(item?.year));
    }
  }
  return out;
}

// Years (0 = unknown) and gone flags of titles, from their details records.
// Uses the cached card batches (/_cbx/cards) when fanout is available.
// withInfo: also returns info { id: { g: genres, v: views, r: released ms } }.
const RETRY_BATCH = 5;
const RETRY_SUBREQUESTS = 48;

export async function indexYears(client, fanout, ids, { withInfo = false } = {}) {
  const years = {};
  const gone = [];
  const info = {};
  let complete = true;
  const take = (cards) => {
    for (const [id, card] of Object.entries(cards || {})) {
      if (!card || typeof card !== "object") continue;
      if (card.gone) gone.push(Number(id));
      else {
        years[id] = listYear(card.year);
        if (withInfo) info[id] = { g: Array.isArray(card.genres) ? card.genres : [], v: Number(card.views) || 0, r: Number(card.released) || 0 };
      }
    }
  };
  const batches = [];
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += CARD_BATCH) batches.push(sorted.slice(i, i + CARD_BATCH));
  if (fanout) {
    await mapLimit(batches, 10, async (batch) => {
      try {
        const res = await fanout(`/_cbx/cards/${batch.join(",")}.json`);
        const body = res && res.ok ? await res.json() : null;
        if (!body?.cards) {
          complete = false;
          return;
        }
        if (!body.complete) complete = false;
        take(body.cards);
      } catch {
        complete = false;
      }
    });
    // Titles a batch could not read (CinemaBox slow, a timeout): asked once
    // more in smaller batches (their own cached URLs), so a build does not end
    // partial (and start again minutes later) for a few slow details.
    // Within the subrequest budget of this invocation (Workers Free: 50).
    const slots = Math.max(0, RETRY_SUBREQUESTS - batches.length);
    const missing = sorted.filter((id) => !(String(id) in years) && !gone.includes(id)).slice(0, slots * RETRY_BATCH);
    if (missing.length) {
      const retry = [];
      for (let i = 0; i < missing.length; i += RETRY_BATCH) retry.push(missing.slice(i, i + RETRY_BATCH));
      await mapLimit(retry, 10, async (batch) => {
        try {
          const res = await fanout(`/_cbx/cards/${batch.join(",")}.json`);
          const body = res && res.ok ? await res.json() : null;
          if (body?.cards) take(body.cards);
        } catch {
          // still missing: the build stays partial
        }
      });
      complete = true;
    }
  } else {
    for (const batch of batches) {
      const r = await cardsBatch(client, batch);
      if (!r.complete) complete = false;
      take(r.cards);
    }
  }
  for (const id of sorted) if (!(String(id) in years) && !gone.includes(id)) complete = false;
  return withInfo ? { years, gone, info, complete } : { years, gone, complete };
}

// ---- ordering -----------------------------------------------------------------

// entries: [[id, year], ...] in CinemaBox order, already deduplicated.
// Returns the same entries ordered newest year first, unknown years last.
// CinemaBox order is kept inside a year (it is the release-date order).
// Linear for the (already ordered) bulk of the list.
export function orderEntries(entries, movedOut = null) {
  const body = [];
  const moved = [];
  const unknown = [];
  let floor = Infinity;
  for (const e of entries) {
    const y = e[1];
    if (!y) unknown.push(e);
    else if (y <= floor) {
      body.push(e);
      floor = y;
    } else {
      moved.push(e);
      if (movedOut) movedOut.add(e[0]);
    }
  }
  moved.sort((a, b) => b[1] - a[1]); // stable: CinemaBox order inside a year
  const out = new Array(body.length + moved.length);
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < body.length || j < moved.length) {
    if (j >= moved.length || (i < body.length && body[i][1] >= moved[j][1])) out[k++] = body[i++];
    else out[k++] = moved[j++];
  }
  return out.concat(unknown);
}

function yearRanges(entries) {
  const ranges = {};
  for (let i = 0; i < entries.length; i++) {
    const y = entries[i][1];
    if (!y) continue;
    if (!ranges[y]) ranges[y] = [i, 0];
    ranges[y][1]++;
  }
  return ranges;
}

// ---- store ----------------------------------------------------------------------

const headKey = (type, key) => `${V}:${type}:${key}:head`;
const kvHeadKey = (type, key) => `${V}:${type}:${key}:kvhead`;
const segKey = (type, key, built, n) => `${V}:${type}:${key}:${built}:${n}`;
const lockKey = (type, key) => `${V}:${type}:${key}:lock`;

// Redis-backed stores expose an atomic SET NX operation. This prevents two
// Vercel instances from rebuilding the same cold catalog simultaneously.
async function acquireLock(edge, key, ttl) {
  if (typeof edge.putIfAbsent === "function") return edge.putIfAbsent(key, Date.now(), ttl);
  if (await edge.get(key)) return false;
  await edge.put(key, Date.now(), ttl);
  return true;
}
async function releaseLock(edge, key) {
  if (typeof edge.delete === "function") return edge.delete(key);
  return edge.put(key, null, 60);
}
const dirtyKey = (type, key) => `${V}:${type}:${key}:dirty`;
// Recent builds of a list, newest first (stable pages, servedHead).
const histKey = (type, key) => `${V}:${type}:${key}:hist`;
// Positions (in one built index) of titles found gone while serving pages.
const holesKey = (type, key) => `${V}:${type}:${key}:holes`;
export const GONE_KEY = `${V}:gone`;

// Edge copy of a build (segments, header, recent builds).
async function writeEdge(store, head, segs) {
  const { edge } = storeParts(store);
  const ttl = head.complete ? INDEX.staleTtl : INDEX.partialTtl;
  await Promise.all(segs.map((seg, n) => edge.put(segKey(head.type, head.key, head.built, n), seg, ttl)));
  await edge.put(headKey(head.type, head.key), head, ttl);
  const hist = await edge.get(histKey(head.type, head.key)).catch(() => null);
  const kept = (Array.isArray(hist) ? hist : []).filter((h) => h && h.built !== head.built && Date.now() - Number(h.built) < INDEX.staleTtl * 1000);
  await edge.put(histKey(head.type, head.key), [head, ...kept].sort((a, b) => b.built - a.built).slice(0, INDEX.keepBuilds), INDEX.staleTtl);
}

async function writeIndex(store, head, entries) {
  const { edge, kv } = storeParts(store);
  const segs = [];
  for (let n = 0; n < head.segments; n++) segs.push(entries.slice(n * head.segSize, (n + 1) * head.segSize));
  await writeEdge(store, head, segs);
  // Global copy (D1): every data center reads it instead of rebuilding.
  if (head.complete) await writeGlobal(store, head, segs);
  if (INDEX.useKv && kv && kv !== edge && head.complete) {
    const old = await kv.get(kvHeadKey(head.type, head.key));
    if (!old || Date.now() - Number(old.built || 0) > INDEX.kvRefresh * 1000) {
      await Promise.all(segs.map((seg, n) => kv.put(segKey(head.type, head.key, head.built, n), seg, INDEX.kvTtl)));
      await kv.put(kvHeadKey(head.type, head.key), head, INDEX.kvTtl);
    }
  }
  return segs;
}

async function readSegment(store, head, n) {
  const { edge, kv } = storeParts(store);
  const k = segKey(head.type, head.key, head.built, n);
  let seg = await edge.get(k);
  if (!Array.isArray(seg) && kv && kv !== edge) seg = await kv.get(k);
  return Array.isArray(seg) ? seg : null;
}

// Ranked list shown newest first: release year descending, CinemaBox's order
// (most viewed) kept inside a year, unknown years last.
export function newestFirst(entries) {
  return entries
    .map((e, i) => [e, i])
    .sort((a, b) => (b[0][1] || 0) - (a[0][1] || 0) || a[1] - b[1])
    .map(([e]) => e);
}

// ---- genre gap ----------------------------------------------------------------

// Recently added titles (same type and category as the genre list) with an id
// above GENRE_GAP.fromId, read in rounds until the list goes below that id.
// Returns { ids, years, complete }.
async function gapRecent(client, fanout, type, params) {
  const rp = gapParams(params);
  const rkey = indexKey(rp);
  const ids = [];
  const years = [];
  let complete = true;
  let reached = false;
  for (let from = 1; from <= GENRE_GAP.maxPages && !reached; from += GENRE_GAP.pagesPerRound) {
    const to = Math.min(from + GENRE_GAP.pagesPerRound - 1, GENRE_GAP.maxPages);
    let part = null;
    if (!fanout) part = await indexPages(client, type, rp, from, to);
    else {
      try {
        const res = await fanout(`/_cbx/ixpages/${type}/${rkey}/${from}-${to}.json`);
        const body = res && res.ok ? await res.json() : null;
        if (body && Array.isArray(body.ids)) part = body;
      } catch {
        part = null;
      }
    }
    if (!part) return { ids, years, complete: false };
    for (let i = 0; i < part.ids.length; i++) {
      if (part.ids[i] > GENRE_GAP.fromId) {
        ids.push(part.ids[i]);
        years.push(part.years[i] || 0);
      } else reached = true;
    }
    if (!part.complete) return { ids, years, complete: false };
    if (part.end) reached = true;
  }
  return { ids, years, complete: complete && reached };
}

// Details records (years, gone, genres, views, release date) of ids, through
// the /_cbx/ixyears children. Ids are sorted ascending so the chunks (and the
// cached card batches inside them) stay the same while new titles are added.
async function gapInfo(client, fanout, type, ids) {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  const chunks = [];
  for (let i = 0; i < sorted.length; i += INDEX.idsPerYearChild) chunks.push(sorted.slice(i, i + INDEX.idsPerYearChild));
  const results = await mapLimit(chunks, INDEX.childConcurrency, async (chunk) => {
    if (!fanout) return indexYears(client, null, chunk, { withInfo: true });
    try {
      const res = await fanout(`/_cbx/ixyears/${type}/${chunk.join(",")}.json?info=1`);
      const body = res && res.ok ? await res.json() : null;
      return body && body.info ? body : { years: {}, gone: [], info: {}, complete: false };
    } catch {
      return { years: {}, gone: [], info: {}, complete: false };
    }
  });
  const out = { years: {}, gone: new Set(), info: {}, complete: true };
  for (const r of results) {
    if (!r.complete) out.complete = false;
    Object.assign(out.years, r.years);
    Object.assign(out.info, r.info);
    for (const id of r.gone || []) out.gone.add(Number(id));
  }
  return out;
}

// Completes a genre list with the recently added titles CinemaBox's genre
// filter does not list (GENRE_GAP): every title above fromId whose details
// genres include the list's genre is added. Their release dates (read with the
// details) are returned so the build places them by date (orderByDate).
async function genreGap({ client, fanout, type, params, entries, goneSet }) {
  const recent = await gapRecent(client, fanout, type, params);
  const listed = new Set(entries.map((e) => e[0]));
  const ids = recent.ids.filter((id) => !goneSet.has(id));
  const info = ids.length ? await gapInfo(client, fanout, type, ids) : { years: {}, gone: new Set(), info: {}, complete: true };
  const listYearOf = new Map(recent.ids.map((id, i) => [id, recent.years[i]]));
  const added = [];
  const dates = new Map();
  const views = new Map();
  for (const [id, rec] of Object.entries(info.info)) {
    dates.set(Number(id), Number(rec?.r) || 0);
    views.set(Number(id), Number(rec?.v) || 0);
  }
  for (const id of [...new Set(ids)].sort((a, b) => b - a)) {
    if (listed.has(id) || info.gone.has(id)) continue;
    const rec = info.info[id];
    if (!rec || !cardHasGenre({ genres: rec.g }, params.genre)) continue;
    added.push([id, info.years[id] || listYearOf.get(id) || 0]);
  }
  return { entries: entries.concat(added), added: added.length, ids: added.map((e) => e[0]), dates, views, complete: recent.complete && info.complete };
}

// ---- release dates ------------------------------------------------------------

// Orders the (contiguous) blocks of the given release years by release date,
// newest first. Titles of the block without a date (details carry none) follow
// the dated ones in their previous order. Every entry with a known date gets it
// as third element ([id, year, releasedMs]): mixed rows merge by it.
// views (optional, most viewed rows): equal dates, most viewed first.
export function orderByDate(entries, years, dates, views = null) {
  const viewsOf = (e) => (views ? Number(views.get(e[0])) || 0 : 0);
  const dateOf = (e) => Number(dates.get(e[0])) || 0;
  const out = entries.map((e) => (dateOf(e) ? [e[0], e[1], dateOf(e)] : [e[0], e[1]]));
  let i = 0;
  while (i < out.length) {
    const y = out[i][1];
    let j = i;
    while (j < out.length && out[j][1] === y) j++;
    if (y && years.has(y)) {
      const block = out.slice(i, j).map((e, n) => [e, n]);
      block.sort((a, b) => (b[0][2] || 0) - (a[0][2] || 0) || viewsOf(b[0]) - viewsOf(a[0]) || a[1] - b[1]);
      for (let n = 0; n < block.length; n++) out[i + n] = block[n][0];
    }
    i = j;
  }
  return out;
}

// Release dates of the titles of the years to order (newest years first, at
// most INDEX.maxDateIds details read per build; the details are the cached card
// batches). Returns { years: Set of years whose dates are complete, gone, complete }.
async function loadDates({ client, fanout, type, entries, years, dates, views }) {
  const byYear = new Map();
  for (const e of entries) {
    if (!e[1] || !years.has(e[1]) || dates.has(e[0])) continue;
    if (!byYear.has(e[1])) byYear.set(e[1], []);
    byYear.get(e[1]).push(e[0]);
  }
  const chosen = new Set();
  const need = [];
  for (const y of [...years].sort((a, b) => b - a)) {
    const ids = byYear.get(y) || [];
    if (need.length + ids.length > INDEX.maxDateIds) continue;
    need.push(...ids);
    chosen.add(y);
  }
  if (!need.length) return { years: chosen, gone: new Set(), complete: true };
  const got = await gapInfo(client, fanout, type, need);
  for (const id of need) {
    if (!got.info[id]) continue;
    dates.set(id, Number(got.info[id].r) || 0);
    views.set(id, Number(got.info[id].v) || 0);
  }
  return { years: chosen, gone: got.gone, complete: got.complete };
}

// ---- build ----------------------------------------------------------------------

// Runs in the /_cbx/index invocation. fanout runs the children as their own
// invocations; without fanout (tests) everything runs inline.
export async function buildIndex({ client, fanout, store, type, key, now = new Date() }) {
  const list = lookupList(type, key);
  if (!list) return null;
  const { params } = list;
  const year = now.getUTCFullYear();
  // Ranked lists (most viewed, recently added) keep CinemaBox's order and may
  // be limited to their first pages and to recent release years.
  const ranked = isRanked(params);
  const capped = Number(params.pages) > 0;
  const maxPages = capped ? Math.min(Number(params.pages), INDEX.maxPages) : INDEX.maxPages;
  const t0 = Date.now();

  const child = async (from, to) => {
    if (!fanout) return indexPages(client, type, params, from, to);
    try {
      const res = await fanout(`/_cbx/ixpages/${type}/${key}/${from}-${to}.json`);
      const body = res && res.ok ? await res.json() : null;
      return body && Array.isArray(body.ids) ? body : { ids: [], years: [], raw: 0, end: false, complete: false };
    } catch {
      return { ids: [], years: [], raw: 0, end: false, complete: false };
    }
  };

  // Page 1 tells the number of pages; the children read the rest in parallel.
  const first = await indexPages(client, type, params, 1, 1);
  if (!first.complete) return { head: null, entries: [], error: "upstream_unavailable" };
  const parts = [first];
  let complete = true;
  let end = first.end;
  const totalPages = first.totalPages;
  let nextPage = 2;
  // Read up to totalPages + 1 (one page past the announced end, to verify it),
  // then keep going in rounds while CinemaBox still returns items.
  let target = Number.isFinite(totalPages) && totalPages > 0 ? totalPages + 1 : INDEX.pagesPerChild;
  while (!end && complete && nextPage <= maxPages) {
    const ranges = [];
    for (let p = nextPage; p <= Math.min(target, maxPages); p += INDEX.pagesPerChild) {
      ranges.push([p, Math.min(p + INDEX.pagesPerChild - 1, target, maxPages)]);
    }
    if (!ranges.length) break;
    const got = await mapLimit(ranges, INDEX.childConcurrency, ([a, b]) => child(a, b));
    for (const g of got) {
      if (!g.complete) complete = false;
      parts.push(g);
      if (g.end) {
        end = true;
        break;
      }
    }
    nextPage = ranges[ranges.length - 1][1] + 1;
    target = nextPage + INDEX.pagesPerChild * INDEX.childConcurrency - 1;
  }
  if (!end && !(capped && nextPage > maxPages)) complete = false;

  // Concatenate in CinemaBox order and drop duplicates (first occurrence wins).
  let sourceItems = 0;
  let typed = 0;
  const seen = new Set();
  let entries = [];
  for (const part of parts) {
    sourceItems += Number(part.raw) || 0;
    for (let i = 0; i < part.ids.length; i++) {
      typed++;
      const id = part.ids[i];
      if (seen.has(id)) continue;
      seen.add(id);
      entries.push([id, part.years[i] || 0]);
    }
  }
  const duplicates = typed - entries.length;

  // Titles known to be gone (found while serving pages) are not listed.
  const goneList = (await store.get(GONE_KEY)) || [];
  const goneSet = new Set(Array.isArray(goneList) ? goneList : []);

  // Release dates known from the details read by this build (id -> ms), and
  // the titles not placed by CinemaBox's own release-date order (year from the
  // details, added from the recent list, listed out of order).
  const dates = new Map();
  const views = new Map();
  const inserted = new Set();

  // Confirm unknown / epoch / future years from the details.
  const verify = entries.filter((e) => needsDetails(e[1], year)).map((e) => e[0]);
  let verified = 0;
  if (verify.length) {
    const chunks = [];
    for (let i = 0; i < verify.length; i += INDEX.idsPerYearChild) chunks.push(verify.slice(i, i + INDEX.idsPerYearChild));
    const results = await mapLimit(chunks, INDEX.childConcurrency, async (ids) => {
      if (!fanout) return indexYears(client, null, ids, { withInfo: true });
      try {
        const res = await fanout(`/_cbx/ixyears/${type}/${ids.join(",")}.json?info=1`);
        const body = res && res.ok ? await res.json() : null;
        return body && body.years ? body : { years: {}, gone: [], complete: false };
      } catch {
        return { years: {}, gone: [], complete: false };
      }
    });
    const years = {};
    for (const r of results) {
      if (!r.complete) complete = false;
      Object.assign(years, r.years);
      for (const [id, rec] of Object.entries(r.info || {})) {
        dates.set(Number(id), Number(rec?.r) || 0);
        views.set(Number(id), Number(rec?.v) || 0);
      }
      for (const id of r.gone || []) goneSet.add(Number(id));
    }
    entries = entries.map((e) => {
      if (!needsDetails(e[1], year) || !(String(e[0]) in years)) return e;
      verified++;
      inserted.add(e[0]);
      return [e[0], years[e[0]] || 0];
    });
  }
  const before = entries.length;
  entries = entries.filter((e) => !goneSet.has(e[0]));
  let gone = before - entries.length;

  // Still undated (CinemaBox has no date, not even in the details): the TMDB
  // release year of the linked title, from the deployed data
  // (searchdata.js), so the title is placed by year instead of last.
  let filled = 0;
  const known = entries.some((e) => !e[1]) ? await filledYears(type).catch(() => null) : null;
  if (known) {
    entries = entries.map((e) => {
      const y = e[1] ? 0 : listYear(known[e[0]]);
      if (!y || y > year + 1) return e;
      filled++;
      inserted.add(e[0]);
      return [e[0], y];
    });
  }

  // Genre lists: add the recent titles CinemaBox's genre filter misses.
  let gapAdded = 0;
  if (params.genre) {
    const gap = await genreGap({ client, fanout, type, params, entries, goneSet });
    if (!gap.complete) complete = false;
    entries = gap.entries;
    gapAdded = gap.added;
    for (const id of gap.ids) inserted.add(id);
    for (const [id, d] of gap.dates) dates.set(id, d);
    for (const [id, v] of gap.views) views.set(id, v);
  }

  if (Number(params.years) > 0) {
    const from = year - Number(params.years) + 1;
    entries = entries.filter((e) => e[1] >= from && e[1] <= year + 1);
  }
  if (!ranked) entries = orderEntries(entries, inserted);
  else if (params.newest) entries = newestFirst(entries);
  // Release-date order inside each year. CinemaBox's release-date list is
  // already in date order, except for the titles placed by this build: the
  // years holding them are ordered by the release date of the details. Ranked
  // rows shown newest first (trending, most viewed, recently added) are ordered
  // by release date in every year.
  let dateYears = 0;
  if (!ranked || params.newest) {
    const want = new Set();
    for (const e of entries) if (e[1] && (ranked || inserted.has(e[0]))) want.add(e[1]);
    if (want.size) {
      const got = await loadDates({ client, fanout, type, entries, years: want, dates, views });
      if (!got.complete) complete = false;
      if (got.gone.size) {
        const n = entries.length;
        entries = entries.filter((e) => !got.gone.has(e[0]));
        gone += n - entries.length;
      }
      dateYears = got.years.size;
      entries = orderByDate(entries, got.years, dates, params.sort === "views" ? views : null);
    }
  }
  const head = {
    v: V,
    type,
    key,
    built: Date.now(),
    buildMs: Date.now() - t0,
    complete,
    count: entries.length,
    sourceTotalPages: Number.isFinite(totalPages) ? totalPages : null,
    sourcePageSize: INDEX.pageSize,
    sourceItems,
    typed,
    duplicates,
    gone,
    verified,
    filled,
    gapAdded,
    placed: inserted.size,
    dateYears,
    unknownYear: entries.filter((e) => !e[1]).length,
    segSize: INDEX.segmentSize,
    segments: Math.ceil(entries.length / INDEX.segmentSize),
    years: yearRanges(entries),
  };
  const segs = await writeIndex(store, head, entries);
  return { head, segs, entries };
}

// /_cbx/index handler: an index younger than INDEX.ttl is reused; otherwise it
// is built (one build per list at a time). Returns { head, segments: {n: seg} }.
// A data center without the index takes the global copy (D1) when there is
// one: served at once, rebuilt in the background when it is old.
export async function indexResponse({ client, fanout, store, type, key, want = [], force = false, background = null, publish = false }) {
  const { edge } = storeParts(store);
  let head = force ? null : await edge.get(headKey(type, key));
  let segs = null;
  let adopted = false;
  if (!head && !force) {
    const g = await readGlobal(store, V, type, key);
    if (g) {
      await writeEdge(store, g.head, g.segs);
      head = g.head;
      segs = g.segs;
      adopted = true;
    }
  }
  const fresh = head && Date.now() - Number(head.built) < (head.complete ? INDEX.ttl : INDEX.partialTtl) * 1000;
  if (!fresh && adopted && background) {
    const lock = lockKey(type, key);
    if (await acquireLock(edge, lock, INDEX.lockTtl)) {
      // Own invocation (own subrequest budget), like loadIndex's rebuilds.
      const refresh = fanout ? fanout(`/_cbx/index/${type}/${key}.json?force=1`) : buildIndex({ client, fanout, store, type, key });
      background(Promise.resolve(refresh).finally(() => releaseLock(edge, lock)));
    }
  } else if (!fresh) {
    const built = await buildIndex({ client, fanout, store, type, key });
    if (built?.head && (built.head.complete || !head)) {
      head = built.head;
      segs = built.segs;
    }
    await edge.put(lockKey(type, key), null, 60).catch(() => {});
  }
  if (!head) return null;
  // publish (warm-up after a deploy, scripts/warm-indexes.mjs): a complete
  // build found at this edge is copied to D1 when D1 has no newer one.
  let published = null;
  if (publish && head.complete) {
    const g = await globalBuilt(store, V, type, key);
    published = g !== null && g >= head.built;
    if (!published) {
      const all = [];
      for (let n = 0; n < head.segments; n++) all.push(segs ? segs[n] : await readSegment(store, head, n));
      if (all.every(Array.isArray)) published = await writeGlobal(store, head, all);
    }
  }
  const segments = {};
  for (const n of want) {
    if (!Number.isInteger(n) || n < 0 || n >= head.segments) continue;
    segments[n] = segs ? segs[n] : await readSegment(store, head, n);
  }
  return published === null ? { head, segments } : { head, segments, published };
}

// ---- serving --------------------------------------------------------------------

async function fetchIndex(fanout, type, key, want, timeoutMs) {
  let timer;
  try {
    const res = await Promise.race([
      fanout(`/_cbx/index/${type}/${key}.json?seg=${want.join(",")}`),
      new Promise((resolve) => (timer = setTimeout(() => resolve(null), timeoutMs))),
    ]);
    if (!res || !res.ok) return null;
    const body = await res.json();
    return body?.head ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Coalesce cold-index and missing-segment fetches across concurrent searches.
// The background invocation builds/warms the index; search itself never waits.
async function scheduleIndexFetch({ store, fanout, background, type, key, want }) {
  if (!background) return;
  const { edge } = storeParts(store);
  const lock = lockKey(type, key);
  if (!(await acquireLock(edge, lock, INDEX.lockTtl))) return;
  const pending = fanout(`/_cbx/index/${type}/${key}.json?seg=${want.join(",")}`)
    .catch(() => null)
    .finally(() => releaseLock(edge, lock).catch(() => {}));
  background(pending);
}

const segmentsFor = (from, to, size) => {
  const out = [];
  if (to <= from) return out;
  for (let n = Math.floor(from / size); n <= Math.floor((to - 1) / size); n++) out.push(n);
  return out;
};

// Positions [start, count] of one release year in an index; year 0 = the
// unknown-year titles at the end.
// year { before: Y } = every known year older than Y (contiguous, newest first).
function yearRange(head, year) {
  if (year === 0) return [head.count - (head.unknownYear || 0), head.unknownYear || 0];
  if (year && typeof year === "object" && Number.isFinite(Number(year.before))) {
    let start = Infinity;
    let end = -Infinity;
    for (const [y, r] of Object.entries(head.years || {})) {
      if (Number(y) > 0 && Number(y) < Number(year.before) && Array.isArray(r) && r[1] > 0) {
        start = Math.min(start, r[0]);
        end = Math.max(end, r[0] + r[1]);
      }
    }
    return Number.isFinite(start) ? [start, end - start] : null;
  }
  return head.years?.[year] || null;
}

// ---- stable pages -------------------------------------------------------------

// Start (ms) of the hour (INDEX.epoch) containing `now`, and seconds left in it.
export const epochStart = (now = Date.now()) => Math.floor(now / (INDEX.epoch * 1000)) * INDEX.epoch * 1000;
export const epochLeft = (now = Date.now()) => Math.max(1, Math.ceil((epochStart(now) + INDEX.epoch * 1000 - now) / 1000));

// Build served now: the newest one built before the current hour began
// (complete preferred). When every known build is from this hour (first build
// of the list), the oldest complete one of this hour, else the newest. Every
// page asked during one hour therefore comes from the same build.
export function servedHead(hist, newest, now = Date.now()) {
  const all = (Array.isArray(hist) && hist.length ? hist : [newest]).filter(Boolean);
  if (newest && !all.some((h) => h.built === newest.built)) all.unshift(newest);
  if (!all.length) return null;
  const start = epochStart(now);
  const byNewest = [...all].sort((a, b) => Number(b.built) - Number(a.built));
  const before = byNewest.filter((h) => Number(h.built) <= start);
  const pick = before.find((h) => h.complete !== false) || before[0];
  if (pick) return pick;
  return [...byNewest].reverse().find((h) => h.complete !== false) || byNewest[0];
}

// Header of an index (and the segments in `want`, when it had to be fetched).
// A stale index is still used while a rebuild runs in the background.
// Returns { head (served build), newest, segments }. newest: true -> the
// newest build (used when a segment of the served build is not available).
async function loadIndex({ store, fanout, background, type, key, want = [], newest: useNewest = false, waitMs = INDEX.waitMs }) {
  const { edge, kv } = storeParts(store);
  let head = await edge.get(headKey(type, key));
  if (!head) {
    if (waitMs <= 0) {
      await scheduleIndexFetch({ store, fanout, background, type, key, want });
      return null;
    }
    const got = await fetchIndex(fanout, type, key, want, waitMs);
    if (got) return { head: got.head, newest: got.head, segments: got.segments || {} };
    head = INDEX.useKv && kv && kv !== edge ? await kv.get(kvHeadKey(type, key)) : null;
    return head ? { head, newest: head, segments: {} } : null;
  }
  const age = Date.now() - Number(head.built);
  const stale = age > (head.complete ? INDEX.ttl : INDEX.partialTtl) * 1000;
  const dirty = age > INDEX.dirtyRebuildAfter * 1000 && (await edge.get(dirtyKey(type, key)));
  const lock = lockKey(type, key);
  if ((stale || dirty) && background && await acquireLock(edge, lock, INDEX.lockTtl)) {
    background(
      (async () => {
        try {
          if (dirty) await edge.put(dirtyKey(type, key), null, 60);
          await fanout(`/_cbx/index/${type}/${key}.json?force=${dirty ? 1 : 0}`);
        } finally {
          await releaseLock(edge, lock);
        }
      })(),
    );
  }
  if (useNewest) return { head, newest: head, segments: {} };
  const hist = await edge.get(histKey(type, key)).catch(() => null);
  return { head: servedHead(hist, head) || head, newest: head, segments: {} };
}

// Read an index range without making the search wait for missing segments.
// Search can use CinemaBox's matching titles while the missing index segments
// are fetched in the background; catalog browsing keeps the strict wait path.
async function readRangeNow({ store, fanout, background, type, key, head, segments }, from, to) {
  const numbers = segmentsFor(from, to, head.segSize);
  const loaded = await Promise.all(numbers.map(async (n) => [
    n,
    segments[n] || await readSegment(store, head, n),
  ]));
  const missing = loaded.filter(([, seg]) => !Array.isArray(seg)).map(([n]) => n);
  if (missing.length) {
    await scheduleIndexFetch({ store, fanout, background, type, key, want: missing });
    return null;
  }
  return loaded.flatMap(([n, seg]) => {
    const base = n * head.segSize;
    return seg.slice(Math.max(from, base) - base, Math.min(to, base + seg.length) - base);
  });
}

// Entries [from, to) of an index, or null when a segment is unavailable.
async function readRange({ store, fanout, type, key, head, segments }, from, to) {
  const out = [];
  for (const n of segmentsFor(from, to, head.segSize)) {
    let seg = segments[n] || (await readSegment(store, head, n));
    if (!seg) {
      const got = await fetchIndex(fanout, type, key, [n], INDEX.waitMs);
      if (!got || got.head.built !== head.built) return null;
      seg = got.segments?.[n];
    }
    if (!seg) return null;
    const base = n * head.segSize;
    for (let i = Math.max(from, base); i < Math.min(to, base + seg.length); i++) out.push(seg[i - base]);
  }
  return out;
}

// Entries [[id, year], ...] for one catalog page, or null when no index is
// available (the caller then serves the page straight from CinemaBox).
export async function indexedEntries(args) {
  const got = await indexedEntriesOf(args, false);
  // A segment of the served build is gone from this data center: newest build.
  return got === RETRY ? indexedEntriesOf(args, true).then((r) => (r === RETRY ? null : r)) : got;
}

const RETRY = Symbol("retry");

async function indexedEntriesOf({ store, fanout, background, type, params, skip, year = null, limit = PAGE_SIZE }, newest) {
  if (!fanout) return null;
  const key = indexKey(params);
  if (!lookupList(type, key)) return null;
  const want = year === null ? segmentsFor(skip, skip + limit, INDEX.segmentSize) : [];
  const ix = await loadIndex({ store, fanout, background: newest ? null : background, type, key, want, newest });
  if (!ix) return null;
  const { head } = ix;
  let start = 0;
  let end = head.count;
  if (year !== null) {
    const r = yearRange(head, year);
    if (!r) return { entries: [], head };
    [start, end] = [r[0], r[0] + r[1]];
  }
  // Titles found gone after the build are skipped by position, so that the
  // page stays full and the next page (skip + items returned) continues
  // exactly after it.
  const rec = await storeParts(store).edge.get(holesKey(type, key));
  const holes = rec && rec.built === head.built && Array.isArray(rec.pos) ? [...rec.pos].sort((a, b) => a - b) : [];
  let from = start + skip;
  for (const p of holes) if (p >= start && p <= from) from++;
  const extra = holes.filter((p) => p >= from).length;
  const to = Math.min(end, from + limit + extra);
  if (from >= to) return { entries: [], head };
  const raw = await readRange({ store, fanout, type, key, ...ix }, from, to);
  if (!raw) return !newest && ix.newest && ix.newest.built !== head.built ? RETRY : null;
  const skipSet = new Set(holes);
  const entries = [];
  const positions = [];
  for (let i = 0; i < raw.length && entries.length < limit; i++) {
    if (skipSet.has(from + i)) continue;
    entries.push(raw[i]);
    positions.push(from + i);
  }
  return { entries, positions, head };
}

// Remembers index positions of titles found gone (see indexedEntries).
export async function addHoles(store, type, params, head, positions) {
  const { edge } = storeParts(store);
  const key = indexKey(params);
  const rec = await edge.get(holesKey(type, key));
  const pos = new Set(rec && rec.built === head.built ? rec.pos : []);
  for (const p of positions) pos.add(p);
  await edge.put(holesKey(type, key), { built: head.built, pos: [...pos] }, INDEX.staleTtl);
}

// Merge of two blocks (entries ordered newest release first): the newer
// release date first; equal or unknown dates spread both lists evenly.
export function mergeByDate(a, b) {
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    let takeA;
    if (j >= b.length) takeA = true;
    else if (i >= a.length) takeA = false;
    else {
      const da = Number(a[i][2]) || 0;
      const db = Number(b[j][2]) || 0;
      takeA = da !== db ? da > db : i * b.length <= j * a.length;
    }
    out.push(takeA ? [a[i++], 0] : [b[j++], 1]);
  }
  return out;
}

// Rows that mix two lists (movies + series). mode "year": newest release year
// first, unknown years last; mode "rank": the two ranked lists as one block.
// Inside a block both lists are merged by release date (mergeByDate); a block
// larger than INDEX.mixMergeMax is spread evenly instead.
// Returns { entries: [[id, year, type], ...], complete } or null.
export async function mixedEntries(args) {
  const got = await mixedEntriesOf(args, false);
  return got === RETRY ? mixedEntriesOf(args, true).then((r) => (r === RETRY ? null : r)) : got;
}

async function mixedEntriesOf({ store, fanout, background, sources, mode, skip, limit = PAGE_SIZE }, newest) {
  if (!fanout) return null;
  const ixs = await Promise.all(
    sources.map(async ({ type, params }) => {
      const key = indexKey(params);
      if (!lookupList(type, key)) return null;
      const ix = await loadIndex({ store, fanout, background: newest ? null : background, type, key, newest });
      return ix ? { ...ix, type, key } : null;
    }),
  );
  if (ixs.some((ix) => !ix)) return null;
  const fail = () => (!newest && ixs.some((ix) => ix.newest && ix.newest.built !== ix.head.built) ? RETRY : null);
  // Blocks: per year (desc, then unknown) or one block per list order.
  let blocks;
  if (mode === "year") {
    const years = new Set();
    for (const ix of ixs) for (const y of Object.keys(ix.head.years || {})) years.add(Number(y));
    blocks = [...years].sort((a, b) => b - a).concat([0]).map((y) => ixs.map((ix) => yearRange(ix.head, y) || [0, 0]));
  } else {
    blocks = [ixs.map((ix) => [0, ix.head.count])];
  }
  const out = [];
  let pos = 0;
  const end = skip + limit;
  for (const ranges of blocks) {
    const [a, b] = [ranges[0][1], ranges[1][1]];
    const size = a + b;
    if (pos + size <= skip) {
      pos += size;
      continue;
    }
    const from = Math.max(0, skip - pos);
    const to = Math.min(size, end - pos);
    let picked;
    if (size <= INDEX.mixMergeMax) {
      const lists = await Promise.all(ixs.map((ix, s) => (ranges[s][1] ? readRange({ store, fanout, ...ix }, ranges[s][0], ranges[s][0] + ranges[s][1]) : [])));
      if (lists.some((l) => !l)) return fail();
      picked = mergeByDate(lists[0], lists[1]).slice(from, to);
    } else {
      // Even spread: positions from..to -> [source, index] picks.
      const picks = [];
      const countA = (k) => Math.floor((k * a) / size);
      for (let k = from; k < to; k++) {
        const ca = countA(k);
        if (countA(k + 1) > ca) picks.push([0, ranges[0][0] + ca]);
        else picks.push([1, ranges[1][0] + (k - ca)]);
      }
      const got = [];
      for (let s = 0; s < ixs.length; s++) {
        const idx = picks.filter((p) => p[0] === s).map((p) => p[1]);
        if (!idx.length) {
          got.push(new Map());
          continue;
        }
        const lo = Math.min(...idx);
        const hi = Math.max(...idx) + 1;
        const entries = await readRange({ store, fanout, ...ixs[s] }, lo, hi);
        if (!entries) return fail();
        got.push(new Map(entries.map((e, i) => [lo + i, e])));
      }
      picked = picks.map(([s, i]) => [got[s].get(i), s]).filter(([e]) => e);
    }
    for (const [e, s] of picked) out.push([e[0], e[1], ixs[s].type]);
    pos += size;
    if (pos >= end) break;
  }
  return { entries: out, complete: ixs.every((ix) => ix.head.complete !== false) };
}

// Titles found gone while serving a page: remembered globally and the lists
// that contain them are rebuilt (at most every INDEX.dirtyRebuildAfter).
export async function reportGone(store, type, params, ids) {
  if (!ids.length) return;
  const list = (await store.get(GONE_KEY)) || [];
  const set = new Set(Array.isArray(list) ? list : []);
  let added = false;
  for (const id of ids) if (!set.has(id)) (set.add(id), (added = true));
  if (added) await store.put(GONE_KEY, [...set].slice(-5000), 90 * 24 * 3600);
  const { edge } = storeParts(store);
  await edge.put(dirtyKey(type, indexKey(params)), true, INDEX.staleTtl);
}

// Every id of a list (search inside a home row, catalogs.js): the complete
// index without the titles found gone since it was built. null when no index
// is available (no internal invocations, or a segment could not be read).
export async function indexedIds({ store, fanout, background, type, params, waitForIndex = true }) {
  if (!fanout) return null;
  const key = indexKey(params);
  if (!lookupList(type, key)) return null;
  const waitMs = waitForIndex ? INDEX.waitMs : 0;
  let ix = await loadIndex({
    store, fanout, background, type, key,
    want: segmentsFor(0, INDEX.segmentSize, INDEX.segmentSize),
    waitMs,
  });
  if (!ix) return null;
  const read = (current) => current.head.count
    ? (waitForIndex
      ? readRange({ store, fanout, type, key, ...current }, 0, current.head.count)
      : readRangeNow({ store, fanout, background, type, key, ...current }, 0, current.head.count))
    : [];
  let raw = await read(ix);
  if (!raw && waitForIndex && ix.newest && ix.newest.built !== ix.head.built) {
    ix = await loadIndex({ store, fanout, background: null, type, key, newest: true });
    raw = ix?.head.count ? await readRange({ store, fanout, type, key, ...ix }, 0, ix.head.count) : ix ? [] : null;
  } else if (!raw && !waitForIndex && ix.newest && ix.newest.built !== ix.head.built) {
    ix = await loadIndex({ store, fanout, background, type, key, newest: true, waitMs: 0 });
    raw = ix ? await read(ix) : null;
  }
  if (!raw) return null;
  const { head } = ix;
  const rec = await storeParts(store).edge.get(holesKey(type, key));
  const holes = new Set(rec && rec.built === head.built && Array.isArray(rec.pos) ? rec.pos : []);
  const ids = new Set();
  raw.forEach((e, i) => {
    if (!holes.has(i)) ids.add(Number(e[0]));
  });
  return { ids, complete: head.complete !== false };
}
