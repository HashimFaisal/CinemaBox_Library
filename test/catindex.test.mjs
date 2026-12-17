// Catalog index: complete lists, release-year order, no duplicates / gone
// titles / short pages, mixed rows and the fixed home order.
import { test } from "node:test";
import { WORLD_SECTIONS } from "../src/worldsections.js";
import assert from "node:assert/strict";
import { createAddon, buildManifest } from "../src/addon.js";
import { HOME_CATALOGS } from "../src/config.js";
import { indexKey, indexedIds, lookupList, newestFirst, orderEntries } from "../src/catindex.js";
import { memoryStore } from "../src/store.js";

const ms = (y) => String(Date.UTC(y, 5, 1));

// lists: { "SERIES|c34": [items...] } key: type|parts, parts = category (c34),
// genre (gHorror), sort other than release date (views / created_at), joined
// with "|" in that order; "all" when none: "MOVIE|c24|gComedy", "MOVIE|gHorror|views".
// details: { id: { type, year (null = date 0), gone } }
function upstream(lists, details, { flaky = new Set() } = {}) {
  const calls = [];
  const failedOnce = new Set();
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    calls.push(path);
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("x", { status: 404 });
    let body;
    if (path.startsWith("search?")) {
      const p = new URLSearchParams(path.slice(7));
      const parts = [p.get("category_id") && `c${p.get("category_id")}`, p.get("genre") && `g${p.get("genre")}`, p.get("sort") !== "release_date" && p.get("sort")].filter(Boolean);
      const key = `${p.get("type")}|${parts.length ? parts.join("|") : "all"}`;
      const list = lists[key] || [];
      const size = Number(p.get("page_size"));
      const page = Number(p.get("page_number"));
      body = { pagination: { current_page: page, total_pages: Math.ceil(list.length / size) }, results: list.slice((page - 1) * size, page * size) };
    } else {
      const m = /^shows\/shows\/dynamic\/(\d+)$/.exec(path);
      const d = m && details[m[1]];
      if (m && flaky.has(Number(m[1])) && !failedOnce.has(m[1])) {
        failedOnce.add(m[1]);
        return new Response("busy", { status: 503 });
      }
      if (!d || d.gone) return new Response(JSON.stringify({ message: "show not exist" }), { status: 400 });
      body = { post_info: { id: Number(m[1]), type: d.type, title: `T${m[1]}`, release_date: d.year ? ms(d.year) : "0" }, sections: [] };
    }
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { fetchImpl, calls };
}

function addonFor(up) {
  let addon;
  addon = createAddon({ fetchImpl: up.fetchImpl, store: memoryStore(), selfFetch: (req) => addon.handle(req) });
  return addon;
}

async function allPages(addon, type, id, extra = "") {
  const pages = [];
  for (let skip = 0; skip < 100000; ) {
    const res = await addon.handle(new Request(`https://x.dev/catalog/${type}/${id}/${extra}skip=${skip}.json`));
    const { metas } = await res.json();
    if (!metas.length) break;
    pages.push(metas);
    skip += metas.length;
  }
  return pages;
}

// 2600 Arabic series (more than the former 2500 limit). CinemaBox order:
// dated titles newest first, then titles without a list year (1900), 40 of
// which have a real date in their details, plus epoch-dated titles, one
// duplicate across pages and two titles CinemaBox reports as gone.
function arabicSeries() {
  const list = [];
  const details = {};
  let id = 1;
  for (let i = 0; i < 2500; i++, id++) {
    const y = 2026 - Math.floor(i / 100);
    list.push({ id, type: "SERIES", title: `S${id}`, year: y });
    details[id] = { type: "SERIES", year: y };
  }
  for (let i = 0; i < 100; i++, id++) {
    list.push({ id, type: "SERIES", title: `S${id}`, year: 1900 });
    // 40 with a real date in the details, 5 epoch (1970 / date 0), rest unknown
    details[id] = { type: "SERIES", year: i < 40 ? 2026 - (i % 5) : null };
  }
  for (let i = 0; i < 5; i++, id++) {
    list.push({ id, type: "SERIES", title: `S${id}`, year: 1970 });
    details[id] = { type: "SERIES", year: null };
  }
  list.splice(150, 0, { ...list[120] }); // duplicate on another page
  details[7].gone = true;
  details[2550].gone = true;
  return { list, details };
}

