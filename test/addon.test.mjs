import { AsyncLocalStorage } from "node:async_hooks";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAddon, buildManifest, parseExtra } from "../src/addon.js";
import { buildVideos, imageUrl, parseReleaseDate, toCatalogItem } from "../src/mappers.js";
import { CACHE, CARD_BATCH, DISCOVER_CATALOGS, DISCOVER_OPTIONS, HOME_CATALOGS, SUBREQUEST_BUDGET } from "../src/config.js";
import { memoryStore, redisStore } from "../src/store.js";
import { epochLeft, indexPages } from "../src/catindex.js";
import { validateCatalogResponse, validateManifest, validateMetaResponse } from "../scripts/nuvio-schema.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

// Fake CinemaBox upstream backed by real captured responses.
// extraSeasons: { showId: { seasonId: seasonNumber } } — season ids that belong to
// the show when probed with ?season_id= (any other id falls back to the current season,
// exactly like CinemaBox does).
function fakeUpstream(overrides = {}, { extraSeasons = {}, searchPages = null, gone = [] } = {}) {
  const calls = [];
  const routes = {
    "home": () => fixture("home.json"),
    "home/section/104/more?page_size=50&page_number=1": () => fixture("section104_p1.json"),
    "home/section/104/more?page_size=50&page_number=2": () => fixture("section104_p2.json"),
    "shows/collections/38/more?page_size=100&page_number=1": () => fixture("collection38.json"),
    // Marvel (6) and the top 250 (19) reuse the captured Ghibli collection.
    "shows/collections/6/more?page_size=100&page_number=1": () => fixture("collection38.json"),
    "shows/collections/19/more?page_size=100&page_number=1": () => fixture("collection38.json"),
    "shows/shows/dynamic/43365": () => fixture("details_movie_43365.json"),
    "shows/shows/dynamic/43292": () => fixture("details_series_43292.json"),
    "shows/shows/dynamic/15335": () => fixture("details_series_15335_cast.json"),
    "shows/seasons/player/25465": () => fixture("season_25465.json"),
    "shows/seasons/player/2589": () => fixture("season_2589.json"),
    ...overrides,
  };
  const fetchImpl = async (url, options = {}) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    calls.push(path);
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("Not Found", { status: 404 });
    let route = routes[path];
    const probe = /^shows\/shows\/dynamic\/(\d+)\?season_id=(\d+)$/.exec(path);
    if (!route && probe && routes[`shows/shows/dynamic/${probe[1]}`]) {
      route = () => {
        const base = structuredClone(routes[`shows/shows/dynamic/${probe[1]}`]());
        const number = extraSeasons[probe[1]]?.[probe[2]];
        if (number !== undefined) {
          base.post_info.current_season_id = Number(probe[2]);
          base.post_info.season_number = number;
          base.post_info.image = `https://online02.albox.co/seasons/${probe[2]}.jpg`;
          base.sections = base.sections.filter((sec) => sec.section_type !== "cast");
        }
        return base;
      };
    }
    if (!route && path.startsWith("search?")) {
      const params = new URLSearchParams(path.slice(7));
      if (params.get("q") === "one piece" && params.get("type") === "SERIES") route = () => fixture("search_onepiece_series.json");
      else if (searchPages) route = () => searchPages(params);
      else route = () => ({ pagination: { current_page: 1, total_pages: 0 }, results: [] });
    }
    // Any other title exists with bare details (no year, no images), except
    // cbx_999 and ids listed in `gone`, which CinemaBox reports as not existing.
    const plain = /^shows\/shows\/dynamic\/(\d+)$/.exec(path);
    if (!route && plain && plain[1] !== "999" && !gone.includes(Number(plain[1]))) {
      route = () => ({ post_info: { id: Number(plain[1]), type: "MOVIE", title: `Title ${plain[1]}`, release_date: "-2208988800000" }, sections: [] });
    }
    if (!route) return new Response(JSON.stringify({ message: "error" }), { status: 400 });
    const value = route(options.headers || {});
    if (value instanceof Response) return value;
    return new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { fetchImpl, calls };
}

function makeAddon(up, options = {}) {
  const store = options.store || memoryStore();
  const invocations = [];
  let addon;
  // Internal invocations run one at a time so each one's upstream call count is
  // exact. An invocation started from inside another one (index build ->
  // children) runs directly: waiting for the lock its parent holds would deadlock.
  let lock = Promise.resolve();
  const nested = new AsyncLocalStorage();
  const selfFetch = (req) => {
    const invoke = async () => {
      const before = up.calls.length;
      const res = await nested.run(true, () => addon.handle(req));
      invocations.push({ path: new URL(req.url).pathname, calls: up.calls.length - before });
      return res;
    };
    if (nested.getStore()) return invoke();
    const run = lock.then(invoke);
    lock = run.catch(() => {});
    return run;
  };
  addon = createAddon({ fetchImpl: up.fetchImpl, store, selfFetch: options.noFanout ? async () => new Response("x", { status: 500 }) : selfFetch });
  return { addon, store, invocations };
}

async function get(addon, path) {
  const res = await addon.handle(new Request(`https://cinemabox-library.test${path}`));
  return { res, body: res.status === 204 ? null : await res.json() };
}

test("manifest is valid for Nuvio; universal ids only with enrichment", () => {
  const m = buildManifest("https://example.dev");
  assert.deepEqual(validateManifest(m), []);
  assert.deepEqual(m.idPrefixes, ["cbx_"]);
  assert.deepEqual(m.resources, ["catalog", { name: "meta", types: ["movie", "series"], idPrefixes: ["cbx_"] }]);
  const linked = buildManifest("https://example.dev", { imdb: true });
  assert.deepEqual(validateManifest(linked), []);
  assert.deepEqual(linked.idPrefixes, ["cbx_", "tt", "tmdb:"]);
  assert.deepEqual(linked.resources[1].idPrefixes, ["cbx_", "tt", "tmdb:"]);
  // the library is data only: no stream resource, nothing claims playback
  assert.ok(!linked.resources.some((r) => r === "stream" || r?.name === "stream"));
  assert.equal(m.logo, "https://example.dev/logo.png");
  // home catalogs have no required extras, search catalogs only require search
  for (const c of m.catalogs.filter((c) => c.id.startsWith("cbx-search"))) {
    assert.deepEqual(c.extra.filter((e) => e.isRequired).map((e) => e.name), ["search"]);
  }
  for (const c of m.catalogs.filter((c) => HOME_CATALOGS.some((h) => h.id === c.id))) {
    assert.ok(!(c.extra || []).some((e) => e.isRequired));
    // Nuvio shows "View all" only for catalogs that declare skip.
    assert.ok((c.extra || []).some((e) => e.name === "skip" && !e.isRequired), `${c.id} has no skip`);
  }
});

test("every response has CORS and correct caching; OPTIONS works", async () => {
  const addon = createAddon(fakeUpstream());
  const { res } = await get(addon, "/manifest.json");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("cache-control"), /^public, max-age=300, s-maxage=3600$/);
  const opt = await addon.handle(new Request("https://x.dev/manifest.json", { method: "OPTIONS" }));
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("access-control-allow-origin"), "*");
  const missing = await get(addon, "/meta/movie/cbx_999.json");
  assert.equal(missing.res.status, 404);
  assert.equal(missing.res.headers.get("cache-control"), "no-store");
  assert.equal(missing.res.headers.get("access-control-allow-origin"), "*");
});

