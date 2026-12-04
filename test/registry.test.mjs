// Identity registry (src/registry.js) on a real SQLite database with the
// production migration (D1 stand-in), the legacy store backend, the KV -> D1
// migration and the endpoints that read the registry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon } from "../src/addon.js";
import { ENRICH } from "../src/config.js";
import { createRegistry, d1Registry, migrateStep, ownedIds, storeRegistry } from "../src/registry.js";
import { createStore, memoryStore } from "../src/store.js";
import { fakeD1, fakeKv, hasSqlite } from "./d1-fake.mjs";
import { fakeCinemaBox, fakeSources } from "./enrich-fakes.mjs";

ENRICH.waitMs = 400;
ENRICH.imdbLookupWaitMs = 400;
ENRICH.tmdbTimeoutMs = 250;
ENRICH.omdbTimeoutMs = 250;

const d1test = hasSqlite ? test : test.skip;
const quiet = { error() {} };
const linked = (imdb, tmdb) => ({ status: "linked", imdb, tmdb, method: "test", evidence: { year: true } });
const NONE = { status: "none", imdb: null, tmdb: null, reason: "no_title_match" };

test("ownedIds: an IMDb id is published only by its owner", () => {
  assert.deepEqual(ownedIds({ imdb: "tt1", tmdb: 9, ownsImdb: true, ownsTmdb: true }), { imdb: "tt1", tmdb: 9 });
  assert.deepEqual(ownedIds({ imdb: "tt1", tmdb: 9, ownsImdb: true, ownsTmdb: false }), { imdb: "tt1" });
  assert.deepEqual(ownedIds({ imdb: "tt1", tmdb: 9, ownsImdb: false, ownsTmdb: true }), {}, "copy of an owned IMDb id publishes nothing");
  assert.deepEqual(ownedIds({ imdb: null, tmdb: 9, ownsTmdb: true }), { tmdb: 9 });
  assert.deepEqual(ownedIds({ imdb: null, tmdb: null }), {});
});

test("without a D1 binding the registry is the 3.0.0 store keys", async () => {
  const store = memoryStore();
  const reg = createRegistry({ d1: null, store });
  assert.equal(reg.kind, "store");
  assert.deepEqual(await reg.publish("movie", 1, linked("tt0000001", 11)), { imdb: "tt0000001", tmdb: 11 });
  assert.deepEqual(await store.get("idlink:movie:1"), { imdb: "tt0000001", tmdb: 11 });
  assert.deepEqual(await store.get("xref:imdb:tt0000001"), { cbx: 1, type: "movie" });
  assert.deepEqual(await reg.resolve("imdb", "tt0000001"), { cbx: 1, type: "movie" });
  assert.deepEqual(await reg.resolve("tmdb", 11, "movie"), { cbx: 1, type: "movie" });
  assert.equal(await reg.resolve("tmdb", 11, "series"), null);
});

d1test("D1: publish is one transaction and ids are derived from ownership", async () => {
  const d1 = fakeD1();
  const reg = d1Registry(d1, { log: quiet });
  // A dubbed copy is seen first and owns the ids.
  assert.deepEqual(await reg.publish("series", 2, linked("tt0000002", 22), { dubbed: true }), { imdb: "tt0000002", tmdb: 22 });
  // The original takes them over; the copy stops publishing them without being rewritten.
  assert.deepEqual(await reg.publish("series", 1, linked("tt0000002", 22)), { imdb: "tt0000002", tmdb: 22 });
  assert.deepEqual(await reg.owned("series", 2), {}, "copy publishes nothing (no stale idlink)");
  assert.deepEqual(await reg.resolve("imdb", "tt0000002"), { cbx: 1, type: "series" });
  // The copy republishing does not take them back; another original neither.
  assert.deepEqual(await reg.publish("series", 2, linked("tt0000002", 22), { dubbed: true }), {});
  assert.deepEqual(await reg.publish("series", 3, linked("tt0000002", 22)), {});
  assert.deepEqual(await reg.owned("series", 1), { imdb: "tt0000002", tmdb: 22 });
  // One owner per external id, always.
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM claims WHERE ext = 'tt0000002'")[0].n, 1);
});

d1test("D1: a corrected link releases the ids of the previous one", async () => {
  const reg = d1Registry(fakeD1(), { log: quiet });
  await reg.publish("movie", 5, linked("tt0000005", 55));
  await reg.publish("movie", 5, linked("tt0000006", 66));
  assert.deepEqual(await reg.owned("movie", 5), { imdb: "tt0000006", tmdb: 66 });
  assert.equal(await reg.resolve("imdb", "tt0000005"), null);
  assert.equal(await reg.resolve("tmdb", 55, "movie"), null);
  // Unlinked later (e.g. the link was found wrong): every claim is released.
  assert.deepEqual(await reg.publish("movie", 5, NONE), {});
  assert.equal(await reg.resolve("imdb", "tt0000006"), null);
  assert.deepEqual(await reg.owned("movie", 5), {}, "known title without a link");
  // The freed id can be claimed by the right title.
  assert.deepEqual(await reg.publish("movie", 7, linked("tt0000006", 66)), { imdb: "tt0000006", tmdb: 66 });
});