test("orderEntries: newest year first, misplaced dated titles merged, unknown last", () => {
  const out = orderEntries([[1, 2026], [2, 2025], [3, 0], [4, 2026], [5, 2024], [6, 0], [7, 2025]]);
  assert.deepEqual(out.map((e) => e[0]), [1, 4, 2, 7, 5, 3, 6]);
});

test("a category row lists every title once, newest release year first, in full pages", async () => {
  const { list, details } = arabicSeries();
  const addon = addonFor(upstream({ "SERIES|c34": list }, details));
  const pages = await allPages(addon, "series", "cbx-series-arabic");
  const metas = pages.flat();
  const ids = metas.map((m) => m.id);
  // 2605 unique titles, 2 gone
  assert.equal(new Set(ids).size, ids.length, "duplicates between pages");
  assert.equal(ids.length, 2605 - 2);
  assert.ok(!ids.includes("cbx_7") && !ids.includes("cbx_2550"));
  // every page full except the last one
  for (const page of pages.slice(0, -1)) assert.equal(page.length, 50);
  // years never go up; titles without a year are at the end
  const years = metas.map((m) => Number(m.releaseInfo) || 0);
  const firstUnknown = years.indexOf(0);
  assert.ok(firstUnknown > 0);
  assert.ok(years.slice(firstUnknown).every((y) => y === 0), "dated title after the unknown-year block");
  for (let i = 1; i < firstUnknown; i++) assert.ok(years[i] <= years[i - 1], `order broken at ${i}`);
  // the details year is used for titles without a list year, and shown
  const fromDetails = metas.find((m) => m.id === "cbx_2501");
  assert.equal(fromDetails.releaseInfo, "2026");
  assert.ok(ids.indexOf("cbx_2501") < ids.indexOf("cbx_101"), "2026 title from the details is with the 2026 titles");
  // no fake 1970
  assert.ok(!metas.some((m) => m.releaseInfo === "1970"));
  assert.equal(years.filter((y) => y === 0).length, 60 - 1 + 5);
});

test("index summary reports the CinemaBox totals for comparison", async () => {
  const { list, details } = arabicSeries();
  const addon = addonFor(upstream({ "SERIES|c34": list }, details));
  const res = await addon.handle(new Request("https://x.dev/_cbx/ixinfo/series/c34.json"));
  const { head } = await res.json();
  assert.equal(head.sourceItems, list.length);
  assert.equal(head.duplicates, 1);
  // the gone title without a list year is found while confirming its year
  // the dated gone title is found too: its year holds titles placed from the
  // details, so the release dates of that year are read (orderByDate)
  assert.equal(head.gone, 2);
  assert.equal(head.count, 2603);
  assert.equal(head.complete, true);
  assert.equal(head.sourceTotalPages, Math.ceil(list.length / 100));
});

test("home rows follow the designed order, grouped by purpose", () => {
  const order = [
    "cbx-tonight", "cbx-on-netflix", "cbx-on-shahid",
    "cbx-trending", "cbx-recently-added", "cbx-latest-movies", "cbx-latest-series",
    "cbx-new-episodes", "cbx-coming-episodes",
    "cbx-series-arabic", "cbx-ramadan", "cbx-movies-arabic", "cbx-arabic-comedy",
    "cbx-series-turkish", "cbx-series-asian", "cbx-movies-indian",
    ...WORLD_SECTIONS.movie.map((s) => `cbx-world-movie-${s.key}`),
    ...WORLD_SECTIONS.series.map((s) => `cbx-world-series-${s.key}`),
    "cbx-anime", "cbx-movies-animation", "cbx-cartoon",
    "cbx-col-marvel", "cbx-top-imdb-movies", "cbx-top-imdb-series", "cbx-documentaries", "cbx-tv-shows",
  ];
  assert.deepEqual(HOME_CATALOGS.map((c) => c.id), order);
  const manifest = buildManifest();
  assert.deepEqual(manifest.catalogs.slice(0, order.length).map((c) => c.id), order);
  // every list row is indexable under its own key
  const keys = new Set();
  for (const c of HOME_CATALOGS) {
    for (const src of c.kind === "mixed" ? c.sources : c.kind === "list" ? [{ type: c.type, params: c.params }] : []) {
      const key = indexKey(src.params);
      assert.ok(lookupList(src.type, key), `${c.id}: ${src.type}/${key} not indexable`);
      keys.add(`${src.type}/${key}`);
    }
  }
  assert.ok(keys.has("movie/c24.gComedy") && keys.has("series/screated_at.p3.n"));
});