test("home rows are a curated set; browse catalogs have one filter each", () => {
  const m = buildManifest();
  const names = m.catalogs.map((c) => c.name);
  assert.ok(names.every((n) => !n.includes("CinemaBox •")), "no repeated prefix");
  assert.equal(new Set(m.catalogs.map((c) => `${c.type}/${c.id}`)).size, m.catalogs.length);
  assert.equal(new Set(HOME_CATALOGS.map((c) => c.name)).size, HOME_CATALOGS.length, "home names are unique");
  assert.ok(HOME_CATALOGS.length >= 18 && HOME_CATALOGS.length <= 56, `${HOME_CATALOGS.length} home rows`);
  for (const c of DISCOVER_CATALOGS) {
    const def = m.catalogs.find((x) => x.id === c.id);
    const genre = def.extra.find((e) => e.name === "genre");
    assert.ok(genre.isRequired && genre.options.length >= 2, c.id);
    assert.equal(new Set(genre.options).size, genre.options.length, `${c.id} duplicate options`);
  }
});

test("an ambiguous empty first API page is incomplete, not a valid empty catalog", async () => {
  const missingPagination = await indexPages({ search: async () => ({ results: [] }) }, "movie", {}, 1, 1);
  assert.deepEqual(missingPagination.ids, []);
  assert.equal(missingPagination.end, true);
  assert.equal(missingPagination.complete, false);

  const explicitEmpty = await indexPages({
    search: async () => ({ pagination: { current_page: 1, total_pages: 0 }, results: [] }),
  }, "movie", {}, 1, 1);
  assert.equal(explicitEmpty.complete, true);
});

const release = (n) => Array.from({ length: n }, (_, i) => ({ id: 1000 + i, type: "MOVIE", title: `Movie ${i}`, year: 2026 - Math.floor(i / 120), style: { image: `https://online02.albox.co/shows/${i}.jpg` } }));

function pagesOf(list) {
  return (params) => {
    const size = Number(params.get("page_size"));
    const page = Number(params.get("page_number"));
    const typed = list.filter((r) => r.type === params.get("type"));
    return { pagination: { current_page: page, total_pages: Math.min(200, Math.ceil(typed.length / size)) }, results: typed.slice((page - 1) * size, page * size) };
  };
}

test("release-date home rows are newest first with exact offsets (skip 0, 50, 75)", async () => {
  const all = release(400);
  const up = fakeUpstream({}, { searchPages: pagesOf(all) });
  const addon = createAddon(up);
  const a = await get(addon, "/catalog/movie/cbx-latest-movies.json");
  assert.equal(a.body.metas.length, 50);
  assert.equal(a.body.metas[0].id, "cbx_1000");
  const b = await get(addon, "/catalog/movie/cbx-latest-movies/skip=50.json");
  assert.equal(b.body.metas[0].id, "cbx_1050");
  const c = await get(addon, "/catalog/movie/cbx-latest-movies/skip=75.json");
  assert.equal(c.body.metas[0].id, "cbx_1075");
  assert.deepEqual(validateCatalogResponse(b.body, "movie"), []);
  const call = new URLSearchParams(up.calls.filter((c) => c.startsWith("search?")).at(-1).slice(7));
  assert.equal(call.get("sort"), "release_date");
  assert.equal(call.get("type"), "MOVIE");
  // category rows use the same newest-first query with the category id
  up.calls.length = 0;
  await get(addon, "/catalog/series/cbx-ramadan.json");
  const ramadan = new URLSearchParams(up.calls[0].slice(7));
  assert.equal(ramadan.get("category_id"), "50");
  assert.equal(ramadan.get("type"), "SERIES");
  assert.equal(ramadan.get("sort"), "release_date");
});

test("direct API mode bypasses the id-only index and keeps search titles when details fail", async () => {
  const all = release(120);
  const up = fakeUpstream({}, { searchPages: pagesOf(all) });
  const fetchImpl = async (url, options = {}) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    if (path.startsWith("shows/shows/dynamic/")) return new Response("upstream busy", { status: 503 });
    return up.fetchImpl(url, options);
  };
  let addon;
  const selfFetch = (req) => addon.handle(req);
  addon = createAddon({ fetchImpl, selfFetch });

  const { body } = await get(addon, "/catalog/movie/cbx-latest-movies.json");
  assert.equal(body.metas.length, 50);
  assert.equal(body.metas[0].name, all[0].title);
  assert.ok(body.metas[0].poster);
  assert.equal(up.calls.filter((path) => path.startsWith("search?")).length, 1);
});

test("home rows and browse catalogs together reach every CinemaBox category and collection", () => {
  const categories = new Set();
  const collections = new Set();
  for (const c of HOME_CATALOGS) {
    if (c.kind === "list" && c.params.categoryId) categories.add(`${c.type}:${c.params.categoryId}`);
    if (c.kind === "collection") collections.add(c.value);
    for (const src of c.sources || []) if (src.params.categoryId) categories.add(`${src.type}:${src.params.categoryId}`);
  }
  for (const c of DISCOVER_CATALOGS) {
    for (const o of DISCOVER_OPTIONS[c.id]) {
      if (o.kind === "list" && o.params.categoryId) categories.add(`${c.type}:${o.params.categoryId}`);
      if (o.kind === "collection") collections.add(o.value);
    }
  }
  const movies = [24, 25, 26, 27, 28, 31, 32, 47, 9, 44, 45, 46];
  const series = [33, 34, 35, 36, 37, 8, 39, 9, 50, 40, 41, 42, 43, 44, 45, 46];
  for (const id of movies) assert.ok(categories.has(`movie:${id}`), `movie category ${id} missing`);
  for (const id of series) assert.ok(categories.has(`series:${id}`), `series category ${id} missing`);
  for (const id of [6, 11, 19, 23, 25, 27, 32, 38]) assert.ok(collections.has(id), `collection ${id} missing`);
  // lists with a handful of titles are not offered
  assert.ok(!categories.has("movie:39") && !categories.has("movie:8"));
});

test("year filter returns exactly the items of that year", async () => {
  const all = release(1000); // 120 items per year: 2026..2018
  const up = fakeUpstream({}, { searchPages: pagesOf(all) });
  const { addon, store } = makeAddon(up);
  const label = encodeURIComponent("2024");
  const first = await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=${label}.json`);
  assert.equal(first.body.metas.length, 50);
  assert.equal(first.body.metas[0].id, `cbx_${1000 + 240}`);
  assert.ok(first.body.metas.every((m) => m.releaseInfo === "2024"));
  const third = await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=${label}&skip=100.json`);
  assert.equal(third.body.metas.length, 20);
  assert.ok(third.body.metas.every((m) => m.releaseInfo === "2024"));
  const none = await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=1990.json`);
  assert.deepEqual(none.body.metas, []);
  // served from the catalog index: the year range is stored, no list request
  assert.ok(store.map.size > 0);
  up.calls.length = 0;
  await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=${label}&skip=50.json`);
  assert.equal(up.calls.filter((c) => c.startsWith("search?")).length, 0);
});

test("year filter relocates the year when new titles shift the list (no index)", async () => {
  const all = release(1000);
  const up = fakeUpstream({}, { searchPages: pagesOf(all) });
  const store = memoryStore();
  const addon = createAddon({ ...up, store });
  const label = encodeURIComponent("2024");
  await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=${label}.json`);
  assert.equal(await store.get("year3:movie:2024"), 240);
  // 37 new 2026 titles are added at the top: 2024 now starts at 277.
  all.unshift(...Array.from({ length: 37 }, (_, i) => ({ id: 9000 + i, type: "MOVIE", title: `New ${i}`, year: 2026, style: { image: "https://online02.albox.co/shows/n.jpg" } })));
  const again = await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=${label}.json`);
  assert.equal(again.body.metas.length, 50);
  assert.equal(again.body.metas[0].id, `cbx_${1000 + 240}`);
  assert.ok(again.body.metas.every((m) => m.releaseInfo === "2024"));
  assert.equal(await store.get("year3:movie:2024"), 277);
});

