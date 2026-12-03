// IMDb poster availability (src/posters.js): a title gets the BTTTR poster
// only when BTTTR has an image for its IMDb id; otherwise the library poster.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon } from "../src/addon.js";
import { ENRICH, IMDB_POSTER_TEMPLATE, POSTER_CHECK } from "../src/config.js";
import { annotateLinks, posterAvailability, probePoster } from "../src/posters.js";
import { createRegistry, storeRegistry } from "../src/registry.js";
import { memoryStore } from "../src/store.js";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";
import { fakeCinemaBox, fakeSources } from "./enrich-fakes.mjs";

ENRICH.waitMs = 400;
ENRICH.imdbLookupWaitMs = 400;
ENRICH.tmdbTimeoutMs = 250;
ENRICH.omdbTimeoutMs = 250;
const ENV = { TMDB_API_KEY: "test-key", OMDB_API_KEY: "omdb-key" };
const posterUrl = (id, now = Date.now()) => `${IMDB_POSTER_TEMPLATE.replace("{imdb_id}", id)}?t=${Math.floor(now / 86400000)}`;
const d1test = hasSqlite ? test : test.skip;

// Fake BTTTR: answers like the real service (checked live): 200 image/webp,
// or 302 to metahub for ids it has no poster for.
function fakeBtttr({ missing = [], broken = [], hang = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, { method, redirect, signal } = {}) => {
    const u = new URL(String(url));
    calls.push({ path: u.pathname, method, redirect });
    assert.equal(u.host, "btttr.cc", "only the poster source is checked");
    const tt = /\/(tt\d+)\.jpg$/.exec(u.pathname)?.[1];
    if (hang.includes(tt)) {
      return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    }
    if (broken.includes(tt)) return new Response("err", { status: 503 });
    if (missing.includes(tt)) return new Response("", { status: 302, headers: { Location: `https://images.metahub.space/poster/medium/${tt}/img`, "Content-Type": "text/plain" } });
    return new Response(null, { status: 200, headers: { "Content-Type": "image/webp" } });
  };
  return { fetchImpl, calls };
}

test("probe: image -> true, redirect or 404 -> false, 5xx / error / timeout -> unknown", async () => {
  const f = fakeBtttr({ missing: ["tt2000002"], broken: ["tt2000003"], hang: ["tt2000004"] });
  assert.equal(await probePoster(f.fetchImpl, "tt2000001"), true);
  assert.equal(await probePoster(f.fetchImpl, "tt2000002"), false);
  assert.equal(await probePoster(f.fetchImpl, "tt2000003"), null);
  assert.equal(await probePoster(f.fetchImpl, "tt2000004", 50), null);
  assert.equal(await probePoster(async () => new Response("nf", { status: 404, headers: { "Content-Type": "text/plain" } }), "tt2000005"), false);
  assert.equal(await probePoster(async () => { throw new Error("network"); }, "tt2000006"), null);
  assert.equal(await probePoster(async () => new Response("<html>", { status: 200, headers: { "Content-Type": "text/html" } }), "tt2000007"), false, "200 without an image is not a poster");
  assert.equal(await probePoster(f.fetchImpl, "not-an-id"), false);
  assert.ok(f.calls.every((c) => c.method === "HEAD" && c.redirect === "manual"));
});

test("results are stored and reused; unknown results are not stored", async () => {
  const registry = storeRegistry(memoryStore());
  const f = fakeBtttr({ missing: ["tt2000002"], broken: ["tt2000003"] });
  const first = await posterAvailability(["tt2000001", "tt2000002", "tt2000003", "tt2000001", "bad"], { registry, fetchImpl: f.fetchImpl });
  assert.deepEqual([...first], [["tt2000001", true], ["tt2000002", false]]);
  assert.equal(f.calls.length, 3, "each valid id checked once");
  const second = await posterAvailability(["tt2000001", "tt2000002", "tt2000003"], { registry, fetchImpl: f.fetchImpl });
  assert.deepEqual([...second].sort(), [["tt2000001", true], ["tt2000002", false]]);
  assert.equal(f.calls.length, 4, "only the unknown id is checked again");
  // Expired: a missing poster is checked again after missingTtl.
  const later = Math.floor(Date.now() / 1000) + POSTER_CHECK.missingTtl + 10;
  await posterAvailability(["tt2000001", "tt2000002"], { registry, fetchImpl: f.fetchImpl, now: later });
  assert.deepEqual(f.calls.slice(4).map((c) => c.path), ["/poster-q/imdb/poster-default/tt2000002.jpg"]);
});

