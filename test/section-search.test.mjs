// Search inside every home row (optional "search" extra) and the horror
// series row: only titles of the row, the whole row (not only its first
// page), ranked rows limited to their own window, collections to their
// members, and the horror row newest release year first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon, buildManifest } from "../src/addon.js";
import { DISCOVER_CATALOGS, HOME_CATALOGS, rowHasGenreFilter, SEARCH_CATALOGS } from "../src/config.js";
import { memoryStore } from "../src/store.js";
import { indexKey } from "../src/catindex.js";

const ms = (y) => String(Date.UTC(y, 5, 1));

// lists: { "SERIES|c34": [...], "MOVIE|gHorror|views": [...] } (same keys as
// catindex.test.mjs); q filters by title (case-insensitive substring).
// collections: { 6: [...] }. details: { id: { type, year } }.
function upstream(lists, details, collections = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    calls.push(path);
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("x", { status: 404 });
    let body;
    const col = /^shows\/collections\/(\d+)\/more\?(.*)$/.exec(path);
    if (path.startsWith("search?")) {
      const p = new URLSearchParams(path.slice(7));
      const parts = [p.get("category_id") && `c${p.get("category_id")}`, p.get("genre") && `g${p.get("genre")}`, p.get("sort") && p.get("sort") !== "release_date" && p.get("sort")].filter(Boolean);
      const key = `${p.get("type")}|${parts.length ? parts.join("|") : "all"}`;
      const q = (p.get("q") || "").toLowerCase();
      const list = (lists[key] || []).filter((it) => !q || it.title.toLowerCase().includes(q));
      const size = Number(p.get("page_size"));
      const page = Number(p.get("page_number"));
      body = { pagination: { current_page: page, total_pages: Math.ceil(list.length / size) }, results: list.slice((page - 1) * size, page * size) };
    } else if (col) {
      const p = new URLSearchParams(col[2]);
      const list = collections[col[1]] || [];
      const size = Number(p.get("page_size"));
      const page = Number(p.get("page_number"));
      body = { pagination: { current_page: page, total_pages: Math.ceil(list.length / size) }, results: list.slice((page - 1) * size, page * size) };
    } else {
      const m = /^shows\/shows\/dynamic\/(\d+)$/.exec(path);
      const d = m && details[m[1]];
      if (!d || d.gone) return new Response(JSON.stringify({ message: "show not exist" }), { status: 400 });
      body = { post_info: { id: Number(m[1]), type: d.type, title: d.title || `T${m[1]}`, release_date: d.year ? ms(d.year) : "0", ...(d.genres ? { genres: d.genres } : {}), ...(d.views ? { views: d.views } : {}) }, sections: [] };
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

async function page(addon, type, id, extra = "") {
  const res = await addon.handle(new Request(`https://x.dev/catalog/${type}/${id}${extra ? `/${extra}` : ""}.json`));
  assert.equal(res.status, 200);
  return (await res.json()).metas;
}

async function allPages(addon, type, id, extra = "") {
  const out = [];
  for (let skip = 0; skip < 100000; ) {
    const metas = await page(addon, type, id, `${extra}${extra ? "&" : ""}skip=${skip}`);
    if (!metas.length) break;
    out.push(...metas);
    skip += metas.length;
  }
  return out;
}

const item = (id, type, title, year) => ({ id, type, title, year });

test("manifest: the search screen is one flat list (no search extra on home rows), nothing else changes", () => {
  const m = buildManifest();
  for (const def of HOME_CATALOGS) {
    const c = m.catalogs.find((x) => x.id === def.id && x.type === def.type);
    assert.ok(c, def.id);
    assert.equal(c.extra.some((e) => e.name === "search"), false, def.id);
    const tail = [{ name: "skip", isRequired: false }];
    if (def.kind === "tonight") {
      assert.deepEqual(c.extra.map((e) => [e.name, e.isRequired]), [["genre", false], ["skip", false]], def.id);
    } else if (rowHasGenreFilter(def)) {
      assert.equal(c.extra.length, 2, def.id);
      assert.equal(c.extra[0].name, "genre");
      assert.equal(c.extra[0].isRequired, false);
      assert.ok(c.extra[0].options.length > 5);
      assert.deepEqual(c.extra.slice(1), tail, def.id);
    } else assert.deepEqual(c.extra, tail, def.id);
  }
  // browse catalogs keep their extras
  for (const def of DISCOVER_CATALOGS) {
    const c = m.catalogs.find((x) => x.id === def.id);
    assert.deepEqual(c.extra.map((e) => [e.name, e.isRequired]), [["genre", true], ["skip", false]]);
  }
  // Exactly one search catalog, with or without TMDB; the older per-type and
  // people rows are no longer listed.
  for (const manifest of [m, buildManifest("", { imdb: true })]) {
    const searchable = manifest.catalogs.filter((c) => c.extra.some((e) => e.name === "search"));
    assert.deepEqual(searchable.map((c) => c.id), ["cbx-search"]);
    assert.deepEqual(searchable[0].extra.map((e) => [e.name, e.isRequired]), [["search", true], ["skip", false]]);
    for (const def of SEARCH_CATALOGS.filter((d) => d.legacy)) assert.equal(manifest.catalogs.some((c) => c.id === def.id), false, def.id);
  }
  assert.ok(!m.resources.includes("stream"));
  assert.ok(!m.resources.some((r) => r?.name === "stream"));
});

test("search in a category row: every match of the whole row (all pages), none of other rows", async () => {
  const arabic = [];
  const details = {};
  for (let id = 1; id <= 2600; id++) {
    const title = [10, 1200, 2450].includes(id) ? `حب ${id}` : `S${id}`;
    arabic.push(item(id, "SERIES", title, 2026 - Math.floor(id / 100)));
    details[id] = { type: "SERIES", year: 2026 - Math.floor(id / 100) };
  }
  const turkish = [item(5001, "SERIES", "حب تركي", 2025)];
  details[5001] = { type: "SERIES", year: 2025 };
  const up = upstream({ "SERIES|c34": arabic, "SERIES|c35": turkish, "SERIES|all": [...arabic, ...turkish] }, details);
  const addon = addonFor(up);
  // the row itself is unchanged by the new extra
  const normal = await page(addon, "series", "cbx-series-arabic");
  assert.equal(normal.length, 50);
  assert.equal(normal[0].id, "cbx_1");
  const found = await allPages(addon, "series", "cbx-series-arabic", `search=${encodeURIComponent("حب")}`);
  assert.deepEqual(found.map((m) => m.id).sort(), ["cbx_10", "cbx_1200", "cbx_2450"]);
  assert.ok(found.every((m) => m.type === "series" && m.name.startsWith("حب")));
  // CinemaBox search was asked with the row's own category
  const calls = up.calls.filter((c) => c.startsWith("search?") && c.includes("q="));
  assert.ok(calls.length > 0 && calls.every((c) => new URLSearchParams(c.slice(7)).get("category_id") === "34"));
  // turkish row finds its own title only
  const tr = await page(addon, "series", "cbx-series-turkish", `search=${encodeURIComponent("حب")}`);
  assert.deepEqual(tr.map((m) => m.id), ["cbx_5001"]);
  // no match: empty row
  assert.deepEqual(await page(addon, "series", "cbx-series-arabic", "search=zzzz"), []);
});

test("search in a row with more than 50 matches pages through all of them", async () => {
  const list = [];
  const details = {};
  for (let id = 1; id <= 320; id++) {
    list.push(item(id, "MOVIE", id % 2 ? `Love ${id}` : `Other ${id}`, 2020));
    details[id] = { type: "MOVIE", year: 2020 };
  }
  const addon = addonFor(upstream({ "MOVIE|c25": list, "MOVIE|all": list }, details));
  const pages = [];
  for (let skip = 0; ; ) {
    const metas = await page(addon, "movie", "cbx-movies-foreign", `search=love&skip=${skip}`);
    if (!metas.length) break;
    pages.push(metas);
    skip += metas.length;
  }
  const ids = pages.flat().map((m) => m.id);
  assert.equal(ids.length, 160);
  assert.equal(new Set(ids).size, 160, "no duplicates between pages");
  assert.ok(pages.slice(0, -1).every((p) => p.length === 50));
});

test("search in a ranked row keeps only the titles of that row (window of years / pages)", async () => {
  // Horror movies: A (2025) is popular, B (2010) is popular but outside the
  // 6-year window of the row, C (2024) is a horror movie not in the ranking.
  const details = { 1: { type: "MOVIE", year: 2025 }, 2: { type: "MOVIE", year: 2010 }, 3: { type: "MOVIE", year: 2024 }, 4: { type: "MOVIE", year: 2025 } };
  const A = item(1, "MOVIE", "Night Love", 2025);
  const B = item(2, "MOVIE", "Old Love", 2010);
  const C = item(3, "MOVIE", "Love Unranked", 2024);
  const D = item(4, "MOVIE", "Scream", 2025);
  const up = upstream({ "MOVIE|all": [A, B, C, D], "MOVIE|gHorror": [A, B, C, D], "MOVIE|gHorror|views": [A, B, D] }, details);
  const addon = addonFor(up);
  // Prime the row index: once present, search can filter ranked membership
  // locally without waiting for a cold-index build.
  const row = HOME_CATALOGS.find((c) => c.id === "cbx-popular-horror");
  const warmed = await addon.handle(new Request(`https://x.dev/_cbx/index/movie/${indexKey(row.params)}.json`));
  assert.equal(warmed.status, 200);
  const found = await page(addon, "movie", "cbx-popular-horror", "search=love");
  assert.deepEqual(found.map((m) => m.id), ["cbx_1"]);
});

test("search in a mixed row returns movies and series of that row", async () => {
  const details = { 1: { type: "MOVIE", year: 2020 }, 2: { type: "SERIES", year: 2021 }, 3: { type: "MOVIE", year: 2022 } };
  const up = upstream({
    "MOVIE|c44": [item(1, "MOVIE", "Planet Earth film", 2020)],
    "SERIES|c44": [item(2, "SERIES", "Planet Earth II", 2021)],
    "MOVIE|all": [item(1, "MOVIE", "Planet Earth film", 2020), item(3, "MOVIE", "Planet Nine", 2022)],
  }, details);
  const found = await page(addonFor(up), "movie", "cbx-documentaries", "search=planet");
  assert.deepEqual(found.map((m) => [m.id, m.type]), [["cbx_1", "movie"], ["cbx_2", "series"]]);
});

test("search in a collection row keeps only its members", async () => {
  const details = { 1: { type: "MOVIE", year: 2008 }, 2: { type: "MOVIE", year: 2013 }, 3: { type: "MOVIE", year: 2010 } };
  const up = upstream(
    { "MOVIE|all": [item(1, "MOVIE", "Iron Man", 2008), item(2, "MOVIE", "Iron Man 3", 2013), item(3, "MOVIE", "The Iron Giant", 1999)] },
    details,
    { 6: [item(1, "MOVIE", "Iron Man", 2008), item(2, "MOVIE", "Iron Man 3", 2013)] },
  );
  const found = await page(addonFor(up), "movie", "cbx-col-marvel", "search=iron");
  assert.deepEqual(found.map((m) => m.id), ["cbx_1", "cbx_2"]);
});

test("every home row answers a search (only its own type, cached like a search)", async () => {
  const details = { 1: { type: "MOVIE", year: 2025, genres: ["رعب"] }, 2: { type: "SERIES", year: 2025, genres: ["رعب"] } };
  const anyList = new Proxy({}, { get: (_, key) => (String(key).startsWith("MOVIE") ? [item(1, "MOVIE", "Zeta", 2025)] : [item(2, "SERIES", "Zeta", 2025)]) });
  const addon = addonFor(upstream(anyList, details, { 6: [item(1, "MOVIE", "Zeta", 2025)], 19: [item(1, "MOVIE", "Zeta", 2025)] }));
  for (const def of HOME_CATALOGS) {
    const res = await addon.handle(new Request(`https://x.dev/catalog/${def.type}/${def.id}/search=zeta.json`));
    assert.equal(res.status, 200, def.id);
    const { metas } = await res.json();
    assert.ok(metas.length >= 1, `${def.id}: no result`);
    const types = def.kind === "mixed" ? def.sources.map((s) => s.type) : [def.type];
    assert.ok(metas.every((m) => types.includes(m.type)), def.id);
    assert.match(res.headers.get("cache-control"), /s-maxage=(1800|120|15)/, def.id);
  }
});

test("horror series row: CinemaBox genre Horror, series only, newest release year first, every page", async () => {
  const def = HOME_CATALOGS.find((c) => c.id === "cbx-series-horror");
  assert.deepEqual({ type: def.type, name: def.name, kind: def.kind, params: def.params }, { type: "series", name: "مسلسلات الرعب", kind: "list", params: { genre: "Horror", strict: true } });
  // placed with the genre rows, right after the horror movies
  const ids = HOME_CATALOGS.map((c) => c.id);
  assert.equal(ids.indexOf("cbx-series-horror"), ids.indexOf("cbx-popular-horror") + 1);
  const list = [];
  const details = {};
  // CinemaBox order with undated titles mixed in; one movie that must not show.
  for (let id = 1; id <= 140; id++) {
    const year = id % 7 === 0 ? 1900 : 2026 - (id % 30);
    list.push(item(id, "SERIES", `H${id}`, year));
    // CinemaBox writes the genre in Arabic or English; 50 and 90 are in the
    // genre=Horror list but their details do not say horror.
    const genres = id === 50 || id === 90 ? ["دراما"] : id % 2 ? ["دراما", "رعب"] : [" Horror", " Mystery"];
    details[id] = { type: "SERIES", year: year === 1900 ? 2026 - (id % 3) : year, genres };
  }
  list.push(item(999, "MOVIE", "Horror movie", 2026));
  details[999] = { type: "MOVIE", year: 2026 };
  const up = upstream({ "SERIES|gHorror": list, "SERIES|all": list }, details);
  const addon = addonFor(up);
  const metas = await allPages(addon, "series", "cbx-series-horror");
  assert.equal(metas.length, 138, "every horror series, more than one page");
  assert.equal(new Set(metas.map((m) => m.id)).size, 138, "no duplicates between pages");
  assert.ok(metas.every((m) => m.type === "series" && !["cbx_999", "cbx_50", "cbx_90"].includes(m.id)));
  // full pages except the last one
  const sizes = [];
  for (let skip = 0; ; ) {
    const p = await page(addon, "series", "cbx-series-horror", `skip=${skip}`);
    if (!p.length) break;
    sizes.push(p.length);
    skip += p.length;
  }
  assert.deepEqual(sizes, [50, 50, 38]);
  const years = metas.map((m) => Number(m.releaseInfo));
  for (let i = 1; i < years.length; i++) assert.ok(years[i] <= years[i - 1], `order broken at ${i}`);
  assert.ok(metas.every((m) => m.name && /^\d{4}$/.test(m.releaseInfo)));
  // (the recently added list is read too, for titles the genre filter misses)
  const calls = up.calls.filter((c) => c.startsWith("search?") && c.includes("type=SERIES") && !c.includes("sort=created_at"));
  assert.ok(calls.length && calls.every((c) => new URLSearchParams(c.slice(7)).get("genre") === "Horror"));
  // search inside the horror row
  const found = await page(addon, "series", "cbx-series-horror", "search=H12");
  assert.ok(found.length >= 1 && found.every((m) => m.name.startsWith("H12")));
  // a title of the list whose details lack the genre is not found either
  assert.deepEqual(await page(addon, "series", "cbx-series-horror", "search=H90"), []);
  // the plain genre option of the browse catalog is unchanged (strict only here)
  const browse = await allPages(addon, "series", "cbx-browse-series-genre", `genre=${encodeURIComponent("رعب")}`);
  assert.equal(browse.length, 140);
});

// CinemaBox's genre filter misses the titles added after about id 39430
// (GENRE_GAP); their details still carry the genre.
test("genre rows include recently added titles that only their details tag with the genre", async () => {
  const details = {
    100: { type: "MOVIE", year: 2025, genres: ["رعب"], views: 500 },
    101: { type: "MOVIE", year: 2026, genres: ["رعب"], views: 50 },
    39500: { type: "MOVIE", year: 2026, genres: ["غموض", "رعب"], views: 1000 },
    39501: { type: "MOVIE", year: 2026, genres: [" Horror"], views: 10 },
    39502: { type: "MOVIE", year: 2026, genres: ["دراما"], views: 9000 },
    39503: { type: "MOVIE", year: 2025, genres: ["رعب"], views: 100 },
    39504: { type: "MOVIE", gone: true },
    38000: { type: "MOVIE", year: 2026, genres: ["رعب"], views: 99999 },
  };
  const A = item(100, "MOVIE", "Old Horror", 2025);
  const B = item(101, "MOVIE", "Listed Horror", 2026);
  const recent = [39504, 39503, 39502, 39501, 39500].map((id) => item(id, "MOVIE", `New ${id}`, details[id].year || 2026));
  recent.push(item(38000, "MOVIE", "Below cutoff", 2026), B, A);
  const up = upstream({
    "MOVIE|gHorror": [B, A],
    "MOVIE|gHorror|views": [A, B],
    "MOVIE|created_at": recent,
    "MOVIE|all": [...recent],
  }, details);
  const addon = addonFor(up);
  // most viewed horror row: newest year first, by views inside a year
  const popular = await page(addon, "movie", "cbx-popular-horror");
  assert.deepEqual(popular.map((m) => m.id), ["cbx_39500", "cbx_101", "cbx_39501", "cbx_100", "cbx_39503"]);
  // browse genre option: the added titles too, no other genre, no gone title,
  // nothing below the cutoff that the genre list does not have
  const browse = await page(addon, "movie", "cbx-browse-movies-genre", `genre=${encodeURIComponent("رعب")}`);
  assert.deepEqual(new Set(browse.map((m) => m.id)), new Set(["cbx_39500", "cbx_39501", "cbx_101", "cbx_100", "cbx_39503"]));
  const years = browse.map((m) => Number(m.releaseInfo));
  for (let i = 1; i < years.length; i++) assert.ok(years[i] <= years[i - 1], `order broken at ${i}`);
  // search inside the row finds an added title
  const found = await page(addon, "movie", "cbx-popular-horror", "search=new");
  assert.deepEqual(new Set(found.map((m) => m.id)), new Set(["cbx_39500", "cbx_39501", "cbx_39503"]));
});

test("genre names of the details: verified CinemaBox labels, not the display labels", async () => {
  const { cardHasGenre } = await import("../src/config.js");
  const has = (genres, g) => cardHasGenre({ genres }, g);
  assert.ok(has(["كوميدي"], "Comedy") && has([" Comedy"], "Comedy"));
  assert.ok(has(["اثارة"], "Action") && !has(["اثارة"], "Thriller"));
  assert.ok(has(["ترقب"], "Thriller") && !has(["ترقب"], "Action"));
  assert.ok(has(["رعب"], "Horror") && has([" Horror"], "Horror") && !has(["غموض"], "Horror"));
  assert.ok(has(["Science Fiction"], "Sci-Fi") && has(["خيال علمي"], "Sci-Fi"));
  assert.ok(!has(["دراما"], "Comedy") && !has([], "Comedy") && !has(undefined, "Comedy"));
});


test("section search fetches known remaining pages concurrently", async () => {
  const all = Array.from({ length: 201 }, (_, i) => item(i + 1, "MOVIE", `Love ${i + 1}`, 2020));
  let active = 0;
  let maxActive = 0;
  const requestedPages = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/search")) {
      const pageNumber = Number(u.searchParams.get("page_number"));
      requestedPages.push(pageNumber);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 30));
      active--;
      const pageSize = Number(u.searchParams.get("page_size"));
      return new Response(JSON.stringify({
        pagination: { current_page: pageNumber, total_pages: 3 },
        results: all.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
      }), { status: 200 });
    }
    const prefix = "/shows/shows/dynamic/";
    if (u.pathname.includes(prefix)) {
      const id = Number(u.pathname.slice(u.pathname.lastIndexOf("/") + 1));
      return new Response(JSON.stringify({
        post_info: { id, type: "MOVIE", title: `Love ${id}`, release_date: String(Date.UTC(2020, 0, 1)) },
        sections: [],
      }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  const addon = createAddon({ fetchImpl, store: memoryStore() });
  const metas = await page(addon, "movie", "cbx-movies-foreign", "search=Love");
  assert.equal(metas.length, 50);
  assert.deepEqual(requestedPages.sort((a, b) => a - b), [1, 2, 3]);
  assert.ok(maxActive >= 2, `remaining search pages should overlap (max concurrency: ${maxActive})`);
});


test("cold ranked-row search returns immediately and caches the provisional row briefly", async () => {
  const details = { 1: { type: "MOVIE", year: 2025 }, 2: { type: "MOVIE", year: 2024 } };
  const list = [item(1, "MOVIE", "Love Horror", 2025), item(2, "MOVIE", "Love Mystery", 2024)];
  const addon = addonFor(upstream({ "MOVIE|gHorror|views": list, "MOVIE|all": list }, details));
  const started = Date.now();
  const response = await addon.handle(new Request("https://x.dev/catalog/movie/cbx-popular-horror/search=love.json"));
  assert.equal(response.status, 200);
  assert.ok(Date.now() - started < 1000, "cold index must not hold the search request");
  assert.ok(response.headers.get("cache-control").includes("s-maxage=15"));
});


test("collection search fetches known remaining collection pages concurrently", async () => {
  const requested = [];
  let active = 0;
  let maxActive = 0;
  const members = Array.from({ length: 201 }, (_, i) => ({ id: i + 1, type: "MOVIE", title: `Member ${i + 1}` }));
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/search")) {
      return new Response(JSON.stringify({
        pagination: { current_page: 1, total_pages: 1 },
        results: [{ id: 1, type: "MOVIE", title: "Love", year: 2020 }],
      }), { status: 200 });
    }
    const collection = /\/shows\/collections\/6\/more$/.test(u.pathname);
    if (collection) {
      const pageNumber = Number(u.searchParams.get("page_number"));
      requested.push(pageNumber);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 30));
      active--;
      const pageSize = Number(u.searchParams.get("page_size"));
      return new Response(JSON.stringify({
        pagination: { current_page: pageNumber, total_pages: 3 },
        results: members.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
      }), { status: 200 });
    }
    const match = /\/shows\/shows\/dynamic\/(\d+)$/.exec(u.pathname);
    if (match) return new Response(JSON.stringify({
      post_info: { id: Number(match[1]), type: "MOVIE", title: "Love", release_date: String(Date.UTC(2020, 0, 1)) },
      sections: [],
    }), { status: 200 });
    return new Response("not found", { status: 404 });
  };
  const addon = createAddon({ fetchImpl, store: memoryStore() });
  const metas = await page(addon, "movie", "cbx-col-marvel", "search=Love");
  assert.deepEqual(metas.map((m) => m.id), ["cbx_1"]);
  assert.deepEqual(requested.sort((a, b) => a - b), [1, 2, 3]);
  assert.ok(maxActive >= 2, `remaining collection pages should overlap (max concurrency: ${maxActive})`);
});