test("search decodes the query and returns type-pure results", async () => {
  const up = fakeUpstream();
  const addon = createAddon(up);
  const { body } = await get(addon, `/catalog/series/cbx-search-series/search=${encodeURIComponent("one piece")}.json`);
  assert.ok(body.metas.length > 0);
  assert.ok(body.metas.every((m) => m.type === "series"));
  assert.ok(up.calls.some((c) => c.includes("q=one%20piece") && c.includes("type=SERIES")));
  const empty = await get(addon, "/catalog/series/cbx-search-series/search=.json");
  assert.deepEqual(empty.body.metas, []);
});

test("discover genre option maps to the right upstream query", async () => {
  const up = fakeUpstream();
  const addon = createAddon(up);
  const option = DISCOVER_OPTIONS["cbx-browse-series-origin"].find((o) => o.params?.categoryId === 8);
  await get(addon, `/catalog/series/cbx-browse-series-origin/genre=${encodeURIComponent(option.label)}&skip=100.json`);
  const call = up.calls.find((c) => c.startsWith("search?"));
  const params = new URLSearchParams(call.slice(7));
  assert.equal(params.get("type"), "SERIES");
  assert.equal(params.get("category_id"), "8");
  assert.equal(params.get("page_number"), "3");
  const genre = DISCOVER_OPTIONS["cbx-browse-movies-genre"].find((o) => o.params?.genre === "Sci-Fi");
  assert.equal(genre.label, "خيال علمي");
  await get(addon, `/catalog/movie/cbx-browse-movies-genre/genre=${encodeURIComponent(genre.label)}.json`);
  assert.ok(up.calls.some((c) => c.includes("genre=Sci-Fi") && c.includes("type=MOVIE")));
  // category + genre rows send both
  up.calls.length = 0;
  await get(addon, "/catalog/movie/cbx-arabic-comedy.json");
  const combo = new URLSearchParams(up.calls.find((c) => c.startsWith("search?")).slice(7));
  assert.equal(combo.get("category_id"), "24");
  assert.equal(combo.get("genre"), "Comedy");
  // ranked options keep their sort
  up.calls.length = 0;
  await get(addon, `/catalog/series/cbx-browse-series/genre=${encodeURIComponent("أُضيف حديثاً")}.json`);
  assert.equal(new URLSearchParams(up.calls.find((c) => c.startsWith("search?")).slice(7)).get("sort"), "created_at");
  // unknown option -> empty list, not an error
  const bad = await get(addon, `/catalog/movie/cbx-browse-movies-genre/genre=xyz.json`);
  assert.equal(bad.res.status, 200);
  assert.deepEqual(bad.body.metas, []);
});

test("collection option filters by type and slices", async () => {
  const addon = createAddon(fakeUpstream());
  const { body } = await get(addon, `/catalog/movie/cbx-browse-movies-collections/genre=${encodeURIComponent("استوديو جيبلي")}.json`);
  const expected = fixture("collection38.json").results.filter((r) => r.type === "MOVIE").length;
  assert.equal(body.metas.length, expected);
  assert.ok(body.metas.every((m) => m.type === "movie"));
  const years = body.metas.map((m) => Number(m.releaseInfo) || 0);
  assert.deepEqual(years, [...years].sort((a, b) => b - a), "newest year first");
});

test("movie meta maps real CinemaBox fields without guessing", async () => {
  const addon = createAddon(fakeUpstream());
  const { res, body } = await get(addon, "/meta/movie/cbx_43365.json");
  assert.equal(res.status, 200);
  assert.deepEqual(validateMetaResponse(body, "movie", "cbx_43365"), []);
  const m = body.meta;
  assert.equal(m.name, "الكلاب السبعة");
  assert.equal(m.runtime, "123 min");
  assert.equal(m.imdbRating, "5.8");
  assert.equal(m.app_extras.certification, "R");
  assert.equal(m.trailers.length, 1);
  assert.equal(m.trailers[0].source, "Kki2D_5l5bM");
  assert.equal(m.trailers[0].type, "Trailer");
  assert.ok(m.trailers[0].name);
  assert.equal(m.released, "2026-05-27T00:00:00.000Z");
  assert.ok(!m.description.endsWith("\n"));
  assert.equal(m.imdb_id, undefined);
});

test("series meta builds Nuvio episode ids and cast", async () => {
  const addon = createAddon(fakeUpstream());
  const { body } = await get(addon, "/meta/series/cbx_15335.json");
  assert.deepEqual(validateMetaResponse(body, "series", "cbx_15335"), []);
  const m = body.meta;
  assert.equal(m.videos.length, fixture("season_2589.json").episodes.length);
  assert.equal(m.videos[0].id, "cbx_15335:1:1");
  assert.equal(m.videos[0].title, "الحلقة 1");
  assert.ok(m.cast.length > 0 && m.app_extras.cast[0].name === m.cast[0]);
  assert.ok(m.app_extras.seasonPosters["1"].startsWith("https://"));
});

test("series seasons hidden from non-Iraqi IPs are discovered and verified", async () => {
  // 43292 current season 25465 = season 1; 25466, 25467 belong to the show, 25464 does not.
  const up = fakeUpstream({
    "shows/seasons/player/25466": () => fixture("season_25465.json"),
    "shows/seasons/player/25467": () => fixture("season_25465.json"),
  }, { extraSeasons: { 43292: { 25466: 2, 25467: 3 } } });
  for (const mode of ["fanout", "inline"]) {
    const { addon, invocations } = makeAddon(up, { noFanout: mode === "inline" });
    up.calls.length = 0;
    const { res, body } = await get(addon, "/meta/series/cbx_43292.json");
    assert.equal(res.status, 200, mode);
    assert.deepEqual(validateMetaResponse(body, "series", "cbx_43292"), []);
    const seasons = [...new Set(body.meta.videos.map((v) => v.season))];
    assert.deepEqual(seasons, [1, 2, 3], mode);
    // Inline (no fanout) cannot finish probing within one invocation: partial, retried soon.
    assert.match(res.headers.get("cache-control"), mode === "fanout" ? /^public, max-age=300, s-maxage=3600$/ : /max-age=120, s-maxage=120/, mode);
    assert.ok(body.meta.app_extras.seasonPosters["3"].includes("seasons%2F25467.jpg"), mode);
    // never more than the budget in one invocation
    if (mode === "fanout") {
      assert.ok(invocations.length >= 2);
      for (const inv of invocations) assert.ok(inv.calls <= SUBREQUEST_BUDGET, `${inv.path}: ${inv.calls}`);
    } else {
      assert.ok(up.calls.length <= SUBREQUEST_BUDGET, `inline made ${up.calls.length}`);
    }
  }
});

test("discovered seasons are reused from the store", async () => {
  const up = fakeUpstream({ "shows/seasons/player/25466": () => fixture("season_25465.json") }, { extraSeasons: { 43292: { 25466: 2 } } });
  const { addon } = makeAddon(up);
  await get(addon, "/meta/series/cbx_43292.json");
  up.calls.length = 0;
  const again = await get(addon, "/meta/series/cbx_43292.json");
  assert.deepEqual([...new Set(again.body.meta.videos.map((v) => v.season))], [1, 2]);
  assert.ok(!up.calls.some((c) => c.includes("season_id=")), "no probing on second load");
});

test("cast is remembered when CinemaBox omits it in later responses", async () => {
  const withCast = fixture("details_series_15335_cast.json");
  const withoutCast = structuredClone(withCast);
  withoutCast.sections = withoutCast.sections.filter((sec) => sec.section_type !== "cast");
  let calls = 0;
  const up = fakeUpstream({ "shows/shows/dynamic/15335": () => (calls++ === 0 ? withCast : withoutCast) });
  const { addon } = makeAddon(up);
  const first = await get(addon, "/meta/series/cbx_15335.json");
  assert.ok(first.body.meta.app_extras.cast.length > 0);
  const second = await get(addon, "/meta/series/cbx_15335.json");
  assert.deepEqual(second.body.meta.app_extras.cast, first.body.meta.app_extras.cast);
  assert.ok(second.body.meta.app_extras.cast.some((c) => c.photo && c.photo.startsWith("https://wsrv.nl/")));
});

