// Enrichment priority (3.1.0): TMDB and OMDb first, CinemaBox only as the
// fallback. TMDB and OMDb are fakes following their documented response
// formats (test/enrich-fakes.mjs).
//
// Scenarios:
//   1. movie on the first enrichment source only (TMDB)
//   2. movie on the second enrichment source only (OMDb)
//   3. movie on both sources (merged, no duplicates or conflicts)
//   4. movie on neither source (CinemaBox meta, unchanged)
//   5. series with several seasons and episodes
//   6. title with complete CinemaBox data (does not block the enrichment)

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createAddon } from "../src/addon.js";
import { ENRICH, IMDB_POSTER_TEMPLATE } from "../src/config.js";
const posterUrl = (id) => `${IMDB_POSTER_TEMPLATE.replace("{imdb_id}", id)}?t=${Math.floor(Date.now() / 86400000)}`;
import { memoryStore } from "../src/store.js";
import { validateMetaResponse } from "../scripts/nuvio-schema.mjs";
import { fakeCinemaBox, fakeSources } from "./enrich-fakes.mjs";

ENRICH.waitMs = 400;
ENRICH.imdbLookupWaitMs = 400;
ENRICH.tmdbTimeoutMs = 250;
ENRICH.omdbTimeoutMs = 250;

const ENV = { TMDB_API_KEY: "test-key", OMDB_API_KEY: "omdb-key" };

function setup({ env = ENV, store = memoryStore() } = {}) {
  const cbx = fakeCinemaBox();
  const src = fakeSources();
  const addon = createAddon({ fetchImpl: cbx.fetchImpl, sourceFetch: src.fetchImpl, store });
  const get = async (path, e = env) => {
    const res = await addon.handle(new Request(`https://cinemabox-library.pages.dev${path}`), e, { waitUntil() {} });
    return { res, body: await res.json() };
  };
  return { get, cbx, src, store };
}

const omdbCalls = (src) => src.calls.filter((c) => c.startsWith("www.omdbapi.com"));
const tmdbCalls = (src) => src.calls.filter((c) => c.startsWith("api.themoviedb.org"));
// The quick line on top (3.23.0, highlights.js) is not part of the story.
const story = (m) => m.description.replace(/^\u2060[^]*?\n\n/, "").split("\n\n— معلومات إضافية —")[0];

// 1 ------------------------------------------------------------------------
test("1. movie on TMDB only: TMDB is the primary source, CinemaBox fills only what TMDB lacks", async () => {
  const { get, src, store } = setup();
  const { body } = await get("/meta/movie/cbx_43365.json");
  assert.deepEqual(validateMetaResponse(body, "movie", "cbx_43365"), []);
  const m = body.meta;
  const record = await store.get("x1:movie:43365");
  assert.equal(record.sources.primary, "tmdb");
  assert.equal(record.sources.omdb, false, "no OMDb record (TMDB has no IMDb id, Arabic title is not searched on OMDb)");
  assert.equal(omdbCalls(src).length, 0);
  assert.equal(m.id, "cbx_43365");
  assert.equal(m.behaviorHints.defaultVideoId, "cbx_43365");
  assert.equal(m.name, "الكلاب السبعة");
  assert.equal(m.releaseInfo, "2026");
  assert.equal(m.released, "2026-05-27T00:00:00.000Z");
  assert.equal(m.runtime, "123 min", "TMDB runtime");
  assert.match(m.country, /السعودية/);
  assert.equal(m.status, "صدر");
  // TMDB has no poster / overview / genres for this title: CinemaBox fills them.
  assert.match(m.poster, /^https:\/\/wsrv\.nl\/.*albox\.co/);
  assert.match(story(m), /خالد العزازي/);
  assert.deepEqual(m.genres, ["اثارة"]);
  assert.equal(m.imdb_id, undefined, "no IMDb id is invented");
  assert.match(m.description, /المصادر: TMDB$/m);
});

