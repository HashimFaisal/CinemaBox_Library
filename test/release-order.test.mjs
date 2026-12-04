// Release-date order (3.5.0): every release-ordered row, the ranked rows shown
// newest first and the collections are ordered by the real release date of the
// details (year when there is no date), never by the date a title was added,
// and the order stays exact across pages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon } from "../src/addon.js";
import { mergeByDate, orderByDate } from "../src/catindex.js";
import { byYear } from "../src/catalogs.js";
import { memoryStore } from "../src/store.js";

const day = (s) => String(Date.parse(`${s}T00:00:00Z`));

// lists: { "SERIES|c34": [...], "MOVIE|views": [...] } (same keys as
// catindex.test.mjs). details: { id: { type, date: "YYYY-MM-DD" | null, views } }.
function upstream(lists, details, collections = {}) {
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("x", { status: 404 });
    let body;
    const col = /^shows\/collections\/(\d+)\/more\?(.*)$/.exec(path);
    if (path.startsWith("search?")) {
      const p = new URLSearchParams(path.slice(7));
      const parts = [p.get("category_id") && `c${p.get("category_id")}`, p.get("genre") && `g${p.get("genre")}`, p.get("sort") && p.get("sort") !== "release_date" && p.get("sort")].filter(Boolean);
      const list = lists[`${p.get("type")}|${parts.length ? parts.join("|") : "all"}`] || [];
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
      body = { post_info: { id: Number(m[1]), type: d.type, title: `T${m[1]}`, release_date: d.date ? day(d.date) : "0", ...(d.views ? { views: d.views } : {}) }, sections: [] };
    }
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { fetchImpl };
}

function addonFor(up) {
  let addon;
  addon = createAddon({ fetchImpl: up.fetchImpl, store: memoryStore(), selfFetch: (req) => addon.handle(req) });
  return addon;
}

async function allMetas(addon, type, id) {
  const out = [];
  for (let skip = 0; skip < 5000; ) {
    const res = await addon.handle(new Request(`https://x.dev/catalog/${type}/${id}/skip=${skip}.json`));
    assert.equal(res.status, 200);
    const { metas } = await res.json();
    if (!metas.length) break;
    out.push(...metas);
    skip += metas.length;
  }
  return out;
}

const item = (id, type, year) => ({ id, type, title: `T${id}`, year });

test("orderByDate: newest date first inside the chosen years, undated after the dated", () => {
  const entries = [[1, 2026], [2, 2026], [3, 2026], [4, 2025], [5, 2025], [6, 0]];
  const dates = new Map([[1, 100], [2, 300], [3, 0], [4, 10], [5, 20]]);
  const out = orderByDate(entries, new Set([2026]), dates);
  // 2026 ordered by date (3 has none: after), 2025 not chosen: order kept
  assert.deepEqual(out.map((e) => e[0]), [2, 1, 3, 4, 5, 6]);
  // dates travel with the entries (mixed rows merge by them)
  assert.deepEqual(out[0], [2, 2026, 300]);
  assert.deepEqual(out[2], [3, 2026]);
  // most viewed rows: equal dates by views
  const views = new Map([[1, 5], [2, 9]]);
  assert.deepEqual(orderByDate([[1, 2026], [2, 2026]], new Set([2026]), new Map([[1, 7], [2, 7]]), views).map((e) => e[0]), [2, 1]);
});

test("mergeByDate: two date-ordered lists become one, ties spread evenly", () => {
  const a = [[1, 2026, 500], [2, 2026, 300], [3, 2026, 100]];
  const b = [[11, 2026, 400], [12, 2026, 300], [13, 2026, 50]];
  assert.deepEqual(mergeByDate(a, b).map(([e]) => e[0]), [1, 11, 2, 12, 3, 13]);
  const u = mergeByDate([[1, 0], [2, 0]], [[11, 0], [12, 0]]).map(([e]) => e[0]);
  assert.deepEqual(u, [1, 11, 2, 12]);
});

