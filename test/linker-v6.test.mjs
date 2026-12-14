// Linker 6: romanized names, hamza spellings, alternative titles, runtime
// evidence, tie rules and TMDB failures (src/linker.js header, rules 6-7).
import test from "node:test";
import assert from "node:assert/strict";
import { linkTitle, personKey, hamzaVariants, titlePlan, LINKER_VERSION } from "../src/linker.js";

test("linker version is 6", () => assert.equal(LINKER_VERSION, 6));

test("personKey folds long-vowel romanization and name order", () => {
  assert.equal(personKey("Kenjirou Tsuda"), personKey("Kenjiro Tsuda"));
  assert.equal(personKey("Yuuki Kaji"), personKey("Yuki Kaji"));
  assert.equal(personKey("Kaji Yuki"), personKey("Yuuki Kaji"));
  assert.notEqual(personKey("Yuki Kaji"), personKey("Yuko Kaji"));
});

test("hamzaVariants adds the hamza spellings TMDB search needs", () => {
  assert.ok(hamzaVariants("عمر الازرق").includes("عمر الأزرق"));
  assert.ok(hamzaVariants("اجعلني اصدق").some((v) => v.startsWith("أجعلني")));
  assert.ok(!hamzaVariants("الليل").some((v) => v.startsWith("ألليل")), "the article ال keeps its alif");
  assert.ok(titlePlan("عمر الازرق").searches.some((s) => s.q === "عمر الأزرق"));
});

const movieDetails = (id, title, date, runtime, cast = []) => ({ id, title, release_date: date, runtime, credits: { cast: cast.map((name, i) => ({ id: i, name })), crew: [] } });

test("Arabic title without hamza finds the TMDB entry with hamza", async () => {
  const tmdb = {
    search: async (_k, q) => ({ results: q === "عمر الأزرق" ? [{ id: 499577, title: "عمر الأزرق", release_date: "2017-01-01" }] : [] }),
    movie: async () => movieDetails(499577, "عمر الأزرق", "2017-01-01", 100),
  };
  const r = await linkTitle(tmdb, { type: "movie", title: "عمر الازرق", year: 2017, runtime: 100, cast: [] });
  assert.equal(r.tmdbId, 499577);
});

test("romaji title matched through TMDB alternative titles", async () => {
  const tmdb = {
    search: async () => ({ results: [{ id: 776305, title: "Belle", original_title: "竜とそばかすの姫", release_date: "2021-07-16" }] }),
    altTitles: async () => ({ titles: [{ title: "Ryuu to Sobakasu no Hime" }] }),
    movie: async () => movieDetails(776305, "Belle", "2021-07-16", 121),
  };
  const r = await linkTitle(tmdb, { type: "movie", title: "Ryuu to Sobakasu no Hime", year: 2021, runtime: 121, cast: [] });
  assert.equal(r.tmdbId, 776305);
  assert.match(r.method, /^alt-/);
  const none = await linkTitle({ ...tmdb, altTitles: async () => ({ titles: [{ title: "Other" }] }) }, { type: "movie", title: "Ryuu to Sobakasu no Hime", year: 2021, runtime: 121, cast: [] });
  assert.equal(none.reason, "no_title_match");
});

test("Latin cast checked against the English credits when the Arabic ones are native script", async () => {
  const tmdb = {
    search: async () => ({ results: [{ id: 1, title: "A Whisker Away", release_date: "2020-06-18" }] }),
    movie: async () => movieDetails(1, "A Whisker Away", "2020-06-18", 104, ["花江夏樹"]),
    credits: async () => ({ cast: [{ name: "Natsuki Hanae" }] }),
  };
  const r = await linkTitle(tmdb, { type: "movie", title: "A Whisker Away", year: 2020, runtime: 104, cast: ["Natsuki Hanae"] });
  assert.equal(r.tmdbId, 1);
  const no = await linkTitle({ ...tmdb, credits: async () => ({ cast: [{ name: "Someone Else" }] }) }, { type: "movie", title: "A Whisker Away", year: 2020, runtime: 104, cast: ["Natsuki Hanae"] });
  assert.equal(no.none, true);
});

test("movie a year off with the same runtime (within 3 min) is linked", async () => {
  const tmdb = { search: async () => ({ results: [{ id: 5, title: "Her", release_date: "2013-10-12" }] }), movie: async () => movieDetails(5, "Her", "2013-10-12", 126) };
  const r = await linkTitle(tmdb, { type: "movie", title: "Her", year: 2014, runtime: 125, cast: [] });
  assert.equal(r.method, "title+year±1+runtime");
  const far = await linkTitle(tmdb, { type: "movie", title: "Her", year: 2014, runtime: 110, cast: [] });
  assert.equal(far.none, true);
});

test("tie between movies settled only by one runtime within 3 min, the rest >10 min away", async () => {
  const runtimes = { 1: 98, 2: 87 };
  const tmdb = {
    search: async () => ({ results: [{ id: 1, title: "Soul Mates", release_date: "2023-01-01" }, { id: 2, title: "Soul Mates", release_date: "2023-01-01" }] }),
    movie: async (id) => movieDetails(id, "Soul Mates", "2023-01-01", runtimes[id]),
  };
  const r = await linkTitle(tmdb, { type: "movie", title: "Soul Mates", year: 2023, runtime: 86, cast: [] });
  assert.equal(r.tmdbId, 2);
  assert.match(r.method, /runtime-tie$/);
  runtimes[1] = 92; // only 6 min apart: no hard evidence
  const amb = await linkTitle(tmdb, { type: "movie", title: "Soul Mates", year: 2023, runtime: 86, cast: [] });
  assert.equal(amb.reason, "ambiguous");
});

test("TV duplicates (same original name and year) settled by the only one with an IMDb id", async () => {
  const show = (id, imdb) => ({ id, name: "Crystal", original_name: "Crystal", first_air_date: "2020-01-01", last_air_date: "2020-06-01", number_of_seasons: 1, external_ids: { imdb_id: imdb }, aggregate_credits: { cast: [] } });
  const ids = { 10: "tt1234567", 11: null };
  const tmdb = {
    search: async () => ({ results: [{ id: 10, name: "Crystal", first_air_date: "2020-01-01" }, { id: 11, name: "Crystal", first_air_date: "2020-01-01" }] }),
    tv: async (id) => show(id, ids[id]),
  };
  const r = await linkTitle(tmdb, { type: "series", title: "Crystal", year: 2020, cast: [] });
  assert.equal(r.tmdbId, 10);
  ids[11] = "tt7654321";
  assert.equal((await linkTitle(tmdb, { type: "series", title: "Crystal", year: 2020, cast: [] })).reason, "ambiguous");
});

test("a TMDB failure on a candidate is an error, never a 'none' verdict; a 404 entry is skipped", async () => {
  const base = { search: async () => ({ results: [{ id: 1, title: "X", release_date: "2020-01-01" }, { id: 2, title: "X", release_date: "2020-01-01" }] }) };
  await assert.rejects(linkTitle({ ...base, movie: async (id) => { if (id === 2) throw new Error("tmdb_timeout"); return movieDetails(1, "X", "2020-01-01", 90); } }, { type: "movie", title: "X", year: 2020, runtime: 90, cast: [] }), /tmdb_candidate_unavailable/);
  const r = await linkTitle({ ...base, movie: async (id) => { if (id === 2) throw new Error("tmdb_http_404"); return movieDetails(1, "X", "2020-01-01", 90); } }, { type: "movie", title: "X", year: 2020, runtime: 90, cast: [] });
  assert.equal(r.tmdbId, 1);
});
