import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAddon, buildManifest, parseExtra } from "../src/addon.js";
import { buildVideos, parseReleaseDate, toCatalogItem } from "../src/mappers.js";
import { DISCOVER_OPTIONS, HOME_CATALOGS } from "../src/config.js";
import { validateCatalogResponse, validateManifest, validateMetaResponse } from "../scripts/nuvio-schema.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

// Fake CinemaBox upstream backed by real captured responses.
function fakeUpstream(overrides = {}) {
  const calls = [];
  const routes = {
    "home": () => fixture("home.json"),
    "home/section/104/more?page_size=50&page_number=1": () => fixture("section104_p1.json"),
    "home/section/104/more?page_size=50&page_number=2": () => fixture("section104_p2.json"),
    "shows/collections/38/more?page_size=100&page_number=1": () => fixture("collection38.json"),
    "shows/shows/dynamic/43365": () => fixture("details_movie_43365.json"),
    "shows/shows/dynamic/43292": () => fixture("details_series_43292.json"),
    "shows/shows/dynamic/15335": () => fixture("details_series_15335_cast.json"),
    "shows/seasons/player/25465": () => fixture("season_25465.json"),
    "shows/seasons/player/2589": () => fixture("season_2589.json"),
    ...overrides,
  };
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    calls.push(path);
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("Not Found", { status: 404 });
    let route = routes[path];
    if (!route && path.startsWith("search?")) {
      const params = new URLSearchParams(path.slice(7));
      if (params.get("q") === "one piece" && params.get("type") === "SERIES") route = () => fixture("search_onepiece_series.json");
      else route = () => ({ pagination: { current_page: 1, total_pages: 0 }, results: [] });
    }
    if (!route) return new Response(JSON.stringify({ message: "error" }), { status: 400 });
    const value = route();
    if (value instanceof Response) return value;
    return new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { fetchImpl, calls };
}

async function get(addon, path) {
  const res = await addon.handle(new Request(`https://cinemabox-library.pages.dev${path}`));
  return { res, body: res.status === 204 ? null : await res.json() };
}

test("manifest is valid for Nuvio and only claims cbx_ ids", () => {
  const m = buildManifest("https://example.dev");
  assert.deepEqual(validateManifest(m), []);
  assert.deepEqual(m.idPrefixes, ["cbx_"]);
  assert.deepEqual(m.resources, ["catalog", { name: "meta", types: ["movie", "series"], idPrefixes: ["cbx_"] }]);
  assert.equal(m.logo, "https://example.dev/logo.png");
  // home catalogs have no required extras, search catalogs only require search
  for (const c of m.catalogs.filter((c) => c.id.startsWith("cbx-search"))) {
    assert.deepEqual(c.extra.filter((e) => e.isRequired).map((e) => e.name), ["search"]);
  }
  for (const c of m.catalogs.filter((c) => HOME_CATALOGS.some((h) => h.id === c.id))) {
    assert.ok(!(c.extra || []).some((e) => e.isRequired));
  }
});

test("every response has CORS and correct caching; OPTIONS works", async () => {
  const addon = createAddon(fakeUpstream());
  const { res } = await get(addon, "/manifest.json");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("cache-control"), /max-age=3600/);
  const opt = await addon.handle(new Request("https://x.dev/manifest.json", { method: "OPTIONS" }));
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("access-control-allow-origin"), "*");
  const missing = await get(addon, "/meta/movie/cbx_999.json");
  assert.equal(missing.res.status, 404);
  assert.equal(missing.res.headers.get("cache-control"), "no-store");
  assert.equal(missing.res.headers.get("access-control-allow-origin"), "*");
});

test("fixed home shelf returns /home section items and nothing on skip", async () => {
  const up = fakeUpstream();
  const addon = createAddon(up);
  const { res, body } = await get(addon, "/catalog/movie/cbx-featured.json");
  assert.equal(res.status, 200);
  assert.ok(body.metas.length > 0);
  assert.deepEqual(validateCatalogResponse(body, "movie"), []);
  assert.ok(body.metas[0].background && body.metas[0].description);
  const second = await get(addon, "/catalog/movie/cbx-featured/skip=11.json");
  assert.deepEqual(second.body.metas, []);
});

