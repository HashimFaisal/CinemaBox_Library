import test from "node:test";
import assert from "node:assert/strict";
import { buildManifest } from "../src/addon.js";
import { ADDON_VERSION, DATA_VERSION, DISCOVER_CATALOGS, discoverOptions } from "../src/config.js";
import { toCatalogItems } from "../src/mappers.js";
import { DEFAULT_NUVIO_REGION, NUVIO_CATALOGS, NUVIO_REGIONS, filterNuvioItems } from "../src/nuvio-catalogs.js";
import { clearProviderCache, providerSlice, useProviderAssets } from "../src/providers.js";
import { rankNuvioHits } from "../scripts/build-nuvio-catalogs.mjs";

const expectedIds = [
  "trending-movies", "trending-series", "popular-movies", "popular-series",
  "critically-acclaimed-movies", "critically-acclaimed-series", "new-and-upcoming-movies",
  "new-and-returning-series", "international-cinema", "international-series",
  "independent-and-festival-picks", "limited-series", "documentaries", "documentary-series",
  "family-movies", "family-series",
];

test("official Nuvio catalog IDs, names, and order match the live manifest", () => {
  assert.deepEqual(NUVIO_CATALOGS.map((c) => c.id), expectedIds);
  assert.equal(new Set(DISCOVER_CATALOGS.map((c) => c.id)).size, DISCOVER_CATALOGS.length);
  for (const id of expectedIds) assert.ok(DISCOVER_CATALOGS.some((c) => c.id === id), id);
});

test("official Nuvio genre options match the manifest for movies and series", () => {
  assert.deepEqual(discoverOptions("popular-movies").map((o) => o.label), [
    "Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary", "Drama", "Family",
    "Fantasy", "History", "Horror", "Music", "Mystery", "Romance", "Science Fiction",
    "TV Movie", "Thriller", "War", "Western",
  ]);
  assert.deepEqual(discoverOptions("popular-series").map((o) => o.label), [
    "Action & Adventure", "Animation", "Comedy", "Crime", "Documentary", "Drama", "Family",
    "Kids", "Mystery", "News", "Reality", "Sci-Fi & Fantasy", "Soap", "Talk", "War & Politics", "Western",
  ]);
});

test("CinemaBox setup defaults to US while retaining the supported region choices", () => {
  assert.equal(DEFAULT_NUVIO_REGION, "US");
  assert.deepEqual(NUVIO_REGIONS.map(([, code]) => code), ["US", "IQ", "GB", "SA", "AE", "TR"]);
});

test("static catalog filters select only the requested TMDB genre, year, or language", () => {
  const rows = [
    ["m", 10, [28, 12], 2025, "en"],
    ["m", 11, [35], 2024, "fr"],
    ["s", 12, [10759, 18], 2025, "ko"],
  ];
  assert.deepEqual(filterNuvioItems(rows, { genreId: 28 }).map((x) => x[1]), [10]);
  assert.deepEqual(filterNuvioItems(rows, { year: 2025 }).map((x) => x[1]), [10, 12]);
  assert.deepEqual(filterNuvioItems(rows, { language: "fr" }).map((x) => x[1]), [11]);
});

test("manifest exposes exactly the official 16 Nuvio catalogs in official order", () => {
  const manifest = buildManifest("https://example.test", { imdb: true });
  const rows = manifest.catalogs.filter((c) => expectedIds.includes(c.id));
  // Popular Movies and Popular Series are home rows; the other Nuvio catalogs keep official order in Discover.
  assert.deepEqual(rows.filter((c) => !["popular-movies", "popular-series"].includes(c.id)).map((c) => c.id), expectedIds.filter((id) => !["popular-movies", "popular-series"].includes(id)));
  assert.deepEqual([...rows.map((c) => c.id)].sort(), [...expectedIds].sort());
  assert.equal(rows.length, 16);
  const trending = rows.find((c) => c.id === "trending-movies");
  assert.deepEqual(trending.extra.map((e) => e.name), ["skip", "genre"]);
  assert.equal(trending.extra.find((e) => e.name === "genre").isRequired, false);
  const popular = rows.find((c) => c.id === "popular-movies");
  assert.deepEqual(popular.extra.map((e) => e.name), ["search", "skip", "genre"]);
  assert.equal(popular.extra.find((e) => e.name === "genre").isRequired, false);
  assert.equal(popular.extra.find((e) => e.name === "genre").optionsLimit, 1);
  for (const row of rows) {
    assert.equal(row.extra.some((e) => e.isRequired === true), false, row.id);
    assert.equal(row.pageSize, 20, row.id);
  }
});

test("only Popular Movies and Popular Series expose the official search extra", () => {
  const manifest = buildManifest("https://example.test", { imdb: true });
  const rows = manifest.catalogs.filter((c) => expectedIds.includes(c.id));
  assert.deepEqual(rows.filter((c) => c.extra.some((e) => e.name === "search")).map((c) => c.id), [
    "popular-movies", "popular-series",
  ]);
});