test("newestFirst: year descending, list order kept inside a year, unknown last", () => {
  assert.deepEqual(newestFirst([[1, 2025], [2, 2026], [3, 0], [4, 2025], [5, 2026]]), [[2, 2026], [5, 2026], [1, 2025], [4, 2025], [3, 0]]);
});

test("index keys", () => {
  assert.equal(indexKey({}), "all");
  assert.equal(indexKey({ categoryId: 34 }), "c34");
  assert.equal(indexKey({ genre: "Horror", strict: true }), "gHorror.x");
  assert.equal(indexKey({ strict: true }), "all");
  assert.equal(indexKey({ genre: "Martial Arts" }), "gMartialArts");
  assert.equal(indexKey({ categoryId: 24, genre: "Comedy" }), "c24.gComedy");
  assert.equal(indexKey({ sort: "views", pages: 10, years: 2 }), "sviews.p10.w2");
  assert.equal(indexKey({ sort: "views", pages: 10, years: 2, newest: true }), "sviews.p10.w2.n");
  assert.equal(indexKey({ newest: true }), "all", "release-date lists are newest first already");
  assert.equal(indexKey({ sort: "release_date" }), "all");
  for (const type of ["movie", "series"]) {
    assert.ok(lookupList(type, "screated_at.p50"), `${type}: expanded recent backfill list is indexable`);
    assert.ok(lookupList(type, "sviews.p50"), `${type}: expanded popular backfill list is indexable`);
  }
});

test("documentaries mix movies and series by release year without duplicates", async () => {
  const movies = Array.from({ length: 120 }, (_, i) => ({ id: 10000 + i, type: "MOVIE", title: `M${i}`, year: 2026 - Math.floor(i / 30) }));
  const series = Array.from({ length: 60 }, (_, i) => ({ id: 20000 + i, type: "SERIES", title: `S${i}`, year: 2026 - Math.floor(i / 15) }));
  const details = {};
  for (const m of movies) details[m.id] = { type: "MOVIE", year: m.year };
  for (const s of series) details[s.id] = { type: "SERIES", year: s.year };
  const addon = addonFor(upstream({ "MOVIE|c44": movies, "SERIES|c44": series }, details));
  const pages = await allPages(addon, "movie", "cbx-documentaries");
  const metas = pages.flat();
  assert.equal(metas.length, 180);
  assert.equal(new Set(metas.map((m) => m.id)).size, 180);
  const years = metas.map((m) => Number(m.releaseInfo));
  for (let i = 1; i < years.length; i++) assert.ok(years[i] <= years[i - 1]);
  // both types inside the first page
  assert.ok(pages[0].some((m) => m.type === "movie") && pages[0].some((m) => m.type === "series"));
});

test("a new title appears in every row it belongs to", async () => {
  const fresh = { id: 99, type: "MOVIE", title: "New horror", year: 2026 };
  const lists = { "MOVIE|all": [fresh], "MOVIE|gHorror|views": [fresh], "SERIES|all": [], "MOVIE|views": [fresh], "SERIES|views": [], "MOVIE|created_at": [fresh], "SERIES|created_at": [] };
  const addon = addonFor(upstream(lists, { 99: { type: "MOVIE", year: 2026 } }));
  for (const [type, id] of [["movie", "cbx-trending"], ["movie", "cbx-recently-added"], ["movie", "cbx-latest-movies"]]) {
    const res = await addon.handle(new Request(`https://x.dev/catalog/${type}/${id}.json`));
    const { metas } = await res.json();
    assert.deepEqual(metas.map((m) => m.id), ["cbx_99"], id);
  }
});

test("trending: newest year first, views order inside a year, only recent releases", async () => {
  const year = new Date().getUTCFullYear();
  // Most viewed first: last year's hit (3) outranks this year's titles (5, 1).
  const views = [
    { id: 3, type: "MOVIE", title: "c", year: year - 1 },
    { id: 5, type: "MOVIE", title: "e", year },
    { id: 2, type: "MOVIE", title: "b", year: 1999 },
    { id: 6, type: "MOVIE", title: "f", year: year - 1 },
    { id: 1, type: "MOVIE", title: "a", year },
  ];
  const sviews = [{ id: 4, type: "SERIES", title: "d", year }];
  const details = { 1: { type: "MOVIE", year }, 2: { type: "MOVIE", year: 1999 }, 3: { type: "MOVIE", year: year - 1 }, 4: { type: "SERIES", year }, 5: { type: "MOVIE", year }, 6: { type: "MOVIE", year: year - 1 } };
  const addon = addonFor(upstream({ "MOVIE|views": views, "SERIES|views": sviews }, details));
  const res = await addon.handle(new Request("https://x.dev/catalog/movie/cbx-trending.json"));
  const ids = (await res.json()).metas.map((m) => m.id);
  assert.deepEqual(ids.filter((x) => x !== "cbx_4"), ["cbx_5", "cbx_1", "cbx_3", "cbx_6"]);
  assert.ok(ids.includes("cbx_4"));
});

