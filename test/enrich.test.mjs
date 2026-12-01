// Metadata system (TMDB / OMDb enrichment, people pages, verified linking).
// TMDB and OMDb are replaced by fakes that follow the documented response
// formats of TMDB API v3 and OMDb.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon, buildManifest } from "../src/addon.js";
import { ENRICH } from "../src/config.js";
import { linkTitle, normalizeName } from "../src/linker.js";
import { ageAt, splitPlace } from "../src/people.js";
import { memoryStore } from "../src/store.js";
import { validateCatalogResponse, validateManifest, validateMetaResponse } from "../scripts/nuvio-schema.mjs";

ENRICH.waitMs = 400;
ENRICH.imdbLookupWaitMs = 400;
ENRICH.tmdbTimeoutMs = 250;
ENRICH.omdbTimeoutMs = 250;

import { fakeCinemaBox, fakeSources, OMDB } from "./enrich-fakes.mjs";

test("enrichment stays visible alongside CinemaBox metadata and keeps both cast lists", async () => {
  const { applyEnrichment } = await import("../src/enrich-meta.js");
  const meta = {
    type: "movie",
    description: "وصف CinemaBox",
    genres: ["دراما"],
    director: ["مخرج CinemaBox"],
    writer: ["كاتب CinemaBox"],
    imdbRating: "7.1",
    cast: ["ممثل CinemaBox"],
    app_extras: { cast: [{ name: "ممثل CinemaBox", photo: "https://example.test/cbx.jpg" }, { name: "ممثل حصري" }] },
  };
  const record = {
    type: "movie",
    tagline: "شعار TMDB",
    overview: "نبذة TMDB",
    genres: ["دراما", "أكشن"],
    runtime: 120,
    statusAr: "صدر",
    released: "2020-01-02",
    money: { budget: 100, revenue: 200, domestic: null, profit: 100 },
    ratings: { imdb: { value: 8.1, votes: 20 }, tmdb: { value: 7.8, votes: 10 } },
    directors: [{ id: 10, name: "مخرج TMDB" }],
    writers: [{ id: 11, name: "كاتب TMDB" }],
    cast: [
      { id: 100, name: "ممثل CinemaBox", character: "دور" },
      { id: 101, name: "ممثل TMDB فقط" },
    ],
    sources: { omdb: false },
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  applyEnrichment(meta, record);

  assert.match(meta.description, /وصف CinemaBox/);
  assert.match(meta.description, /نبذة TMDB/);
  assert.match(meta.description, /الأنواع حسب TMDB: دراما، أكشن/);
  assert.match(meta.description, /مدة العمل حسب TMDB: 120 دقيقة/);
  assert.deepEqual(meta.genres, ["دراما", "أكشن"]);
  assert.deepEqual(meta.director, ["مخرج CinemaBox", "مخرج TMDB"]);
  assert.deepEqual(meta.writer, ["كاتب CinemaBox", "كاتب TMDB"]);
  assert.ok(meta.cast.includes("ممثل حصري"), "CinemaBox-only actor remains in standard cast names");
  assert.ok(meta.app_extras.cast.some((p) => p.name === "ممثل TMDB فقط" && p.tmdbId === 101));
  const matched = meta.app_extras.cast.find((p) => p.name === "ممثل CinemaBox");
  assert.equal(matched.tmdbId, 100, "matched CinemaBox actor receives verified TMDB id");
  assert.equal(matched.photo, undefined, "TMDB clickable cast remains a verified TMDB-only list");
  assert.ok(meta.cast.includes("ممثل حصري") && meta.cast.includes("ممثل TMDB فقط"));
});

const ENV = { TMDB_API_KEY: "test-key", OMDB_API_KEY: "omdb-key" };

function setup({ fail = null, env = ENV, store = memoryStore() } = {}) {
  const cbx = fakeCinemaBox();
  const src = fakeSources({ fail });
  const addon = createAddon({ fetchImpl: cbx.fetchImpl, sourceFetch: src.fetchImpl, store });
  const background = [];
  const get = async (path) => {
    const ctx = { waitUntil: (p) => background.push(p) };
    const res = await addon.handle(new Request(`https://cinemabox-library.pages.dev${path}`), env, ctx);
    return { res, body: await res.json() };
  };
  return { addon, get, cbx, src, store, settle: () => Promise.allSettled(background) };
}

// 1 ------------------------------------------------------------------------
test("movie with budget, revenue and crew: verified link and full metadata", async () => {
  const { get } = setup();
  const { res, body } = await get("/meta/movie/cbx_3413.json");
  assert.equal(res.status, 200);
  assert.deepEqual(validateMetaResponse(body, "movie", "cbx_3413"), []);
  const m = body.meta;
  assert.equal(m.id, "cbx_3413");
  assert.equal(m.behaviorHints.defaultVideoId, "cbx_3413");
  assert.equal(m.imdb_id, "tt4154796");
  assert.equal(m.imdbRating, "8.4");
  assert.deepEqual(m.director, ["Anthony Russo", "Joe Russo"]);
  assert.deepEqual(m.writer, ["Christopher Markus"]);
  assert.equal(m.awards, OMDB.tt4154796.Awards);
  assert.equal(m.status, "صدر");
  assert.deepEqual(m.app_extras.cast[0], { name: "Robert Downey Jr.", character: "Tony Stark / Iron Man", photo: "https://image.tmdb.org/t/p/w185/p3223.jpg", tmdbId: 3223 });
  assert.ok(m.description.startsWith("وصف سينمابوكس"), "CinemaBox description kept");
  assert.match(m.description, /الميزانية: \$356,000,000/);
  assert.match(m.description, /الإيرادات العالمية \(الإجمالي\): \$2,799,439,100/);
  assert.match(m.description, /الإيرادات المحلية \(الولايات المتحدة وكندا\): \$858,373,000/);
  assert.match(m.description, /الربح التقديري: \$2,443,439,100 \(.*تقدير وليس صافي الربح/);
  assert.match(m.description, /تقييم IMDb: 8\.4\/10 \(1,312,000 صوت\)/);
  assert.match(m.description, /تقييم TMDB: 8\.2\/10 \(26,000 صوت\)/);
  assert.match(m.description, /شركات التوزيع: غير متاح/);
  assert.match(m.description, /آخر تحديث: \d{4}-\d{2}-\d{2} — المصادر: TMDB، OMDb \(IMDb\)/);
  assert.match(m.description, /صفحة التفاصيل والممثلين: https:\/\/cinemabox-library\.pages\.dev\/title\.html\?type=movie&id=cbx_3413/);
  assert.match(res.headers.get("Cache-Control"), /s-maxage=3600/);
});

test("same title from another year is never linked (decoy rejected)", async () => {
  const { get, store } = setup();
  await get("/meta/movie/cbx_3413.json");
  const record = await store.get("x1:movie:3413");
  assert.equal(record.ids.tmdb, 299534);
  assert.equal(record.link.method, "title+year");
});

// 2 ------------------------------------------------------------------------
test("movie without budget or revenue shows them as unavailable", async () => {
  const { get } = setup();
  const { body } = await get("/meta/movie/cbx_43365.json");
  assert.deepEqual(validateMetaResponse(body, "movie", "cbx_43365"), []);
  const d = body.meta.description;
  assert.match(d, /الميزانية: غير متاح/);
  assert.match(d, /الإيرادات العالمية \(الإجمالي\): غير متاح/);
  assert.match(d, /الإيرادات المحلية \(الولايات المتحدة وكندا\): غير متاح/);
  assert.match(d, /الربح التقديري: غير متاح/);
  assert.match(d, /تقييم IMDb: (غير متاح|[\d.]+\/10 \(حسب CinemaBox)/);
  assert.match(d, /الجوائز والترشيحات: غير متاح/);
  assert.equal(body.meta.imdb_id, undefined, "no IMDb id is invented");
  assert.match(d, /المصادر: TMDB$/m);
});

// 3 ------------------------------------------------------------------------
test("multi-season series: seasons, episodes and credits; mismatched season left untouched", async () => {
  const { get, store } = setup();
  const { body } = await get("/meta/series/cbx_21315.json");
  assert.deepEqual(validateMetaResponse(body, "series", "cbx_21315"), []);
  const m = body.meta;
  assert.equal(m.imdb_id, "tt0903747");
  assert.equal(m.releaseInfo, "2008-2013");
  assert.equal(m.status, "منتهي");
  assert.equal(m.app_extras.lastAirDate, "2013-09-29");
  assert.deepEqual(m.app_extras.cast.map((c) => c.character), ["Walter White", "Jesse Pinkman"]);
  assert.equal(m.app_extras.cast[0].name, "برايان كرانستون", "Arabic TMDB name matched via original_name");
  assert.ok(m.writer.includes("Vince Gilligan"));
  assert.deepEqual(m.director, ["Michelle MacLaren"]);
  // Season 1: 7 episodes on both sides -> TMDB names and air dates.
  const s1 = m.videos.filter((v) => v.season === 1);
  assert.equal(s1.length, 7);
  assert.equal(s1[0].title, "S1 Title 1");
  assert.equal(s1[0].released, "2008-02-01T00:00:00.000Z");
  assert.equal(s1[0].id, "cbx_21315:1:1", "video ids unchanged");
  // Season 2: CinemaBox has 10 of 13 episodes -> numbering not trusted, untouched.
  const s2 = m.videos.filter((v) => v.season === 2);
  assert.equal(s2.length, 10);
  assert.equal(s2[0].title, "الحلقة 1");
  assert.match(m.description, /عدد المواسم: 5 — عدد الحلقات: 62/);
  assert.match(m.description, /القنوات \/ المنصات: AMC/);
  const record = await store.get("x1:series:21315");
  assert.equal(record.seasons.filter((s) => s.number >= 1).length, 5);
  assert.equal(Object.keys(record.episodes).length, 5);
  assert.equal(record.episodes[3].length, 13);
});

// 4 ------------------------------------------------------------------------
test("actor with a large filmography: age, works, roles and library links", async () => {
  const { get } = setup();
  await get("/meta/series/cbx_21315.json"); // verifies Breaking Bad -> xref
  const { res, body } = await get("/api/person/17419.json");
  assert.equal(res.status, 200);
  const p = body.person;
  assert.equal(p.name, "Bryan Cranston");
  assert.equal(p.age, ageAt("1956-03-07"));
  assert.deepEqual(p.placeOfBirth, { full: "Hollywood, California, USA", city: "Hollywood", country: "USA" });
  assert.equal(p.nationality, null);
  assert.equal(p.residence, null);
  assert.equal(p.filmography.length, 141);
  assert.equal(p.counts.series + p.counts.movies, 141);
  const bb = p.filmography.find((w) => w.tmdbId === 1396);
  assert.deepEqual(bb.characters, ["Walter White"]);
  assert.deepEqual(bb.jobs, ["Producer"]);
  assert.equal(bb.cbxId, "cbx_21315");
  assert.equal(p.inLibrary, 1);
  assert.ok(p.professions.includes("تمثيل") && p.professions.includes("إنتاج"));
  assert.ok(p.activeYears.from <= 1985 && p.activeYears.to >= 2008);
});

// 5 ------------------------------------------------------------------------
test("person without a biography: English fallback, then explicit null", async () => {
  const { get } = setup();
  const cranston = (await get("/api/person/17419.json")).body.person;
  assert.equal(cranston.biographyLanguage, "en");
  assert.equal(cranston.biography, "Bryan Lee Cranston is an American actor.");
  const smith = (await get("/api/person/7001.json")).body.person;
  assert.equal(smith.biography, null);
  assert.equal(smith.birthday, null);
  assert.equal(smith.age, null);
  assert.equal(smith.placeOfBirth, null);
  const dead = (await get("/api/person/7002.json")).body.person;
  assert.equal(dead.age, 70, "age at death");
  assert.equal((await get("/api/person/123456.json")).res.status, 404);
});

// 6 ------------------------------------------------------------------------
test("two people with the same name stay two people (TMDB id identity)", async () => {
  const { get } = setup();
  const a = (await get("/meta/movie/cbx_5101.json")).body.meta;
  const b = (await get("/meta/movie/cbx_5102.json")).body.meta;
  const smithA = a.app_extras.cast.find((c) => c.name === "John Smith");
  const smithB = b.app_extras.cast.find((c) => c.name === "John Smith");
  assert.equal(smithA.tmdbId, 7001);
  assert.equal(smithB.tmdbId, 7002);
  const pA = (await get("/api/person/7001.json")).body.person;
  const pB = (await get("/api/person/7002.json")).body.person;
  assert.deepEqual(pA.filmography.map((w) => w.cbxId), ["cbx_5101"]);
  assert.deepEqual(pB.filmography.map((w) => w.cbxId), ["cbx_5102"]);
});

test("ambiguous candidates (same title, year and cast) are not linked", async () => {
  const twin = { id: 2, title: "Twin", release_date: "2020-01-01", runtime: 90, credits: { cast: [{ id: 9, name: "A B" }], crew: [] } };
  const tmdb = {
    search: async () => ({ results: [{ id: 1, title: "Twin", release_date: "2020-01-01" }, { id: 2, title: "Twin", release_date: "2020-01-01" }] }),
    movie: async (id) => ({ ...twin, id }),
  };
  const r = await linkTitle(tmdb, { type: "movie", title: "Twin", year: 2020, runtime: 90, cast: ["A B"] });
  assert.equal(r.none, true);
  assert.equal(r.reason, "ambiguous");
  const noCast = await linkTitle(tmdb, { type: "movie", title: "Twin", year: 2020, runtime: 90, cast: ["Someone Else"] });
  assert.equal(noCast.none, true, "Latin cast that matches nobody is rejected");
});

test("title normalization handles Arabic letter forms and diacritics", () => {
  assert.equal(normalizeName("الكِلاب  السبعة"), normalizeName("الكلاب السبعه"));
  assert.equal(normalizeName("إمبراطورية"), normalizeName("امبراطوريه"));
  assert.equal(normalizeName("Amélie"), "amelie");
  assert.equal(normalizeName("Fast & Furious"), "fast and furious");
  assert.deepEqual(splitPlace("بغداد، العراق"), { full: "بغداد، العراق", city: "بغداد", country: "العراق" });
});

// 7 ------------------------------------------------------------------------
test("TMDB failure (HTTP 500) does not break the library", async () => {
  const { get, settle } = setup({ fail: "500" });
  const { res, body } = await get("/meta/movie/cbx_3413.json");
  await settle();
  assert.equal(res.status, 200);
  assert.deepEqual(validateMetaResponse(body, "movie", "cbx_3413"), []);
  assert.equal(body.meta.name, "Avengers: Endgame");
  assert.equal(body.meta.description, "وصف سينمابوكس", "no enrichment block, nothing invented");
  assert.deepEqual(body.meta.cast, ["Robert Downey Jr.", "Chris Evans", "Mark Ruffalo"]);
  assert.match(res.headers.get("Cache-Control"), /s-maxage=120/, "short cache, retried soon");
  const series = await get("/meta/series/cbx_21315.json");
  assert.equal(series.res.status, 200);
  assert.equal(series.body.meta.videos.length, 17);
  assert.equal((await get("/api/person/17419.json")).res.status, 502);
  const title = await get("/api/title/movie/cbx_3413.json");
  assert.equal(title.res.status, 200);
  assert.equal(title.body.title.name, "Avengers: Endgame");
  assert.equal(title.body.enrichment.record, null);
});

test("TMDB timeout is bounded by waitMs; OMDb failure only drops OMDb fields", async () => {
  const hang = setup({ fail: "hang-tmdb" });
  const t0 = Date.now();
  const { res, body } = await hang.get("/meta/movie/cbx_3413.json");
  assert.equal(res.status, 200);
  assert.ok(Date.now() - t0 < ENRICH.waitMs + 300, `took ${Date.now() - t0} ms`);
  assert.equal(body.meta.imdb_id, undefined);
  await hang.settle();

  const omdbDown = setup({ fail: "omdb" });
  const m = (await omdbDown.get("/meta/movie/cbx_3413.json")).body.meta;
  assert.equal(m.imdb_id, "tt4154796");
  assert.match(m.description, /الإيرادات المحلية \(الولايات المتحدة وكندا\): غير متاح/);
  assert.match(m.description, /الميزانية: \$356,000,000/);
  assert.match(m.description, /المصادر: TMDB$/m);
});

test("without a TMDB key the addon is unchanged (no tt prefix, no block)", async () => {
  const { get, src } = setup({ env: {} });
  const { body } = await get("/meta/movie/cbx_3413.json");
  assert.equal(body.meta.description, "وصف سينمابوكس");
  assert.equal(body.meta.imdb_id, undefined);
  assert.equal((await get("/meta/movie/tt4154796.json")).res.status, 404);
  assert.equal((await get("/api/person/17419.json")).res.status, 503);
  assert.equal(src.calls.length, 0);
  assert.deepEqual(buildManifest("").resources[1].idPrefixes, ["cbx_"]);
  const withKey = buildManifest("", { imdb: true });
  assert.deepEqual(validateManifest(withKey), []);
  assert.deepEqual(withKey.resources[1].idPrefixes, ["cbx_", "tt", "tmdb:"]);
  assert.deepEqual(withKey.idPrefixes, ["cbx_", "tt", "tmdb:"], "universal ids are claimed only with enrichment");
});

// 8 ------------------------------------------------------------------------
test("metadata never delays playback paths: plugin endpoints and catalogs make no TMDB calls", async () => {
  const { get, src } = setup({ fail: "hang" });
  const t0 = Date.now();
  await get("/_cbx/sync/next.json?total=10");
  await get("/_cbx/report/21315/7001,7002.json");
  await get("/catalog/movie/cbx-search-movies/search=Avengers.json");
  await get("/manifest.json");
  assert.equal(src.calls.length, 0, "no TMDB/OMDb request on plugin, catalog or manifest paths");
  assert.ok(Date.now() - t0 < 300);
});

test("enrichment is cached: a second open makes no TMDB request and stream ids stay cbx_", async () => {
  const { get, src } = setup();
  const first = (await get("/meta/series/cbx_21315.json")).body.meta;
  const n = src.calls.length;
  assert.ok(n > 0);
  const second = (await get("/meta/series/cbx_21315.json")).body.meta;
  assert.equal(src.calls.length, n, "served from the store");
  assert.deepEqual(second.videos.map((v) => v.id), first.videos.map((v) => v.id));
  assert.ok(second.videos.every((v) => /^cbx_21315:\d+:\d+$/.test(v.id)));
  await get("/api/person/17419.json");
  const m = src.calls.length;
  await get("/api/person/17419.json");
  assert.equal(src.calls.length, m, "person cached");
});

// IMDb ids --------------------------------------------------------------------
test("tt ids resolve only to verified CinemaBox titles", async () => {
  const { get } = setup();
  // Live: TMDB find -> CinemaBox search -> forward verification.
  const live = await get("/meta/movie/tt4154796.json");
  assert.equal(live.res.status, 200);
  // the meta keeps the requested universal id so subtitles and other addons match
  assert.equal(live.body.meta.id, "tt4154796");
  assert.equal(live.body.meta.imdb_id, "tt4154796");
  // the library knows the CinemaBox title behind the IMDb id (used by the plugin)
  const xref = await get("/_cbx/xref/imdb/tt4154796.json?type=movie");
  assert.equal(xref.res.status, 200);
  assert.equal(xref.body.cbx, 3413);
  assert.equal(xref.body.id, "cbx_3413");
  assert.equal((await get("/_cbx/xref/imdb/tt9999999.json?type=movie")).res.status, 404);
  // Unknown to CinemaBox -> fast 404 (remembered).
  assert.equal((await get("/meta/movie/tt9999999.json")).res.status, 404);
  // Series type asked for a movie id -> 404.
  assert.equal((await get("/meta/series/tt4154796.json")).res.status, 404);
});

test("title API returns CinemaBox basics plus the record for the web page", async () => {
  const { get } = setup();
  const { res, body } = await get("/api/title/series/cbx_21315.json");
  assert.equal(res.status, 200);
  assert.equal(body.title.id, "cbx_21315");
  assert.equal(body.enrichment.enabled, true);
  assert.equal(body.enrichment.record.ids.tmdb, 1396);
  assert.equal((await get("/api/title/movie/cbx_21315.json")).res.status, 404, "type mismatch");
  assert.equal((await get("/api/title/movie/abc.json")).res.status, 404);
});

test("production path: enrichment runs as its own invocation (/_cbx/enrich)", async () => {
  const cbx = fakeCinemaBox();
  const src = fakeSources();
  const store = memoryStore();
  const internal = [];
  let addon;
  const selfFetch = (req) => {
    internal.push(new URL(req.url).pathname);
    return addon.handle(req, ENV, { waitUntil() {} });
  };
  addon = createAddon({ fetchImpl: cbx.fetchImpl, sourceFetch: src.fetchImpl, selfFetch, store });
  const res = await addon.handle(new Request("https://cinemabox-library.pages.dev/meta/movie/cbx_3413.json"), ENV, { waitUntil() {} });
  const { meta } = await res.json();
  assert.ok(internal.includes("/_cbx/enrich/movie/3413.json"));
  assert.equal(meta.imdb_id, "tt4154796");
  const direct = await addon.handle(new Request("https://cinemabox-library.pages.dev/_cbx/enrich/movie/3413.json"), ENV);
  assert.match(direct.headers.get("Cache-Control"), /s-maxage=21600/);
  assert.equal((await addon.handle(new Request("https://x.dev/_cbx/enrich/movie/abc.json"), ENV)).status, 404);
});

test("records built before OMDb was configured are refreshed once with OMDb", async () => {
  const store = memoryStore();
  const before = setup({ env: { TMDB_API_KEY: "k" }, store });
  const m1 = (await before.get("/meta/movie/cbx_3413.json")).body.meta;
  assert.match(m1.description, /تقييم IMDb: (غير متاح|.*حسب CinemaBox)/);
  assert.match(m1.description, /المحلية \(الولايات المتحدة وكندا\): غير متاح/);
  const after = setup({ store });
  const m2 = (await after.get("/meta/movie/cbx_3413.json")).body.meta;
  assert.match(m2.description, /تقييم IMDb: 8\.4\/10 \(1,312,000 صوت\)/);
  assert.match(m2.description, /الإيرادات المحلية \(الولايات المتحدة وكندا\): \$858,373,000/);
  const n = after.src.calls.length;
  await after.get("/meta/movie/cbx_3413.json");
  assert.equal(after.src.calls.length, n, "refreshed once, then cached");
});

// Universal ids ---------------------------------------------------------------
test("catalog cards use the universal id once the title is linked", async () => {
  const { get, store } = setup();
  const before = (await get(`/catalog/movie/cbx-search-movies/search=${encodeURIComponent("Avengers: Endgame")}.json`)).body.metas;
  assert.ok(before.some((m) => m.id === "cbx_3413"), "unlinked title keeps cbx_");
  await get("/meta/movie/cbx_3413.json"); // verifies the link
  assert.deepEqual(await store.get("idlink:movie:3413"), { imdb: "tt4154796", tmdb: 299534 });
  const after = (await get(`/catalog/movie/cbx-search-movies/search=${encodeURIComponent("Avengers: Endgame")}.json`)).body.metas;
  assert.ok(after.some((m) => m.id === "tt4154796"));
  assert.ok(!after.some((m) => m.id === "cbx_3413"));
  assert.equal(new Set(after.map((m) => m.id)).size, after.length);
  assert.deepEqual(validateCatalogResponse({ metas: after }, "movie"), []);
});

test("a series opened by IMDb id keeps it in its episode ids; tmdb ids resolve too", async () => {
  const { get } = setup();
  await get("/meta/series/cbx_21315.json");
  const { res, body } = await get("/meta/series/tt0903747.json");
  assert.equal(res.status, 200);
  assert.equal(body.meta.id, "tt0903747");
  assert.ok(body.meta.videos.length > 0);
  assert.ok(body.meta.videos.every((v) => /^tt0903747:\d+:\d+$/.test(v.id)));
  const byTmdb = await get("/meta/series/tmdb:1396.json");
  assert.equal(byTmdb.res.status, 200);
  assert.equal(byTmdb.body.meta.id, "tmdb:1396");
  const xref = await get("/_cbx/xref/tmdb/tv/1396.json");
  assert.equal(xref.body.id, "cbx_21315");
  assert.equal((await get("/meta/series/tt0903747:1:1.json")).res.status, 404, "episode ids are not metas");
});

test("series xref carries the season ids reported from Iraq, so the plugin skips a known report", async () => {
  const store = memoryStore();
  const { get } = setup({ store });
  await get("/meta/series/cbx_21315.json");
  const before = await get("/_cbx/xref/tmdb/tv/1396.json");
  assert.equal(before.body.id, "cbx_21315");
  assert.equal(before.body.seasons, undefined, "no list until a complete report is stored");
  await store.put("seasons2:21315", { seasons: [{ id: 501, number: 1 }, { id: 502, number: 2 }], reported: true, at: Date.now() });
  const after = await get("/_cbx/xref/tmdb/tv/1396.json");
  assert.deepEqual(after.body.seasons, [501, 502]);
  await store.put("seasons2:21315", { seasons: [{ id: 501, number: 1 }], probed: true, at: Date.now() });
  assert.equal((await get("/_cbx/xref/tmdb/tv/1396.json")).body.seasons, undefined, "probed lists are not sent");
  const movie = await get("/_cbx/xref/imdb/tt4154796.json?type=movie");
  if (movie.res.status === 200) assert.equal(movie.body.seasons, undefined);
});