test("paged home shelf uses exact offsets (skip 0, 50, 75)", async () => {
  const addon = createAddon(fakeUpstream());
  const p1 = fixture("section104_p1.json").results;
  const p2 = fixture("section104_p2.json").results;
  const a = await get(addon, "/catalog/movie/cbx-movies.json");
  assert.equal(a.body.metas.length, p1.length);
  assert.equal(a.body.metas[0].id, `cbx_${p1[0].id}`);
  const b = await get(addon, "/catalog/movie/cbx-movies/skip=50.json");
  assert.equal(b.body.metas[0].id, `cbx_${p2[0].id}`);
  const c = await get(addon, "/catalog/movie/cbx-movies/skip=75.json");
  assert.equal(c.body.metas[0].id, `cbx_${p2[25].id}`);
  assert.deepEqual(validateCatalogResponse(b.body, "movie"), []);
  // items keep their real CinemaBox type (shelves may mix movies and series)
  for (const m of [...a.body.metas, ...b.body.metas]) {
    const raw = [...p1, ...p2].find((r) => `cbx_${r.id}` === m.id);
    assert.equal(m.type, raw.type === "MOVIE" ? "movie" : "series");
  }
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
  const option = DISCOVER_OPTIONS.series.find((o) => o.kind === "category" && o.value === 8);
  await get(addon, `/catalog/series/cbx-discover-series/genre=${encodeURIComponent(option.label)}&skip=100.json`);
  const call = up.calls.find((c) => c.startsWith("search?"));
  const params = new URLSearchParams(call.slice(7));
  assert.equal(params.get("type"), "SERIES");
  assert.equal(params.get("category_id"), "8");
  assert.equal(params.get("page_number"), "3");
  const genre = DISCOVER_OPTIONS.movie.find((o) => o.kind === "genre" && o.value === "Sci-Fi");
  await get(addon, `/catalog/movie/cbx-discover-movies/genre=${encodeURIComponent(genre.label)}.json`);
  assert.ok(up.calls.some((c) => c.includes("genre=Sci-Fi") && c.includes("type=MOVIE")));
  // unknown option -> empty list, not an error
  const bad = await get(addon, `/catalog/movie/cbx-discover-movies/genre=xyz.json`);
  assert.equal(bad.res.status, 200);
  assert.deepEqual(bad.body.metas, []);
});

test("collection option filters by type and slices", async () => {
  const addon = createAddon(fakeUpstream());
  const { body } = await get(addon, `/catalog/movie/cbx-discover-movies/genre=${encodeURIComponent("مجموعة: Ghibli")}.json`);
  const expected = fixture("collection38.json").results.filter((r) => r.type === "MOVIE").length;
  assert.equal(body.metas.length, expected);
  assert.ok(body.metas.every((m) => m.type === "movie"));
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
  assert.deepEqual(m.trailers, [{ source: "Kki2D_5l5bM", type: "Trailer" }]);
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
  const addon = createAddon(fakeUpstream({ home: () => new Response("boom", { status: 500 }) }));
  const { res, body } = await get(addon, "/catalog/movie/cbx-featured.json");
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

test("subrequests per invocation stay far below Cloudflare limits", async () => {
  const up = fakeUpstream();
  const addon = createAddon(up);
  for (const path of ["/catalog/movie/cbx-featured.json", "/catalog/movie/cbx-movies/skip=50.json", "/meta/series/cbx_43292.json"]) {
    up.calls.length = 0;
    await get(addon, path);
    assert.ok(up.calls.length <= 2, `${path} made ${up.calls.length} calls`);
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
  assert.equal(videos[2].thumbnail, "https://img.example/a.jpg");
});
