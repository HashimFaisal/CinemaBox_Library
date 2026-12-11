// Global meta store in D1 (3.8.0): a title page built once is answered by
// every data center at once, refreshed after the answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAddon } from "../src/addon.js";
import { metaVersion } from "../src/config.js";
const DATA_VERSION = metaVersion("movie");
import { backfillStep } from "../src/backfill.js";
import { d1Registry } from "../src/registry.js";
import { createMetaStore, freshFor, joinMeta, keepFor, META_STORE, metaRecord, retarget, splitMeta, tierOf } from "../src/metastore.js";
import { lz4Compress, lz4Decompress } from "../src/lz4.js";
import { packRecord } from "../src/records.js";
import { cachedHandle, dueForRefresh, REFRESH_AHEAD } from "../src/worker.js";
import { memoryStore } from "../src/store.js";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";

if (!hasSqlite) throw new Error("D1 tests require Node.js 22.13+ with node:sqlite enabled; refusing to silently skip the D1 suite.");
const d1test = test;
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

test("freshness as AIOMetadata: 7 days, air window of the next episode, stale status, incomplete", () => {
  const now = Date.UTC(2026, 11, 2);
  const day = 86400e3;
  const iso = (t) => new Date(t).toISOString();
  const none = () => 0;
  assert.equal(META_STORE.ttl, 7 * 86400);
  assert.equal(freshFor("movie", { releaseInfo: "1999" }, false, now), META_STORE.incomplete);
  assert.equal(freshFor("movie", { releaseInfo: "1999" }, true, now), META_STORE.ttl);
  assert.equal(freshFor("movie", { releaseInfo: "2026" }, true, now), META_STORE.ttl);
  assert.equal(freshFor("series", { videos: [{ released: iso(now - 10 * day) }] }, true, now), META_STORE.ttl);
  // Next episode in 2 days (TMDB): fresh until it aired + 24 h (+ jitter < 1 h).
  const twoDays = 2 * 86400 + 86400;
  assert.equal(freshFor("series", {}, true, now, { nextAir: iso(now + 2 * day) }, none), twoDays);
  const jittered = freshFor("series", {}, true, now, { nextAir: iso(now + 2 * day) }, () => 0.999);
  assert.ok(jittered > twoDays && jittered < twoDays + 3600);
  // An episode of the page dated tomorrow counts as well; an old one does not.
  assert.equal(freshFor("series", { videos: [{ released: iso(now + day) }] }, true, now, null, none), 2 * 86400);
  assert.equal(freshFor("series", {}, true, now, { nextAir: iso(now - 3 * day) }, none), META_STORE.ttl);
  // Never under 5 minutes, never over 7 days.
  assert.equal(freshFor("series", {}, true, now, { nextAir: iso(now - day + 1000) }, none), META_STORE.minTtl);
  assert.equal(freshFor("series", {}, true, now, { nextAir: iso(now + 30 * day) }, none), META_STORE.ttl);
  // Pre-release status while released in the last 30 days: 6 hours.
  assert.equal(freshFor("movie", {}, true, now, { status: "Post Production", released: iso(now - 5 * day) }), META_STORE.staleStatus);
  assert.equal(freshFor("movie", {}, true, now, { status: "Post Production", released: iso(now - 40 * day) }), META_STORE.ttl);
  assert.equal(freshFor("movie", {}, true, now, { status: "Released", released: iso(now - 5 * day) }), META_STORE.ttl);
});

