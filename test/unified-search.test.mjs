// One flat search list (smartsearch.js unifiedSearch, cbx-search): exact
// titles always first, then "starts with", "contains", then close matches;
// sound-alike search for transliterations / typos (searchdata.js); TMDB years
// for undated titles (searchdata.js filledYears).
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchTier, smartSearchPage, unifiedSearch } from "../src/smartsearch.js";
import { aliasHits, filledYears, resetSearchData, skeleton, soundAlike, useAssets } from "../src/searchdata.js";
import { createAddon } from "../src/addon.js";
import { SMART_SEARCH } from "../src/config.js";
import { nameShards } from "../scripts/build-search-data.mjs";
import { memoryStore } from "../src/store.js";

const M = (id, title, year = 2020) => ({ id, type: "MOVIE", title, year });
const S = (id, title, year = 2020) => ({ id, type: "SERIES", title, year });

function fakeClient(titles) {
  return {
    async search({ q, type }) {
      const needle = String(q).toLowerCase();
      const results = titles.filter((t) => t.type === type && t.title.toLowerCase().includes(needle));
      return { pagination: { total_pages: 1 }, results };
    },
  };
}

// Static files served by the Pages ASSETS binding.
function fakeAssets(files) {
  const calls = [];
  return {
    calls,
    async fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      calls.push(path);
      return path in files ? Response.json(files[path]) : new Response("not found", { status: 404 });
    },
  };
}

function shardFiles(type, titles) {
  const files = {};
  for (const t of titles) {
    const sk = skeleton(t.title);
    const path = `/sd/${type}/${sk.slice(0, 2)}.json`;
    (files[path] ||= []).push([sk, t.id, t.title, t.year]);
  }
  return files;
}

test("skeleton: Latin, Arabic and typos give the same sound", () => {
  assert.equal(skeleton("Interstellar"), skeleton("انترستيلر"));
  assert.equal(skeleton("Breaking Bad"), skeleton("بريكنج باد"));
  assert.equal(skeleton("Oppenheimer"), skeleton("opennheimer"));
  assert.equal(skeleton("Oppenheimer"), skeleton("اوبنهايمر"));
  assert.equal(skeleton("Spider-Man"), skeleton("spiderman"));
  assert.equal(skeleton("Spider-Man"), skeleton("سبايدر مان"));
  assert.equal(skeleton("The Dark Knight"), skeleton("dark knight"));
  assert.equal(skeleton("الفيل الأزرق"), skeleton("فيل ازرق"));
  assert.notEqual(skeleton("Joker"), skeleton("Interstellar"));
});

test("match tiers: exact, starts with, contains, other (Arabic and English)", () => {
  assert.equal(matchTier(["Dune"], "dune"), 0);
  assert.equal(matchTier(["Spider-Man"], "spiderman"), 0);
  // Equal only without the article: right after the very title.
  assert.equal(matchTier(["The Dark Knight"], "dark knight"), 0.5);
  assert.equal(matchTier(["A Wednesday"], "Wednesday"), 0.5);
  assert.equal(matchTier(["The Boys"], "the boys"), 0);
  assert.equal(matchTier(["الفيل الأزرق"], "الفيل الازرق"), 0);
  assert.equal(matchTier(["Dune: Part Two"], "dune"), 1);
  assert.equal(matchTier(["باب الحارة 2"], "باب الحارة"), 1);
  assert.equal(matchTier(["The Dune Chronicles"], "chronicles"), 2);
  assert.equal(matchTier(["أبناء باب الحارة"], "باب الحارة"), 2);
  assert.equal(matchTier(["Oppenheimer"], "opennheimer"), 3);
  // Any known name counts: the Arabic TMDB title of an English CinemaBox title.
  assert.equal(matchTier(["Oppenheimer", "أوبنهايمر"], "اوبنهايمر"), 0);
});

test("one flat list: the exact title is first even behind 100 other matches, movies and series together", async () => {
  resetSearchData();
  const titles = [];
  for (let i = 1; i <= 100; i++) titles.push(M(1000 + i, `Story of Dune ${i}`));
  titles.push(M(2, "Dune: Part Two", 2024), S(3, "Dune: Prophecy", 2024), M(1, "Dune", 2021), S(4, "Dune", 2000));
  const out = await unifiedSearch({ client: fakeClient(titles), query: "Dune" });
  assert.deepEqual(out.slice(0, 2).map((r) => `${r.type}:${r.id}`), ["MOVIE:1", "SERIES:4"]);
  assert.deepEqual(out.slice(2, 4).map((r) => r.id).sort(), [2, 3]);
  assert.ok(out.slice(4).every((r) => r.id > 1000));
  assert.ok(out.every((r) => !("_names" in r)));
});

