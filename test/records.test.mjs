// Enrichment records in D1 (3.5.0, src/records.js): the TMDB cast, crew and
// person ids of a title are stored once in D1 and read by every data center,
// so the first open anywhere already has clickable actors (Nuvio opens the
// person page by its TMDB id) without new TMDB requests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon } from "../src/addon.js";
import { ENRICH } from "../src/config.js";
import { packRecord, recordStore, unpackRecord } from "../src/records.js";
import { memoryStore } from "../src/store.js";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";
import { fakeCinemaBox, fakeSources } from "./enrich-fakes.mjs";

ENRICH.waitMs = 400;
ENRICH.imdbLookupWaitMs = 400;
ENRICH.tmdbTimeoutMs = 250;
ENRICH.omdbTimeoutMs = 250;

const d1test = hasSqlite ? test : test.skip;
const ENV = { TMDB_API_KEY: "test-key", OMDB_API_KEY: "omdb-key" };
const tmdbCalls = (src) => src.calls.filter((c) => c.startsWith("api.themoviedb.org"));

function instance(d1, { store = memoryStore(), src = fakeSources() } = {}) {
  const cbx = fakeCinemaBox();
  const addon = createAddon({ fetchImpl: cbx.fetchImpl, sourceFetch: src.fetchImpl, store, d1 });
  const background = [];
  const get = async (path, env = ENV) => {
    const res = await addon.handle(new Request(`https://cinemabox-library.pages.dev${path}`), env, { waitUntil: (p) => background.push(p) });
    return { res, body: await res.json() };
  };
  return { get, src, store, background, addon };
}

test("records are packed as AIOMetadata: plain JSON under 2 KB, lz4 above, gzip on request", async () => {
  const record = { v: 3, cast: [{ name: "ممثل", id: 7001, photo: "https://image.tmdb.org/t/p/w185/a.jpg" }], overview: "x".repeat(5000) };
  const packed = await packRecord(record);
  assert.match(packed, /^l:\d+:/);
  assert.ok(packed.length < 800, `compressed (${packed.length})`);
  assert.deepEqual(await unpackRecord(packed), record);
  const small = { v: 3, name: "قصير" };
  assert.equal(await packRecord(small), JSON.stringify(small));
  const gz = await packRecord(record, "gzip");
  assert.match(gz, /^g:/);
  assert.deepEqual(await unpackRecord(gz), record, "3.8.0 gzip records stay readable");
  assert.equal(await unpackRecord("l:999:AAAA"), null);
  assert.deepEqual(await unpackRecord(JSON.stringify({ a: 1 })), { a: 1 });
  assert.equal(await unpackRecord("g:not base64!"), null);
});

test("without D1 the store is unchanged", () => {
  const store = memoryStore();
  assert.equal(recordStore(store, null), store);
});

d1test("a record stored by one data center is read by another: cast with TMDB person ids on the first open, no new TMDB request", async () => {
  const d1 = fakeD1();
  const first = instance(d1);
  const a = await first.get("/meta/movie/cbx_5101.json");
  assert.equal(a.res.status, 200);
  const castA = a.body.meta.app_extras.cast;
  assert.ok(castA.length >= 2 && castA.every((p) => Number.isInteger(p.tmdbId) && p.tmdbId > 0), "every actor has its TMDB id");
  // in D1, not in the (KV / edge) store
  const rows = d1.rows("SELECT type, cbx, v, none, data FROM enrich_records");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].type, rows[0].cbx, rows[0].none], ["movie", 5101, 0]);
  assert.equal((await unpackRecord(rows[0].data)).cast[0].id, 7001);

  // another data center: empty local store, same D1
  const second = instance(d1);
  const b = await second.get("/meta/movie/cbx_5101.json");
  assert.equal(tmdbCalls(second.src).length, 0, "no TMDB request");
  assert.deepEqual(b.body.meta.app_extras.cast.map((p) => [p.name, p.tmdbId]), castA.map((p) => [p.name, p.tmdbId]));
  assert.deepEqual(b.body.meta.cast, a.body.meta.cast);
  // the person page opens by the same TMDB id
  const person = await second.get(`/api/person/${castA[0].tmdbId}.json`);
  assert.equal(person.res.status, 200);
});

d1test("a backfill record (built without OMDb) is used at once; OMDb is added in the background, once", async () => {
  const d1 = fakeD1();
  const admin = { ...ENV, CBX_ADMIN_TOKEN: "t" };
  const first = instance(d1);
  const res = await first.addon.handle(
    new Request("https://cinemabox-library.pages.dev/_cbx/enrich/movie/5101.json?refresh=0&republish=0&omdb=0&edge=1", { headers: { "X-CBX-Admin": "t" } }),
    admin,
    { waitUntil() {} },
  );
  assert.equal(res.status, 200);
  const stored = await unpackRecord(d1.rows("SELECT data FROM enrich_records")[0].data);
  assert.equal(stored.omdbChecked, false);

  const user = instance(d1);
  const { res: metaRes, body } = await user.get("/meta/movie/cbx_5101.json");
  assert.equal(metaRes.status, 200);
  assert.ok(body.meta.app_extras.cast.every((p) => p.tmdbId > 0), "TMDB cast at once");
  assert.doesNotMatch(metaRes.headers.get("Cache-Control") || "", /max-age=120\b/, "not the short cache of a pending enrichment");
  const queued = user.background.length;
  assert.ok(queued >= 1, "OMDb completion runs in the background");
  await Promise.all(user.background);
  await user.get("/meta/movie/cbx_5101.json");
  assert.equal(user.background.length - queued <= 1, true);
});