test("images are resized through the image cache with the original as fallback", () => {
  const original = "http://online02.albox.co/shows/a b.jpg";
  const url = new URL(imageUrl(original, "poster"));
  assert.equal(url.origin, "https://wsrv.nl");
  assert.equal(url.searchParams.get("url"), "https://online02.albox.co/shows/a b.jpg");
  assert.equal(url.searchParams.get("default"), "https://online02.albox.co/shows/a b.jpg");
  assert.equal(url.searchParams.get("w"), "342");
  assert.equal(url.searchParams.get("q"), "75", "posters at quality 75");
  assert.equal(url.searchParams.get("output"), "webp");
  assert.equal(imageUrl("https://i3.ytimg.com/vi/x/hqdefault.jpg"), "https://i3.ytimg.com/vi/x/hqdefault.jpg");
  assert.equal(imageUrl(imageUrl(original)), imageUrl(original));
  assert.equal(imageUrl("ftp://x"), "");
});

test("URL-encoded ids and episode-style ids are handled", async () => {
  const addon = createAddon(fakeUpstream());
  const enc = await get(addon, "/meta/series/cbx_43292.json".replace("_", "%5F"));
  assert.equal(enc.res.status, 200);
  assert.deepEqual(validateMetaResponse(enc.body, "series", "cbx_43292"), []);
  const wrongType = await get(addon, "/meta/movie/cbx_43292.json");
  assert.equal(wrongType.res.status, 404);
  const foreign = await get(addon, "/meta/movie/tt0111161.json");
  assert.equal(foreign.res.status, 404);
});

test("upstream failure returns 502 with no-store, not an empty success", async () => {
  const addon = createAddon(fakeUpstream({ "shows/collections/6/more?page_size=100&page_number=1": () => new Response("boom", { status: 500 }) }));
  const { res, body } = await get(addon, "/catalog/movie/cbx-col-marvel.json");
  assert.equal(res.status, 502);
  assert.equal(body.error, "upstream_unavailable");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("series meta with partially failing seasons is short-cached", async () => {
  const details = fixture("details_series_43292.json");
  details.sections.push({ section_type: "LAST_SEASONS", data: [{ id: 999, title: "Season 2", card_type: "seasonPoster", style: {} }] });
  const addon = createAddon(fakeUpstream({ "shows/shows/dynamic/43292": () => details }));
  const { res, body } = await get(addon, "/meta/series/cbx_43292.json");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /max-age=120/);
  assert.ok(body.meta.videos.every((v) => v.season === 1));
});

test("upstream requests per invocation stay within the configured budget", async () => {
  const all = release(4000);
  const up = fakeUpstream({}, { searchPages: pagesOf(all) });
  // Every upstream request and every internal call is charged to the
  // invocation that makes it (AsyncLocalStorage tracks the invocation).
  const current = new AsyncLocalStorage();
  const stats = [];
  const fetchImpl = (...args) => {
    const inv = current.getStore();
    if (inv) inv.sub++;
    return up.fetchImpl(...args);
  };
  let addon;
  const selfFetch = (req) => {
    const parent = current.getStore();
    if (parent) parent.sub++;
    const inv = { path: new URL(req.url).pathname, sub: 0 };
    stats.push(inv);
    return current.run(inv, () => addon.handle(req));
  };
  addon = createAddon({ fetchImpl, store: memoryStore(), selfFetch });
  for (const path of ["/catalog/movie/cbx-col-marvel.json", "/catalog/movie/cbx-latest-movies/skip=50.json", `/catalog/series/cbx-browse-series-collections/genre=${encodeURIComponent("إنتاجات HBO")}.json`, "/catalog/movie/cbx-trending.json", "/catalog/movie/cbx-world-movie-horror.json"]) {
    stats.length = 0;
    const top = { path, sub: 0 };
    await current.run(top, () => get(addon, path));
    // store operations (edge cache) are charged generously: 12 per invocation
    assert.ok(top.sub <= 20, `${path} made ${top.sub} subrequests`);
    for (const inv of stats) {
      assert.match(inv.path, /^\/_cbx\/(cards|index|ixpages|ixyears)\//);
      assert.ok(inv.sub <= 40, `${inv.path} made ${inv.sub} subrequests`);
    }
  }
});

test("extra parsing keeps encoded ampersands", () => {
  assert.deepEqual(parseExtra("search=tom%20%26%20jerry&skip=50"), { search: "tom & jerry", skip: "50" });
  assert.deepEqual(parseExtra("genre=%D8%A3%D9%86%D9%85%D9%8A"), { genre: "أنمي" });
});

test("mappers: release placeholder, specials, duplicates, generic titles", () => {
  assert.equal(parseReleaseDate("-2208988800000"), null);
  assert.equal(toCatalogItem({ id: 1, type: "ACTOR", title: "x" }), null);
  const videos = buildVideos("cbx_1", [{
    season: { id: 5, number: 1, poster: "" },
    episodes: [
      { episode_number: 1, title: "episode 1" },
      { episode_number: 1, title: "dup" },
      { episode_number: 0, title: "episode of East Blue.mp4" },
      { episode_number: 2, title: "Romance Dawn", length: 1500, image: "http://img.example/a.jpg" },
    ],
  }]);
  assert.deepEqual(videos.map((v) => v.id), ["cbx_1:0:1", "cbx_1:1:1", "cbx_1:1:2"]);
  assert.equal(videos[0].title, "episode of East Blue");
  assert.equal(videos[2].runtime, 25);
  assert.equal(new URL(videos[2].thumbnail).searchParams.get("url"), "https://img.example/a.jpg");
});

test("seasons reported by the plugin are verified before they are stored", async () => {
  const up = fakeUpstream({
    "shows/seasons/player/25466": () => fixture("season_25465.json"),
    "shows/seasons/player/30000": () => fixture("season_25465.json"),
  }, { extraSeasons: { 43292: { 25466: 2, 30000: 5 } } });
  const { addon } = makeAddon(up);
  const before = await get(addon, "/meta/series/cbx_43292.json");
  assert.deepEqual([...new Set(before.body.meta.videos.map((v) => v.season))], [1, 2]);
  // 30000 belongs to the show (far away), 2589 belongs to another show.
  const report = await get(addon, "/_cbx/report/43292/25465,25466,30000,2589.json");
  assert.equal(report.res.status, 200);
  assert.equal(report.body.added, 1);
  assert.equal(report.body.rejected, 1);
  const after = await get(addon, "/meta/series/cbx_43292.json");
  assert.deepEqual([...new Set(after.body.meta.videos.map((v) => v.season))], [1, 2, 5]);
  const bad = await get(addon, "/_cbx/report/43292/abc.json");
  assert.equal(bad.res.status, 404);
});

test("missing cast is fetched once with an uncached request and remembered", async () => {
  const withCast = fixture("details_series_15335_cast.json");
  const withoutCast = structuredClone(withCast);
  withoutCast.sections = withoutCast.sections.filter((sec) => sec.section_type !== "cast");
  const langs = [];
  const up = fakeUpstream({
    "shows/shows/dynamic/15335": (headers) => {
      langs.push(headers["Accept-Language"]);
      return /^q[a-t][a-z], ar;q=0\.9$/.test(headers["Accept-Language"]) ? withCast : withoutCast;
    },
  });
  const { addon } = makeAddon(up);
  const first = await get(addon, "/meta/series/cbx_15335.json");
  assert.ok(first.body.meta.app_extras.cast.length > 0);
  assert.equal(langs.filter((l) => l !== "ar").length, 1);
  const second = await get(addon, "/meta/series/cbx_15335.json");
  assert.deepEqual(second.body.meta.app_extras.cast, first.body.meta.app_extras.cast);
  assert.equal(langs.filter((l) => l !== "ar").length, 1, "no extra request once stored");

  // A show without cast on CinemaBox: one extra request, then remembered as none.
  const noCast = [];
  const up2 = fakeUpstream({ "shows/shows/dynamic/15335": (h) => (noCast.push(h["Accept-Language"]), withoutCast) });
  const second2 = makeAddon(up2);
  await get(second2.addon, "/meta/series/cbx_15335.json");
  await get(second2.addon, "/meta/series/cbx_15335.json");
  assert.equal(noCast.filter((l) => l !== "ar").length, 1);
});

test("year list does not depend on the global-scope clock and skips unknown-year pages", async () => {
  const { discoverOptions } = await import("../src/config.js");
  const at1970 = discoverOptions("cbx-browse-movies-year", new Date(0)).filter((o) => o.kind === "year");
  assert.equal(at1970[0].value, 2026);
  assert.equal(at1970.at(-2).value, 1950);
  assert.deepEqual(at1970.at(-1).value, { before: 1950 });
  // 1975 x100, then a full page of year 0 (no date), then 1963 x100, 1900 placeholders.
  const list = [
    ...Array.from({ length: 150 }, (_, i) => ({ id: 1 + i, type: "MOVIE", title: `a${i}`, year: 1975 })),
    ...Array.from({ length: 100 }, (_, i) => ({ id: 500 + i, type: "MOVIE", title: `z${i}`, year: 0 })),
    ...Array.from({ length: 120 }, (_, i) => ({ id: 1000 + i, type: "MOVIE", title: `b${i}`, year: 1963 })),
    ...Array.from({ length: 30 }, (_, i) => ({ id: 2000 + i, type: "MOVIE", title: `c${i}`, year: 1900 })),
  ];
  const up = fakeUpstream({}, { searchPages: pagesOf(list) });
  const { addon } = makeAddon(up);
  const y1963 = await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=1963.json`);
  assert.equal(y1963.body.metas.length, 50);
  assert.equal(y1963.body.metas[0].id, "cbx_1000");
  const y1975 = await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=1975&skip=100.json`);
  assert.equal(y1975.body.metas.length, 50);
  assert.ok(y1975.body.metas.every((m) => m.releaseInfo === "1975"));
  const y1970 = await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=1970.json`);
  assert.deepEqual(y1970.body.metas, []);
});

test("year browse: the 'before' option lists the older known years and series start at 1970", async () => {
  const { discoverOptions } = await import("../src/config.js");
  const series = discoverOptions("cbx-browse-series-year", new Date(0)).filter((o) => o.kind === "year");
  assert.equal(series.at(-2).value, 1970);
  assert.deepEqual(series.at(-1).value, { before: 1970 });
  assert.equal(series.at(-1).label, "قبل 1970");
  assert.ok(!series.some((o) => o.value === 1960), "empty 1950-1969 series years are no longer options");
  const list = [
    ...Array.from({ length: 60 }, (_, i) => ({ id: 1 + i, type: "MOVIE", title: `a${i}`, year: 1975 })),
    ...Array.from({ length: 30 }, (_, i) => ({ id: 300 + i, type: "MOVIE", title: `m${i}`, year: 1948 })),
    ...Array.from({ length: 30 }, (_, i) => ({ id: 400 + i, type: "MOVIE", title: `n${i}`, year: 1931 })),
    ...Array.from({ length: 20 }, (_, i) => ({ id: 500 + i, type: "MOVIE", title: `z${i}`, year: 0 })),
  ];
  const { addon } = makeAddon(fakeUpstream({}, { searchPages: pagesOf(list) }));
  const label = encodeURIComponent("قبل 1950");
  const first = await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=${label}.json`);
  assert.equal(first.body.metas.length, 50);
  assert.equal(first.body.metas[0].id, "cbx_300");
  assert.ok(first.body.metas.every((m) => m.releaseInfo === "1948" || m.releaseInfo === "1931"));
  const second = await get(addon, `/catalog/movie/cbx-browse-movies-year/genre=${label}&skip=50.json`);
  assert.equal(second.body.metas.length, 10);
  assert.ok(second.body.metas.every((m) => m.releaseInfo === "1931"));
});

