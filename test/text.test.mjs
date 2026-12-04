import { test } from "node:test";
import assert from "node:assert/strict";
import { ltr, isLtrText } from "../src/text.js";
import { applyEnrichment } from "../src/enrich-meta.js";

const LRE = "\u202A";
const PDF = "\u202C";

test("English text is marked left-to-right line by line, Arabic text unchanged", () => {
  assert.equal(ltr("A man (Tom) returns home."), `${LRE}A man (Tom) returns home.${PDF}`);
  assert.equal(ltr("First line.\n\nSecond line."), `${LRE}First line.${PDF}\n\n${LRE}Second line.${PDF}`);
  assert.equal(ltr("رجل يعود إلى بيته."), "رجل يعود إلى بيته.");
  assert.equal(ltr("فيلم Batman الجديد"), "فيلم Batman الجديد", "mixed text keeps its direction");
  assert.equal(ltr("2024"), "2024", "no letters: unchanged");
  assert.equal(ltr(""), "");
  assert.equal(ltr(null), null);
  const once = ltr("Hello.");
  assert.equal(ltr(once), once, "never wrapped twice");
  assert.equal(isLtrText("Hello"), true);
  assert.equal(isLtrText("مرحبا Hello"), false);
});

test("English overview from the enrichment shows left-to-right; Arabic info block unchanged", () => {
  const meta = { id: "cbx_1", type: "movie", name: "x", description: "" };
  const record = {
    type: "movie",
    titles: { ar: "الفيلم", en: "The Movie: Part 1" },
    overview: "A pilot (Brad Pitt) returns.",
    overviewLang: "en",
    tagline: "Speed. Faster.",
    ids: { tmdb: 1 },
  };
  const m = applyEnrichment(meta, record);
  const [story, block] = m.description.split("\n\n");
  assert.equal(story, `${LRE}A pilot (Brad Pitt) returns.${PDF}`);
  assert.match(block, /^— معلومات إضافية —/);
  assert.ok(m.description.includes(`الاسم بالإنجليزية: ${LRE}The Movie: Part 1${PDF}`));
  assert.ok(m.description.includes(`الشعار: ${LRE}Speed. Faster.${PDF}`));
  assert.equal(m.name, "الفيلم", "names are never marked");
});

test("Arabic overview is sent unchanged", () => {
  const m = applyEnrichment({ id: "cbx_2", type: "movie", name: "x" }, { type: "movie", titles: { ar: "ف" }, overview: "قصة الفيلم.", ids: { tmdb: 2 } });
  assert.ok(m.description.startsWith("قصة الفيلم."));
});

test("displayTitle: the release year appended to a name is removed, numbers of the name stay", async () => {
  const { displayTitle, isReadableName } = await import("../src/text.js");
  assert.equal(displayTitle("Fight for My Way 2026", 2026), "Fight for My Way");
  assert.equal(displayTitle("Dune (2021)", 2021), "Dune");
  assert.equal(displayTitle("باب الحارة 2007", 2006), "باب الحارة");
  assert.equal(displayTitle("Blade Runner 2049", 2017), "Blade Runner 2049");
  assert.equal(displayTitle("1917", 2019), "1917");
  assert.equal(displayTitle("2012", 2009), "2012");
  assert.equal(displayTitle("Avatar", 2009), "Avatar");
  assert.equal(displayTitle("Fight for My Way 2026", null), "Fight for My Way 2026");
  assert.ok(isReadableName("Trinity") && isReadableName("بائعة الزهور") && isReadableName("Pokémon"));
  assert.ok(!isReadableName("追捕") && !isReadableName("Кино"));
});

test("enriched name: a name in a script users do not read gives way to a readable one", () => {
  const meta = (name) => ({ id: "cbx_1", type: "series", name, videos: [] });
  const record = (titles) => ({ type: "series", ids: { tmdb: 1 }, sources: { tmdb: true }, titles });
  assert.equal(applyEnrichment(meta("The Chase"), record({ ar: "追捕", en: null, original: "追捕" })).name, "The Chase");
  assert.equal(applyEnrichment(meta("The Chase"), record({ ar: "追捕", en: "Pursuit", original: "追捕" })).name, "Pursuit");
  assert.equal(applyEnrichment(meta("The Chase"), record({ ar: "المطاردة", en: "Pursuit", original: "追捕" })).name, "المطاردة");
  assert.equal(applyEnrichment(meta("追捕"), record({ ar: "追捕", en: null, original: "追捕" })).name, "追捕", "nothing readable: unchanged");
  // TMDB without an Arabic translation answers the original title for "ar".
  assert.equal(applyEnrichment(meta("Perfect Liars"), record({ ar: "Perfectos mentirosos", en: "Perfect Liars", original: "Perfectos mentirosos" })).name, "Perfect Liars");
  assert.equal(applyEnrichment(meta("Perfect Liars"), record({ ar: "Perfectos mentirosos", en: "Perfectos mentirosos", original: "Perfectos mentirosos" })).name, "Perfect Liars");
  assert.equal(applyEnrichment(meta("追捕"), record({ ar: "Perfectos mentirosos", en: null, original: "Perfectos mentirosos" })).name, "Perfectos mentirosos");
});

