// Search inside every home row (optional "search" extra) and the horror
// series row: only titles of the row, the whole row (not only its first
// page), ranked rows limited to their own window, collections to their
// members, and the horror row newest release year first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon, buildManifest } from "../src/addon.js";
import { DISCOVER_CATALOGS, HOME_CATALOGS, discoverOptions, rowHasGenreFilter, SEARCH_CATALOGS } from "../src/config.js";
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
    if (def.nuvio) {
      const options = discoverOptions(def.id);
      assert.deepEqual(c.extra.map((e) => e.name), [...(def.search ? ["search"] : []), "skip", ...(options.length ? ["genre"] : [])], def.id);
      assert.ok(c.extra.every((e) => e.isRequired === false), def.id);
      if (options.length) assert.deepEqual(c.extra.find((e) => e.name === "genre").options, options.map((o) => o.label), def.id);
      continue;
    }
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
  // Existing CinemaBox browse catalogs keep their required genre option;
  // Nuvio catalogs mirror their own optional genre/search extras.
  for (const def of DISCOVER_CATALOGS) {
    const c = m.catalogs.find((x) => x.id === def.id);
    if (!def.nuvio) assert.deepEqual(c.extra.map((e) => [e.name, e.isRequired]), [["genre", true], ["skip", false]]);
    else {
      const options = discoverOptions(def.id);
      assert.deepEqual(c.extra.map((e) => [e.name, e.isRequired]), def.search ? [["search", false], ["skip", false], ["genre", false]] : options.length ? [["skip", false], ["genre", false]] : [["skip", false]]);
    }
  }
  // The unified search remains the only required search catalog. Nuvio's two
  // popular catalogs expose their own optional search when TMDB is enabled.
  for (const manifest of [m, buildManifest("", { imdb: true })]) {
    const searchable = manifest.catalogs.filter((c) => c.extra.some((e) => e.name === "search" && e.isRequired));
    assert.deepEqual(searchable.map((c) => c.id), ["cbx-search"]);
    assert.deepEqual(searchable[0].extra.map((e) => [e.name, e.isRequired]), [["search", true], ["skip", false]]);
    const optional = manifest.catalogs.filter((c) => c.extra.some((e) => e.name === "search" && !e.isRequired));
    assert.deepEqual(optional.map((c) => c.id), ["popular-movies", "popular-series"]);
    for (const def of SEARCH_CATALOGS.filter((d) => d.legacy)) assert.equal(manifest.catalogs.some((c) => c.id === def.id), false, def.id);
  }
  assert.ok(m.resources.some((r) => r?.name === "stream"));
  assert.ok(buildManifest("", { imdb: true }).resources.some((r) => r?.name === "stream"));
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
  const addon = addonFor(upstream({ "MOVIE|c27": list, "MOVIE|all": list }, details));
  const pages = [];
  for (let skip = 0; ; ) {
    const metas = await page(addon, "movie", "cbx-movies-indian", `search=love&skip=${skip}`);
    if (!metas.length) break;
    pages.push(metas);
    skip += metas.length;
  }
  const ids = pages.flat().map((m) => m.id);
  assert.equal(ids.length, 160);
  assert.equal(new Set(ids).size, 160, "no duplicates between pages");
  assert.ok(pages.slice(0, -1).every((p) => p.length === 50));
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
  // Nuvio's own manifest only enables search on Popular Movies and Popular Series;
  // legacy CinemaBox home-row search is covered by the tests above.
  for (const def of HOME_CATALOGS.filter((row) => !row.nuvio)) {
    const res = await addon.handle(new Request(`https://x.dev/catalog/${def.type}/${def.id}/search=zeta.json`));
    assert.equal(res.status, 200, def.id);
    const { metas } = await res.json();
    assert.ok(metas.length >= 1, `${def.id}: no result`);
    const types = def.kind === "mixed" ? def.sources.map((s) => s.type) : [def.type];
    assert.ok(metas.every((m) => types.includes(m.type)), def.id);
    assert.match(res.headers.get("cache-control"), /s-maxage=(1800|120|15)/, def.id);
  }
});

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
  // browse genre option: the added titles too, no other genre, no gone title,
  // nothing below the cutoff that the genre list does not have
  const browse = await page(addon, "movie", "cbx-browse-movies-genre", `genre=${encodeURIComponent("رعب")}`);
  assert.deepEqual(new Set(browse.map((m) => m.id)), new Set(["cbx_39500", "cbx_39501", "cbx_101", "cbx_100", "cbx_39503"]));
  const years = browse.map((m) => Number(m.releaseInfo));
  for (let i = 1; i < years.length; i++) assert.ok(years[i] <= years[i - 1], `order broken at ${i}`);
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
  const metas = await page(addon, "movie", "cbx-movies-indian", "search=Love");
  assert.equal(metas.length, 50);
  assert.deepEqual(requestedPages.sort((a, b) => a - b), [1, 2, 3]);
  assert.ok(maxActive >= 2, `remaining search pages should overlap (max concurrency: ${maxActive})`);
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
