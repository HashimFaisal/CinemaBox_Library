// Global meta store in D1 (3.8.0): a title page built once is answered by
// every data center at once, refreshed after the answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAddon } from "../src/addon.js";
import { ADDON_VERSION } from "../src/config.js";
import { backfillStep } from "../src/backfill.js";
import { d1Registry } from "../src/registry.js";
import { createMetaStore, freshFor, META_STORE, metaRecord, retarget } from "../src/metastore.js";
import { memoryStore } from "../src/store.js";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";

const d1test = hasSqlite ? test : test.skip;
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const quiet = { error() {} };

function upstream() {
  const calls = [];
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    calls.push(path);
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("x", { status: 404 });
    if (path === "shows/shows/dynamic/43365") return new Response(JSON.stringify(fixture("details_movie_43365.json")), { status: 200 });
    const m = /^shows\/shows\/dynamic\/(\d+)$/.exec(path);
    if (m && m[1] !== "999") return new Response(JSON.stringify({ post_info: { id: Number(m[1]), type: "MOVIE", title: `Title ${m[1]}`, release_date: String(Date.UTC(2001, 1, 1)) }, sections: [] }), { status: 200 });
    return new Response(JSON.stringify({ message: "show not exist" }), { status: 400 });
  };
  return { fetchImpl, calls };
}

// One data center: its own edge store, the shared D1.
const dataCenter = (up, d1, env = {}) => {
  let addon;
  addon = createAddon({ fetchImpl: up.fetchImpl, store: memoryStore(), d1, selfFetch: (req) => addon.handle(req, env) });
  const open = async (path, headers = {}) => {
    const waits = [];
    const res = await addon.handle(new Request(`https://x.dev${path}`, { headers }), env, { waitUntil: (p) => waits.push(p) });
    const body = await res.json();
    while (waits.length) await Promise.all(waits.splice(0));
    return { res, body };
  };
  return { addon, open };
};

test("freshness: incomplete pages, airing series, recent and old movies", () => {
  const now = Date.UTC(2026, 11, 2);
  assert.equal(freshFor("movie", { releaseInfo: "1999" }, false, now), META_STORE.incomplete);
  assert.equal(freshFor("movie", { releaseInfo: "1999" }, true, now), META_STORE.movie);
  assert.equal(freshFor("movie", { releaseInfo: "2025" }, true, now), META_STORE.movieRecent);
  assert.equal(freshFor("movie", {}, true, now), META_STORE.movieRecent);
  const airing = { videos: [{ released: new Date(now - 10 * 86400e3).toISOString() }] };
  const ended = { videos: [{ released: "2015-01-01T00:00:00.000Z" }] };
  assert.equal(freshFor("series", airing, true, now), META_STORE.seriesRecent);
  assert.equal(freshFor("series", ended, true, now), META_STORE.series);
});

test("retarget: the page under another id of the title, episodes included", () => {
  const meta = { id: "cbx_5", behaviorHints: { defaultVideoId: "cbx_5" }, videos: [{ id: "cbx_5:1:2" }, { id: "other" }] };
  const out = retarget(meta, "cbx_5", "tt0903747");
  assert.equal(out.id, "tt0903747");
  assert.equal(out.behaviorHints.defaultVideoId, "tt0903747");
  assert.deepEqual(out.videos.map((v) => v.id), ["tt0903747:1:2", "other"]);
  assert.equal(meta.id, "cbx_5", "the stored page is not changed");
  assert.equal(retarget(meta, "cbx_5", "cbx_5"), meta);
});

d1test("store: put / get / needs / drop", async () => {
  const d1 = fakeD1();
  const ms = createMetaStore(d1);
  const now = Date.now();
  const rec = metaRecord({ type: "movie", meta: { id: "cbx_1", name: "A", releaseInfo: "1990" }, publicId: "cbx_1", version: "x", sources: "t", complete: true, now });
  assert.equal(await ms.put("movie", 1, rec), true);
  const got = await ms.get("movie", 1);
  assert.deepEqual(got.meta, rec.meta);
  assert.equal(got.publicId, "cbx_1");
  assert.equal(got.s, "t");
  assert.equal(got.complete, true);
  const stale = metaRecord({ type: "movie", meta: { id: "cbx_2" }, publicId: "cbx_2", version: "x", sources: "", complete: false, now: now - 3600e3 });
  await ms.put("movie", 2, stale);
  assert.deepEqual(await ms.needs("movie", [1, 2, 3]), [{ cbx: 2, why: "stale" }, { cbx: 3, why: "missing" }]);
  await ms.drop("movie", 1);
  assert.equal(await ms.get("movie", 1), null);
  assert.deepEqual((await ms.status()).movie, { stored: 1, complete: 0, fresh: 0 });
});

