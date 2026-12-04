// Identity registry, Phase 2: composite titles (Turkish "Original-Arabic"),
// copy rank (original > Arabic-only title > dubbed copy), registry.needsLink,
// the backfill step and the admin options of /_cbx/enrich.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon } from "../src/addon.js";
import { BACKFILL, backfillStep } from "../src/backfill.js";
import { ENRICH } from "../src/config.js";
import { claimXref, copyRank } from "../src/ids.js";
import { LINKER_VERSION, normalizeName, titleParts, titlePlan } from "../src/linker.js";
import { lookupList } from "../src/catindex.js";
import { d1Registry } from "../src/registry.js";
import { memoryStore } from "../src/store.js";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";
import { fakeCinemaBox, fakeSources } from "./enrich-fakes.mjs";

ENRICH.waitMs = 400;
ENRICH.imdbLookupWaitMs = 400;
ENRICH.tmdbTimeoutMs = 250;
ENRICH.omdbTimeoutMs = 250;

const d1test = hasSqlite ? test : test.skip;
const quiet = { error() {} };
const ADMIN = "phase2-secret";

test("titleParts: CinemaBox title formats seen in the live catalogs", () => {
  const p = (t) => {
    const r = titleParts(t);
    return { base: r.base, latin: r.latin, arabic: r.arabic, pair: r.pair };
  };
  assert.deepEqual(p("Çiçekçi Kız-بائعة الزهور"), { base: "Çiçekçi Kız-بائعة الزهور", latin: "Çiçekçi Kız", arabic: "بائعة الزهور", pair: null });
  assert.equal(p("Sevdam Karadeniz- حبي البحر الاسود").latin, "Sevdam Karadeniz");
  assert.equal(p("Ömür Usta - المعلمة اومور").latin, "Ömür Usta");
  assert.equal(p("Gelin العروس").latin, "Gelin", "no separator");
  assert.equal(p("Two Worlds One Wish - عالمان: أمنية واحدة").latin, "Two Worlds One Wish");
  assert.equal(p("عشقي البحر الاسود مدبلج").base, "عشقي البحر الاسود", "dubbed suffix removed");
  assert.equal(p("Frozen (مدبلج)").base, "Frozen");
  assert.deepEqual(p("Mr Dread - Dehset Bey").pair, ["Mr Dread", "Dehset Bey"]);
  // Never split:
  for (const t of ["Spider-Man", "X-Men: Apex", "Dead-End Job", "Thirty-Six Stratagems: Slay", "Avengers: Endgame", "الكلاب السبعة", "باب الحارة 9", "D.I.S.C.O.", "الانكسار-اذا خسر الملك مدبلج"]) {
    const r = p(t);
    assert.equal(r.latin, null, t);
    assert.equal(r.pair, null, t);
  }
});

test("titlePlan: a composite title needs its original part, never the Arabic part alone", () => {
  const plan = titlePlan("Gelin العروس");
  assert.deepEqual(plan.searches.map((s) => `${s.lang}:${s.q}`), ["en-US:Gelin العروس", "ar:Gelin العروس", "en-US:Gelin", "ar:العروس"]);
  assert.equal(plan.match(new Set(["gelin"])), "original");
  assert.equal(plan.match(new Set(["العروس"])), null, "generic Arabic translation alone is not enough");
  const pair = titlePlan("Mr Dread - Dehset Bey");
  assert.equal(pair.match(new Set(["mr dread", "dehset bey"])), "pair");
  assert.equal(pair.match(new Set(["mr dread"])), null, "one part of a pair is not enough");
  assert.equal(normalizeName("Çiçekçi Kız"), normalizeName("Cicekci Kiz"), "Turkish dotless i");
});

test("copy rank: original 0, Arabic-only title of a foreign work 1, dubbed 2", () => {
  assert.equal(copyRank("Çiçekçi Kız-بائعة الزهور", "tr"), 0);
  assert.equal(copyRank("بائعة الزهور", "tr"), 1);
  assert.equal(copyRank("بائعة الزهور", null), 0, "language unknown: as before");
  assert.equal(copyRank("الكلاب السبعة", "ar"), 0, "Arabic work under its Arabic title");
  assert.equal(copyRank("بائعة الزهور مدبلج", "tr"), 2);
});

test("store backend: the original takes an id from an Arabic-only copy, which takes it from a dubbed copy", async () => {
  const store = memoryStore();
  const key = "xref:imdb:tt48685065";
  assert.equal(await claimXref(store, key, { cbx: 3, type: "series", dubbed: true }), true, "3.0.0 dubbed owner");
  assert.equal(await claimXref(store, key, { cbx: 2, type: "series", dubbed: 1 }), true, "Arabic-only beats dubbed");
  assert.equal(await claimXref(store, key, { cbx: 3, type: "series", dubbed: 2 }), false);
  assert.equal(await claimXref(store, key, { cbx: 1, type: "series" }), true, "original beats Arabic-only");
  assert.equal(await claimXref(store, key, { cbx: 2, type: "series", dubbed: 1 }), false);
});