// ---- card completion (v2.2.0) -------------------------------------------------

const detailsOf = (id, type, { year, image = "", background = "", logo = "" } = {}) => ({
  post_info: {
    id,
    type,
    title: `Title ${id}`,
    image,
    background_image: background,
    logo,
    release_date: year ? String(Date.UTC(year, 5, 1)) : "-2208988800000",
  },
  sections: [],
});

test("collection rows get the release year from the details; the old top 250 row is removed", async () => {
  const years = { 7476: 2001, 10133: 2013, 1459: 1988 };
  const overrides = {};
  for (const [id, year] of Object.entries(years)) overrides[`shows/shows/dynamic/${id}`] = () => detailsOf(Number(id), "MOVIE", { year });
  const { addon } = makeAddon(fakeUpstream(overrides));
  const { body } = await get(addon, "/catalog/movie/cbx-col-marvel.json");
  assert.equal(body.metas.find((m) => m.id === "cbx_10133").releaseInfo, "2013");
  assert.deepEqual(validateCatalogResponse(body, "movie"), []);
  // 3.21.5: the old "أفضل 250 فيلماً" row is gone (replaced by the IMDb rows).
  const gone = await get(addon, "/catalog/movie/cbx-col-top250.json");
  assert.equal(gone.res.status, 404);
});

test("collections are ordered by the real release year from the details", async () => {
  const years = { 7476: 2001, 10133: 2013, 1459: 1988, 4130: 2008, 4141: 2004, 9833: 1997, 9828: 1989, 12067: 2023, 9366: 1986, 11774: 2010, 10910: 1984 };
  const overrides = {};
  for (const [id, year] of Object.entries(years)) overrides[`shows/shows/dynamic/${id}`] = () => detailsOf(Number(id), "MOVIE", { year });
  const { addon } = makeAddon(fakeUpstream(overrides));
  const { body } = await get(addon, `/catalog/movie/cbx-browse-movies-collections/genre=${encodeURIComponent("استوديو جيبلي")}.json`);
  assert.equal(body.metas.length, 11);
  const got = body.metas.map((m) => Number(m.releaseInfo));
  assert.deepEqual(got, Object.values(years).sort((a, b) => b - a));
  assert.equal(body.metas[0].id, "cbx_12067");
});

test("posters fall back to the details image, then to the cropped background", () => {
  const listImage = "https://cdn9.albox.co/storage/CLOUD01/shows/a.jpg";
  const detailsImage = "https://online09.albox.co/storage/CLOUD01/shows/a.jpg";
  const bg = "https://online06.albox.co/storage/disk60/shows/bg.jpg";
  const item = { id: 5, type: "MOVIE", title: "X", style: { image: listImage } };
  const meta = toCatalogItem(item, { type: "movie", year: 2019, image: detailsImage, background: bg });
  // wsrv tries the list image, then the details image, then the background.
  const step1 = new URL(meta.poster);
  assert.equal(step1.searchParams.get("url"), listImage);
  const step2 = new URL(step1.searchParams.get("default"));
  assert.equal(step2.searchParams.get("url"), detailsImage);
  const step3 = new URL(step2.searchParams.get("default"));
  assert.equal(step3.searchParams.get("url"), bg);
  assert.equal(step3.searchParams.get("fit"), "cover");
  // last resort: the original details image, loaded directly by the device
  assert.equal(step3.searchParams.get("default"), detailsImage);
  assert.equal(meta.releaseInfo, "2019");
  assert.ok(meta.background.startsWith("https://wsrv.nl/"));

  // no poster anywhere: the background is used, cropped to 2:3
  const noImage = toCatalogItem({ id: 6, type: "SERIES", title: "Y", style: {} }, { background: bg });
  const crop = new URL(noImage.poster);
  assert.equal(crop.searchParams.get("url"), bg);
  assert.equal(crop.searchParams.get("h"), "513");
  assert.equal(noImage.posterShape, "poster");

  // nothing extra known: unchanged single-step image
  assert.equal(toCatalogItem(item).poster, imageUrl(listImage, "poster"));
  // the list year wins; a details record of another type is ignored
  assert.equal(toCatalogItem({ ...item, year: 2020 }, { year: 2019 }).releaseInfo, "2020");
  assert.equal(toCatalogItem(item, { type: "series", year: 2019 }).releaseInfo, undefined);
});