d1test("D1: TMDB-only titles publish tmdb:, types are kept apart", async () => {
  const reg = d1Registry(fakeD1(), { log: quiet });
  assert.deepEqual(await reg.publish("series", 9, linked(null, 900)), { tmdb: 900 });
  // Same TMDB number for a movie is another id (tmdb:movie vs tmdb:tv).
  assert.deepEqual(await reg.publish("movie", 10, linked(null, 900)), { tmdb: 900 });
  assert.deepEqual(await reg.resolve("tmdb", 900, "series"), { cbx: 9, type: "series" });
  assert.deepEqual(await reg.resolve("tmdb", 900, "movie"), { cbx: 10, type: "movie" });
  assert.equal(await reg.resolve("imdb", "tt0000900", "series"), null);
});

d1test("D1: a failing write changes nothing and falls back to the store", async () => {
  const d1 = fakeD1();
  const legacy = memoryStore();
  const reg = d1Registry(d1, { legacy, log: quiet });
  await reg.publish("movie", 1, linked("tt0000001", 11));
  d1.failOn = /INSERT INTO claims/;
  const owned = await reg.publish("movie", 2, linked("tt0000002", 22));
  assert.deepEqual(owned, { imdb: "tt0000002", tmdb: 22 }, "kept in the legacy store meanwhile");
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM titles WHERE cbx = 2")[0].n, 0, "no half-written title row");
  assert.deepEqual(await legacy.get("idlink:movie:2"), { imdb: "tt0000002", tmdb: 22 });
  d1.failOn = null;
  assert.deepEqual(await reg.owned("movie", 1), { imdb: "tt0000001", tmdb: 11 });
});

d1test("D1: unknown titles are read from the legacy keys until the migration is done", async () => {
  const d1 = fakeD1();
  const legacy = memoryStore();
  await legacy.put("idlink:movie:40", { imdb: "tt0000040" });
  await legacy.put("xref:imdb:tt0000040", { cbx: 40, type: "movie" });
  const reg = d1Registry(d1, { legacy, log: quiet });
  assert.deepEqual(await reg.owned("movie", 40), { imdb: "tt0000040" });
  assert.deepEqual(await reg.resolve("imdb", "tt0000040"), { cbx: 40, type: "movie" });
  const { links } = await reg.ownedMany([["movie", 40], ["movie", 41]]);
  assert.deepEqual(Object.fromEntries(links), { "movie:40": { imdb: "tt0000040" } });
  // Import finished (nothing left in KV in this test): D1 becomes the only source.
  await migrateStep({ kv: fakeKv(), db: d1, phase: "titles" });
  const fresh = d1Registry(d1, { legacy, log: quiet });
  assert.equal(await fresh.owned("movie", 40), null, "D1 is authoritative after the migration");
  assert.equal(await fresh.resolve("imdb", "tt0000040"), null);
});

d1test("D1: ownedMany reports old rows as stale (catalogs re-check them)", async () => {
  const d1 = fakeD1();
  const reg = d1Registry(d1, { log: quiet });
  const old = new Date(Date.now() - (ENRICH.ttl.none + 60) * 1000);
  await reg.publish("movie", 1, NONE, { now: old });
  await reg.publish("movie", 2, linked("tt0000002", 22));
  await reg.publish("series", 3, linked(null, 33));
  const { links, stale } = await reg.ownedMany([["movie", 1], ["movie", 2], ["series", 3], ["series", 4]]);
  assert.deepEqual(Object.fromEntries(links), { "movie:1": {}, "movie:2": { imdb: "tt0000002", tmdb: 22 }, "series:3": { tmdb: 33 } });
  assert.deepEqual([...stale], ["movie:1"]);
});