d1test("D1 registry stores availability in poster_status (one query per batch)", async () => {
  const d1 = fakeD1();
  const registry = createRegistry({ d1, store: memoryStore() });
  const f = fakeBtttr({ missing: ["tt3000002"] });
  const links = new Map([["movie:1", { imdb: "tt3000001", tmdb: 1 }], ["series:2", { imdb: "tt3000002" }], ["series:3", { tmdb: 9 }]]);
  await annotateLinks(links, { registry, fetchImpl: f.fetchImpl });
  assert.equal(links.get("movie:1").poster, true);
  assert.equal(links.get("series:2").poster, false);
  assert.equal(links.get("series:3").poster, undefined, "no IMDb id: nothing checked");
  assert.deepEqual(d1.rows("SELECT imdb, ok FROM poster_status ORDER BY imdb"), [{ imdb: "tt3000001", ok: 1 }, { imdb: "tt3000002", ok: 0 }]);
  const before = d1.queries;
  const again = await posterAvailability(["tt3000001", "tt3000002"], { registry, fetchImpl: f.fetchImpl });
  assert.equal(d1.queries - before, 1, "one SELECT for the whole batch");
  assert.equal(f.calls.length, 2, "no new check");
  assert.deepEqual([...again].sort(), [["tt3000001", true], ["tt3000002", false]]);
});

d1test("D1 without the poster_status table: posters still checked, nothing breaks", async () => {
  const d1 = fakeD1({ failOn: /poster_status/ });
  const registry = createRegistry({ d1, store: memoryStore() });
  const f = fakeBtttr();
  const got = await posterAvailability(["tt3000001"], { registry, fetchImpl: f.fetchImpl });
  assert.deepEqual([...got], [["tt3000001", true]]);
});

function setup(btttr) {
  const store = memoryStore();
  const cbx = fakeCinemaBox();
  const src = fakeSources({});
  const addon = createAddon({ fetchImpl: cbx.fetchImpl, sourceFetch: src.fetchImpl, posterFetch: btttr.fetchImpl, store });
  const get = async (path) => {
    const res = await addon.handle(new Request(`https://cinemabox-library.pages.dev${path}`), ENV, { waitUntil: () => {} });
    return { res, body: await res.json() };
  };
  return { get, store, src };
}

test("title page: BTTTR poster when it has an image", async () => {
  const btttr = fakeBtttr();
  const { get } = setup(btttr);
  const { body } = await get("/meta/movie/cbx_3413.json");
  assert.equal(body.meta.poster, posterUrl("tt4154796"));
});

test("title page: library poster when BTTTR has no image for the IMDb id", async () => {
  const btttr = fakeBtttr({ missing: ["tt4154796"] });
  const { get } = setup(btttr);
  const { res, body } = await get("/meta/movie/cbx_3413.json");
  assert.equal(body.meta.imdb_id, "tt4154796", "the IMDb id itself is kept");
  assert.ok(!body.meta.poster.includes("btttr.cc"), "no empty BTTTR poster");
  assert.equal(body.meta.poster, "https://image.tmdb.org/t/p/w500/endgame.jpg", "library (enrichment) poster");
  assert.match(res.headers.get("cache-control"), /s-maxage=3600/, "known result: normal edge cache");
});

test("title page: poster source unreachable -> library poster and a short cache", async () => {
  const btttr = fakeBtttr({ broken: ["tt4154796"] });
  const { res, body } = await setup(btttr).get("/meta/movie/cbx_3413.json");
  assert.ok(!body.meta.poster.includes("btttr.cc"));
  const sMaxAge = Number(/s-maxage=(\d+)/.exec(res.headers.get("cache-control"))[1]);
  assert.ok(sMaxAge <= 300, `short edge cache (${sMaxAge}), checked again soon`);
});

test("series page: episodes are the same with or without the IMDb poster", async () => {
  const withImage = (await setup(fakeBtttr()).get("/meta/series/cbx_21315.json")).body.meta;
  const tt = withImage.imdb_id;
  const without = (await setup(fakeBtttr({ missing: [tt] })).get("/meta/series/cbx_21315.json")).body.meta;
  assert.equal(withImage.poster, `https://btttr.cc/poster-q/imdb/poster-default/${tt}.jpg`);
  assert.ok(!String(without.poster || "").includes("btttr.cc"), "no BTTTR poster (this fake series has no library image)");
  const { poster: _a, posterShape: _c, ...restA } = withImage;
  const { poster: _b, posterShape: _d, ...restB } = without;
  assert.deepEqual(restA, restB, "only the poster differs");
});

test("catalog: linked card uses BTTTR only when it has an image", async () => {
  for (const [btttr, expectBtttr] of [[fakeBtttr(), true], [fakeBtttr({ missing: ["tt4154796"] }), false]]) {
    const { get } = setup(btttr);
    await get("/meta/movie/cbx_3413.json"); // links tt4154796
    const metas = (await get(`/catalog/movie/cbx-search-movies/search=${encodeURIComponent("Avengers: Endgame")}.json`)).body.metas;
    const card = metas.find((m) => m.id === "tt4154796");
    assert.ok(card, "linked card");
    assert.ok(card.poster, "card has a poster");
    assert.equal(card.poster === posterUrl("tt4154796"), expectBtttr);
    if (!expectBtttr) assert.ok(!card.poster.includes("btttr.cc"), "library poster");
  }
});