test("tiers as AIOMetadata: frozen 180 days, stable 60, partial 14, recent / ongoing only while fresh", () => {
  const now = Date.UTC(2026, 11, 2);
  const day = 86400e3;
  const iso = (t) => new Date(t).toISOString();
  const ar = { name: "فيلم", description: "قصة الفيلم" };
  assert.equal(tierOf("movie", { ...ar, releaseInfo: "1999" }, true, now), "frozen");
  assert.equal(keepFor("movie", { ...ar, releaseInfo: "1999" }, true, now), 180 * 86400);
  assert.equal(tierOf("movie", { ...ar, released: iso(now - 300 * day) }, true, now), "stable");
  assert.equal(keepFor("movie", { ...ar, released: iso(now - 300 * day) }, true, now), 60 * 86400);
  assert.equal(tierOf("movie", { ...ar, released: iso(now - 100 * day) }, true, now), "hot", "released < 180 days");
  assert.equal(keepFor("movie", { ...ar, released: iso(now - 100 * day) }, true, now), META_STORE.ttl);
  assert.equal(tierOf("movie", { name: "Film", description: "Plot", releaseInfo: "1999" }, true, now), "partial", "not in Arabic");
  assert.equal(keepFor("movie", { name: "Film", releaseInfo: "1999" }, true, now), 14 * 86400);
  assert.equal(tierOf("movie", { ...ar, releaseInfo: "1999" }, false, now), "partial", "still incomplete");
  const ended = { ...ar, videos: [{ released: "2015-01-01T00:00:00.000Z" }] };
  assert.equal(tierOf("series", ended, true, now, { status: "Ended" }), "frozen");
  assert.equal(tierOf("series", ended, true, now, { status: "Returning Series" }), "hot", "ongoing");
  assert.equal(tierOf("series", ended, true, now), "hot", "status unknown: not settled");
  assert.equal(tierOf("series", { ...ar, videos: [{ released: iso(now - 200 * day) }] }, true, now, { status: "Canceled" }), "stable");
  assert.equal(tierOf("series", { ...ar, videos: [{ released: iso(now - 30 * day) }] }, true, now, { status: "Ended" }), "hot", "last episode < 90 days");
  assert.equal(tierOf("series", { ...ar, releaseInfo: "2015", videos: [] }, true, now, { status: "Ended" }), "frozen", "ended series without episode dates uses its old first release");
  assert.equal(tierOf("series", { ...ar, videos: [] }, true, now, { status: "Ended", released: iso(now - 30 * day) }), "hot", "ended series without episode dates but recent release stays hot");
  assert.equal(tierOf("series", { ...ar, videos: [] }, true, now, { status: "Ended" }), "hot", "no episode dates and no release date remains hot");
  assert.equal(tierOf("series", { ...ar, releaseInfo: "2015", videos: [{ released: iso(now + day) }] }, true, now, { status: "Ended" }), "hot", "a future episode prevents settling");
  const rec = metaRecord({ type: "movie", meta: { ...ar, releaseInfo: "1999" }, publicId: "cbx_1", version: "x", sources: "", complete: true, now });
  assert.equal(rec.tier, "frozen");
  assert.equal(rec.keep - rec.at, 180 * day);
  assert.equal(rec.fresh - rec.at, 7 * day);
});

test("lz4: the block format round-trips (repeats, overlaps, short and long inputs)", () => {
  const enc = new TextEncoder();
  const samples = [
    new Uint8Array(0),
    enc.encode("a"),
    enc.encode("abcabcabcabcabcabcabcabcabcabcabc"),
    new Uint8Array(70000).fill(7),
    enc.encode(JSON.stringify({ cast: Array.from({ length: 300 }, (_, i) => ({ name: `ممثل ${i}`, photo: `https://image.tmdb.org/t/p/w185/${i}.jpg` })) })),
    Uint8Array.from({ length: 20000 }, (_, i) => Math.imul(i, 2654435761) >>> 24),
  ];
  for (const src of samples) assert.deepEqual(lz4Decompress(lz4Compress(src), src.length), src);
  assert.ok(lz4Compress(samples[3]).length < 400, "repeats compress");
  assert.throws(() => lz4Decompress(Uint8Array.of(0x1f, 1, 9, 9), 10));
});