test("card batches are cached and a failed batch only shortens the catalog cache", async () => {
  const up = fakeUpstream();
  const { addon, invocations } = makeAddon(up);
  const { res } = await get(addon, "/catalog/movie/cbx-col-marvel.json");
  // Full catalog cache, ending with the hour of the index build (stable pages).
  const age = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control"))?.[1]);
  // Catalog pages end with the hour of the index build: near the end of the
  // hour every catalog lifetime is shortened to the seconds left (epochLeft).
  assert.ok(Number.isFinite(age) && age >= 0 && age <= CACHE.catalog, `max-age ${age}`);
  assert.ok(invocations.some((i) => i.path.startsWith("/_cbx/cards/")));
  const batch = invocations.find((i) => i.path.startsWith("/_cbx/cards/"));
  const direct = await get(addon, batch.path);
  assert.match(direct.res.headers.get("cache-control"), /max-age=259200/);
  assert.equal(direct.body.complete, true);
  const bad = await get(addon, "/_cbx/cards/" + Array.from({ length: 21 }, (_, i) => i + 1).join(",") + ".json");
  assert.equal(bad.res.status, 404);

  const failing = makeAddon(fakeUpstream(), { noFanout: true });
  const partial = await get(failing.addon, "/catalog/movie/cbx-col-marvel.json");
  assert.equal(partial.res.status, 200);
  assert.ok(partial.body.metas.length > 0);
  const partialAge = Number(/max-age=(\d+)/.exec(partial.res.headers.get("cache-control"))?.[1]);
  assert.ok(partialAge <= 120 && partialAge >= Math.min(120, epochLeft()) - 2, `partial max-age ${partialAge}`);
});

test("titles CinemaBox reports as gone are not listed", async () => {
  const up = fakeUpstream({}, { gone: [9833, 1459] });
  const { addon } = makeAddon(up);
  const { body } = await get(addon, `/catalog/movie/cbx-browse-movies-collections/genre=${encodeURIComponent("استوديو جيبلي")}.json`);
  const ids = body.metas.map((m) => m.id);
  assert.ok(!ids.includes("cbx_9833") && !ids.includes("cbx_1459"));
  assert.equal(ids.length, fixture("collection38.json").results.filter((r) => r.type === "MOVIE").length - 2);
});

test("seasons uploaded up to 17 ids apart are all found (Bab al-Hara layout)", async () => {
  // 43292 current season 25465; seasons 2..4 at +3, +4, +21 (gap of 17 ids).
  const up = fakeUpstream({
    "shows/seasons/player/25468": () => fixture("season_25465.json"),
    "shows/seasons/player/25469": () => fixture("season_25465.json"),
    "shows/seasons/player/25486": () => fixture("season_25465.json"),
  }, { extraSeasons: { 43292: { 25468: 2, 25469: 3, 25486: 4 } } });
  const { addon, invocations } = makeAddon(up);
  const { body } = await get(addon, "/meta/series/cbx_43292.json");
  assert.deepEqual([...new Set(body.meta.videos.map((v) => v.season))], [1, 2, 3, 4]);
  for (const inv of invocations) assert.ok(inv.calls <= SUBREQUEST_BUDGET, `${inv.path}: ${inv.calls}`);
});

test("a reported season list (from Iraq) is verified, kept long and stops probing", async () => {
  // Far-away seasons (like Al-Hayba 944, 5864...) can only come from a report.
  const up = fakeUpstream({
    "shows/seasons/player/900": () => fixture("season_25465.json"),
    "shows/seasons/player/5000": () => fixture("season_25465.json"),
  }, { extraSeasons: { 43292: { 900: 3, 5000: 2 } } });
  const store = memoryStore();
  const { addon } = makeAddon(up, { store });
  const r = await get(addon, "/_cbx/report/43292/25465,5000,900,777.json");
  assert.equal(r.body.added, 3); // 25465 (current), 5000, 900
  assert.equal(r.body.rejected, 1); // 777 belongs to another show
  assert.equal(r.body.pending, 0);
  // 3.34.0: a list with a foreign id is not CinemaBox's own list: its
  // verified seasons are kept, but it does not count as confirmed.
  assert.equal(r.body.complete, false);
  const again = await get(addon, "/_cbx/report/43292/25465,5000,900.json");
  assert.equal(again.body.complete, true);
  const entry = store.map.get("seasons2:43292");
  assert.ok(entry.expires - Date.now() > 20 * 24 * 3600 * 1000, "reported seasons are kept ~30 days");
  assert.equal(JSON.parse(entry.value).reported, true);
  up.calls.length = 0;
  const { body } = await get(addon, "/meta/series/cbx_43292.json");
  assert.deepEqual([...new Set(body.meta.videos.map((v) => v.season))], [1, 2, 3]);
  assert.ok(!up.calls.some((c) => c.includes("season_id=")), "no probing once a full list was reported");
});

test("responses are edge-cached under a versioned key", async () => {
  const { edgeCacheKey, DATA_VERSION, ADDON_VERSION } = await import("../src/config.js");
  const key = edgeCacheKey("https://x.dev/catalog/movie/cbx-trending.json?a=1");
  assert.equal(new URL(key.url).searchParams.get("__cbx_v"), DATA_VERSION);
  assert.equal(new URL(key.url).searchParams.get("a"), "1");
  // Manifests (plain and settings URLs) follow the release: a new version is
  // never answered by the previous release's copy.
  for (const u of ["https://x.dev/manifest.json", "https://x.dev/cfg_eyJnZiI6MH0/manifest.json"]) {
    const k = new URL(edgeCacheKey(u).url);
    assert.equal(k.searchParams.get("__cbx_v"), `m${ADDON_VERSION}`);
    assert.match(k.pathname, /manifest\.json$/);
  }
  assert.notEqual(new URL(edgeCacheKey("https://x.dev/cfg_eyJnZiI6MH0/manifest.json").url).pathname, new URL(edgeCacheKey("https://x.dev/cfg_eyJnZiI6MX0/manifest.json").url).pathname, "each settings URL keeps its own manifest");
});