test("home row order follows user configuration; Popular Series is a home row", () => {
  const config = { order: ["world-movie-horror", "series-arabic"], hidden: ["latest-movies"], rowSearch: true, genreFilter: true, lists: [], lang: "ar", myList: [] };
  const manifest = buildManifest("https://example.test", { imdb: true, config });
  assert.deepEqual(manifest.catalogs.slice(0, 2).map((c) => c.id), ["cbx-world-movie-horror", "cbx-series-arabic"]);
  assert.equal(manifest.catalogs.some((c) => c.id === "cbx-latest-movies"), false);
  const popular = manifest.catalogs.filter((c) => c.id === "popular-series");
  assert.equal(popular.length, 1);
  assert.notEqual(popular[0].showInHome, false);
  assert.ok(popular[0].extra.some((e) => e.name === "search"));
  assert.ok(popular[0].extra.some((e) => e.name === "genre"));
});

test("Nuvio catalog manifest is versioned; Popular Movies and Popular Series are on Home (3.47.27)", () => {
  const manifest = buildManifest("https://example.test", { imdb: true });
  assert.equal(ADDON_VERSION, "3.47.27");
  assert.equal(DATA_VERSION, "3.31.0");
  assert.equal(manifest.version, ADDON_VERSION);
  for (const row of manifest.catalogs.filter((c) => expectedIds.includes(c.id))) {
    assert.equal(row.showInHome === false, !["popular-movies", "popular-series"].includes(row.id), row.id);
  }
});

test("TMDB backdrop from a static Nuvio row becomes Nuvio background artwork", () => {
  const metas = toCatalogItems([
    { id: 10, type: "MOVIE", style: { background_image: "https://image.tmdb.org/t/p/w1280/movie.jpg" } },
  ], new Map([[10, { title: "Example Movie" }]]));
  assert.equal(metas.length, 1);
  assert.ok(metas[0].background);
  assert.equal(metas[0].landscapePoster, metas[0].background);
});

test("TMDB discovery results preserve upstream ranking while deduplicating and enriching artwork", () => {
  const items = rankNuvioHits([
    { t: "m", cbx: 10, pop: 4, genres: [28], year: 2025, releaseDate: "2025-02-14", language: "en", backdrop: "/first.jpg" },
    { t: "m", cbx: 10, pop: 8, genres: [12], year: 2025, releaseDate: "2025-02-14", language: "en" },
    { t: "m", cbx: 13, pop: 1, genres: [28], year: 2026, releaseDate: "2026-12-02", language: "en" },
    { t: "m", cbx: 14, pop: 99, genres: [28], year: 2026, releaseDate: "2026-03-10", language: "en" },
    { t: "m", cbx: 15, pop: 100, genres: [35], year: 2026, language: "en" },
    { t: "s", cbx: 12, pop: 6, genres: [18], year: 2024, releaseDate: "2024-11-01", language: "ko", backdrop: "/series.jpg" },
    { t: "m", cbx: 0, pop: 999, genres: [35] },
  ]);
  assert.deepEqual(items, [
    ["m", 10, [28, 12], 2025, "en", "/first.jpg"],
    ["m", 13, [28], 2026, "en", ""],
    ["m", 14, [28], 2026, "en", ""],
    ["m", 15, [35], 2026, "en", ""],
    ["s", 12, [18], 2024, "ko", "/series.jpg"],
  ]);
});

test("static Nuvio asset pages apply filters before skip", async () => {
  clearProviderCache();
  useProviderAssets({
    fetch: async (request) => {
      assert.match(String(request.url), /\/pv\/nuvio\/test\.json$/);
      return new Response(JSON.stringify({ items: [
        ["m", 10, [28, 12], 2025, "en", "/movie.jpg"],
        ["m", 11, [35], 2024, "fr"],
        ["s", 12, [10759, 18], 2025, "ko"],
      ] }));
    },
  });
  const first = await providerSlice({ key: "pv/nuvio/test", filter: { genreId: 28 } }, 0);
  assert.deepEqual(first, [{ id: 10, type: "MOVIE", style: { background_image: "https://image.tmdb.org/t/p/w1280/movie.jpg" } }]);
  const byYear = await providerSlice({ key: "pv/nuvio/test", filter: { year: 2025 } }, 0);
  assert.deepEqual(byYear, [{ id: 10, type: "MOVIE", style: { background_image: "https://image.tmdb.org/t/p/w1280/movie.jpg" } }, { id: 12, type: "SERIES" }]);
  const byLanguage = await providerSlice({ key: "pv/nuvio/test", filter: { language: "fr" } }, 0);
  assert.deepEqual(byLanguage, [{ id: 11, type: "MOVIE" }]);
  clearProviderCache();
});

test("a title listed twice in a daily file counts once before the page is cut (3.47.1)", async () => {
  clearProviderCache();
  useProviderAssets({ fetch: async () => new Response(JSON.stringify({ items: [
    ["m", 1, [], 2025, "en"], ["m", 2, [], 2025, "en"], ["m", 2, [], 2025, "en"], ["m", 3, [], 2025, "en"],
  ] })) });
  assert.deepEqual((await providerSlice({ key: "pv/dup" }, 0)).map((x) => x.id), [1, 2, 3]);
  assert.deepEqual((await providerSlice({ key: "pv/dup" }, 2)).map((x) => x.id), [3]);
  clearProviderCache();
});