// 2 ------------------------------------------------------------------------
test("2. movie on OMDb only: linked on OMDb with the same rules, OMDb data takes priority", async () => {
  const { get, src, store } = setup();
  const { body } = await get("/meta/movie/cbx_5201.json");
  assert.deepEqual(validateMetaResponse(body, "movie", "cbx_5201"), []);
  const m = body.meta;
  const record = await store.get("x1:movie:5201");
  assert.equal(record.none, undefined);
  assert.equal(record.sources.primary, "omdb");
  assert.equal(record.ids.imdb, "tt7700001", "the 1995 title of the same name is rejected");
  assert.equal(record.ids.tmdb, null);
  assert.match(record.link.method, /^omdb:title\+year/);
  assert.ok(tmdbCalls(src).some((c) => c.includes("find/tt7700001")), "TMDB was asked for the IMDb id");
  // OMDb first, CinemaBox nowhere it has a value.
  assert.equal(m.id, "cbx_5201", "meta id unchanged (the requested id)");
  assert.equal(m.name, "Desert Echoes");
  assert.equal(story(m), "\u202AA sound engineer records the desert and hears a voice from the past.\u202C");
  assert.ok(!m.description.includes("وصف CinemaBox"));
  assert.equal(m.poster, posterUrl("tt7700001"));
  assert.deepEqual(m.genres, ["Drama", "Thriller"]);
  assert.equal(m.imdbRating, "7.1");
  assert.equal(m.imdb_id, "tt7700001");
  assert.equal(m.runtime, "96 min");
  assert.equal(m.released, "2018-05-10T00:00:00.000Z");
  assert.deepEqual(m.director, ["Hana Karim"]);
  assert.deepEqual(m.writer, ["Hana Karim", "Yusuf Ali"], "roles removed, no duplicates");
  assert.deepEqual(m.cast, ["Omar Haddad", "Lina Saleh", "Sami Noor"]);
  assert.ok(m.app_extras.cast.every((c) => c.tmdbId === undefined), "no TMDB person id is invented");
  assert.equal(m.app_extras.certification, "PG-13");
  assert.equal(m.country, "Jordan، France");
  assert.match(m.description, /تقييم IMDb: 7\.1\/10 \(2,345 صوت\)/);
  assert.match(m.description, /تقييم Rotten Tomatoes: 88%/);
  assert.match(m.description, /الجوائز والترشيحات: جائزتان/);
  assert.match(m.description, /المصادر: OMDb \(IMDb\)$/m);
  assert.ok(!m.description.includes("TMDB البرمجية"), "no TMDB attribution for a title TMDB did not provide");
  // The verified IMDb id is published (subtitles / other sources), the cbx_ id stays valid.
  const xref = await get("/_cbx/xref/imdb/tt7700001.json?type=movie");
  assert.equal(xref.res.status, 200);
  assert.equal(xref.body.id, "cbx_5201");
  const byImdb = await get("/meta/movie/tt7700001.json");
  assert.equal(byImdb.res.status, 200);
  assert.equal(byImdb.body.meta.id, "tt7700001");
  assert.equal(byImdb.body.meta.behaviorHints.defaultVideoId, "tt7700001");
});