test("collection search reuses cached membership across different queries", async () => {
  const collectionCalls = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.includes("/shows/collections/")) {
      collectionCalls.push(u.searchParams.get("page_number"));
      return new Response(JSON.stringify({
        pagination: { current_page: 1, total_pages: 1 },
        results: [item(1, "MOVIE", "Love Story", 2025), item(2, "MOVIE", "Lost World", 2024)],
      }), { status: 200 });
    }
    if (u.pathname.endsWith("/search")) {
      const q = u.searchParams.get("q").toLowerCase();
      const results = [item(1, "MOVIE", "Love Story", 2025), item(2, "MOVIE", "Lost World", 2024)]
        .filter((entry) => entry.title.toLowerCase().includes(q));
      return new Response(JSON.stringify({ pagination: { current_page: 1, total_pages: 1 }, results }), { status: 200 });
    }
    if (u.pathname.includes("/shows/shows/dynamic/")) {
      const id = Number(u.pathname.split("/").at(-1));
      return new Response(JSON.stringify({ post_info: { id, type: "MOVIE", title: id === 1 ? "Love Story" : "Lost World", release_date: "2025-01-01" } }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  const addon = createAddon({ fetchImpl, store: memoryStore() });
  const first = await page(addon, "movie", "cbx-col-marvel", "search=Love");
  const second = await page(addon, "movie", "cbx-col-marvel", "search=Lost");
  assert.deepEqual(first.map((m) => m.id), ["cbx_1"]);
  assert.deepEqual(second.map((m) => m.id), ["cbx_2"]);
  assert.deepEqual(collectionCalls, ["1"], "collection pages should be fetched once and reused for subsequent search terms");
});