test("genre browsing lists the genre newest first and pages with skip", async () => {
  const seen = [];
  // series ids 6001.. have series details (bare details of the fake are movies)
  const seriesDetails = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`shows/shows/dynamic/${6001 + i}`, () => ({ post_info: { id: 6001 + i, type: "SERIES", title: `S ${i}` }, sections: [] })]));
  const up = fakeUpstream(seriesDetails, {
    searchPages: (params) => {
      seen.push(Object.fromEntries(params));
      const size = Number(params.get("page_size"));
      const page = Number(params.get("page_number"));
      const base = params.get("type") === "SERIES" ? 6001 : 5001;
      const items = Array.from({ length: 130 }, (_, i) => ({ id: base + i, type: params.get("type"), title: `Horror ${i}`, year: 2026 - Math.floor(i / 20), style: { image: "https://online02.albox.co/shows/a.jpg" } }));
      return { pagination: { current_page: page, total_pages: Math.ceil(130 / size) }, results: items.slice((page - 1) * size, page * size) };
    },
  });
  const { addon } = makeAddon(up);
  const horror = encodeURIComponent("رعب");
  for (const [type, id] of [["movie", "cbx-browse-movies-genre"], ["series", "cbx-browse-series-genre"]]) {
    seen.length = 0;
    const { res, body } = await get(addon, `/catalog/${type}/${id}/genre=${horror}&skip=50.json`);
    assert.equal(res.status, 200);
    assert.equal(body.metas.length, 50);
    assert.equal(body.metas[0].id, type === "series" ? "cbx_6051" : "cbx_5051");
    const listed = seen.filter((q) => q.sort !== "created_at"); // recently added: genre gap check
    assert.ok(listed.length > 0 && listed.every((q) => q.genre === "Horror" && q.sort === "release_date"));
    const last = await get(addon, `/catalog/${type}/${id}/genre=${horror}&skip=100.json`);
    assert.equal(last.body.metas.length, 30);
  }
  const m = buildManifest();
  for (const id of ["cbx-browse-movies-genre", "cbx-browse-series-genre", "cbx-world-movie-horror"]) assert.ok(m.catalogs.find((c) => c.id === id).extra.some((e) => e.name === "skip"));
});

test("plugin sync: probed series are wanted first, cursor advances and wraps", async () => {
  const up = fakeUpstream({
    "shows/seasons/player/25466": () => fixture("season_25465.json"),
    "shows/seasons/player/25467": () => fixture("season_25465.json"),
  }, { extraSeasons: { 43292: { 25466: 2, 25467: 3 } } });
  const { addon } = makeAddon(up);
  let r = await get(addon, "/_cbx/sync/next.json");
  assert.deepEqual(r.body, { page: 1, wanted: [] });
  assert.equal(r.res.headers.get("cache-control"), "no-store");
  // Opening a series whose seasons were only probed queues it for the plugin.
  await get(addon, "/meta/series/cbx_43292.json");
  r = await get(addon, "/_cbx/sync/next.json");
  assert.deepEqual(r.body, { page: 2, wanted: [43292] });
  r = await get(addon, "/_cbx/sync/next.json?total=2");
  assert.deepEqual(r.body, { page: 1, wanted: [] }); // page 3 > total 2: wraps
  // A reported list is complete: the series is no longer queued.
  await get(addon, "/_cbx/report/43292/25465,25466,25467.json");
  await get(addon, "/meta/series/cbx_43292.json");
  r = await get(addon, "/_cbx/sync/next.json");
  assert.deepEqual(r.body.wanted, []);
});

test("movie meta: details and cast are requested together, not one after the other", async () => {
  const withCast = fixture("details_movie_43365.json");
  const withoutCast = structuredClone(withCast);
  withoutCast.sections = (withoutCast.sections || []).filter((sec) => sec.section_type !== "cast");
  const up = fakeUpstream({
    "shows/shows/dynamic/43365": (h) => (/^q[a-t][a-z], ar;q=0\.9$/.test(h["Accept-Language"]) ? withCast : withoutCast),
  });
  let inFlight = 0;
  let peak = 0;
  const slow = async (url, options) => {
    const detail = /shows\/shows\/dynamic\/43365$/.test(String(url));
    if (detail) peak = Math.max(peak, ++inFlight);
    await new Promise((r) => setTimeout(r, 40));
    try {
      return await up.fetchImpl(url, options);
    } finally {
      if (detail) inFlight--;
    }
  };
  const addon = createAddon({ fetchImpl: slow, store: memoryStore() });
  const t0 = Date.now();
  const { res, body } = await get(addon, "/meta/movie/cbx_43365.json");
  assert.equal(res.status, 200);
  assert.equal(peak, 2, "cached details and uncached (cast) details in flight at the same time");
  assert.ok(Date.now() - t0 < 80, "about one upstream round trip, not two");
  assert.deepEqual(validateMetaResponse(body, "movie", "cbx_43365"), []);
});

test("a movie loaded by a catalog card batch opens without asking CinemaBox for its details again", async () => {
  const langs = [];
  const details = fixture("details_movie_43365.json");
  const up = fakeUpstream({ "shows/shows/dynamic/43365": (h) => (langs.push(h["Accept-Language"]), details) });
  const { addon } = makeAddon(up);
  const batch = await get(addon, "/_cbx/cards/43365.json");
  assert.equal(batch.res.status, 200);
  assert.deepEqual(langs, ["ar"], "the card batch read the details once");
  const meta = await get(addon, "/meta/movie/cbx_43365.json");
  assert.equal(meta.res.status, 200);
  assert.equal(langs.filter((l) => l === "ar").length, 1, "meta used the kept details");
  assert.ok(meta.body.meta.name);
  // Series details are never kept: a series page always reads them live.
  const s = await get(addon, "/_cbx/cards/43292.json");
  assert.equal(s.res.status, 200);
  const before = up.calls.filter((c) => c === "shows/shows/dynamic/43292").length;
  await get(addon, "/meta/series/cbx_43292.json");
  assert.ok(up.calls.filter((c) => c === "shows/shows/dynamic/43292").length > before);
});

test("search answers without waiting for slow details: title, poster and year from the search result", async () => {
  const results = Array.from({ length: 6 }, (_, i) => ({ id: 7000 + i, type: "MOVIE", title: `Slow ${i}`, year: 2026, style: { image: `https://online01.albox.co/shows/s${i}.jpg` } }));
  const up = fakeUpstream({}, { searchPages: () => ({ pagination: { current_page: 1, total_pages: 1 }, results }) });
  const slow = async (url, options) => {
    if (/shows\/shows\/dynamic\/70\d\d$/.test(String(url))) await new Promise((r) => setTimeout(r, 1800));
    return up.fetchImpl(url, options);
  };
  const { addon } = makeAddon({ fetchImpl: slow, calls: up.calls });
  const t0 = Date.now();
  const { res, body } = await get(addon, "/catalog/movie/cbx-search-movies/search=slow.json");
  const ms = Date.now() - t0;
  assert.equal(res.status, 200);
  assert.ok(ms < 1500, `answered in ${ms} ms`);
  assert.deepEqual(body.metas.map((m) => m.name), results.map((r) => r.title));
  assert.ok(body.metas.every((m) => m.poster && m.releaseInfo === "2026"));
  assert.match(res.headers.get("cache-control"), /s-maxage=120\b/, "short cache: the next answer has the full cards");
  assert.deepEqual(validateCatalogResponse(body), []);
});

test("a title opened before opens at once from its kept meta; an old one is rebuilt after the answer", async () => {
  const { metaKeepKey } = await import("../src/addon.js");
  const { metaVersion } = await import("../src/config.js");
  const DATA_VERSION = metaVersion("movie");
  const up = fakeUpstream();
  const { addon, store } = makeAddon(up);
  const first = await get(addon, "/meta/movie/cbx_43365.json");
  assert.equal(first.res.status, 200);
  const kept = await store.get(metaKeepKey("movie", "cbx_43365"));
  assert.equal(kept.v, DATA_VERSION);
  assert.equal(kept.meta.id, "cbx_43365");

  // Opened again: no CinemaBox request.
  const n = up.calls.length;
  const again = await get(addon, "/meta/movie/cbx_43365.json");
  assert.deepEqual(again.body.meta, first.body.meta);
  assert.equal(up.calls.length, n);

  // Kept by an older version: answered at once (short cache), rebuilt after.
  await store.put(metaKeepKey("movie", "cbx_43365"), { ...kept, v: "0.0.1", meta: { ...kept.meta, name: "old" } }, 3600);
  const waits = [];
  const res = await addon.handle(new Request("https://cinemabox-library.test/meta/movie/cbx_43365.json"), {}, { waitUntil: (p) => waits.push(p) });
  const body = await res.json();
  assert.equal(body.meta.name, "old");
  assert.match(res.headers.get("cache-control"), new RegExp(`max-age=${CACHE.metaPartial}\\b`));
  await Promise.all(waits);
  const rebuilt = await store.get(metaKeepKey("movie", "cbx_43365"));
  assert.equal(rebuilt.v, DATA_VERSION);
  assert.equal(rebuilt.meta.name, first.body.meta.name);
});