d1test("a page built in one data center opens in another without CinemaBox", async () => {
  const up = upstream();
  const d1 = fakeD1();
  const iraq = dataCenter(up, d1);
  const a = await iraq.open("/meta/movie/cbx_43365.json");
  assert.equal(a.res.status, 200);
  const row = d1.rows("SELECT public_id, v, complete FROM meta_store WHERE type = 'movie' AND cbx = 43365")[0];
  assert.equal(row.public_id, "cbx_43365");
  assert.equal(row.v, ADDON_VERSION);

  const before = up.calls.length;
  const frankfurt = dataCenter(up, d1);
  const b = await frankfurt.open("/meta/movie/cbx_43365.json");
  assert.deepEqual(b.body.meta, a.body.meta);
  assert.equal(up.calls.length, before, "answered from D1");
});

d1test("a page of an older version is answered at once and refreshed after the answer", async () => {
  const up = upstream();
  const d1 = fakeD1();
  const ms = createMetaStore(d1);
  const old = metaRecord({ type: "movie", meta: { id: "cbx_700", type: "movie", name: "old name" }, publicId: "cbx_700", version: "0.0.1", sources: "", complete: true });
  await ms.put("movie", 700, old);
  const dc = dataCenter(up, d1);
  const before = up.calls.length;
  const { res, body } = await dc.open("/meta/movie/cbx_700.json");
  assert.equal(body.meta.name, "old name");
  assert.match(res.headers.get("cache-control"), /max-age=120\b/);
  assert.ok(up.calls.length > before, "built again after the answer");
  const now = await ms.get("movie", 700);
  assert.equal(now.v, ADDON_VERSION);
  assert.equal(now.meta.name, "Title 700");
});

d1test("meta sync: builds the pages that are missing, through the admin route only", async () => {
  const up = upstream();
  const d1 = fakeD1();
  const env = { CBX_ADMIN_TOKEN: "t" };
  const dc = dataCenter(up, d1, env);
  const denied = await dc.open("/_cbx/metabuild/movie/801.json");
  assert.equal(denied.res.status, 404);
  const built = await dc.open("/_cbx/metabuild/movie/801.json", { "X-CBX-Admin": "t" });
  assert.deepEqual(built.body, { status: "linked", id: "cbx_801", complete: true });
  const gone = await dc.open("/_cbx/metabuild/movie/999.json", { "X-CBX-Admin": "t" });
  assert.equal(gone.body.status, "none");

  // The backfill cursor walks a list and builds only what the store lacks.
  const reg = d1Registry(d1, { log: quiet });
  const ms = createMetaStore(d1);
  const handled = [];
  const lists = { all: [801, 802, 803] };
  const readEntries = async (type, key, from, to) => ({ entries: (lists[key] || []).slice(from, to).map((n) => [n, 2001]), count: (lists[key] || []).length, built: 1 });
  const r = await backfillStep({
    registry: reg, readEntries, type: "movie", mode: "full", prefix: "metasync",
    select: (t, ids) => ms.needs(t, ids),
    enrichOne: async (t, id) => (handled.push(id), (await dc.open(`/_cbx/metabuild/${t}/${id}.json`, { "X-CBX-Admin": "t" })).body),
  });
  assert.deepEqual(handled, [802, 803]);
  assert.equal(r.linked, 2);
  assert.equal(r.wrapped, true);
  assert.deepEqual(await ms.needs("movie", [801, 802, 803]), []);
  assert.equal((await reg.getState("backfill:movie/all")), null, "the link backfill cursor is not touched");
});
