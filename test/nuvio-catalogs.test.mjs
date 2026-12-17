import test from "node:test";
import assert from "node:assert/strict";
import { buildManifest } from "../src/addon.js";
import { ADDON_VERSION, DATA_VERSION, DISCOVER_CATALOGS, discoverOptions } from "../src/config.js";
import { toCatalogItems } from "../src/mappers.js";
import { DEFAULT_NUVIO_REGION, NUVIO_CATALOGS, NUVIO_REGIONS, filterNuvioItems } from "../src/nuvio-catalogs.js";
import { clearProviderCache, providerSlice, useProviderAssets } from "../src/providers.js";
import { rankNuvioHits } from "../scripts/build-nuvio-catalogs.mjs";

const expectedIds = [
  "christmas-is-here-movies", "christmas-is-here-series", "trending-movies", "trending-series",
  "popular-movies", "popular-series", "airing-today-series", "critically-acclaimed-movies",
  "critically-acclaimed-series", "new-and-upcoming-movies", "new-and-returning-series",
  "movies-by-year", "series-by-year", "movies-by-language", "series-by-language",
  "netflix-movies", "netflix-series", "disney-plus-movies", "disney-plus-series",
  "prime-video-movies", "prime-video-series", "international-cinema", "international-series",
  "independent-and-festival-picks", "limited-series", "documentaries", "documentary-series",
  "family-movies", "family-series",
];

test("all official Nuvio catalog IDs and types are registered once", () => {
  assert.deepEqual(NUVIO_CATALOGS.map((c) => c.id), expectedIds);
  assert.equal(new Set(DISCOVER_CATALOGS.map((c) => c.id)).size, DISCOVER_CATALOGS.length);
  for (const id of expectedIds) assert.ok(DISCOVER_CATALOGS.some((c) => c.id === id), id);
});

test("Nuvio catalog options mirror the official genre, year, and language dimensions", () => {
  assert.deepEqual(discoverOptions("popular-movies").map((o) => o.label), [
    "Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary", "Drama", "Family",
    "Fantasy", "History", "Horror", "Music", "Mystery", "Romance", "Science Fiction",
    "TV Movie", "Thriller", "War", "Western",
  ]);
  assert.equal(discoverOptions("popular-series").length, 16);
  const years = discoverOptions("movies-by-year", new Date("2026-06-01T00:00:00Z"));
  assert.equal(years[0].label, "2026");
  assert.equal(years.at(-1).label, "1990");
  assert.deepEqual(discoverOptions("movies-by-language").map((o) => o.label), [
    "English", "Spanish", "French", "German", "Italian", "Portuguese", "Korean", "Japanese",
    "Chinese", "Hindi", "Arabic", "Turkish", "Russian", "Polish", "Dutch",
  ]);
  assert.equal(discoverOptions("trending-movies").length, 19);
});