d1test("migration: KV identity keys are imported in steps, broken titles repaired", async () => {
  const now = new Date().toISOString();
  const kv = fakeKv({
    // Owner of tt0000100 is the original (101); the copy (102) has its own record.
    "xref:imdb:tt0000100": { cbx: 101, type: "series" },
    "xref:tmdb:tv:1000": { cbx: 101, type: "series" },
    "x1:series:101": { v: 2, cbxId: 101, type: "series", ids: { imdb: "tt0000100", tmdb: 1000 }, link: { method: "title+year" }, updatedAt: now },
    "x1:series:102": { v: 2, cbxId: 102, type: "series", ids: { imdb: "tt0000100", tmdb: 1000 }, updatedAt: now },
    // Record and xref written, idlink lost (state seen in production).
    "xref:imdb:tt0000200": { cbx: 200, type: "movie" },
    "x1:movie:200": { v: 2, cbxId: 200, type: "movie", ids: { imdb: "tt0000200", tmdb: 2000 }, updatedAt: now },
    // Record written, no xref at all: its free ids are claimed.
    "x1:movie:300": { v: 2, cbxId: 300, type: "movie", ids: { imdb: "tt0000300", tmdb: 3000 }, updatedAt: now },
    "x1:movie:400": { v: 2, none: true, reason: "no_title_match", cbxId: 400, type: "movie", updatedAt: now },
    "xref:imdb:tt0000999": { none: true },
    "cast:101": [{ name: "x" }],
  });
  const d1 = fakeD1();
  // A title published live after D1 was bound is newer than the KV data.
  const reg = d1Registry(d1, { legacy: createStore({ CBX_DATA: kv }), log: quiet });
  await reg.publish("movie", 300, linked("tt0000301", 3001));
  let step = { phase: "claims", cursor: null };
  let steps = 0;
  while (step) {
    const r = await migrateStep({ kv, db: d1, phase: step.phase, cursor: step.cursor, limit: 2 });
    step = r.next;
    steps++;
    assert.ok(steps < 20);
  }
  assert.ok(steps > 3, "bounded steps");
  const done = d1Registry(d1, { log: quiet });
  assert.equal(await done.isMigrated(), true);
  assert.deepEqual(await done.owned("series", 101), { imdb: "tt0000100", tmdb: 1000 });
  assert.deepEqual(await done.owned("series", 102), {}, "copy stays cbx_");
  assert.deepEqual(await done.owned("movie", 200), { imdb: "tt0000200", tmdb: 2000 }, "lost idlink repaired (free TMDB id claimed too)");
  assert.deepEqual(await done.owned("movie", 300), { imdb: "tt0000301", tmdb: 3001 }, "live row kept");
  assert.deepEqual(await done.owned("movie", 400), {});
  assert.equal(await done.resolve("imdb", "tt0000999"), null, "negative markers are not claims");
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM titles")[0].n, 5);
});

// ---- endpoints on the D1 backend -------------------------------------------------

function setup({ d1 = fakeD1(), env = { TMDB_API_KEY: "k", OMDB_API_KEY: "o" } } = {}) {
  const store = memoryStore();
  const addon = createAddon({ fetchImpl: fakeCinemaBox().fetchImpl, sourceFetch: fakeSources().fetchImpl, store, d1 });
  const get = async (path, headers = {}) => {
    const res = await addon.handle(new Request(`https://cinemabox-library.pages.dev${path}`, { headers }), env, { waitUntil() {} });
    return { res, body: await res.json() };
  };
  return { get, d1, store };
}

d1test("endpoints: catalog ids, xref and tt meta come from the D1 registry", async () => {
  const { get, d1, store } = setup();
  const search = `/catalog/movie/cbx-search-movies/search=${encodeURIComponent("Avengers: Endgame")}.json`;
  const first = await get(search);
  assert.ok(first.body.metas.some((m) => m.id === "cbx_3413"));
  assert.match(first.res.headers.get("cache-control"), /s-maxage=300\b/, "link in progress: short cache, the tt id shows soon");
  await get("/meta/movie/cbx_3413.json"); // verifies the link
  assert.equal(await store.get("idlink:movie:3413"), null, "no legacy identity keys with D1");
  assert.deepEqual(d1.rows("SELECT type, cbx, status, imdb, tmdb FROM titles"), [{ type: "movie", cbx: 3413, status: "linked", imdb: "tt4154796", tmdb: 299534 }]);
  const again = await get(search);
  const after = again.body.metas;
  assert.ok(after.some((m) => m.id === "tt4154796") && !after.some((m) => m.id === "cbx_3413"));
  const xref = await get("/_cbx/xref/imdb/tt4154796.json?type=movie");
  assert.deepEqual(xref.body, { cbx: 3413, id: "cbx_3413", type: "movie" });
  assert.equal((await get("/_cbx/xref/imdb/tt4154796.json?type=series")).res.status, 404);
  assert.equal((await get("/_cbx/xref/tmdb/movie/299534.json")).body.cbx, 3413);
  const meta = await get("/meta/movie/tt4154796.json");
  assert.equal(meta.res.status, 200);
  assert.equal(meta.body.meta.id, "tt4154796");
  assert.equal(meta.body.meta.cinemaboxId, "cbx_3413", "verified CinemaBox id is available to the scraper");
  const links = await get("/_cbx/links/m3413,m5101.json");
  assert.deepEqual(links.body.links, { "movie:3413": { imdb: "tt4154796", tmdb: 299534 } });
  const status = await get("/_cbx/registry/status.json");
  assert.equal(status.body.backend, "d1");
  const row = await get("/_cbx/registry/title/movie/3413.json");
  assert.deepEqual(row.body.title.owned, { imdb: "tt4154796", tmdb: 299534 });
  assert.equal((await get("/health")).body.registry, "d1");
});

