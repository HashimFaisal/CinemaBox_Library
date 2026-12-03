// User settings (src/userconfig.js) and the genre filter of home rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon, buildManifest } from "../src/addon.js";
import { edgeCacheKey, HOME_CATALOGS, ROW_ALL } from "../src/config.js";
import { memoryStore } from "../src/store.js";
import { configSegment, normalizeConfig, parseConfigSegment } from "../src/userconfig.js";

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

const manifestOf = async (addon, seg) => {
  const res = await addon.handle(new Request(`https://x.dev/${seg ? seg + "/" : ""}manifest.json`));
  assert.equal(res.status, 200);
  return res.json();
};

test("config: encode / parse round trip, unknown rows dropped", () => {
  const cfg = normalizeConfig({ o: ["anime", "cbx-trending", "nope"], h: ["tv-shows"], rs: 0 });
  assert.deepEqual(cfg, { order: ["anime", "trending"], hidden: ["tv-shows"], rowSearch: false, genreFilter: true });
  assert.deepEqual(parseConfigSegment(configSegment(cfg)), cfg);
  assert.equal(parseConfigSegment("cfg_%%%"), null);
  assert.equal(parseConfigSegment("cfg_" + Buffer.from("[1]").toString("base64url")), null);
  assert.equal(parseConfigSegment("manifest.json"), null);
});

test("config: default manifest is unchanged, configurable, setup redirect", async () => {
  const addon = addonFor(upstream({}, {}));
  const plain = await manifestOf(addon);
  assert.equal(plain.behaviorHints.configurable, true);
  assert.deepEqual(
    plain.catalogs.slice(0, HOME_CATALOGS.length).map((c) => c.id),
    HOME_CATALOGS.map((c) => `cbx-home-${c.id.replace(/^cbx-/, "")}`),
  );
  // Original catalog IDs remain available as dynamic full-browse entries.
  for (const def of HOME_CATALOGS) assert.ok(plain.catalogs.some((c) => c.id === def.id));
  const empty = await manifestOf(addon, configSegment({}));
  assert.deepEqual(empty.catalogs.slice(0, HOME_CATALOGS.length).map((c) => c.id), HOME_CATALOGS.map((c) => c.id));
  assert.notDeepEqual(empty.catalogs, plain.catalogs);
  const r = await addon.handle(new Request("https://x.dev/configure"));
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "https://x.dev/setup");
  const seg = configSegment({ hidden: ["anime"] });
  const r2 = await addon.handle(new Request(`https://x.dev/${seg}/configure`));
  assert.equal(r2.status, 302);
  assert.equal(r2.headers.get("location"), `https://x.dev/setup?c=${seg}`);
  const bad = await addon.handle(new Request("https://x.dev/cfg_%%%/manifest.json"));
  assert.equal(bad.status, 400);
});

test("config: order, hidden rows (still in Discover) and no row search", async () => {
  const addon = addonFor(upstream({}, {}));
  const seg = configSegment({ order: ["anime", "movies-arabic"], hidden: ["tv-shows"], rowSearch: false, genreFilter: false });
  const m = await manifestOf(addon, seg);
  const ids = m.catalogs.map((c) => c.id);
  assert.deepEqual(ids.slice(0, 2), ["cbx-anime", "cbx-movies-arabic"]);
  for (const def of HOME_CATALOGS) assert.ok(ids.includes(def.id), `${def.id} kept`);
  const tv = m.catalogs.find((c) => c.id === "cbx-tv-shows");
  assert.equal(tv.extra[0].name, "genre");
  assert.equal(tv.extra[0].isRequired, true);
  assert.equal(tv.extra[0].options[0], ROW_ALL);
  const anime = m.catalogs.find((c) => c.id === "cbx-anime");
  assert.deepEqual(anime.extra, [{ name: "skip", isRequired: false }]);
  assert.equal(m.catalogs.length, buildManifest().catalogs.length);
});

test("config: catalogs under a cfg prefix answer like the plain ones and share the cache", async () => {
  const list = [item(1, "SERIES", "A", 2024), item(2, "SERIES", "B", 2023)];
  const addon = addonFor(upstream({ "SERIES|c8": list, "SERIES|all": list }, { 1: { type: "SERIES", year: 2024 }, 2: { type: "SERIES", year: 2023 } }));
  const seg = configSegment({ hidden: ["anime"] });
  const a = await page(addon, "series", "cbx-anime");
  const res = await addon.handle(new Request(`https://x.dev/${seg}/catalog/series/cbx-anime.json`));
  assert.deepEqual((await res.json()).metas.map((m) => m.id), a.map((m) => m.id));
  assert.equal(edgeCacheKey(new URL(`https://x.dev/${seg}/catalog/series/cbx-anime.json`)).url, edgeCacheKey(new URL("https://x.dev/catalog/series/cbx-anime.json")).url);
  assert.notEqual(edgeCacheKey(new URL(`https://x.dev/${seg}/manifest.json`)).url, edgeCacheKey(new URL("https://x.dev/manifest.json")).url);
});

test("row genre filter: only the row's titles of that genre; الكل = whole row", async () => {
  const arabic = [item(1, "SERIES", "A", 2025), item(2, "SERIES", "B", 2024), item(3, "SERIES", "C", 2023)];
  const action = [item(3, "SERIES", "C", 2023), item(1, "SERIES", "A", 2025), item(9, "SERIES", "Z", 2025)];
  const details = { 1: { type: "SERIES", year: 2025 }, 2: { type: "SERIES", year: 2024 }, 3: { type: "SERIES", year: 2023 }, 9: { type: "SERIES", year: 2025 } };
  const addon = addonFor(upstream({ "SERIES|c34": arabic, "SERIES|gAction": action, "SERIES|c34|gAction": [arabic[0], arabic[2]], "SERIES|all": [...arabic, action[2]] }, details));
  const got = await page(addon, "series", "cbx-series-arabic", `genre=${encodeURIComponent("أكشن")}`);
  assert.deepEqual(got.map((m) => m.id), ["cbx_1", "cbx_3"]);
  const all = await page(addon, "series", "cbx-series-arabic", `genre=${encodeURIComponent(ROW_ALL)}`);
  assert.deepEqual(all.map((m) => m.id), ["cbx_1", "cbx_2", "cbx_3"]);
});

test("card batches keep their edge cache across versions (CinemaBox details only)", async () => {
  const { ADDON_VERSION, CARD_FORMAT } = await import("../src/config.js");
  const cards = new URL(edgeCacheKey(new URL("https://x.dev/_cbx/cards/1,2,3.json")).url);
  assert.equal(cards.searchParams.get("__cbx_v"), `card${CARD_FORMAT}`);
  const page = new URL(edgeCacheKey(new URL("https://x.dev/catalog/movie/cbx-trending.json")).url);
  assert.equal(page.searchParams.get("__cbx_v"), ADDON_VERSION);
});