// CinemaBox lists undated titles (year 1900) at the end of its release-date
// list; their details carry the real date. They used to be appended after the
// other titles of their year; now they sit at their release date.
test("a category row places titles dated only in their details at their release date, on every page", async () => {
  const list = [];
  const details = {};
  const dates = [];
  // 120 titles of 2026, CinemaBox order = release date order (Dec 1 back)
  for (let i = 0; i < 120; i++) {
    const id = 1000 + i;
    const d = new Date(Date.UTC(2026, 11, 1) - i * 2 * 86400000).toISOString().slice(0, 10);
    list.push(item(id, "SERIES", 2026));
    details[id] = { type: "SERIES", date: d };
    dates.push(d);
  }
  for (let i = 0; i < 30; i++) {
    const id = 2000 + i;
    list.push(item(id, "SERIES", 2025));
    details[id] = { type: "SERIES", date: `2025-${String(12 - Math.floor(i / 3)).padStart(2, "0")}-01` };
  }
  // undated in the list, dated in the details (2026-11-20, 2026-07-15, 2026-02-02, 2025-06-15)
  const late = { 3001: "2026-11-20", 3002: "2026-07-15", 3003: "2026-02-02", 3004: "2025-06-15" };
  for (const [id, d] of Object.entries(late)) {
    list.push(item(Number(id), "SERIES", 1900));
    details[id] = { type: "SERIES", date: d };
  }
  list.push(item(3005, "SERIES", 1900));
  details[3005] = { type: "SERIES", date: null };
  const addon = addonFor(upstream({ "SERIES|c34": list }, details));
  const metas = await allMetas(addon, "series", "cbx-series-arabic");
  const ids = metas.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length, "duplicates between pages");
  assert.equal(ids.length, list.length);
  // release dates never go up across all pages; the undated title is last
  const rel = metas.map((m) => (m.released ? Date.parse(m.released) : 0));
  assert.equal(ids[ids.length - 1], "cbx_3005");
  for (let i = 1; i < rel.length - 1; i++) assert.ok(rel[i] <= rel[i - 1], `order broken at ${i}: ${ids[i - 1]} -> ${ids[i]}`);
  // 2026-11-20 sits between 2026-11-21 and 2026-11-19 (first page), not after all of 2026
  assert.ok(ids.indexOf("cbx_3001") < 10, `cbx_3001 at ${ids.indexOf("cbx_3001")}`);
  // 2026-02-02 is older than every listed 2026 title (the oldest is 2026-04-07)
  assert.equal(ids.indexOf("cbx_3003"), ids.indexOf("cbx_1119") + 1);
  assert.ok(ids.indexOf("cbx_3004") < ids.indexOf("cbx_2029") && ids.indexOf("cbx_3004") > ids.indexOf("cbx_2000"));
});

// Trending (most viewed of the last two years) and recently added (the last
// added titles) are shown newest release date first, movies and series merged
// by date. The date a title was added never decides the order.
test("trending and recently added rows: newest release date first, movies and series merged by date", async () => {
  const details = {
    10: { type: "MOVIE", date: "2026-03-01", views: 9000 },
    11: { type: "MOVIE", date: "2026-11-10", views: 100 },
    12: { type: "MOVIE", date: "2025-12-31", views: 5000 },
    20: { type: "SERIES", date: "2026-06-01", views: 8000 },
    21: { type: "SERIES", date: "2026-11-25", views: 50 },
    22: { type: "SERIES", date: "2025-01-05", views: 7000 },
  };
  const m = (id) => item(id, "MOVIE", Number(details[id].date.slice(0, 4)));
  const s = (id) => item(id, "SERIES", Number(details[id].date.slice(0, 4)));
  const up = upstream(
    {
      // most viewed first
      "MOVIE|views": [m(10), m(12), m(11)],
      "SERIES|views": [s(20), s(22), s(21)],
      // most recently added first: an old film was added last
      "MOVIE|created_at": [m(12), m(10), m(11)],
      "SERIES|created_at": [s(22), s(21), s(20)],
    },
    details,
  );
  const addon = addonFor(up);
  const expected = ["cbx_21", "cbx_11", "cbx_20", "cbx_10", "cbx_12", "cbx_22"];
  assert.deepEqual((await allMetas(addon, "movie", "cbx-trending")).map((x) => x.id), expected);
  assert.deepEqual((await allMetas(addon, "movie", "cbx-recently-added")).map((x) => x.id), expected);
});

test("collections: release date inside a year, year when the details have no date", () => {
  const cards = new Map([
    [1, { year: 2019, released: Date.parse("2019-04-24") }],
    [2, { year: 2019, released: Date.parse("2019-07-02") }],
    [3, { year: 2019 }],
    [4, { year: 2021, released: Date.parse("2021-01-15") }],
    [5, {}],
    [6, { gone: true }],
  ]);
  const items = [1, 2, 3, 4, 5, 6].map((id) => ({ id }));
  assert.deepEqual(byYear(items, cards).map((r) => r.id), [4, 2, 1, 3, 5]);
});

test("undated in CinemaBox (list and details): placed in its TMDB year from the deployed data, not last", async () => {
  const { useAssets, resetSearchData } = await import("../src/searchdata.js");
  resetSearchData();
  const list = [];
  const details = {};
  for (let i = 0; i < 60; i++) {
    const id = 1000 + i;
    const y = 2026 - Math.floor(i / 10); // 2026..2021, 10 a year
    list.push(item(id, "SERIES", y));
    details[id] = { type: "SERIES", date: `${y}-06-01` };
  }
  list.push(item(3001, "SERIES", 1900), item(3002, "SERIES", 1900));
  details[3001] = { type: "SERIES", date: null };
  details[3002] = { type: "SERIES", date: null };
  useAssets({ fetch: async (req) => (new URL(req.url).pathname === "/sd/years.json" ? Response.json({ series: { 3001: 2023 }, movie: {} }) : new Response("x", { status: 404 })) });
  const addon = addonFor(upstream({ "SERIES|c34": list }, details));
  const ids = (await allMetas(addon, "series", "cbx-series-arabic")).map((m) => m.id);
  const pos = ids.indexOf("cbx_3001");
  // In 2023 (after its dated titles: no day known), before 2022.
  assert.equal(pos, ids.indexOf("cbx_1039") + 1, `cbx_3001 at ${pos}`);
  assert.ok(pos < ids.indexOf("cbx_1040"));
  assert.equal(ids[ids.length - 1], "cbx_3002", "no TMDB year: still last");
  resetSearchData();
});