function addonWith(d1, store = memoryStore()) {
  return createAddon({ fetchImpl: fakeCinemaBox().fetchImpl, sourceFetch: fakeSources().fetchImpl, store, d1 });
}
const env = { TMDB_API_KEY: "k", CBX_ADMIN_TOKEN: ADMIN };
const get = (addon, path, headers = {}) => addon.handle(new Request(`https://lib.test${path}`, { headers }), env);
const adminGet = (addon, path) => get(addon, path, { "X-CBX-Admin": ADMIN });

d1test("Turkish series: the three CinemaBox copies link to one work, the original owns tt", async () => {
  const d1 = fakeD1();
  const addon = addonWith(d1);
  // Opened in the worst order: dubbed, Arabic-only, then the original.
  for (const id of [43350, 43322, 43276]) {
    const res = await adminGet(addon, `/_cbx/enrich/series/${id}.json?refresh=1&omdb=0&edge=1`);
    assert.equal(res.status, 200, String(id));
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal((await res.json()).record.ids.imdb, "tt48685065", String(id));
  }
  const reg = d1Registry(d1, { log: quiet });
  assert.deepEqual(await reg.resolve("imdb", "tt48685065"), { cbx: 43276, type: "series" });
  const rows = d1.rows("SELECT cbx, dubbed, linker, method FROM titles ORDER BY cbx");
  assert.deepEqual(rows.map((r) => [r.cbx, r.dubbed, r.linker]), [[43276, 0, LINKER_VERSION], [43322, 1, LINKER_VERSION], [43350, 2, LINKER_VERSION]]);
  assert.match(rows[0].method, /^original-/);
  const { links } = await reg.ownedMany([["series", 43276], ["series", 43322], ["series", 43350]]);
  assert.deepEqual(links.get("series:43276"), { imdb: "tt48685065", tmdb: 250001 });
  assert.deepEqual(links.get("series:43322"), {}, "Arabic-only copy keeps cbx_");
  assert.deepEqual(links.get("series:43350"), {}, "dubbed copy keeps cbx_");
  // Meta of the work under tt (what Nuvio asks) is the original, with tt:S:E episodes.
  const meta = (await (await get(addon, "/meta/series/tt48685065.json")).json()).meta;
  assert.equal(meta.id, "tt48685065");
  // The name is the enrichment title now (3.1.0); the copy is told by its cbx id.
  assert.match(meta.description, /title\.html\?type=series&id=cbx_43276/);
  assert.equal(meta.name, "بائعة الزهور");
});

d1test("Phase 1 rows: an Arabic-only copy that owns tt gives it to the original after republish", async () => {
  const d1 = fakeD1();
  const store = memoryStore();
  const addon = addonWith(d1, store);
  await adminGet(addon, "/_cbx/enrich/series/43322.json?refresh=1&omdb=0");
  // As Phase 1 wrote it: rank 0, rules version 1.
  d1.db.exec("UPDATE titles SET dubbed = 0, linker = 1; UPDATE claims SET dubbed = 0;");
  await adminGet(addon, "/_cbx/enrich/series/43276.json?refresh=1&omdb=0");
  const reg = d1Registry(d1, { log: quiet });
  assert.deepEqual(await reg.resolve("imdb", "tt48685065"), { cbx: 43322, type: "series" }, "same rank: the first owner stays");
  const [todo] = await reg.needsLink("series", [43322], { linker: LINKER_VERSION });
  assert.deepEqual([todo.why, todo.force, todo.republish], ["old_rank", false, true]);
  const res = await adminGet(addon, "/_cbx/enrich/series/43322.json?refresh=0&republish=1&omdb=0&edge=1");
  assert.equal(res.status, 200);
  assert.deepEqual(await reg.resolve("imdb", "tt48685065"), { cbx: 43322, type: "series" }, "republishing the copy only lowers its rank");
  // The original, linked by the current rules but outranked, is found again.
  d1.db.exec(`UPDATE titles SET linker = ${LINKER_VERSION} WHERE cbx = 43276`);
  const [again] = await reg.needsLink("series", [43276], { linker: LINKER_VERSION });
  assert.deepEqual([again.why, again.republish], ["reclaim", true]);
  await adminGet(addon, "/_cbx/enrich/series/43276.json?refresh=0&republish=1&omdb=0&edge=1");
  assert.deepEqual(await reg.resolve("imdb", "tt48685065"), { cbx: 43276, type: "series" }, "original owns tt");
  assert.deepEqual(await reg.needsLink("series", [43322, 43276], { linker: LINKER_VERSION }), []);
});