// 3 ------------------------------------------------------------------------
test("3. movie on both sources: one value per field, complementary data merged", async () => {
  const { get, store } = setup();
  const { body } = await get("/meta/movie/cbx_3413.json");
  assert.deepEqual(validateMetaResponse(body, "movie", "cbx_3413"), []);
  const m = body.meta;
  const record = await store.get("x1:movie:3413");
  assert.equal(record.sources.primary, "tmdb");
  assert.equal(record.sources.omdb, true);
  // TMDB (Arabic) wins shared fields; OMDb English values are not added on top.
  assert.equal(m.name, "المنتقمون: نهاية اللعبة");
  assert.deepEqual(m.genres, ["حركة"], "TMDB genres only, OMDb genres not appended");
  assert.deepEqual(m.director, ["Anthony Russo", "Joe Russo"]);
  assert.deepEqual(m.writer, ["Christopher Markus"], "TMDB crew only (no second copy from OMDb)");
  assert.equal(m.cast.length, new Set(m.cast).size, "no duplicate cast");
  assert.ok(m.app_extras.cast.every((c) => Number.isInteger(c.tmdbId)), "every actor opens a person page");
  // OMDb-only facts complete the record.
  assert.equal(m.imdbRating, "8.4");
  // Awards in Arabic (3.24.0, highlights.js awardsArabic).
  assert.equal(m.awards, "رُشّح لجائزة أوسكار واحدة. 70 جائزة و133 ترشيحاً في المجموع");
  assert.equal(m.app_extras.certification, "PG-13", "OMDb age rating replaces CinemaBox's");
  assert.match(m.description, /الميزانية: \$356,000,000/);
  assert.match(m.description, /الإيرادات المحلية \(الولايات المتحدة وكندا\): \$858,373,000/);
  assert.match(m.description, /الربح التقديري: \$2,443,439,100/);
  assert.match(m.description, /تقييم TMDB: 8\.2\/10 \(26,000 صوت\)/);
  assert.match(m.description, /تقييم Rotten Tomatoes: 94%/);
  assert.match(m.description, /تقييم Metacritic: 78\/100/);
  assert.match(m.description, /المصادر: TMDB، OMDb \(IMDb\)/);
  assert.equal(story(m), "نبذة", "TMDB Arabic overview, not the OMDb plot and not CinemaBox");
  assert.equal((m.description.match(/تقييم IMDb/g) || []).length, 1, "each fact once");
});

test("3b. title TMDB lists under another name: OMDb link, then TMDB through the IMDb id", async () => {
  const { get, store } = setup();
  const { body } = await get("/meta/movie/cbx_5501.json");
  assert.deepEqual(validateMetaResponse(body, "movie", "cbx_5501"), []);
  const record = await store.get("x1:movie:5501");
  assert.equal(record.ids.tmdb, 6301);
  assert.equal(record.ids.imdb, "tt7700002");
  assert.match(record.link.method, /^omdb:.*\+tmdb-find$/);
  const m = body.meta;
  assert.equal(m.name, "القطار الأخير");
  assert.equal(story(m), "نبذة عربية للقطار");
  assert.equal(m.imdbRating, "6.8");
  assert.equal(m.poster, posterUrl("tt7700002"));
  assert.match(m.description, /الميزانية: \$2,000,000/);
});

// 4 ------------------------------------------------------------------------
test("4. movie on neither source: the CinemaBox meta exactly as without enrichment", async (t) => {
  // The release-anniversary banner is time-dependent; keep this fixture away
  // from its date window so the CinemaBox-only description stays deterministic.
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 6, 1) });
  t.after(() => mock.timers.reset());
  const { get, store } = setup();
  const enriched = await get("/meta/movie/cbx_5301.json");
  const plain = await setup().get("/meta/movie/cbx_5301.json", {});
  assert.deepEqual(validateMetaResponse(enriched.body, "movie", "cbx_5301"), []);
  const record = await store.get("x1:movie:5301");
  assert.equal(record.none, true);
  assert.equal(record.omdbChecked, true, "OMDb was part of the search");
  assert.deepEqual(enriched.body.meta, plain.body.meta, "identical to the CinemaBox-only meta");
  const m = enriched.body.meta;
  assert.equal(m.name, "قرية مجهولة");
  assert.equal(m.description, "وصف CinemaBox فقط");
  assert.deepEqual(m.genres, ["كوميديا"]);
  assert.equal(m.imdbRating, "6.5");
  assert.deepEqual(m.cast, ["ممثل أول", "ممثل ثاني"]);
  assert.ok(!m.description.includes("معلومات إضافية"));
  // Nothing in the store was removed: CinemaBox data still served.
  assert.ok(m.poster.includes("village.jpg"));
});