test("a CinemaBox \"IMDb\" rating that is TMDB's (few votes) is not shown as IMDb's", () => {
  const record = (tmdb, imdb = null) => ({ type: "movie", titles: { ar: "الزرفة" }, ids: { tmdb: 1295475 }, ratings: { imdb, tmdb } });
  const copied = applyEnrichment({ id: "cbx_41150", type: "movie", name: "x", imdbRating: "6.7" }, record({ value: 6.7, votes: 3 }));
  assert.equal(copied.imdbRating, undefined);
  assert.doesNotMatch(copied.description, /حسب CinemaBox/);
  const own = applyEnrichment({ id: "cbx_12806", type: "movie", name: "x", imdbRating: "7.8" }, record({ value: 7.6, votes: 32000 }));
  assert.equal(own.imdbRating, "7.8", "a different value: CinemaBox's IMDb rating stays");
  const popular = applyEnrichment({ id: "cbx_1", type: "movie", name: "x", imdbRating: "8.4" }, record({ value: 8.4, votes: 5000 }));
  assert.equal(popular.imdbRating, "8.4", "same value with many TMDB votes: kept");
  const omdb = applyEnrichment({ id: "cbx_2", type: "movie", name: "x", imdbRating: "6.7" }, record({ value: 6.7, votes: 3 }, { value: 3.4, votes: 1100 }));
  assert.equal(omdb.imdbRating, "3.4", "OMDb's IMDb rating first");
});

test("OMDb quota / errors: the record is not marked OMDb-checked (asked again later)", async () => {
  const { createOmdb } = await import("../src/omdb.js");
  const { omdbAnswered } = await import("../src/enrich.js");
  const reply = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  const notFound = createOmdb({ apiKey: "k", fetchImpl: reply({ Response: "False", Error: "Movie not found!" }) });
  assert.equal(await notFound.byImdb("tt1"), null);
  assert.equal(omdbAnswered(notFound), true, "not found is an answer");
  const quota = createOmdb({ apiKey: "k", fetchImpl: reply({ Response: "False", Error: "Request limit reached!" }, 401) });
  assert.equal(await quota.byImdb("tt1"), null);
  assert.equal(omdbAnswered(quota), false);
  const limitText = createOmdb({ apiKey: "k", fetchImpl: reply({ Response: "False", Error: "Request limit reached!" }) });
  await limitText.byImdb("tt1");
  assert.equal(omdbAnswered(limitText), false);
  const down = createOmdb({ apiKey: "k", fetchImpl: async () => { throw new Error("offline"); } });
  await down.byImdb("tt1");
  assert.equal(omdbAnswered(down), false);
  assert.equal(omdbAnswered(null), false);
});

test("a whole-number CinemaBox rating is not shown as IMDb's; a missing IMDb rating is asked again", async () => {
  const { isCurrent, RECORD_VERSION: v } = await import("../src/enrich.js");
  const rec = { type: "series", titles: { ar: "صحاب الأرض" }, ids: { tmdb: 305049, imdb: "tt39385066" }, ratings: { imdb: null, tmdb: { value: 9.7, votes: 3 } } };
  const m = applyEnrichment({ id: "cbx_40012", type: "series", name: "x", imdbRating: "3" }, rec);
  assert.equal(m.imdbRating, undefined);
  assert.match(m.description, /تقييم IMDb: غير متاح/);
  assert.equal(applyEnrichment({ id: "cbx_1", type: "series", name: "x", imdbRating: "7.0" }, rec).imdbRating, "7.0");
  const old = { ...rec, v, omdbChecked: true, updatedAt: new Date(Date.now() - 5 * 86400e3).toISOString() };
  assert.equal(isCurrent(old, true), false, "no IMDb rating for 5 days: asked again");
  assert.equal(isCurrent({ ...old, updatedAt: new Date().toISOString() }, true), true, "just asked");
  assert.equal(isCurrent({ ...old, ratings: { imdb: { value: 9.2 } } }, true), true);
  assert.equal(isCurrent(old, false), true, "without OMDb nothing to ask");
});

test("a film's TMDB runtime far from the CinemaBox file length: the file's is shown", async () => {
  const { buildRecord } = await import("../src/enrich.js");
  const details = { id: 640, title: "Catch Me If You Can", release_date: "2002-12-16", runtime: 195, credits: { cast: [], crew: [] } };
  const link = { tmdbId: 640, kind: "movie", details, method: "title+year", evidence: {} };
  assert.equal(buildRecord({ cbxId: 10577, type: "movie", link, cbxRuntime: 141 }).runtime, 141);
  assert.equal(buildRecord({ cbxId: 10577, type: "movie", link: { ...link, details: { ...details, runtime: 150 } }, cbxRuntime: 141 }).runtime, 150, "close: TMDB's");
  assert.equal(buildRecord({ cbxId: 10577, type: "movie", link }).runtime, 195, "no file length: TMDB's");
  const rec = { type: "movie", titles: { en: "Catch Me If You Can" }, ids: { tmdb: 640 }, ratings: {}, runtime: 195 };
  assert.equal(applyEnrichment({ id: "cbx_10577", type: "movie", name: "x", runtime: "141 min" }, rec).runtime, "141 min");
  assert.equal(applyEnrichment({ id: "cbx_10577", type: "movie", name: "x", runtime: "150 min" }, { ...rec, runtime: 141 }).runtime, "141 min");
  assert.equal(applyEnrichment({ id: "cbx_10577", type: "movie", name: "x" }, rec).runtime, "195 min");
});