test("the very title before one equal only without its article (Wednesday, Dark)", async () => {
  resetSearchData();
  const titles = [M(1, "A Wednesday", 2008), S(2, "Wednesday", 2022), M(3, "The Dark", 2018), S(4, "Dark", 2017), M(5, "Wednesday Night", 2020)];
  const client = fakeClient(titles);
  const w = await unifiedSearch({ client, query: "Wednesday" });
  assert.deepEqual(w.slice(0, 2).map((r) => r.id), [2, 1]);
  const d = await unifiedSearch({ client, query: "Dark" });
  assert.deepEqual(d.slice(0, 2).map((r) => r.id), [4, 3]);
});

test("TMDB too late: the search is finished in the background and kept for the next request", async () => {
  resetSearchData();
  const saved = { wait: SMART_SEARCH.tmdbWaitMs, bg: SMART_SEARCH.backgroundWaitMs };
  SMART_SEARCH.tmdbWaitMs = 30;
  SMART_SEARCH.backgroundWaitMs = 2000;
  try {
    const client = fakeClient([S(15735, "La Casa de Papel", 2017), S(15711, "Money Heist: The Phenomenon", 2020)]);
    const hit = { id: 71446, name: "بيت الورق", original_name: "La casa de papel", first_air_date: "2017-05-02" };
    const tmdb = {
      search: async (kind) => { await new Promise((r) => setTimeout(r, 120)); return { results: kind === "tv" ? [hit] : [] }; },
      get: async () => ({ results: [] }),
    };
    const registry = { resolveMany: async (refs) => refs.map((r) => (r.ext === "71446" && r.type === "series" ? { cbx: 15735, type: "series" } : null)) };
    const store = memoryStore();
    const jobs = [];
    const args = { store, skip: 0, pageSize: 50, client, tmdb, registry, query: "money heist", unified: true, background: (p) => jobs.push(p) };
    const first = await smartSearchPage(args);
    assert.equal(first.provisional, true);
    assert.ok(!first.some((r) => r.id === 15735), "TMDB late: not in the first answer");
    assert.equal(jobs.length, 1);
    await Promise.all(jobs);
    const next = await smartSearchPage({ ...args, background: () => assert.fail("no second background search") });
    assert.ok(next.some((r) => r.id === 15735), "the finished search is served next");
    assert.ok(!next.provisional);
  } finally {
    SMART_SEARCH.tmdbWaitMs = saved.wait;
    SMART_SEARCH.backgroundWaitMs = saved.bg;
  }
});

test("Arabic TMDB title of a linked series as a search alias (\"لعبة الحبار\" -> Squid Game)", async () => {
  resetSearchData();
  const series = [S(23823, "Squid Game", 2021), S(38571, "لعبة الحبار مدبلج", 2021)];
  const files = {};
  nameShards(series, { 23823: "لعبة الحبّار", 38571: "لعبة الحبار مدبلج" }).forEach((part, n) => { files[`/sd/names/series/${n}.json`] = part; });
  useAssets(fakeAssets(files));
  assert.deepEqual(await aliasHits("movie", "لعبة الحبار"), []);
  const found = await aliasHits("series", "لعبة الحبار");
  assert.equal(found.length, 1, "the same name as CinemaBox's is not an alias");
  assert.equal(found[0].id, 23823);
  assert.deepEqual(found[0]._names, ["لعبة الحبّار"]);
  assert.equal((await aliasHits("series", "لعبة")).length, 1, "a whole-word prefix");
  assert.deepEqual(await aliasHits("series", "لعبة الح"), []);
  // CinemaBox's own search knows only the dubbed copy by this Arabic name.
  const client = fakeClient(series);
  const out = await unifiedSearch({ client, query: "لعبة الحبار" });
  assert.equal(out[0].id, 23823, "the exact Arabic title (alias) first");
  assert.ok(out.every((r) => !("_names" in r)));
  resetSearchData();
});