test("a card that fails once is read again: the page stays full", async () => {
  const list = Array.from({ length: 120 }, (_, i) => ({ id: 500 + i, type: "MOVIE", title: `M${i}`, year: 2026 - Math.floor(i / 10) }));
  const details = Object.fromEntries(list.map((m) => [m.id, { type: "MOVIE", year: m.year }]));
  // a series listed in a movie category opens to nothing: skipped, page still full
  details[530] = { type: "SERIES", year: 2024 };
  const addon = addonFor(upstream({ "MOVIE|c28": list }, details, { flaky: new Set([510, 560]) }));
  const pages = await allPages(addon, "movie", "cbx-browse-movies-origin", `genre=${encodeURIComponent("كورية وآسيوية")}&`);
  assert.deepEqual(pages.map((p) => p.length), [50, 50, 19]);
  const ids = pages.flat().map((m) => m.id);
  assert.equal(new Set(ids).size, 119);
  assert.ok(ids.includes("cbx_510") && ids.includes("cbx_560") && !ids.includes("cbx_530"));
});

test("indexYears: titles a batch missed are asked again in small batches, within the subrequest budget", async () => {
  const { indexYears: iy } = await import("../src/catindex.js");
  const calls = [];
  const fanout = async (path) => {
    const ids = path.match(/cards\/([\d,]+)\.json/)[1].split(",").map(Number);
    calls.push(ids.length);
    const first = calls.length === 1;
    const cards = {};
    for (const id of ids) if (!(first && id % 2)) cards[id] = { year: "2020" };
    return new Response(JSON.stringify({ cards, complete: !first }), { status: 200 });
  };
  const ids = Array.from({ length: 20 }, (_, i) => i + 1);
  const r = await iy(null, fanout, ids);
  assert.equal(r.complete, true);
  assert.equal(Object.keys(r.years).length, 20);
  assert.equal(calls[0], 20);
  assert.ok(calls.slice(1).every((n) => n <= 5));

  // 48 batches already used: no budget left for retries, the build stays partial.
  calls.length = 0;
  const many = Array.from({ length: 48 * 20 }, (_, i) => i + 1);
  const fan2 = async (path) => {
    const list = path.match(/cards\/([\d,]+)\.json/)[1].split(",").map(Number);
    calls.push(list.length);
    const cards = {};
    for (const id of list) if (id !== 7) cards[id] = { year: "2020" };
    return new Response(JSON.stringify({ cards, complete: !list.includes(7) }), { status: 200 });
  };
  const r2 = await iy(null, fan2, many);
  assert.equal(r2.complete, false);
  assert.equal(calls.length, 48);
});


test("search membership never waits 25 seconds for a cold index", async () => {
  const store = memoryStore();
  const def = HOME_CATALOGS.find((row) => row.id === "cbx-movies-arabic");
  const calls = [];
  const background = [];
  const started = Date.now();
  const ids = await indexedIds({
    store,
    type: def.type,
    params: def.params,
    waitForIndex: false,
    fanout: (path) => {
      calls.push(path);
      return new Promise(() => {});
    },
    background: (promise) => background.push(promise),
  });
  assert.equal(ids, null, "a cold index falls back to CinemaBox search results");
  assert.ok(Date.now() - started < 1000, "search does not wait for the index timeout");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("/_cbx/index/movie/"));
  assert.equal(background.length, 1, "the index is still requested in the background");
  const second = await indexedIds({
    store,
    type: def.type,
    params: def.params,
    waitForIndex: false,
    fanout: (path) => {
      calls.push(path);
      return new Promise(() => {});
    },
    background: (promise) => background.push(promise),
  });
  assert.equal(second, null);
  assert.equal(calls.length, 1, "concurrent searches share one index warmup");
  assert.equal(background.length, 1);
});