// 5 ------------------------------------------------------------------------
test("5. series with several seasons: seasons and episodes from the enrichment, ids unchanged", async () => {
  const { get } = setup();
  const { body } = await get("/meta/series/cbx_21315.json");
  assert.deepEqual(validateMetaResponse(body, "series", "cbx_21315"), []);
  const m = body.meta;
  // CinemaBox names seasons 1 and 2 outside Iraq; TMDB lists 5 aired seasons:
  // seasons 3-5 come from TMDB (the plugin opens them by number on CinemaBox).
  assert.equal(m.videos.filter((v) => v.season <= 2).length, 17, "the episodes CinemaBox has (7 + 10)");
  assert.deepEqual([...new Set(m.videos.map((v) => v.season))], [1, 2, 3, 4, 5]);
  assert.equal(m.app_extras.tmdbSeasonEpisodes, m.videos.length - 17);
  assert.equal(m.videos.find((v) => v.season === 5 && v.episode === 1).id, "cbx_21315:5:1");
  const s1e1 = m.videos.find((v) => v.season === 1 && v.episode === 1);
  assert.equal(s1e1.id, "cbx_21315:1:1");
  assert.equal(s1e1.title, "S1 Title 1");
  assert.equal(s1e1.overview, "\u202AEN overview S1E1\u202C", "Arabic page without overview: English overview");
  assert.equal(s1e1.thumbnail, "https://image.tmdb.org/t/p/w300/still_1_1.jpg");
  assert.equal(s1e1.runtime, 47);
  assert.equal(s1e1.released, "2008-02-01T00:00:00.000Z");
  const s2e3 = m.videos.find((v) => v.season === 2 && v.episode === 3);
  assert.equal(s2e3.overview, "\u202AAR overview S2E3\u202C");
  assert.equal(m.app_extras.seasonPosters["2"], "https://image.tmdb.org/t/p/w342/bb_s2.jpg");
  assert.equal(s2e3.seasonPoster, "https://image.tmdb.org/t/p/w342/bb_s2.jpg");
  assert.match(m.description, /عدد المواسم: 5 — عدد الحلقات: 62/);
  assert.equal(m.releaseInfo, "2008 - 2013");
});

test("5b. series on OMDb only: episode titles and dates by season, mismatched season untouched", async () => {
  const { get, store } = setup();
  const { body } = await get("/meta/series/cbx_5401.json");
  assert.deepEqual(validateMetaResponse(body, "series", "cbx_5401"), []);
  const m = body.meta;
  const record = await store.get("x1:series:5401");
  assert.equal(record.sources.primary, "omdb");
  assert.equal(record.numberOfSeasons, 2);
  assert.deepEqual(record.seasons.map((s) => [s.number, s.episodeCount]), [[1, 4], [2, 2]]);
  assert.equal(m.name, "Harbor Watch");
  assert.equal(m.releaseInfo, "2016 - 2019");
  assert.equal(m.imdbRating, "7.6");
  assert.equal(story(m), "\u202AA coast guard unit keeps a small harbor town safe.\u202C");
  const s1 = m.videos.filter((v) => v.season === 1);
  // Episode 4 closes the season TMDB counts (3.24.0 finale mark).
  assert.deepEqual(s1.map((v) => v.title), ["Harbor Episode 1", "Harbor Episode 2", "Harbor Episode 3", "Harbor Episode 4 [نهاية الموسم]"]);
  assert.equal(s1[0].released, "2016-03-01T00:00:00.000Z");
  assert.equal(s1[0].id, "cbx_5401:1:1");
  // Season 2: CinemaBox has 3 episodes, OMDb lists 2 -> numbering not trusted.
  const s2 = m.videos.filter((v) => v.season === 2);
  assert.deepEqual(s2.map((v) => v.title), ["الحلقة 1", "الحلقة 2", "الحلقة 3"]);
  assert.equal(m.videos.length, 7, "no episode added or removed");
});