test("streaming catalog assets are region-scoped with US as the Nuvio default", () => {
  assert.equal(DEFAULT_NUVIO_REGION, "US");
  assert.deepEqual(NUVIO_REGIONS.map(([, code]) => code), ["US", "IQ", "GB", "SA", "AE", "TR"]);
  for (const id of ["netflix-movies", "netflix-series", "disney-plus-movies", "disney-plus-series", "prime-video-movies", "prime-video-series"]) {
    assert.equal(NUVIO_CATALOGS.find((c) => c.id === id).regionScoped, true, id);
  }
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

test("manifest exposes all Nuvio sections with optional genre/search extras and skip paging", () => {
  const manifest = buildManifest("https://example.test", { imdb: true });
  const rows = manifest.catalogs.filter((c) => expectedIds.includes(c.id));
  assert.equal(rows.length, expectedIds.length);
  const trending = rows.find((c) => c.id === "trending-movies");
  assert.deepEqual(trending.extra.map((e) => e.name), ["skip", "genre"]);
  assert.equal(trending.extra.find((e) => e.name === "genre").isRequired, false);
  const popular = rows.find((c) => c.id === "popular-movies");
  assert.deepEqual(popular.extra.map((e) => e.name), ["search", "skip", "genre"]);
  assert.equal(popular.extra.find((e) => e.name === "genre").isRequired, false);
  assert.equal(popular.extra.find((e) => e.name === "genre").optionsLimit, 1);
  const acclaimed = rows.find((c) => c.id === "critically-acclaimed-movies");
  assert.deepEqual(acclaimed.extra.map((e) => e.name), ["skip", "genre"]);
  const year = rows.find((c) => c.id === "movies-by-year");
  assert.ok(year.extra.find((e) => e.name === "genre").options.includes("1990"));
  for (const row of rows) assert.equal(row.pageSize, 50);
});

test("Nuvio Home row order follows user configuration", () => {
  const config = { order: ["popular-series", "trending-movies"], hidden: ["popular-movies"], rowSearch: true, genreFilter: true, lists: [], lang: "ar", myList: [] };
  const manifest = buildManifest("https://example.test", { imdb: true, config });
  const rows = manifest.catalogs.filter((c) => expectedIds.includes(c.id));
  assert.deepEqual(rows.slice(0, 2).map((c) => c.id), ["popular-series", "trending-movies"]);
  const hidden = rows.find((c) => c.id === "popular-movies");
  assert.equal(hidden.showInHome, false);
});

test("Nuvio shelves can be hidden from Home without losing their Discover catalog", () => {
  const config = { order: null, hidden: ["popular-movies"], rowSearch: true, genreFilter: true, lists: [], lang: "ar", myList: [] };
  const manifest = buildManifest("https://example.test", { imdb: true, config });
  const popular = manifest.catalogs.filter((c) => c.id === "popular-movies");
  assert.equal(popular.length, 1);
  assert.equal(popular[0].showInHome, false);
  assert.ok(popular[0].extra.some((e) => e.name === "search"));
  assert.ok(popular[0].extra.some((e) => e.name === "genre"));
});

test("Nuvio catalog manifest is versioned and every official shelf is eligible for Home", () => {
  const manifest = buildManifest("https://example.test", { imdb: true });
  assert.equal(ADDON_VERSION, "3.43.0");
  assert.equal(DATA_VERSION, "3.17.0");
  assert.equal(manifest.version, ADDON_VERSION);
  for (const row of manifest.catalogs.filter((c) => expectedIds.includes(c.id))) {
    assert.equal(row.extra.some((extra) => extra.isRequired === true), false, row.id);
    assert.notEqual(row.showInHome, false, row.id);
  }
});


test("Nuvio shelves are configurable Home rows in official order without duplicate manifest entries", () => {
  const manifest = buildManifest("https://example.test", { imdb: true });
  const rows = manifest.catalogs.filter((c) => expectedIds.includes(c.id));
  assert.deepEqual(rows.map((c) => c.id), expectedIds);
  assert.equal(new Set(rows.map((c) => c.id)).size, expectedIds.length);
  for (const row of rows) assert.equal(row.showInHome, undefined, row.id);
});

test("TMDB backdrop from a static Nuvio row becomes Nuvio background artwork", () => {
  const metas = toCatalogItems([
    { id: 10, type: "MOVIE", style: { background_image: "https://image.tmdb.org/t/p/w1280/movie.jpg" } },
  ], new Map([[10, { title: "Example Movie" }]]));
  assert.equal(metas.length, 1);
  assert.ok(metas[0].background);
  assert.equal(metas[0].landscapePoster, metas[0].background);
});

test("TMDB discovery results keep upstream ranking while deduplicating and enriching artwork", () => {
  const items = rankNuvioHits([
    { t: "m", cbx: 10, pop: 4, genres: [28], year: 2025, language: "en", backdrop: "/first.jpg" },
    { t: "m", cbx: 10, pop: 8, genres: [12], year: 2025, language: "en" },
    { t: "s", cbx: 12, pop: 6, genres: [18], year: 2024, language: "ko", backdrop: "/series.jpg" },
    { t: "m", cbx: 0, pop: 99, genres: [35] },
  ]);
  assert.deepEqual(items, [
    ["m", 10, [28, 12], 2025, "en", "/first.jpg"],
    ["s", 12, [18], 2024, "ko", "/series.jpg"],
  ]);
});

test("static Nuvio asset pages apply genre/year/language filters before skip", async () => {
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