test("pages are kept in parts: extras, links, videos", () => {
  const meta = { id: "cbx_1", name: "x", app_extras: { cast: [1] }, links: [{ name: "a" }], videos: [{ id: "v" }] };
  const { core, parts } = splitMeta(meta);
  assert.deepEqual(Object.keys(parts).sort(), ["extras", "links", "videos"]);
  assert.equal(core.videos, undefined);
  assert.deepEqual(joinMeta(core, parts), meta);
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
  // A page built by another version is built again by the sync.
  assert.deepEqual(await ms.needs("movie", [1, 2, 3], Date.now(), "x"), [{ cbx: 2, why: "stale" }, { cbx: 3, why: "missing" }]);
  assert.deepEqual(await ms.needs("movie", [1, 2, 3], Date.now(), "y"), [{ cbx: 1, why: "version" }, { cbx: 2, why: "stale" }, { cbx: 3, why: "missing" }]);
  await ms.drop("movie", 1);
  assert.equal(await ms.get("movie", 1), null);
  const st = (await ms.status()).movie;
  assert.deepEqual({ ...st, bytes: 0 }, { stored: 1, complete: 0, fresh: 0, bytes: 0, tiers: { partial: 1 } });
  assert.ok(st.bytes > 0);
});

d1test("a page built in one data center opens in another without CinemaBox", async () => {
  const up = upstream();
  const d1 = fakeD1();
  const iraq = dataCenter(up, d1);
  const a = await iraq.open("/meta/movie/cbx_43365.json");
  assert.equal(a.res.status, 200);
  const row = d1.rows("SELECT public_id, v, complete FROM meta_store WHERE type = 'movie' AND cbx = 43365")[0];
  assert.equal(row.public_id, "cbx_43365");
  assert.equal(row.v, DATA_VERSION);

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
  assert.equal(now.v, DATA_VERSION);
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

d1test("store: parts in their own rows, lz4 above 2 KB, pages of 3.8.0 still read", async () => {
  const d1 = fakeD1();
  const ms = createMetaStore(d1);
  const cast = Array.from({ length: 60 }, (_, i) => ({ name: `ممثل ${i}`, id: i, photo: `https://image.tmdb.org/t/p/w185/${i}.jpg` }));
  const meta = { id: "cbx_9", name: "مسلسل", description: "قصة", app_extras: { cast }, links: [{ name: "دراما", category: "Genres" }], videos: [{ id: "cbx_9:1:1", released: "2010-01-01T00:00:00.000Z" }] };
  const rec = metaRecord({ type: "series", meta, publicId: "cbx_9", version: "x", sources: "t", complete: true, hints: { status: "Ended" } });
  await ms.put("series", 9, rec);
  const parts = d1.rows("SELECT part, data FROM meta_parts WHERE cbx = 9 ORDER BY part");
  assert.deepEqual(parts.map((p) => p.part), ["extras", "links", "videos"]);
  assert.match(parts[0].data, /^l:\d+:/, "the cast is lz4-compressed");
  assert.match(parts[1].data, /^\[/, "small parts stay plain JSON");
  assert.equal(d1.rows("SELECT tier FROM meta_store WHERE cbx = 9")[0].tier, "frozen");
  assert.deepEqual((await ms.get("series", 9)).meta, meta);
  // Built again with fewer parts: the old ones are removed.
  await ms.put("series", 9, { ...rec, meta: { id: "cbx_9", name: "مسلسل" } });
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM meta_parts WHERE cbx = 9")[0].n, 0);
  // A 3.8.0 row: the whole page in data (gzip), no parts.
  d1.db.prepare("INSERT INTO meta_store (type, cbx, public_id, v, sources, complete, data, built_at, fresh_until, expires_at) VALUES ('movie', 5, 'cbx_5', 'x', '', 1, ?, 1, 9999999999, 9999999999)").run(await packRecord(meta, "gzip"));
  assert.deepEqual((await ms.get("movie", 5)).meta, meta);
});

d1test("upkeep: expired pages removed, least recently read titles removed past the budget", async () => {
  const d1 = fakeD1();
  const ms = createMetaStore(d1);
  const now = Date.UTC(2026, 11, 2);
  const s = Math.floor(now / 1000);
  for (let i = 1; i <= 10; i++) {
    const rec = metaRecord({ type: "movie", meta: { id: "cbx_00", name: "فيلم", description: "قصة", releaseInfo: "1999", videos: [{ id: "x" }] }, publicId: `cbx_${i}`, version: "x", sources: "", complete: true, now });
    await ms.put("movie", i, rec);
  }
  d1.db.exec(`UPDATE meta_store SET read_at = ${s} - cbx * 100`); // cbx 10 read longest ago
  d1.db.exec(`UPDATE meta_store SET expires_at = ${s - 1} WHERE cbx = 1`);
  const each = d1.rows("SELECT bytes FROM meta_store WHERE cbx = 2")[0].bytes;
  const r = await ms.upkeep(now, each * 6);
  assert.equal(r.expired, 1);
  assert.equal(r.evicted, 4, "9 left over a budget of 6: down to 90% of it (5 titles)");
  assert.deepEqual(d1.rows("SELECT cbx FROM meta_store ORDER BY cbx").map((x) => x.cbx), [2, 3, 4, 5, 6]);
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM meta_parts WHERE cbx NOT IN (2, 3, 4, 5, 6)")[0].n, 0, "their parts too");
  assert.deepEqual(await ms.upkeep(now, each * 100), { expired: 0, evicted: 0, bytes: each * 5, maxBytes: each * 100 });
});

d1test("reading a page records the read time at most once a day", async () => {
  const d1 = fakeD1();
  const ms = createMetaStore(d1);
  const now = Date.now();
  await ms.put("movie", 3, metaRecord({ type: "movie", meta: { id: "cbx_3" }, publicId: "cbx_3", version: "x", sources: "", complete: true, now: now - 3 * 86400e3 }));
  const later = [];
  await ms.get("movie", 3, now, (p) => later.push(p));
  assert.equal(later.length, 1);
  await Promise.all(later);
  assert.equal(d1.rows("SELECT read_at FROM meta_store")[0].read_at, Math.floor(now / 1000));
  await ms.get("movie", 3, now + 3600e3, (p) => later.push(p));
  assert.equal(later.length, 1, "not again within a day");
});

test("catalog refresh-ahead: rebuilt after the answer in the last tenth of its lifetime", async () => {
  const at = (ms) => new Response("{}", { headers: { "Cache-Control": "public, max-age=300, s-maxage=1800", "X-CBX-Built": String(ms) } });
  const now = Date.now();
  assert.equal(REFRESH_AHEAD.fraction, 0.1);
  assert.equal(dueForRefresh(at(now - 1000e3), now), false);
  assert.equal(dueForRefresh(at(now - 1700e3), now), true);
  assert.equal(dueForRefresh(new Response("{}", { headers: { "Cache-Control": "public, max-age=60" } }), now), false, "no build time: left alone");

  // Edge cache stand-in: a due catalog is answered from it and rebuilt after.
  const kept = new Map();
  const cache = { match: async (k) => kept.get(k.url)?.clone() ?? null, put: async (k, r) => void kept.set(k.url, r) };
  const url = "https://cinemabox-library.pages.dev/catalog/movie/cbx_none.json";
  const key = (await import("../src/config.js")).edgeCacheKey(url).url;
  const body = JSON.stringify({ metas: [{ id: "cbx_1" }] });
  kept.set(key, new Response(body, { headers: { "Cache-Control": "public, max-age=300, s-maxage=1800", "X-CBX-Built": String(now - 1790e3) } }));
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const res = await cachedHandle(new Request(url), {}, ctx, cache);
  assert.equal(await res.text(), body, "the cached copy is answered");
  assert.equal(waits.length, 1, "one rebuild after the answer");
  await Promise.all(waits.splice(0));
  // Fresh copy: no rebuild.
  kept.set(key, new Response(body, { headers: { "Cache-Control": "public, max-age=300, s-maxage=1800", "X-CBX-Built": String(Date.now()) } }));
  await cachedHandle(new Request(url), {}, ctx, cache);
  assert.equal(waits.length, 0);
});