d1test("endpoints: series ids and episode ids follow the registry", async () => {
  const { get } = setup();
  await get("/meta/series/cbx_21315.json");
  const { body } = await get("/meta/series/tt0903747.json");
  assert.equal(body.meta.id, "tt0903747");
  assert.ok(body.meta.videos.length > 0 && body.meta.videos.every((v) => /^tt0903747:\d+:\d+$/.test(v.id)));
  assert.equal((await get("/_cbx/xref/tmdb/tv/1396.json")).body.id, "cbx_21315");
});

d1test("endpoints: the migration endpoint needs the admin token", async () => {
  const kv = fakeKv({ "xref:imdb:tt0000500": { cbx: 500, type: "movie" } });
  const d1 = fakeD1();
  const store = createStore({ CBX_DATA: kv });
  const addon = createAddon({ fetchImpl: fakeCinemaBox().fetchImpl, sourceFetch: fakeSources().fetchImpl, store, d1 });
  const env = { TMDB_API_KEY: "k", CBX_DATA: kv, CBX_ADMIN_TOKEN: "secret" };
  const call = (headers = {}) => addon.handle(new Request("https://x.dev/_cbx/registry/migrate.json?phase=claims", { headers }), env);
  assert.equal((await call()).status, 404);
  assert.equal((await call({ "X-CBX-Admin": "wrong" })).status, 404);
  const ok = await call({ "X-CBX-Admin": "secret" });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).next, { phase: "claims", cursor: "tmdb|" });
  const noToken = createAddon({ fetchImpl: fakeCinemaBox().fetchImpl, store, d1 });
  assert.equal((await noToken.handle(new Request("https://x.dev/_cbx/registry/migrate.json", { headers: { "X-CBX-Admin": "" } }), { CBX_DATA: kv })).status, 404);
});

test("store backend: registry status and links keep the 3.0.0 response shape", async () => {
  const reg = storeRegistry(memoryStore());
  await reg.publish("movie", 1, linked("tt0000001", 11));
  const { links, stale } = await reg.ownedMany([["movie", 1], ["movie", 2]]);
  assert.deepEqual(Object.fromEntries(links), { "movie:1": { imdb: "tt0000001", tmdb: 11 } });
  assert.equal(stale.size, 0);
  assert.deepEqual(await reg.status(), { backend: "store", migrated: false });
});

d1test("resolveMany: one D1 query per scheme, same answers as resolve", async () => {
  const db = fakeD1();
  const reg = d1Registry(db, { log: quiet });
  await reg.publish("movie", 1, linked("tt0000001", 11));
  await reg.publish("series", 2, linked("tt0000002", 22));
  await reg.publish("movie", 3, linked("tt0000003", 33));
  let queries = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    queries++;
    return prepare(sql);
  };
  const items = [
    { scheme: "tmdb", ext: 11, type: "movie" },
    { scheme: "tmdb", ext: 22, type: "series" },
    { scheme: "tmdb", ext: 33, type: "movie" },
    { scheme: "tmdb", ext: 22, type: "movie" },
    { scheme: "tmdb", ext: 99, type: "movie" },
    { scheme: "imdb", ext: "tt0000002" },
    { scheme: "imdb", ext: "tt0000001", type: "series" },
  ];
  const out = await reg.resolveMany(items);
  assert.ok(queries <= 4, `queries: ${queries}`);
  db.prepare = prepare;
  const one = [];
  for (const it of items) one.push(await reg.resolve(it.scheme, it.ext, it.type));
  assert.deepEqual(out, one);
  assert.deepEqual(out.slice(0, 3), [{ cbx: 1, type: "movie" }, { cbx: 2, type: "series" }, { cbx: 3, type: "movie" }]);
  assert.deepEqual(out.slice(3), [null, null, { cbx: 2, type: "series" }, null]);
});

test("resolveMany on the store backend matches resolve", async () => {
  const reg = storeRegistry(memoryStore());
  await reg.publish("movie", 1, linked("tt0000001", 11));
  assert.deepEqual(await reg.resolveMany([{ scheme: "tmdb", ext: 11, type: "movie" }, { scheme: "imdb", ext: "tt0000009" }]), [
    { cbx: 1, type: "movie" },
    null,
  ]);
});