// 6 ------------------------------------------------------------------------
test("6. complete CinemaBox data never blocks the enrichment", async () => {
  const { get } = setup();
  const plain = (await setup().get("/meta/movie/cbx_3413.json", {})).body.meta;
  // CinemaBox has every field for this title...
  for (const f of ["name", "poster", "background", "logo", "description", "genres", "releaseInfo", "runtime", "imdbRating", "cast"]) assert.ok(plain[f], `CinemaBox has ${f}`);
  assert.equal(plain.app_extras.certification, "PG");
  // ...and the enrichment still replaces each one it has.
  const m = (await get("/meta/movie/cbx_3413.json")).body.meta;
  assert.notEqual(m.name, plain.name);
  assert.equal(m.poster, posterUrl("tt4154796"));
  assert.equal(m.background, "https://image.tmdb.org/t/p/w1280/endgame_b.jpg");
  assert.equal(m.logo, "https://image.tmdb.org/t/p/w500/logo_en.png", "PNG logo (the Arabic one is SVG)");
  assert.ok(!m.description.includes("وصف سينمابوكس"));
  assert.deepEqual(m.genres, ["حركة"]);
  assert.notDeepEqual(m.genres, plain.genres);
  assert.equal(m.runtime, "181 min");
  assert.equal(m.imdbRating, "8.4", "OMDb IMDb rating, not CinemaBox's 7.9");
  assert.equal(m.released, "2019-04-24T00:00:00.000Z");
  assert.equal(m.app_extras.cast[0].tmdbId, 3223);
  // What must not change.
  assert.equal(m.id, plain.id);
  assert.equal(m.type, plain.type);
  assert.deepEqual(m.behaviorHints, plain.behaviorHints);
  assert.deepEqual(m.trailers, plain.trailers);
});

test("catalogs, home rows and the playback paths are unchanged by the priority system", async () => {
  const { get, src } = setup();
  const before = src.calls.length;
  await get("/_cbx/xref/imdb/tt4154796.json?type=movie");
  await get("/_cbx/report/21315/7001.json");
  assert.equal(src.calls.length, before, "no enrichment request on playback paths");
  const manifest = (await get("/manifest.json")).body;
  const plainManifest = (await setup().get("/manifest.json")).body;
  assert.deepEqual(manifest.catalogs, plainManifest.catalogs);
});

test("a dubbed CinemaBox copy keeps its mark next to the enrichment title", async () => {
  const { applyEnrichment } = await import("../src/enrich-meta.js");
  const meta = { id: "cbx_1", type: "movie", name: "المنتقمون مدبلج" };
  applyEnrichment(meta, { type: "movie", titles: { ar: "المنتقمون: نهاية اللعبة" }, ratings: {}, money: {}, sources: { primary: "tmdb", tmdb: "x" } });
  assert.equal(meta.name, "المنتقمون: نهاية اللعبة (مدبلج)");
});

// D1 identity registry (Node 22: node:sqlite) ---------------------------------
import { fakeD1, hasSqlite } from "./d1-fake.mjs";
import { d1Registry } from "../src/registry.js";

(hasSqlite ? test : test.skip)("D1 registry: a title linked on OMDb only owns its IMDb id (no TMDB id)", async () => {
  const d1 = fakeD1();
  const cbx = fakeCinemaBox();
  const src = fakeSources();
  const addon = createAddon({ fetchImpl: cbx.fetchImpl, sourceFetch: src.fetchImpl, store: memoryStore(), d1 });
  const res = await addon.handle(new Request("https://cinemabox-library.pages.dev/meta/movie/cbx_5201.json"), ENV, { waitUntil() {} });
  assert.equal(res.status, 200);
  const reg = d1Registry(d1, { log: { error() {} } });
  assert.deepEqual(await reg.resolve("imdb", "tt7700001"), { cbx: 5201, type: "movie" });
  const { links } = await reg.ownedMany([["movie", 5201]]);
  assert.deepEqual(links.get("movie:5201"), { imdb: "tt7700001" });
  const rows = d1.rows("SELECT status, imdb, tmdb FROM titles WHERE cbx = 5201");
  assert.deepEqual(rows.map((r) => [r.status, r.imdb, r.tmdb]), [["linked", "tt7700001", null]]);
});
