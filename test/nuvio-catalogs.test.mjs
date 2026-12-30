import test from "node:test";
import assert from "node:assert/strict";
import { buildManifest } from "../src/addon.js";
import { ADDON_VERSION, DATA_VERSION, DISCOVER_CATALOGS, discoverOptions } from "../src/config.js";
import { toCatalogItems } from "../src/mappers.js";
import { resolveCatalog } from "../src/catalogs.js";
import { DEFAULT_NUVIO_REGION, NUVIO_CATALOGS, NUVIO_REGIONS, filterNuvioItems } from "../src/nuvio-catalogs.js";
import { clearProviderCache, providerSlice, useProviderAssets } from "../src/providers.js";
import { buildOne, rankNuvioHits } from "../scripts/build-nuvio-catalogs.mjs";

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

test("TMDB discovery results preserve ranking and retain unmatched TMDB IDs", () => {
  const items = rankNuvioHits([
    { t: "m", id: 10, tmdbId: 1000, pop: 4, genres: [28], year: 2025, releaseDate: "2025-02-14", language: "en", backdrop: "/first.jpg" },
    { t: "m", id: 10, tmdbId: 1000, pop: 8, genres: [12], year: 2025, releaseDate: "2025-02-14", language: "en" },
    { t: "m", id: "tmdb:13", tmdbId: 13, genres: [28], year: 2026, releaseDate: "2026-12-02", language: "en", backdrop: "/backdrop.jpg", poster: "/poster.jpg", title: "Upcoming", overview: "A future film.", rating: 7.4 },
    { t: "m", id: "tmdb:13", tmdbId: 13, genres: [12], year: 2026, language: "en" },
    { t: "s", id: 12, tmdbId: 12, genres: [18], year: 2024, releaseDate: "2024-11-01", language: "ko", backdrop: "/series.jpg" },
    { t: "m", id: "", genres: [35] },
  ]);
  assert.deepEqual(items, [
    ["m", 10, [28, 12], 2025, "en", "/first.jpg", "", "", "", 0, 1000],
    ["m", "tmdb:13", [28, 12], 2026, "en", "/backdrop.jpg", "/poster.jpg", "Upcoming", "A future film.", 7.4, 13],
    ["s", 12, [18], 2024, "ko", "/series.jpg", "", "", "", 0, 12],
  ]);
});

test("Nuvio builder retains TMDB-only upcoming films and prefers linked CinemaBox IDs", async () => {
  const tmdb = {
    get: async (endpoint, params) => {
      assert.equal(endpoint, "discover/movie");
      assert.equal(params["primary_release_date.gte"], "2026-04-22");
      return { total_pages: 1, results: [
        { id: 999, title: "Future Film", release_date: "2026-12-30", genre_ids: [28], original_language: "en", poster_path: "/future-poster.jpg", backdrop_path: "/future-backdrop.jpg", overview: "Future synopsis.", vote_average: 7.4 },
        { id: 1000, title: "Linked Film", release_date: "2026-12-20", genre_ids: [12], original_language: "en", poster_path: "/linked-poster.jpg", backdrop_path: "/linked-backdrop.jpg", overview: "Linked synopsis.", vote_average: 6.9 },
      ] };
    },
  };
  const items = await buildOne(tmdb, { movie: new Map([[1000, 42]]), tv: new Map() }, "new-and-upcoming-movies", new Date("2026-12-18T00:00:00.000Z"));
  assert.equal(items[0][1], "tmdb:999");
  assert.equal(items[0][7], "Future Film");
  assert.equal(items[1][1], 42);
  assert.equal(items[1][7], "");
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

test("TMDB-only catalog cards are shown only when external metadata is enabled", async () => {
  clearProviderCache();
  useProviderAssets({ fetch: async () => new Response(JSON.stringify({ items: [
    ["m", "tmdb:999", [28], 2026, "en", "/backdrop.jpg", "/poster.jpg", "Future Film", "Future synopsis.", 7.4],
    ["m", 1000, [28], 2026, "en"],
  ] })) });
  const def = { key: "pv/nuvio/tmdb-test", filter: {} };
  assert.deepEqual((await providerSlice(def, 0)).map((item) => item.id), [1000]);
  const withExternal = await providerSlice(def, 0, { allowTmdbOnly: true });
  assert.equal(withExternal[0].id, "tmdb:999");
  assert.equal(withExternal[0].title, "Future Film");
  assert.equal(withExternal[0].style.image, "https://image.tmdb.org/t/p/w500/poster.jpg");
  clearProviderCache();
});

test("TMDB-only catalog cards keep their native ID and metadata", () => {
  const [meta] = toCatalogItems([{
    id: "tmdb:999", type: "MOVIE", title: "Future Film", year: 2026,
    genres: ["Action"], description: "Future synopsis.", rating: "7.4",
    style: {
      image: "https://image.tmdb.org/t/p/w500/poster.jpg",
      background_image: "https://image.tmdb.org/t/p/w1280/backdrop.jpg",
    },
  }]);
  assert.equal(meta.id, "tmdb:999");
  assert.equal(meta.releaseInfo, "2026");
  assert.deepEqual(meta.genres, ["Action"]);
  assert.ok(meta.description.includes("Future synopsis."));
  assert.equal(meta.imdbRating, "7.4");
  assert.ok(meta.poster);
  assert.ok(meta.background);
});

test("TMDB-only Nuvio entries survive ordered-row pagination with the manifest page size", async () => {
  clearProviderCache();
  const items = Array.from({ length: 25 }, (_, i) => [
    "m", "tmdb:" + (9000 + i), [28], 2026, "en",
    "/backdrop-" + i + ".jpg", "/poster-" + i + ".jpg",
    "Future Film " + i, "Synopsis " + i, 7.1, 9000 + i,
  ]);
  useProviderAssets({ fetch: async () => new Response(JSON.stringify({ items })) });
  const store = { get: async () => null };
  const first = await resolveCatalog({}, store, "movie", "trending-movies", { skip: "0" });
  const second = await resolveCatalog({}, store, "movie", "trending-movies", { skip: "20" });
  assert.equal(first.metas.length, 20);
  assert.equal(second.metas.length, 5);
  assert.equal(first.metas[0].id, "tmdb:9000");
  assert.equal(first.metas[0].name, "Future Film 0");
  assert.equal(second.metas[0].id, "tmdb:9020");
  assert.equal(new Set([...first.metas, ...second.metas].map((item) => item.id)).size, 25);
  clearProviderCache();
});