d1test("English - Original movie title links only when both parts match", async () => {
  const d1 = fakeD1();
  const addon = addonWith(d1);
  const body = await (await adminGet(addon, "/_cbx/enrich/movie/43500.json?refresh=1&omdb=0&edge=1")).json();
  assert.equal(body.record.ids.imdb, "tt30000001");
  assert.match(body.record.method, /^pair-/);
});

test("enrich admin options require the token and are never cached", async () => {
  const addon = createAddon({ fetchImpl: fakeCinemaBox().fetchImpl, sourceFetch: fakeSources().fetchImpl, store: memoryStore() });
  assert.equal((await get(addon, "/_cbx/enrich/series/43276.json?refresh=1")).status, 403);
  assert.equal((await get(addon, "/_cbx/enrich/series/43276.json?refresh=1", { "X-CBX-Admin": "wrong" })).status, 403);
  const noToken = await addon.handle(new Request("https://lib.test/_cbx/enrich/series/43276.json?edge=1", { headers: { "X-CBX-Admin": "" } }), { TMDB_API_KEY: "k" });
  assert.equal(noToken.status, 403, "disabled without CBX_ADMIN_TOKEN");
  const plain = await get(addon, "/_cbx/enrich/series/43276.json");
  assert.equal(plain.status, 200, "the normal endpoint is unchanged");
  assert.match(plain.headers.get("Cache-Control"), /max-age/);
});

d1test("needsLink: unknown, old rules, expired none, TMDB-only; current links skipped", async () => {
  const d1 = fakeD1();
  const reg = d1Registry(d1, { log: quiet });
  const now = Date.parse("2026-12-01T00:00:00Z");
  const at = (days) => new Date(now - days * 86400e3).toISOString();
  const ins = (cbx, status, imdb, tmdb, linker, days) =>
    d1.db.prepare("INSERT INTO titles (type, cbx, status, imdb, tmdb, linker, updated_at) VALUES ('movie', ?, ?, ?, ?, ?, ?)").run(cbx, status, imdb, tmdb, linker, at(days));
  ins(2, "linked", "tt0000002", 2, 1, 100); // current: linked with IMDb
  ins(3, "none", null, null, 1, 1); // older rules
  ins(4, "none", null, null, LINKER_VERSION, 1); // fresh none
  ins(5, "none", null, null, LINKER_VERSION, 40); // expired none
  ins(6, "linked", null, 6, LINKER_VERSION, 20); // TMDB only, old
  ins(7, "linked", null, 7, LINKER_VERSION, 2); // TMDB only, fresh
  ins(8, "linked", "tt0000008", 8, LINKER_VERSION, 100); // current
  ins(9, "linked", "tt0000009", 9, LINKER_VERSION, 100); // current link, record not in D1
  ins(10, "linked", "tt0000010", 10, LINKER_VERSION, 100); // current link, record expired
  const rec = (cbx, expires) =>
    d1.db.prepare("INSERT INTO enrich_records (type, cbx, v, none, data, updated_at, expires_at) VALUES ('movie', ?, 3, 0, '{}', 0, ?)").run(cbx, expires);
  for (const cbx of [2, 6, 7, 8]) rec(cbx, now / 1000 + 86400);
  rec(10, now / 1000 - 60);
  const got = await reg.needsLink("movie", [10, 9, 8, 7, 6, 5, 4, 3, 2, 1], { linker: LINKER_VERSION, now });
  assert.deepEqual(got.map((r) => [r.cbx, r.force, r.why]), [[10, false, "record"], [9, false, "record"], [6, true, "no_imdb"], [5, true, "none_expired"], [3, true, "old_rules"], [2, false, "old_rank"], [1, false, "unknown"]]);
  assert.ok(got.filter((r) => r.why === "record").every((r) => r.persist === true));
});