test("direct API mode serves exclusive world horror shelves from CinemaBox genre search", async () => {
  const searches = [];
  const movies = [
    { id: 8101, type: "MOVIE", title: "Direct Horror Movie", year: 2026, style: { image: "https://online01.albox.co/shows/horror.jpg" } },
  ];
  const series = [
    { id: 8102, type: "SERIES", title: "Direct Horror Series", year: 2026, style: { image: "https://online01.albox.co/shows/horror-series.jpg" } },
  ];
  const up = fakeUpstream({}, {
    searchPages: (params) => {
      searches.push(params);
      const isMovie = params.get("category_id") === "25";
      const results = params.get("genre") === "Horror" || !params.has("genre")
        ? (isMovie ? movies : series)
        : [];
      return { pagination: { current_page: Number(params.get("page_number")) || 1, total_pages: 1 }, results };
    },
  });
  const fetchImpl = async (url, options = {}) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    if (path === "shows/shows/dynamic/8101") {
      return new Response(JSON.stringify({
        post_info: { id: 8101, type: "MOVIE", title: "Direct Horror Movie", release_date: "2026-01-01", genres: ["رعب"] },
        sections: [],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (path === "shows/shows/dynamic/8102") {
      return new Response(JSON.stringify({
        post_info: { id: 8102, type: "SERIES", title: "Direct Horror Series", release_date: "2026-01-01", genres: ["رعب"] },
        sections: [],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return up.fetchImpl(url, options);
  };
  const addon = createAddon({ fetchImpl });
  const movie = await get(addon, "/catalog/movie/cbx-world-movie-horror.json");
  assert.equal(movie.res.status, 200);
  assert.equal(movie.body.metas[0].name, "Direct Horror Movie");
  assert.ok(searches.some((p) => p.get("category_id") === "25" && p.get("genre") === "Horror"));

  const seriesAddon = createAddon({ fetchImpl });
  const show = await get(seriesAddon, "/catalog/series/cbx-world-series-horror.json");
  assert.equal(show.res.status, 200);
  assert.equal(show.body.metas[0].name, "Direct Horror Series");
  assert.ok(searches.some((p) => p.get("category_id") === "33" && p.get("genre") === "Horror"));
});


test("direct streaming provider shelves match TMDB hits to CinemaBox without a registry", async () => {
  const { directProviderSlice } = await import("../src/providers.js");
  const tmdb = {
    async get(path) {
      if (path.startsWith("watch/providers/")) return { results: [{ provider_name: "Netflix", provider_id: 8 }] };
      if (path === "discover/movie") return { results: [{ id: 9001, title: "Provider Movie", original_title: "Provider Movie", release_date: "2025-01-01", popularity: 40, poster_path: "/movie.jpg" }] };
      if (path === "discover/tv") return { results: [{ id: 9002, name: "Provider Series", original_name: "Provider Series", first_air_date: "2024-01-01", popularity: 30 }] };
      return null;
    },
  };
  const client = {
    async search({ q, type }) {
      const series = type === "SERIES";
      return { results: [{ id: series ? 8102 : 8101, type, title: q, year: series ? 2024 : 2025, style: { image: "https://example.test/poster.jpg" } }] };
    },
  };
  const rows = await directProviderSlice({ client, tmdb, key: "netflix", region: "IQ" });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((x) => x.id).sort(), [8101, 8102]);
  assert.ok(rows.some((x) => x.type === "SERIES"));
});

test("direct Nuvio shelves apply genre filters and map only exact CinemaBox matches", async () => {
  const { directNuvioSlice } = await import("../src/providers.js");
  let requested = null;
  const tmdb = {
    async get(path, params) {
      requested = { path, params };
      return { results: [
        { id: 9101, title: "Action Match", original_title: "Action Match", release_date: "2025-01-01", genre_ids: [28] },
        { id: 9102, title: "Comedy Excluded", original_title: "Comedy Excluded", release_date: "2025-01-01", genre_ids: [35] },
      ] };
    },
  };
  const client = {
    async search({ q, type }) {
      return { results: [{ id: 8201, type, title: q, year: 2025 }] };
    },
  };
  const rows = await directNuvioSlice({ client, tmdb, id: "trending-movies", type: "movie", genre: "Action" });
  assert.equal(requested.path, "discover/movie");
  assert.deepEqual(rows.map((x) => x.title), ["Action Match"]);
  assert.equal(rows[0].id, 8201);
});


test("direct world action shelf uses exclusive genre membership and retains CinemaBox search order", async () => {
  const { assignWorld } = await import("../src/worldsections.js");
  assert.equal(assignWorld("movie", [1], { Action: new Set([1]), "Sci-Fi": new Set([1]) }).scifi[0], 1);
  const movies = [
    { id: 8201, type: "MOVIE", title: "Action Only", year: 2026, style: { image: "https://example.test/action.jpg" } },
    { id: 8202, type: "MOVIE", title: "Adventure Only", year: 2026, style: { image: "https://example.test/adventure.jpg" } },
    { id: 8203, type: "MOVIE", title: "Higher Priority Sci-Fi", year: 2026, style: { image: "https://example.test/scifi.jpg" } },
  ];
  const up = fakeUpstream({}, {
    searchPages: (params) => {
      const genre = params.get("genre");
      const results = !genre ? movies
        : genre === "Action" ? [movies[0], movies[2]]
        : genre === "Adventure" ? [movies[1], movies[2]]
        : genre === "Sci-Fi" ? [movies[2]]
        : [];
      return { pagination: { current_page: 1, total_pages: 1 }, results };
    },
  });
  const addon = createAddon({ fetchImpl: up.fetchImpl });
  const { body } = await get(addon, "/catalog/movie/cbx-browse-movies-world/genre=أفلام أكشن ومغامرات.json");
  assert.deepEqual(body.metas.map((x) => x.name), ["Action Only", "Adventure Only"]);
});


test("metadata built by one addon instance is reused by a separate instance through shared Redis", async () => {
  const data = new Map();
  const redisFetch = async (_url, init) => {
    const [op, key, value] = JSON.parse(init.body);
    if (op === "SET") {
      data.set(key, value);
      return Response.json({ result: "OK" });
    }
    if (op === "GET") return Response.json({ result: data.get(key) ?? null });
    throw new Error(`Unexpected Redis command: ${op}`);
  };
  const up = fakeUpstream();
  const options = { url: "https://redis.example.test", token: "test-token", fetchImpl: redisFetch };
  const first = makeAddon(up, { store: redisStore(options) });
  const firstResponse = await get(first.addon, "/meta/movie/cbx_43365.json");
  assert.equal(firstResponse.res.status, 200);
  assert.ok(data.has("cbx:v1:mk:movie:cbx_43365"), "canonical metadata record was persisted");

  const detailCalls = up.calls.filter((path) => path === "shows/shows/dynamic/43365").length;
  const second = makeAddon(up, { store: redisStore(options) });
  const secondResponse = await get(second.addon, "/meta/movie/cbx_43365.json");
  assert.equal(secondResponse.res.status, 200);
  assert.equal(secondResponse.body.meta.name, firstResponse.body.meta.name);
  assert.equal(up.calls.filter((path) => path === "shows/shows/dynamic/43365").length, detailCalls,
    "the second instance did not refetch CinemaBox details");
});