test("English TMDB title of a linked series as a search alias (\"money heist\" -> La Casa de Papel)", async () => {
  resetSearchData();
  const series = [S(15735, "La Casa de Papel", 2017), S(15711, "Money Heist: The Phenomenon", 2020)];
  const files = {};
  nameShards(series, { 15735: ["بيت الورق", "Money Heist"], 15711: ["Money Heist: The Phenomenon"] }).forEach((part, n) => { files[`/sd/names/series/${n}.json`] = part; });
  assert.equal(Object.values(files).flat().length, 2, "a name equal to CinemaBox's is skipped");
  useAssets(fakeAssets(files));
  const out = await unifiedSearch({ client: fakeClient(series), query: "money heist" });
  assert.equal(out[0].id, 15735, "the exact English title first");
  assert.equal(out[1].id, 15711);
  resetSearchData();
});

test("typos and transliterations: sound-alike titles, after the real matches", async () => {
  resetSearchData();
  const movies = [M(10, "Oppenheimer", 2023), M(11, "Interstellar", 2014), M(12, "Joker", 2019)];
  const series = [S(20, "Breaking Bad", 2008)];
  useAssets(fakeAssets({ ...shardFiles("movie", movies), ...shardFiles("series", series) }));
  const client = fakeClient([...movies, ...series]);
  const first = async (q) => (await unifiedSearch({ client, query: q }))[0];
  assert.equal((await first("opennheimer"))?.id, 10);
  assert.equal((await first("انترستيلر"))?.id, 11);
  assert.equal((await first("بريكنج باد"))?.id, 20);
  // A close movie title does not pass the series that sounds the same.
  resetSearchData();
  useAssets(fakeAssets({ ...shardFiles("movie", [...movies, M(13, "Breaking Point", 2023)]), ...shardFiles("series", series) }));
  const both = await unifiedSearch({ client: fakeClient([...movies, M(13, "Breaking Point", 2023), ...series]), query: "بريكنج باد" });
  assert.deepEqual(both.slice(0, 2).map((r) => r.id), [20, 13]);
  assert.equal((await first("Joker"))?.id, 12);
  assert.deepEqual((await soundAlike("movie", "intersteller")).map((r) => r.id), [11]);
  // Too short to compare: nothing guessed.
  assert.deepEqual(await soundAlike("movie", "jkr"), []);
  resetSearchData();
});

test("search catalog cbx-search through the addon: one list, mixed types", async () => {
  resetSearchData();
  const items = { MOVIE: [M(1, "Dune", 2021), M(2, "Dune: Part Two", 2024)], SERIES: [S(3, "Dune: Prophecy", 2024)] };
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    if (path.startsWith("search?")) {
      const p = new URLSearchParams(path.slice(7));
      const q = (p.get("q") || "").toLowerCase();
      const results = (items[p.get("type")] || []).filter((it) => it.title.toLowerCase().includes(q));
      return Response.json({ pagination: { current_page: 1, total_pages: 1 }, results });
    }
    const m = /^shows\/shows\/dynamic\/(\d+)$/.exec(path);
    const it = m && [...items.MOVIE, ...items.SERIES].find((x) => x.id === Number(m[1]));
    if (!it) return new Response(JSON.stringify({ message: "show not exist" }), { status: 400 });
    return Response.json({ post_info: { id: it.id, type: it.type, title: it.title, release_date: String(Date.UTC(it.year, 5, 1)) }, sections: [] });
  };
  const addon = createAddon({ fetchImpl, store: memoryStore() });
  const res = await addon.handle(new Request("https://x.test/catalog/movie/cbx-search/search=dune.json"));
  assert.equal(res.status, 200);
  const { metas } = await res.json();
  assert.equal(metas.length, 3);
  assert.equal(metas[0].type, "movie", "the exact title first");
  assert.match(metas[0].name, /^Dune/);
  assert.ok(metas.some((m) => m.type === "series"), "series in the same list");
});

test("filled years: read once from the deployed data, null without it", async () => {
  resetSearchData();
  assert.equal(await filledYears("movie"), null);
  const assets = fakeAssets({ "/sd/years.json": { movie: { 5: 1999 }, series: {} } });
  useAssets(assets);
  assert.deepEqual(await filledYears("movie"), { 5: 1999 });
  assert.deepEqual(await filledYears("series"), {});
  await filledYears("movie");
  assert.equal(assets.calls.filter((p) => p === "/sd/years.json").length, 1, "kept in memory");
  resetSearchData();
});

test("unified pages are cached as one list", async () => {
  resetSearchData();
  const titles = Array.from({ length: 120 }, (_, i) => M(i + 1, `Love ${i + 1}`));
  const page = await smartSearchPage({ store: memoryStore(), skip: 50, pageSize: 50, client: fakeClient(titles), query: "love", unified: true });
  assert.equal(page.length, 50);
});