d1test("backfill step: full mode moves a saved cursor, honors max, wraps at the end", async () => {
  const d1 = fakeD1();
  const reg = d1Registry(d1, { log: quiet });
  const list = Array.from({ length: 7 }, (_, i) => [101 + i, 2020]);
  const readEntries = async (type, key, from, to) => ({ entries: list.slice(from, to), count: list.length, built: 1 });
  const handled = [];
  const enrichOne = async (type, id, force) => {
    handled.push(id);
    await reg.publish(type, id, id % 2 ? { status: "linked", imdb: `tt${String(id).padStart(7, "0")}`, tmdb: id, method: "t", evidence: null, linker: LINKER_VERSION } : { status: "none", reason: "x", linker: LINKER_VERSION });
    // the enrichment record lands in the D1 record store (records.js)
    if (id % 2) d1.db.prepare("INSERT OR REPLACE INTO enrich_records (type, cbx, v, none, data, updated_at, expires_at) VALUES ('movie', ?, 3, 0, '{}', 0, ?)").run(id, Math.floor(Date.now() / 1000) + 86400);
    return id % 2 ? { status: "linked", imdb: `tt${id}` } : { status: "none" };
  };
  const step = (o = {}) => backfillStep({ registry: reg, readEntries, enrichOne, type: "movie", mode: "full", scan: 3, max: 2, ...o });
  let r = await step();
  assert.deepEqual([r.from, r.scanned, r.next, r.pending, r.linked, r.none], [0, 2, 2, 1, 1, 1], "max=2 stops after the 2nd title");
  r = await step();
  assert.deepEqual([r.from, r.next], [2, 4]);
  r = await step({ max: 5 });
  assert.deepEqual([r.from, r.next, r.wrapped], [4, 0, true], "end of the list: starts again");
  assert.deepEqual(handled, [101, 102, 103, 104, 105, 106, 107], "every title once, none skipped");
  r = await step({ max: 5 });
  assert.deepEqual([r.from, r.next, r.linked + r.none], [0, 3, 0], "a second pass finds nothing to do");
  assert.deepEqual(JSON.parse(d1.rows("SELECT v FROM registry_state WHERE k = 'backfill:movie/all'")[0].v).pos, r.next);
});

d1test("backfill step: popular mode reads the most viewed list with its own cursor", async () => {
  const d1 = fakeD1();
  const reg = d1Registry(d1, { log: quiet });
  const keys = [];
  const list = [[201, 2025], [202, 2026], [203, 2024]];
  const readEntries = async (type, key, from, to) => (keys.push(key), { entries: list.slice(from, to), count: list.length, built: 1 });
  const enrichOne = async (type, id) => {
    await reg.publish(type, id, { status: "linked", imdb: `tt${String(id).padStart(7, "0")}`, tmdb: id, method: "t", evidence: null, linker: LINKER_VERSION });
    return { status: "linked", imdb: `tt${id}` };
  };
  const r = await backfillStep({ registry: reg, readEntries, enrichOne, type: "movie", mode: "popular", scan: 2, max: 5 });
  assert.deepEqual([r.list, r.from, r.next, r.linked], ["sviews.p20", 0, 2, 2]);
  assert.equal(keys[0], "sviews.p20");
  assert.equal(JSON.parse(d1.rows("SELECT v FROM registry_state WHERE k = 'backfill:movie/sviews.p20'")[0].v).pos, 2, "cursor saved");
  const r2 = await backfillStep({ registry: reg, readEntries, enrichOne, type: "movie", mode: "popular", scan: 2, max: 5 });
  assert.deepEqual([r2.from, r2.linked, r2.wrapped], [2, 1, true]);
});

d1test("backfill step: an outage keeps the cursor", async () => {
  const d1 = fakeD1();
  const reg = d1Registry(d1, { log: quiet });
  const readEntries = async (type, key, from, to) => ({ entries: [[1, 2020], [2, 2020], [3, 2020]].slice(from, to), count: 3, built: 1 });
  const r = await backfillStep({ registry: reg, readEntries, enrichOne: async () => ({ status: "error", error: "http_502" }), type: "movie", mode: "full", scan: 3, max: 3 });
  assert.deepEqual([r.from, r.next, r.outage, r.error], [0, 0, true, 3]);
});

d1test("backfill endpoint: admin only, D1 only", async () => {
  const d1 = fakeD1();
  const addon = addonWith(d1);
  assert.equal((await get(addon, "/_cbx/registry/backfill.json?type=movie")).status, 404, "hidden without the token");
  const noD1 = createAddon({ fetchImpl: fakeCinemaBox().fetchImpl, sourceFetch: fakeSources().fetchImpl, store: memoryStore() });
  assert.equal((await adminGet(noD1, "/_cbx/registry/backfill.json?type=movie")).status, 409);
  // A step whose titles all fail is still a 200 answer (error = a count).
  const r = await backfillStep({ registry: d1Registry(d1, { log: quiet }), readEntries: async () => ({ entries: [[9, 2020]], count: 1 }), enrichOne: async () => ({ status: "error" }), type: "movie", mode: "recent" });
  assert.equal(typeof r.error, "number");
  const bad = await adminGet(addon, "/_cbx/registry/backfill.json?type=movie&mode=everything");
  assert.equal(bad.status, 400);
  assert.equal(BACKFILL.lists.recent, "screated_at.p10");
  assert.ok(lookupList("movie", "screated_at.p10") && lookupList("series", "screated_at.p10"), "the recently added lists are indexable");
  assert.equal(BACKFILL.lists.popular, "sviews.p20");
  assert.ok(lookupList("movie", "sviews.p20") && lookupList("series", "sviews.p20"), "the most viewed lists are indexable");
});
