import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { mapHomeItem } from "../src/catalog/catalog-mapper.js";
import { onRequest } from "../functions/[[path]].js";
import { HOME_CATALOGS, VERIFIED_SOURCE_CATALOGS, MANIFEST } from "../src/catalog/catalog-definitions.js";

test("home diagnostic reports actual upstream sections and their catalog matches", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") {
      const isPrimary = url.hostname === "pucinema.albox.co";
      return Response.json({
        sections: [{
          id: isPrimary ? 11 : 12,
          title: isPrimary ? "Movies" : "Featured Movies",
          data: [{ id: isPrimary ? 101 : 102, type: "MOVIE", title: "Diagnostic Movie" }]
        }]
      });
    }
    throw new Error("Unexpected diagnostic request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/__debug/home"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.diagnostic, "home-shelves-v1");
    assert.equal(body.manifestVersion, "1.4.56");
    assert.equal(body.upstream.length, 2);
    assert.deepEqual(body.upstream.map(entry => entry.sectionCount), [1, 1]);
    assert.deepEqual(body.merged.matchedCatalogs, [
      "cinemabox-movies-new", "cinemabox-featured-movies"
    ]);
    assert.deepEqual(body.merged.sections.map(section => section.itemCount), [1, 1]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});



test("home shelf title wins over a stale or reused numeric section ID", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requested.push(url.pathname);
    if (url.pathname === "/api/v4/home") return Response.json({ sections: [
      { id: 104, title: "Trend Series", data: [
        { id: 9901, type: "SERIES", title: "Wrong Shelf Item" }
      ]},
      { id: 999, title: "Movies", data: [
        { id: 9902, type: "MOVIE", title: "Correct Movies Shelf", year: 2024,
          image: "https://img.test/correct-movie.jpg" }
      ]}
    ]});
    if (url.pathname === "/api/v4/home/section/999/more") {
      return Response.json({ results: [
        { id: 9902, type: "MOVIE", title: "Correct Movies Shelf", year: 2024,
          image: "https://img.test/correct-movie.jpg" }
      ], pagination: { current_page: 1, total_pages: 1 }});
    }
    throw new Error("Unexpected home shelf request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.metas.map(meta => meta.name), ["Correct Movies Shelf"]);
    assert.ok(requested.includes("/api/v4/home/section/999/more"));
    assert.ok(!requested.includes("/api/v4/home/section/104/more"));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

test("live CinemaBox home section titles are mapped to their native shelves", () => {
  const expected = {
    "cinemabox-trending-series": "مسلسلات مميزة",
    "cinemabox-movies-must-see": "أفلام يجب مشاهدتها",
    "cinemabox-shows-must-watch": "مسلسلات يجب مشاهدتها",
    "cinemabox-top-anime": "افضل الانميات",
    "cinemabox-tv-shows": "البرامج التلفزيونية",
    "cinemabox-cartoon": "Carton",
    "cinemabox-home-cartoon-movies": "Carton"
  };
  for (const [id, title] of Object.entries(expected)) {
    const catalog = HOME_CATALOGS.find(entry => entry.id === id);
    assert.ok(catalog, "missing catalog " + id);
    assert.ok(catalog.sectionNames.includes(title), id + " does not recognize " + title);
  }
});

test("health endpoint responds with service identity", async () => {
  const response = await worker.fetch(new Request("https://example.test/health"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, "CinemaBox Library");
  assert.equal(body.version, "1.4.56");
});

test("temporary header diagnostic captures bounded Cloudflare response details", async () => {
  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (input, init = {}) => {
    const headers = init.headers || {};
    seen.push({ url: String(input), headers: { ...headers } });
    const userAgent = headers["user-agent"];
    const status = userAgent === "okhttp/4.12.0" && headers["device-model"] === "Android" ? 403 :
      userAgent === "okhttp/4.12.0" ? 200 : 404;
    const payload = {
      post_info: { id: 17950, title: "Header Test Series" },
      sections: [{ data: [
        { id: 6138, card_type: "seasonPoster" },
        { id: 6139, card_type: "seasonPoster" }
      ] }]
    };
    return new Response(status === 200 ? JSON.stringify(payload) : "<html><body>Cloudflare challenge response</body></html>", {
      status,
      headers: { "content-type": status === 200 ? "application/json" : "text/html", server: status === 200 ? "test-upstream" : "cloudflare", "cf-ray": "test-ray", ...(status === 404 ? { "cf-mitigated": "challenge" } : {}) }
    });
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/__debug/header-compare/17950"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.diagnostic, "temporary-header-compare-17950-v2");
    assert.deepEqual(body.results.map(result => result.label), [
      "current_worker_headers", "termux_success_headers", "apk_public_headers"
    ]);
    assert.deepEqual(body.results.map(result => result.status), [404, 200, 403]);
    assert.equal(body.results[0].cfMitigated, "challenge");
    assert.equal(body.results[0].server, "cloudflare");
    assert.equal(typeof body.results[0].bodyPreview, "string");
    assert.ok(body.results[0].bodyPreview.length <= 240);
    assert.equal(body.results[1].cfMitigated, null);
    assert.deepEqual(body.results[1].seasonIds, ["6138", "6139"]);
    assert.equal(seen.length, 3);
    assert.equal(seen[1].headers["user-agent"], "okhttp/4.12.0");
    assert.equal(seen[1].headers["device-store"], "Cinema Box");
    assert.equal(seen[1].headers["device-id"], undefined);
    assert.equal(seen[2].headers["device-id"], undefined);
    assert.equal(seen[2].headers["x-isp-id"], undefined);
    assert.equal(seen[2].headers["x-ip"], undefined);
    assert.equal(seen[2].headers["x-city"], undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("temporary series diagnostic summarizes player response season and episode fields safely", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/shows/dynamic/17950") {
      return Response.json({
        post_info: {
          id: "17950", type: "SERIES", title: "الدبور",
          current_season_id: 6138, season_number: 1
        },
        sections: [{ title: "مقترحات", section_type: "normalPoster", data: [] }]
      });
    }
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/seasons/player/6138") {
      return Response.json({
        season: { id: 6138, title: "الموسم الأول", season_number: 1 },
        data: { episodes: [{
          id: 146037, title: "الحلقة الأولى", episode_number: 1,
          season_id: 6138, season_number: 1, videos: [{ url: "https://private.invalid/stream.m3u8" }]
        }] }
      });
    }
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/seasons/player/6139") {
      return Response.json({ results: [{
        id: 146071, title: "الحلقة الأولى", episodeNumber: 1,
        seasonId: 6139, seasonNumber: 2
      }] });
    }
    if (url.hostname === "cinema.albox.co") {
      return new Response("Not Found", { status: 404 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/__debug/series/17950"
    ));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.diagnostic, "temporary-series-17950-v3");
    const primary = body.checks.find(check => check.host === "pucinema.albox.co");
    assert.deepEqual(primary.players.map(player => player.seasonId), ["6138", "6139"]);
    assert.equal(primary.players[0].episodeCount, 1);
    assert.deepEqual(primary.players[0].topLevelKeys, ["season", "data"]);
    assert.deepEqual(primary.players[0].dataKeys, ["episodes"]);
    assert.equal(primary.players[0].episodeFields.sample[0].season_id, 6138);
    assert.equal(primary.players[0].episodeFields.sample[0].season_number, 1);
    assert.equal(primary.players[0].seasonHints.season.id, 6138);
    assert.equal(primary.players[1].episodeCount, 1);
    assert.equal(primary.players[1].episodeFields.sample[0].seasonId, undefined);
    assert.equal(primary.players[1].wrapperArrays.results.count, 1);
    assert.ok(!JSON.stringify(body).includes("private.invalid"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("manifest preserves native CinemaBox home shelves and adds verified source catalogs", async () => {
  const response = await worker.fetch(new Request("https://example.test/manifest.json"));
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.equal(manifest.version, "1.4.56");
  assert.equal(manifest.name, "CinemaBox Library");
  assert.equal(manifest.description,
    "Metadata-only CinemaBox catalog for Nuvio; playback is provided by other addons.");
  assert.deepEqual(manifest.types, ["movie", "series"]);
  assert.deepEqual(manifest.resources.find(resource => resource.name === "meta").idPrefixes, ["tt", "tmdb:", "cbx_"]);
  const nativeIds = [
    "cinemabox-movies-new", "cinemabox-series-new", "cinemabox-featured-movies",
    "cinemabox-trending-series", "cinemabox-movies-must-see", "cinemabox-shows-must-watch",
    "cinemabox-anime", "cinemabox-top-anime", "cinemabox-tv-shows", "cinemabox-cartoon", "cinemabox-cartoon-movies"
  ];
  assert.equal(manifest.catalogs.length, 50);
  assert.deepEqual(manifest.catalogs.slice(0, 11).map(catalog => catalog.id), nativeIds);
  assert.equal(new Set(manifest.catalogs.map(catalog => catalog.id)).size, 50);
  assert.equal(manifest.catalogs.find(catalog => catalog.id === "cinemabox-movies-must-see").name, "🎞️ أفلام ننصح بها");
  assert.equal(manifest.catalogs.find(catalog => catalog.id === "cinemabox-series-new").name, "📺 الأحدث");
  assert.equal(manifest.catalogs.find(catalog => catalog.id === "cinemabox-category-arabic-movies").name, "أفلام عربية");
  assert.equal(manifest.catalogs.find(catalog => catalog.id === "cinemabox-category-foreign-series").name, "مسلسلات أجنبية");
  assert.equal(manifest.catalogs.find(catalog => catalog.id === "cinemabox-category-talk-shows-movies").name, "أفلام برامج حوارية");
  assert.equal(manifest.catalogs.find(catalog => catalog.id === "cinemabox-category-talk-shows-series").name, "مسلسلات برامج حوارية");
  assert.ok(manifest.catalogs.every(catalog =>
    !catalog.name.endsWith(" - أفلام") && !catalog.name.endsWith(" - مسلسلات")
  ), "media type labels should not be left at the end of catalog names");
  assert.ok(manifest.catalogs.every(catalog => {
    const skip = catalog.extra.find(extra => extra.name === "skip");
    return skip && skip.isRequired === false;
  }), "every catalog must expose the Nuvio skip cursor");
  const searchableIds = manifest.catalogs.filter(catalog =>
    catalog.extra.some(extra => extra.name === "search")
  ).map(catalog => catalog.id);
  assert.deepEqual(searchableIds, ["cinemabox-category-movies", "cinemabox-category-series"]);
  for (const id of searchableIds) {
    assert.deepEqual(manifest.catalogs.find(catalog => catalog.id === id)
      .extra.map(extra => extra.name), ["search", "skip", "genre"]);
  }
  const movieGenre = manifest.catalogs.find(catalog => catalog.id === "cinemabox-category-movies")
    .extra.find(extra => extra.name === "genre");
  const seriesGenre = manifest.catalogs.find(catalog => catalog.id === "cinemabox-category-series")
    .extra.find(extra => extra.name === "genre");
  const cinemaBoxGenres = [
    "Drama", "Comedy", "Thriller", "Romance", "Action", "Adventure", "Crime",
    "Mystery", "Fantasy", "Family", "Sci-Fi", "History", "Music", "Sport",
    "Supernatural", "Western", "War", "Documentary"
  ];
  assert.deepEqual(movieGenre.options, cinemaBoxGenres);
  assert.deepEqual(seriesGenre.options, cinemaBoxGenres);
  const genreCatalogIds = manifest.catalogs.filter(catalog =>
    catalog.extra.some(extra => extra.name === "genre")
  ).map(catalog => catalog.id);
  assert.deepEqual(genreCatalogIds, [
    "cinemabox-category-movies", "cinemabox-category-series"
  ]);
  for (const homeCatalog of HOME_CATALOGS) {
    assert.equal(manifest.catalogs.find(catalog => catalog.id === homeCatalog.id)
      .extra.some(extra => extra.name === "genre"), false,
    homeCatalog.id + " must not advertise genre without genre fields in its shelf cards");
  }
  assert.equal(movieGenre.optionsLimit, 1);
  assert.equal(seriesGenre.optionsLimit, 1);
  assert.equal(manifest.catalogs.find(catalog => catalog.id === "cinemabox-category-cartoon-series")
    .extra.some(extra => extra.name === "genre"), false);
  assert.deepEqual(manifest.behaviorHints, {
    configurable: true, adult: false, p2p: false
  });
  assert.deepEqual(manifest.config, [
    { key: "language", type: "text", title: "Language locale", default: "ar", required: true },
    { key: "region", type: "text", title: "Region", default: "US", required: true }
  ]);
  assert.ok(manifest.resources.includes("catalog"));
  assert.ok(manifest.resources.some(resource => resource?.name === "meta"));
  assert.ok(!manifest.resources.some(resource =>
    resource === "stream" || resource?.name === "stream"
  ), "CinemaBox must remain metadata-only and never expose a playback resource");
});
test("CinemaBox category feeds normalize alternate media, poster, and release fields", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/47/shows/more") {
      return Response.json({ results: [{
        id: 47420, content_type: "FEATURE_FILM", name: "Alias Field Movie",
        poster_url: "https://img.test/alias-poster.jpg",
        backdrop_path: "https://img.test/alias-backdrop.jpg",
        premiere_date: "2025-08-17", imdb_rating: 7.9
      }], pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-dubbed-animation-movies.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 1);
    assert.equal(metas[0].id, "cbx_47420");
    assert.equal(metas[0].name, "Alias Field Movie");
    assert.equal(metas[0].poster, "https://img.test/alias-poster.jpg");
    assert.equal(metas[0].banner, "https://img.test/alias-backdrop.jpg");
    assert.equal(metas[0].releaseInfo, "2025");
    assert.equal(metas[0].released, "2025-08-17");
    assert.equal(metas[0].imdbRating, "7.9");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native home shelves normalize TV-show type aliases and alternate artwork fields", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "series-alias-test", title: "Series", pagination: { total_pages: 1 },
      data: [{
        id: 81234, media_type: "TV_SHOW", original_name: "Alias Field Series",
        poster_url: "https://img.test/series-poster.jpg",
        backdrop_path: "https://img.test/series-backdrop.jpg",
        first_air_date: "2024-11-03", imdb_rating: 8.1
      }]
    }] } });
    if (url.pathname === "/api/v4/home/section/series-alias-test/more") {
      return Response.json({ results: [], pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/series/cinemabox-series-new.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 1);
    assert.equal(metas[0].id, "cbx_81234");
    assert.equal(metas[0].name, "Alias Field Series");
    assert.equal(metas[0].poster, "https://img.test/series-poster.jpg");
    assert.equal(metas[0].banner, "https://img.test/series-backdrop.jpg");
    assert.equal(metas[0].releaseInfo, "2024");
    assert.equal(metas[0].released, "2024-11-03");
    assert.equal(metas[0].imdbRating, "8.1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native home shelf catalog returns preview metadata without fetching full post details", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.hostname + url.pathname);
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "movies-preview-only", title: "Movies", pagination: { total_pages: 1 },
      data: [{
        id: "81001", type: "MOVIE", title: "Preview title", year: 2023,
        image: "https://img.test/preview.jpg", background_image: "https://img.test/backdrop.jpg",
        landscapePoster: "https://img.test/landscape.jpg", logo: "https://img.test/logo.png",
        posterShape: "landscape", released: "2023-04-15", runtime: 112, status: "Released",
        description: "Preview description", imdb_rating: 8.4, genres: ["Drama"]
      }]
    }] } });
    if (url.pathname.includes("/shows/shows/dynamic/")) {
      throw new Error("catalog must not fetch full details");
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1);
    const meta = body.metas[0];
    assert.equal(meta.id, "cbx_81001");
    assert.equal(meta.name, "Preview title");
    assert.equal(meta.releaseInfo, "2023");
    assert.equal(meta.description, "Preview description");
    assert.equal(meta.poster, "https://img.test/preview.jpg");
    assert.equal(meta.banner, "https://img.test/backdrop.jpg");
    assert.equal(meta.background, "https://img.test/backdrop.jpg");
    assert.equal(meta.landscapePoster, "https://img.test/landscape.jpg");
    assert.equal(meta.logo, "https://img.test/logo.png");
    assert.equal(meta.posterShape, "landscape");
    assert.equal(meta.released, "2023-04-15");
    assert.equal(meta.runtime, "112");
    assert.equal(meta.status, "Released");
    assert.deepEqual(meta.genres, ["Drama"]);
    assert.equal(meta.imdbRating, "8.4");
    assert.equal(calls.filter(path => path.includes("/shows/shows/dynamic/")).length, 0);
    assert.equal(await globalThis.caches.default.match(new Request(
      "https://example.test/__internal/source-meta/1.4.56/movie/ar/US/81001"
    )), null, "cbx_ preview rows should not create eager source-meta cache entries");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});
test("native home catalog previews hydrate missing year and IMDb score from post_info", async () => {
  const originalFetch = globalThis.fetch;
  let detailCalls = 0;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "movies-year-test", title: "Movies", pagination: { total_pages: 1 },
      data: [{ id: "43332", type: "MOVIE", title: "Wicker", image: "https://img.test/wicker.jpg" }]
    }] } });
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/shows/shows/dynamic/43332") {
      detailCalls++;
      return Response.json({ post_info: {
        id: "43332", type: "MOVIE", title: "Wicker",
        release_date: "2025-01-01",
        rating: { sources: [{ title: "IMDb", value: 7.4 }] }
      }});
    }
    if (url.pathname.includes("/shows/shows/dynamic/")) {
      detailCalls++;
      return new Response("Not Found", { status: 404 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };

  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1);
    assert.equal(body.metas[0].name, "Wicker");
    assert.equal(body.metas[0].releaseInfo, "2025");
    assert.equal(body.metas[0].imdbRating, "7.4");
    assert.equal(detailCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native series catalog previews hydrate the release year from post_info", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/home") {
      return Response.json({ sections: [{
        id: "tv-show-year-alias", title: "Series",
        data: [{ id: "81235", type: "TV_SHOW", title: "Alias Year Series",
          style: { image: "https://img.test/series.jpg" } }]
      }] });
    }
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/home/section/tv-show-year-alias/more") {
      return Response.json({ results: [], pagination: { current_page: 1, total_pages: 1 } });
    }
    if (url.hostname === "cinema.albox.co") return new Response("Not Found", { status: 404 });
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/shows/dynamic/81235") {
      return Response.json({ post_info: {
        id: "81235", type: "SERIES", title: "Alias Year Series",
        release_date: "2022-01-01"
      }});
    }
    if (url.pathname.includes("/shows/shows/dynamic/")) {
      return new Response("Not Found", { status: 404 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/series/cinemabox-series-new.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 1);
    assert.equal(metas[0].releaseInfo, "2022");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("all eleven native CinemaBox home sections return items without bulk IMDb title searches", async () => {
  const originalFetch = globalThis.fetch;
  const sections = [
    ["Movies", "1001", "MOVIE", "Latest Film"],
    ["Series", "1002", "SERIES", "Latest Series"],
    ["Featured", "1003", "MOVIE", "Featured Film"],
    ["Trending Series", "1004", "SERIES", "Trending Series"],
    ["Movies Must See", "1005", "MOVIE", "Must See Film"],
    ["Shows You Must Watch", "1006", "SERIES", "Must Watch Series"],
    ["Anime", "1007", "SERIES", "Anime Series"],
    ["Top Anime", "1008", "SERIES", "Top Anime Series"],
    ["TV Shows", "1009", "SERIES", "TV Show"],
    ["Cartoon", "1010", "SERIES", "Cartoon Series"]
  ].map(([title, id, type, itemTitle]) => ({
    id: "section-" + id, title,
    pagination: { total_pages: 1 },
    data: [{ id, type, title: itemTitle }]
  }));
  const pageOneCalls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections } });
    if (url.pathname === "/api/v4/categories/39/shows/more") {
      return Response.json({ results: [
        { id: "1010", type: "SERIES", title: "Cartoon Series" }
      ], pagination: { current_page: 1, total_pages: 1 } });
    }
    if (url.pathname === "/api/v4/categories/47/shows/more") {
      return Response.json({ results: [
        { id: "1011", type: "MOVIE", title: "Cartoon Movie" }
      ], pagination: { current_page: 1, total_pages: 1 } });
    }
    const pageOne = url.pathname.match(/^\/api\/v4\/home\/section\/(section-\d+)\/more$/);
    if (pageOne) {
      if (url.hostname === "pucinema.albox.co") pageOneCalls.push(pageOne[1]);
      const section = sections.find(entry => entry.id === pageOne[1]);
      return Response.json({
        results: section.data,
        pagination: { current_page: 1, total_pages: 1 }
      });
    }
    const detail = url.pathname.match(/\/shows\/shows\/dynamic\/(\d+)$/);
    if (detail) {
      const section = sections.find(entry => entry.data[0].id === detail[1]);
      const item = section.data[0];
      return Response.json({ post_info: {
        id: item.id, type: item.type, title: item.title, release_date: "2025-01-01"
      }});
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      const match = url.pathname.match(/\/search=(.*)\.json$/);
      const title = match ? decodeURIComponent(match[1]) : "";
      return Response.json({ metas: [{
        id: "tt" + String(2000000 + sections.findIndex(section => section.data[0].title === title)),
        type: url.pathname.includes("/series/") ? "series" : "movie",
        name: title, releaseInfo: "2025"
      }]});
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };

  try {
    const manifest = await (await worker.fetch(new Request("https://example.test/manifest.json"))).json();
    const nativeIds = [
      "cinemabox-movies-new", "cinemabox-series-new", "cinemabox-featured-movies",
      "cinemabox-trending-series", "cinemabox-movies-must-see", "cinemabox-shows-must-watch",
      "cinemabox-anime", "cinemabox-top-anime", "cinemabox-tv-shows", "cinemabox-cartoon", "cinemabox-cartoon-movies"
    ];
    for (const id of nativeIds) {
      const catalog = manifest.catalogs.find(entry => entry.id === id);
      assert.ok(catalog, "missing native shelf " + id);
      const response = await worker.fetch(new Request(
        `https://example.test/catalog/${catalog.type}/${id}.json`
      ));
      assert.equal(response.status, 200, id);
      const body = await response.json();
      assert.equal(body.metas.length, 1, id);
      assert.ok(/^(?:tt\d{7,10}|tmdb:\d+|cbx_\w+)$/.test(body.metas[0].id), id);
      assert.equal(body.metas[0].type, catalog.type, id + " must not mix movie and series entries");
    }
    assert.equal(pageOneCalls.length, 10, "the ten native home shelves should request their real first page");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native home shelves fill the requested page from paginated CinemaBox results", async () => {
  const originalFetch = globalThis.fetch;
  const initialItems = Array.from({ length: 4 }, (_, index) => ({
    id: String(3000 + index), type: "MOVIE", title: "Preview Movie " + index,
    imdb_id: "tt" + String(3000000 + index)
  }));
  const nextItems = Array.from({ length: 20 }, (_, index) => ({
    id: String(4000 + index), type: "MOVIE", title: "Paged Movie " + index,
    imdb_id: "tt" + String(4000100 + index)
  }));
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "movies-section", title: "Movies", data: initialItems
    }] } });
    if (url.pathname === "/api/v4/home/section/movies-section/more") {
      return Response.json({ results: nextItems, pagination: { current_page: 2, total_pages: 2 } });
    }
    if (url.pathname.includes("/shows/shows/dynamic/")) {
      return new Response("not found", { status: 404 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 20, "should fill a complete Nuvio page");
    assert.ok(calls.includes("/api/v4/home/section/movies-section/more"),
      "should fetch the next CinemaBox page instead of returning only the home preview");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test("native shelves keep source items and skip expensive fallback title matching", async () => {
  const originalFetch = globalThis.fetch;
  const section = {
    id: "movies-section",
    title: "Movies",
    pagination: { total_pages: 1 },
    data: [
      { id: "11", type: "MOVIE", title: "Direct IMDb Film", imdb_id: "tt1234567", image: "https://img.test/one.jpg" },
      { id: "12", type: "MOVIE", title: "The Example Movie" }
    ]
  };
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [section] } });
    const detailId = url.pathname.includes("/shows/shows/dynamic/") ? url.pathname.split("/").pop() : "";
    if (detailId === "11") return new Response("detail unavailable", { status: 503 });
    if (detailId === "12") return Response.json({ post_info: {
      id: "12", type: "MOVIE", title: "The Example Movie", release_date: "2024-01-01"
    }});
    if (url.hostname === "v3-cinemeta.strem.io") return Response.json({ metas: [{
      id: "tt7654321", type: "movie", name: "Example Movie", releaseInfo: "2024"
    }]});
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.metas.map(meta => meta.id).sort(), ["cbx_12", "tt1234567"]);
    assert.equal(body.metas.find(meta => meta.id === "tt1234567").poster, "https://img.test/one.jpg");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("verified category, genre, and collection feeds use their native CinemaBox routes", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname === "/api/v4/categories/24/shows/more") {
      return Response.json({ results: [{ id: 501, show_type: "MOVIE", title: "Arabic Movie", year: 2026,
        style: { image: "https://img.test/arabic.jpg" }, imdb_id: "tt1234501" }],
        pagination: { current_page: 1, total_pages: 1 } });
    }
    if (url.pathname === "/api/v4/shows/genres/16/shows/more") {
      return Response.json({ results: [
        { id: 601, type: "MOVIE", title: "Horror Movie", imdb_id: "tt1234601" },
        { id: 602, type: "SERIES", title: "Horror Series", imdb_id: "tt1234602" }
      ], pagination: { current_page: 1, total_pages: 1 } });
    }
    if (url.pathname === "/api/v4/shows/collections/6/more") {
      return Response.json({ results: [{ id: 701, type: "MOVIE", title: "Marvel Movie",
        imdb_id: "tt1234701" }], pagination: { current_page: 1, total_pages: 1 },
        info: { title: "Marvel Studios" } });
    }
    if (url.pathname.includes("/shows/shows/dynamic/")) return new Response("details unavailable", { status: 503 });
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const manifest = await (await worker.fetch(new Request("https://example.test/manifest.json"))).json();
    const originalIds = [
      "cinemabox-movies-new", "cinemabox-series-new", "cinemabox-featured-movies",
      "cinemabox-trending-series", "cinemabox-movies-must-see", "cinemabox-shows-must-watch",
      "cinemabox-anime", "cinemabox-top-anime", "cinemabox-tv-shows", "cinemabox-cartoon"
    ];
    assert.deepEqual(manifest.catalogs.slice(0, 10).map(item => item.id), originalIds);
    assert.equal(manifest.catalogs.length, 50);

    for (const [type, id, expectedId, expectedPath] of [
      ["movie", "cinemabox-category-arabic-movies", "tt1234501", "/api/v4/categories/24/shows/more"],
      ["movie", "cinemabox-genre-horror-movies", "tt1234601", "/api/v4/shows/genres/16/shows/more"],
      ["series", "cinemabox-genre-horror-series", "tt1234602", "/api/v4/shows/genres/16/shows/more"],
      ["movie", "cinemabox-collection-marvel-movies", "tt1234701", "/api/v4/shows/collections/6/more"]
    ]) {
      const response = await worker.fetch(new Request(`https://example.test/catalog/${type}/${id}.json`));
      assert.equal(response.status, 200, id);
      const body = await response.json();
      assert.equal(body.metas[0]?.id, expectedId, id);
      assert.ok(calls.includes(expectedPath), "missing upstream route " + expectedPath);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("category catalogs recover sparse duplicate records from the secondary CinemaBox host", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/47/shows/more") {
      const rows = url.hostname === "pucinema.albox.co"
        ? [{ id: 4740, type: "MOVIE" }]
        : [{ id: 4740, type: "MOVIE", title: "Recovered Cartoon Movie", image: "https://img.test/recovered.jpg" }];
      return Response.json({ results: rows, pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-dubbed-animation-movies.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 1);
    assert.equal(metas[0].id, "cbx_4740");
    assert.equal(metas[0].name, "Recovered Cartoon Movie");
    assert.equal(metas[0].poster, "https://img.test/recovered.jpg");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("category catalogs do not let a same-ID series record hide a movie from the other host", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/47/shows/more") {
      const rows = url.hostname === "pucinema.albox.co"
        ? [{ id: 4741, type: "SERIES", title: "Same ID Series" }]
        : [{ id: 4741, type: "MOVIE", title: "Same ID Movie", imdb_id: "tt1474741" }];
      return Response.json({ results: rows, pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-dubbed-animation-movies.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.deepEqual(metas.map(item => item.id), ["tt1474741"]);
    assert.equal(metas[0].name, "Same ID Movie");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("category catalogs merge unique items from both CinemaBox API hosts", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.hostname);
    if (url.pathname === "/api/v4/categories/47/shows/more") {
      const rows = url.hostname === "pucinema.albox.co"
        ? [
            { id: 4701, type: "MOVIE", title: "Dubbed Cartoon A", imdb_id: "tt1470001" },
            { id: 4702, type: "MOVIE", title: "Dubbed Cartoon B", imdb_id: "tt1470002" }
          ]
        : [
            { id: 4702, type: "MOVIE", title: "Dubbed Cartoon B duplicate", imdb_id: "tt1470002" },
            { id: 4703, type: "MOVIE", title: "Dubbed Cartoon C", imdb_id: "tt1470003" }
          ];
      return Response.json({ results: rows, pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-dubbed-animation-movies.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.deepEqual(metas.map(item => item.id), ["tt1470001", "tt1470002", "tt1470003"]);
    assert.ok(calls.includes("pucinema.albox.co"));
    assert.ok(calls.includes("cinema.albox.co"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native home shelves merge unique page items from both CinemaBox API hosts", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.hostname + url.pathname);
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/home") {
      return Response.json({ Discover: { sections: [{
        id: "multi-host-home", title: "Movies", data: [
          { id: 4801, type: "MOVIE", title: "Home Movie A" }
        ]
      }] } });
    }
    if (url.pathname === "/api/v4/home/section/multi-host-home/more") {
      const rows = url.hostname === "pucinema.albox.co"
        ? [
            { id: 4801, type: "MOVIE", title: "Home Movie A" },
            { id: 4802, type: "MOVIE", title: "Home Movie B" }
          ]
        : [
            { id: 4802, type: "MOVIE", title: "Home Movie B duplicate" },
            { id: 4803, type: "MOVIE", title: "Home Movie C" }
          ];
      return Response.json({ results: rows, pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.deepEqual(metas.map(item => item.id), ["cbx_4801", "cbx_4802", "cbx_4803"]);
    assert.ok(calls.includes("pucinema.albox.co/api/v4/home/section/multi-host-home/more"));
    assert.ok(calls.includes("cinema.albox.co/api/v4/home/section/multi-host-home/more"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("CinemaBox category catalog coverage includes all 26 verified categories and separates mixed feeds", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname === "/api/v4/categories/41/shows/more") {
      return Response.json({
        results: [
          { id: 941, type: "MOVIE", title: "Talk Show Film", imdb_id: "tt1234941" },
          { id: 942, type: "SERIES", title: "Talk Show Series", imdb_id: "tt1234942" }
        ],
        pagination: { current_page: 1, total_pages: 1 }
      });
    }
    if (url.pathname.includes("/shows/shows/dynamic/")) {
      return new Response("details unavailable", { status: 503 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const manifest = await (await worker.fetch(
      new Request("https://example.test/manifest.json")
    )).json();
    const categoryCatalogs = manifest.catalogs.filter(item =>
      item.id.startsWith("cinemabox-category-"));
    assert.equal(categoryCatalogs.length, 33);
    const cases = [
      ["movie", "cinemabox-category-talk-shows-movies", "tt1234941"],
      ["series", "cinemabox-category-talk-shows-series", "tt1234942"]
    ];
    for (const [type, id, expectedId] of cases) {
      const response = await worker.fetch(new Request(
        `https://example.test/catalog/${type}/${id}.json`
      ));
      assert.equal(response.status, 200, id);
      const body = await response.json();
      assert.deepEqual(body.metas.map(meta => meta.id), [expectedId]);
    }
    assert.ok(calls.includes("/api/v4/categories/41/shows/more"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mixed category catalogs fill Nuvio pages across CinemaBox source pages without losing results", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = {
    default: {
      match: async request => cache.get(request.url)?.clone() || null,
      put: async (request, response) => { cache.set(request.url, response.clone()); }
    }
  };
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/41/shows/more") {
      const page = Number(url.searchParams.get("page_number"));
      const items = page === 1
        ? [
            ...Array.from({ length: 10 }, (_, i) => ({
              id: 4100 + i, type: "MOVIE", title: "Talk Movie " + i,
              imdb_id: "tt123410" + String(i).padStart(2, "0")
            })),
            ...Array.from({ length: 10 }, (_, i) => ({
              id: 4200 + i, type: "SERIES", title: "Talk Series " + i,
              imdb_id: "tt123420" + String(i).padStart(2, "0")
            }))
          ]
        : Array.from({ length: 20 }, (_, i) => ({
            id: 4300 + i, type: "MOVIE", title: "Second Page Movie " + i,
            imdb_id: "tt123430" + String(i).padStart(2, "0")
          }));
      return Response.json({
        results: items,
        pagination: { current_page: page, total_pages: 2 }
      });
    }
    if (url.pathname.includes("/shows/shows/dynamic/")) {
      return new Response("details unavailable", { status: 503 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const first = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-talk-shows-movies.json"
    ));
    assert.equal(first.status, 200);
    const firstMetas = (await first.json()).metas;
    assert.equal(firstMetas.length, 30, "all unique movie items across both source pages should be returned");
    assert.equal(new Set(firstMetas.map(meta => meta.id)).size, 30);
    assert.ok(firstMetas.some(meta => meta.id === "tt12341000"));
    assert.ok(firstMetas.some(meta => meta.id === "tt12343009"));

    const second = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-talk-shows-movies.json?skip=100"
    ));
    assert.equal(second.status, 200);
    const secondMetas = (await second.json()).metas;
    assert.equal(secondMetas.length, 0);
    assert.equal(secondMetas.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});


test("category catalogs continue when CinemaBox caps page_size below the requested 25 rows", async () => {
  const originalFetch = globalThis.fetch;
  const requestedPages = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/39/shows/more") {
      const page = Number(url.searchParams.get("page_number"));
      if (url.hostname === "pucinema.albox.co") if (url.hostname === "pucinema.albox.co") requestedPages.push(page);
      if (page > 3) return Response.json({ results: [] });
      const movies = Array.from({ length: 3 }, (_, index) => ({
        id: 39000 + page * 10 + index, type: "MOVIE",
        title: "Cartoon Movie " + page + " " + index,
        release_date: "2025-01-01",
        imdb_id: "tt" + String(3900000 + page * 10 + index)
      }));
      const series = Array.from({ length: 17 }, (_, index) => ({
        id: 39100 + page * 100 + index, type: "SERIES",
        title: "Cartoon Series " + page + " " + index,
        release_date: "2025-01-01"
      }));
      return Response.json({ results: [...movies, ...series] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-cartoon-movies.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 9);
    assert.deepEqual(requestedPages, [1, 2, 3, 4]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sparse mixed categories resume from the cached Nuvio skip continuation", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = {
    default: {
      match: async request => cache.get(request.url)?.clone() || null,
      put: async (request, response) => { cache.set(request.url, response.clone()); }
    }
  };
  const requestedPages = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/39/shows/more") {
      const page = Number(url.searchParams.get("page_number"));
      if (url.hostname === "pucinema.albox.co") requestedPages.push(page);
      const items = [
        { id: 39000 + page, type: "MOVIE", title: "Cartoon Movie " + page,
          imdb_id: "tt123390" + String(page).padStart(2, "0") },
        ...Array.from({ length: 24 }, (_, i) => ({
          id: 39100 + page * 100 + i, type: "SERIES",
          title: "Cartoon Series " + page + " " + i
        }))
      ];
      return Response.json({
        results: items,
        pagination: { current_page: page, total_pages: 13 }
      });
    }
    if (url.pathname.includes("/shows/shows/dynamic/")) {
      return new Response("details unavailable", { status: 503 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const first = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-cartoon-movies.json"
    ));
    assert.equal(first.status, 200);
    const firstMetas = (await first.json()).metas;
    assert.equal(firstMetas.length, 13);
    assert.deepEqual(requestedPages, Array.from({ length: 13 }, (_, i) => i + 1));
    const continuationKeys = [...cache.keys()].filter(key => key.includes("/__internal/shelf-state/"));
    assert.ok(continuationKeys.some(key => key.endsWith("/13")),
      "continuation must be keyed by skip plus the exact returned metas count");
    assert.ok(!continuationKeys.some(key => key.endsWith("/100")),
      "do not create a false fixed-page-size cursor for Nuvio");

    const second = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-cartoon-movies.json?skip=13"
    ));
    assert.equal(second.status, 200);
    const secondMetas = (await second.json()).metas;
    assert.equal(secondMetas.length, 0);
    assert.deepEqual(requestedPages, Array.from({ length: 13 }, (_, i) => i + 1),
      "the cached continuation should avoid replaying completed source pages");
    assert.equal(new Set(firstMetas.map(meta => meta.id)).size, 13);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

test("sparse category pagination reconstructs Nuvio skip when continuation cache is missing", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  const requestedPages = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/39/shows/more") {
      const page = Number(url.searchParams.get("page_number"));
      if (url.hostname === "pucinema.albox.co") requestedPages.push(page);
      return Response.json({
        results: [
          { id: 49000 + page, type: "MOVIE", title: "Cartoon Movie " + page,
            imdb_id: "tt123490" + String(page).padStart(2, "0") },
          ...Array.from({ length: 24 }, (_, i) => ({
            id: 49100 + page * 100 + i, type: "SERIES",
            title: "Cartoon Series " + page + " " + i
          }))
        ],
        pagination: { current_page: page, total_pages: 13 }
      });
    }
    if (url.pathname.includes("/shows/shows/dynamic/")) {
      return new Response("details unavailable", { status: 503 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-cartoon-movies.json?skip=12"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 1);
    assert.equal(metas[0].id, "tt12349013");
    assert.deepEqual(requestedPages, Array.from({ length: 13 }, (_, i) => i + 1));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

test("curated genre catalogs use verified CinemaBox genre IDs and split mixed source results by media type", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    const pathParts = url.pathname.split("/");
    if (pathParts[3] === "shows" && pathParts[4] === "genres" &&
        pathParts[6] === "shows" && pathParts[7] === "more") {
      const id = pathParts[5];
      return Response.json({
        results: [
          { id: 801, type: "MOVIE", title: "Genre Movie " + id, imdb_id: "tt1234801" },
          { id: 802, type: "SERIES", title: "Genre Series " + id, imdb_id: "tt1234802" }
        ],
        pagination: { current_page: 1, total_pages: 1 }
      });
    }
    if (url.pathname.includes("/shows/shows/dynamic/")) {
      return new Response("details unavailable", { status: 503 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const cases = [
      ["movie", "horror-movies", 16, "tt1234801"],
      ["series", "horror-series", 16, "tt1234802"],
      ["series", "magic-series", 39, "tt1234802"],
      ["movie", "sci-fi-movies", 6, "tt1234801"],
      ["series", "suspense-series", 118, "tt1234802"]
    ];
    for (const [type, id, genreId, expectedId] of cases) {
      const response = await worker.fetch(new Request(
        `https://example.test/catalog/${type}/${id}.json`
      ));
      assert.equal(response.status, 200, id);
      const body = await response.json();
      assert.equal(body.metas.length, 1, id);
      assert.equal(body.metas[0].id, expectedId, id);
      assert.ok(calls.includes(`/api/v4/shows/genres/${genreId}/shows/more`),
        "missing verified genre route " + genreId);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("catalog upstream failures are visible as 502 and are not disguised as empty success", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("CinemaBox upstream offline"); };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.error, "upstream_unavailable");
    assert.match(body.message, /upstream offline/);
    assert.equal(response.headers.get("cache-control"), "no-store");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("curated feeds stay callable without becoming extra Nuvio home shelves", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("mock upstream offline"); };
  try {
    const manifest = await (await worker.fetch(new Request("https://example.test/manifest.json"))).json();
    assert.ok(manifest.catalogs.some(catalog => catalog.id === "cinemabox-movies-new"));
    assert.ok(manifest.catalogs.some(catalog => catalog.id === "cinemabox-series-new"));
    for (const [type, id] of [
      ["movie", "latest-movies"], ["series", "latest-series"],
      ["movie", "marvel-movies"], ["series", "netflix-series"], ["series", "hbo-series"],
      ["movie", "horror-movies"], ["series", "magic-series"]
    ]) {
      assert.ok(!manifest.catalogs.some(catalog => catalog.id === id),
        id + " must not be a main-screen shelf");
      const response = await worker.fetch(new Request(
        `https://example.test/catalog/${type}/${id}.json`
      ));
      assert.equal(response.status, 502, id);
      assert.equal((await response.json()).error, "upstream_unavailable");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("unmatched source items remain visible with CinemaBox source IDs", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "movies-section", title: "Movies", pagination: { total_pages: 1 },
      data: [{ id: "777", type: "MOVIE", title: "Source Only Film", image: "https://img.test/source-only.jpg" }]
    }] }});
    if (url.pathname.includes("/shows/shows/dynamic/")) return new Response("details unavailable", { status: 503 });
    if (url.hostname === "v3-cinemeta.strem.io") return Response.json({ metas: [] });
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1, "the home shelf item must remain visible");
    assert.equal(body.metas[0].id, "cbx_777");
    assert.equal(body.metas[0].name, "Source Only Film");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native catalogs preserve direct TMDB IDs in Nuvio-compatible format", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "movies-section", title: "Movies", pagination: { total_pages: 1 },
      data: [{ id: "778", type: "MOVIE", title: "TMDB Film", tmdb_id: 603 }]
    }] }});
    if (url.pathname.includes("/shows/shows/dynamic/")) return new Response("details unavailable", { status: 503 });
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1);
    assert.equal(body.metas[0].id, "tmdb:603");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("unknown routes return 404", async () => {
  const response = await worker.fetch(new Request("https://example.test/not-a-route"));
  assert.equal(response.status, 404);
});

test("Pages Function forwards Nuvio manifest requests to the worker", async () => {
  const request = new Request("https://example.pages.dev/manifest.json");
  const response = await onRequest({ request });
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.equal(manifest.name, "CinemaBox Library");
  assert.equal(manifest.catalogs.length, 50);
});


test("short home preview shelves continue through the section pagination endpoint", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = {
    default: {
      match: async request => cache.get(request.url)?.clone() || null,
      put: async (request, response) => { cache.set(request.url, response.clone()); }
    }
  };

  const makeItems = (start, count) => Array.from({ length: count }, (_, index) => {
    const id = String(start + index);
    return {
      id, type: "MOVIE", title: "Pagination Film " + id,
      imdb_id: "tt" + String(8000000 + Number(id)),
      image: "https://img.test/" + id + ".jpg"
    };
  });
  const firstPage = makeItems(100, 11);
  const secondPage = makeItems(200, 20);
  let moreCalls = 0;
  let pageOneCalls = 0;

  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") {
      return Response.json({ Discover: { sections: [{
        id: 104, title: "Movies", linker: { type: "SUBCATEGORIES", id: 18 },
        data: firstPage
      }] } });
    }
    if (url.pathname === "/api/v4/home/section/104/more") {
      const page = Number(url.searchParams.get("page_number") || 1);
      if (page === 1) {
        if (url.hostname === "pucinema.albox.co") pageOneCalls++;
        return Response.json({
          results: firstPage,
          pagination: { current_page: 1, total_pages: 2 }
        });
      }
      if (url.hostname === "pucinema.albox.co") moreCalls++;
      return Response.json({
        results: secondPage,
        pagination: { current_page: 2, total_pages: 2 }
      });
    }
    const detail = url.pathname.match(/\/shows\/shows\/dynamic\/(\d+)$/);
    if (detail) {
      const item = [...firstPage, ...secondPage].find(row => row.id === detail[1]);
      return Response.json({ post_info: {
        id: item.id, type: item.type, title: item.title,
        imdb_id: item.imdb_id, image: item.image
      } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };

  try {
    const firstResponse = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(firstResponse.status, 200);
    const firstBody = await firstResponse.json();
    assert.equal(firstBody.metas.length, 31);

    const secondResponse = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json?skip=31"
    ));
    assert.equal(secondResponse.status, 200);
    const secondBody = await secondResponse.json();
    assert.equal(secondBody.metas.length, 0);
    assert.equal(pageOneCalls, 1, "the continuation cache should avoid refetching the first source page");
    assert.equal(moreCalls, 1, "the continuation cache should avoid replaying completed source pages");
    assert.equal(firstBody.metas.at(-1).id, "tt8000219");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});


test("IMDb metadata route accepts valid tt identifiers and returns Cinemeta metadata", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/meta/movie/tt0133093.json");
    return Response.json({ meta: { id: "tt0133093", type: "movie", name: "The Matrix" } });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/movie/tt0133093.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.meta.id, "tt0133093");
    assert.equal(body.meta.name, "The Matrix");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("TMDB metadata resource resolves cached movie and series catalog records", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const records = [
    { id: "101", type: "MOVIE", title: "TMDB Movie", tmdb_id: 603, imdb_id: "tt0133093", image: "https://img.test/movie.jpg", description: "Movie details", runtime: "2h 10min", director: [], directors: ["Director One"], writer: ["Writer One"], cast: [], actors: [{ name: "Actor One", character: "Hero", profile_image: "https://online01.albox.co/shows/actor-one.jpg" }], country: [], countries: [{ english_name: "USA" }], language: [], languages: [{ value: "English" }], age_rating: "PG-13" },
    { id: "202", type: "TV", title: "TMDB Series", tmdb_id: 1399, imdb_id: "tt0944947", image: "https://img.test/series.jpg", description: "Series details",
      sections: [{ section_type: "seasons", title: "Seasons", data: [{ id: 6138, type: "season", title: "1" }] }] }
  ];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "v3-cinemeta.strem.io" && url.pathname.startsWith("/meta/")) {
      const [, , type, imdbId] = url.pathname.split("/");
      return Response.json({ meta: {
        id: imdbId.replace(/\.json$/, ""), type, name: "Cinemeta Fallback Title",
        poster: "https://img.test/cinemeta-fallback-poster.jpg",
        background: "https://img.test/cinemeta-fallback-background.jpg"
      }});
    }
    const detail = url.pathname.match(/\/shows\/shows\/dynamic\/(\d+)$/);
    if (detail) {
      const record = records.find(item => item.id === detail[1]);
      if (record) {
        if (record.type === "TV") return Response.json({ post_info: record, sections: record.sections });
        return Response.json({ post_info: record });
      }
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6138") return Response.json({ episodes: [
      { id: 501, episode_number: 1, title: "Episode 01", image: "https://cdn6.albox.co/episode-1.jpg", videos: [{ url: "https://stream.invalid/one.m3u8" }] },
      { id: 502, episode_number: 2, title: "Episode 02", videos: [{ url: "https://stream.invalid/two.m3u8" }] }
    ] });
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    for (const [type, record] of [["movie", records[0]], ["series", records[1]]]) {
      const key = new Request("https://example.test/__internal/external-meta/1.4.56/" + type + "/ar/US/tmdb%3A" + record.tmdb_id);
      await globalThis.caches.default.put(key, Response.json({ ...record, _cinemaboxDetails: false, _cinemaboxSourceId: record.id }));
      const response = await worker.fetch(new Request("https://example.test/meta/" + type + "/tmdb:" + record.tmdb_id + ".json"));
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.meta.id, "tmdb:" + record.tmdb_id);
      assert.equal(body.meta.type, type);
      assert.equal(body.meta.name, record.title);
      assert.equal(body.meta.description, record.description);
      assert.equal(body.meta.name, record.title, "CinemaBox title remains authoritative");
      assert.equal(body.meta.background, "https://img.test/cinemeta-fallback-background.jpg");
      if (type === "movie") {
        assert.equal(body.meta.poster, "https://img.test/movie.jpg", "CinemaBox artwork remains authoritative");
        assert.equal(body.meta.runtime, "2h 10min");
        assert.deepEqual(body.meta.director, ["Director One"]);
        assert.deepEqual(body.meta.writer, ["Writer One"]);
        assert.deepEqual(body.meta.cast, ["Actor One"]);
        const actorPhoto = new URL(body.meta.app_extras.cast[0].photo);
        assert.equal(actorPhoto.pathname, "/_image",
          "CinemaBox cast profile artwork should use the image proxy");
        assert.equal(actorPhoto.searchParams.get("url"),
          "https://online01.albox.co/shows/actor-one.jpg");
        assert.deepEqual(body.meta.app_extras.cast, [{
          name: "Actor One", character: "Hero",
          photo: body.meta.app_extras.cast[0].photo
        }]);
        assert.equal(body.meta.country, "USA");
        assert.equal(body.meta.language, "English");
        assert.equal(body.meta.ageRating, "PG-13");
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});


test("CinemaBox metadata fills missing fields from Cinemeta without replacing source values", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.hostname + url.pathname);
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/shows/dynamic/18890") {
      return Response.json({ post_info: {
        id: "18890", type: "MOVIE", title: "CinemaBox Original Title",
        imdb_id: "tt0133093", description: "CinemaBox description",
        genres: ["Action"], imdb_rating: 8.6, 
      }});
    }
    if (url.hostname === "v3-cinemeta.strem.io" &&
        url.pathname === "/meta/movie/tt0133093.json") {
      return Response.json({ meta: {
        id: "tt0133093", type: "movie", name: "Cinemeta Alternate Title",
        poster: "https://img.test/cinemeta-poster.jpg",
        background: "https://img.test/cinemeta-background.jpg",
        description: "Cinemeta description", imdbRating: "8.7",
        director: ["Director From Cinemeta"], genres: ["Action", "Sci-Fi"],
         trailers: [{ id: "trailer-1", key: "AbCdEf12345", site: "YouTube", type: "Trailer" }],
         links: [{ name: "IMDb", category: "imdb", url: "https://www.imdb.com/title/tt0133093/" }]
      }});
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/movie/cbx_18890.json"
    ));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.id, "cbx_18890");
    assert.equal(meta.type, "movie");
    assert.equal(meta.name, "CinemaBox Original Title");
    assert.equal(meta.description, "CinemaBox description");
    assert.equal(meta.imdbRating, "8.6");
    assert.equal(meta.poster, "https://img.test/cinemeta-poster.jpg");
    assert.equal(meta.background, "https://img.test/cinemeta-background.jpg");
    assert.deepEqual(meta.director, ["Director From Cinemeta"]);
    assert.deepEqual(meta.genres, ["Action"]);
     assert.deepEqual(meta.trailers, [{
       id: "trailer-1", key: "AbCdEf12345", site: "YouTube", type: "Trailer"
     }], "supported trailer metadata should be filled from Cinemeta");
     assert.deepEqual(meta.links, [{
       name: "IMDb", category: "imdb",
       url: "https://www.imdb.com/title/tt0133093/"
     }], "supported metadata links should be filled from Cinemeta");
    assert.ok(calls.includes("v3-cinemeta.strem.io/meta/movie/tt0133093.json"));

    const repeatedResponse = await worker.fetch(new Request(
      "https://example.test/meta/movie/cbx_18890.json"
    ));
    assert.equal(repeatedResponse.status, 200);
    const repeatedMeta = (await repeatedResponse.json()).meta;
    assert.equal(repeatedMeta.poster, "https://img.test/cinemeta-poster.jpg");
    assert.equal(
      calls.filter(call => call === "v3-cinemeta.strem.io/meta/movie/tt0133093.json").length,
      1,
      "Cinemeta metadata should be served from the internal cache on repeat requests"
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("CinemaBox full metadata preserves catalog-supported artwork and detail aliases", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/shows/dynamic/18889") {
      return Response.json({ post_info: {
        id: "18889", type: "MOVIE", title: "Metadata Alias Movie",
        image_url: "https://img.test/poster.jpg",
        banner: "https://img.test/banner.jpg",
        landscape_poster: "https://img.test/landscape.jpg",
        logo: "https://img.test/logo.png",
        poster_shape: "landscape",
        overview: "Description from overview",
        released: "2023-04-05",
        duration: 104,
        imdb_rating: 8.7,
        content_rating: "PG-13",
        country: [{ english_name: "United States" }],
        language: [{ value: "English" }],
        genres: [{ name: "Drama" }, { name: "Mystery" }],
        trailers: [{ id: "cbx-trailer", key: "CinemaBoxKey123", site: "YouTube", type: "Trailer" }],
        links: [{ name: "CinemaBox IMDb", category: "imdb", url: "https://www.imdb.com/title/tt7654321/" }],
        behaviorHints: { hasScheduledVideos: true, defaultVideoId: "cbx_18889:1:1" }
      }});
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/movie/cbx_18889.json"
    ));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.name, "Metadata Alias Movie");
    assert.equal(meta.poster, "https://img.test/poster.jpg");
    assert.equal(meta.background, "https://img.test/banner.jpg");
    assert.equal(meta.landscapePoster, "https://img.test/landscape.jpg");
    assert.equal(meta.logo, "https://img.test/logo.png");
    assert.equal(meta.posterShape, "landscape");
    assert.equal(meta.description, "Description from overview");
    assert.equal(meta.releaseInfo, "2023",
      "the year should be derived from the released date alias");
    assert.equal(meta.released, "2023-04-05");
    assert.equal(meta.ageRating, "PG-13",
      "content_rating should map to the Nuvio ageRating field");
    assert.equal(meta.runtime, "104");
    assert.equal(meta.imdbRating, "8.7");
    assert.equal(meta.country, "United States",
      "structured country objects should resolve their english_name");
    assert.equal(meta.language, "English",
      "structured language objects should resolve their value");
    assert.deepEqual(meta.genres, ["Drama", "Mystery"]);
     assert.deepEqual(meta.trailers, [{
       id: "cbx-trailer", key: "CinemaBoxKey123", site: "YouTube", type: "Trailer"
     }], "CinemaBox trailers should be preserved for Nuvio");
     assert.deepEqual(meta.links, [{
       name: "CinemaBox IMDb", category: "imdb",
       url: "https://www.imdb.com/title/tt7654321/"
     }], "CinemaBox metadata links should be preserved for Nuvio");
     assert.deepEqual(meta.behaviorHints, {
       hasScheduledVideos: true, defaultVideoId: "cbx_18889:1:1"
     }, "Nuvio behavior hints should be preserved from CinemaBox");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("IMDb IDs from CinemaBox catalogs resolve native CinemaBox seasons and episodes", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") {
      return Response.json({ Discover: { sections: [{
        id: 108, title: "Cartoon", data: [{
          id: 17950, type: "SERIES", title: "Native Cartoon",
          imdb_id: "tt7654321", year: "2024"
        }]
      }] } });
    }
    if (url.pathname === "/api/v4/home/section/108/more") {
      return Response.json({
        results: [{ id: 17950, type: "SERIES", title: "Native Cartoon", imdb_id: "tt7654321", year: "2024" }],
        pagination: { current_page: 1, total_pages: 1 }
      });
    }
    if (url.pathname === "/api/v4/shows/shows/dynamic/17950") {
      return Response.json({
        post_info: { id: "17950", type: "SERIES", title: "Native Cartoon", imdb_id: "tt7654321" },
        sections: [{ title: "Seasons", section_type: "seasons", data: [
          { id: 6138, card_type: "seasonPoster", title: "1", season_number: 1 }
        ] }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6138") {
      return Response.json({ episodes: [
        { id: 146037, episode_number: 1, title: "Episode 01" },
        { id: 146038, episode_number: 2, title: "Episode 02" }
      ] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const catalogResponse = await worker.fetch(new Request(
      "https://example.test/catalog/series/cinemabox-cartoon.json"
    ));
    assert.equal(catalogResponse.status, 200);
    const catalog = await catalogResponse.json();
    assert.equal(catalog.metas[0].id, "tt7654321");
    const metaResponse = await worker.fetch(new Request(
      "https://example.test/meta/series/tt7654321.json"
    ));
    assert.equal(metaResponse.status, 200);
    const meta = (await metaResponse.json()).meta;
    assert.equal(meta.name, "Native Cartoon");
    assert.deepEqual(meta.videos.map(video => [video.season, video.episode]), [[1, 1], [1, 2]]);
    assert.equal(meta.videos[0].id, "tt7654321:1:1");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("series metadata resolves seasons into Nuvio videos without exposing playback URLs", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.href);
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/shows/shows/dynamic/17950") {
      return Response.json({
        post_info: { id: "17950", type: "SERIES", title: "الدبور", current_season_id: 6138 },
        sections: [{ section_type: "normalPoster", title: "Season cards", data: [
          { id: 6138, card_type: "seasonPoster", title: "1" },
          { id: 6139, card_type: "seasonPoster", title: "2" }
        ] }]
      });
    }
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/shows/seasons/player/6138") {
      return Response.json({ episodes: [
        { id: 146037, episode_number: 1, title: "Episode 01.TS.mp4", image: "https://cdn6.albox.co/one.jpg", videos: [{ url: "https://stream.invalid/secret.m3u8" }] },
        { id: 146038, episode_number: 2, title: "Episode 02.TS.mp4", videos: [{ url: "https://stream.invalid/secret2.m3u8" }] }
      ] });
    }
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/shows/seasons/player/6139") {
      return Response.json({ episodes: [{ id: 146071, episode_number: 1, title: "Episode 01.TS.mp4" }] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const cacheKey = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/17950");
    await globalThis.caches.default.put(cacheKey, Response.json({
      id: "17950", type: "SERIES", title: "الدبور", _cinemaboxDetails: true,
      _cinemaboxSeriesVideos: false, _cinemaboxSourceId: "17950"
    }));
    const response = await worker.fetch(new Request("https://example.test/meta/series/cbx_17950.json"));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.videos.length, 3);
    assert.deepEqual(meta.videos.map(video => [video.season, video.episode]), [[1, 1], [1, 2], [2, 1]]);
    assert.equal(meta.videos[0].id, "cbx_17950:1:1");
    assert.equal(meta.videos[2].id, "cbx_17950:2:1");
    assert.equal(meta.videos[0].thumbnail, "https://cdn6.albox.co/one.jpg");
    assert.ok(!JSON.stringify(meta).includes("stream.invalid"));
    assert.ok(calls.some(url => url.includes("pucinema.albox.co")));
    assert.ok(calls.some(url => new URL(url).hostname === "cinema.albox.co"), "the alternate host should be checked so additional seasons are not missed");
    const saved = await (await globalThis.caches.default.match(cacheKey)).json();
    assert.equal(saved._cinemaboxSeriesVideos, true);
    assert.equal(saved._cinemaboxEpisodes.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("series metadata merges partial episode lists from both API hosts", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.hostname + url.pathname);
    if (url.pathname === "/api/v4/shows/shows/dynamic/17952") {
      return Response.json({
        post_info: { id: "17952", type: "SERIES", title: "Host Merge Test" },
        sections: [{ section_type: "seasons", title: "Seasons", data: [
          { id: 6301, type: "season", title: "Season 1", season_number: 1 }
        ] }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6301") {
      if (url.hostname === "pucinema.albox.co") {
        return Response.json({ episodes: [
          { id: 63011, episode_number: 1, title: "Episode 1" }
        ] });
      }
      return Response.json({ episodes: [
        { id: 63011, episode_number: 1, title: "Episode 1", image: "https://cdn6.albox.co/enriched-episode-1.jpg", description: "Filled by alternate host" },
        { id: 63012, episode_number: 2, title: "Episode 2" }
      ] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const cacheKey = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/17952");
    await globalThis.caches.default.put(cacheKey, Response.json({
      id: "17952", type: "SERIES", title: "Host Merge Test",
      _cinemaboxDetails: true, _cinemaboxSeriesVideos: false,
      _cinemaboxSourceId: "17952"
    }));
    const response = await worker.fetch(new Request(
      "https://example.test/meta/series/cbx_17952.json"
    ));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.deepEqual(meta.videos.map(video => [video.season, video.episode]), [[1, 1], [1, 2]]);
    assert.equal(meta.videos[0].thumbnail, "https://cdn6.albox.co/enriched-episode-1.jpg");
    assert.equal(meta.videos[0].overview, "Filled by alternate host");
    assert.ok(calls.includes("pucinema.albox.co/api/v4/shows/seasons/player/6301"));
    assert.ok(calls.includes("cinema.albox.co/api/v4/shows/seasons/player/6301"));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("series metadata merges season cards from the alternate host when published", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const observedHeaders = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    observedHeaders.push(new Headers(init.headers));
    if (url.pathname === "/api/v4/shows/shows/dynamic/17950") {
      if (url.hostname === "pucinema.albox.co") {
        return Response.json({
          post_info: { id: "17950", type: "SERIES", title: "الدبور", current_season_id: 6138 },
          sections: [{ title: "مقترحات", section_type: "normalPoster", data: [] }]
        });
      }
      return Response.json({
        post_info: { id: "17950", type: "SERIES", title: "الدبور", current_season_id: 6138 },
        sections: [{ title: "المواسم", section_type: "normalPoster", data: [
          { id: 6138, title: "1", card_type: "seasonPoster" },
          { id: 6139, title: "2", card_type: "seasonPoster" }
        ] }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6138") {
      return Response.json({ episodes: Array.from({ length: 34 }, (_, index) => ({
        id: 146037 + index, episode_number: index + 1,
        title: "Season 1 Episode " + (index + 1)
      })) });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6139") {
      return Response.json({ episodes: Array.from({ length: 35 }, (_, index) => ({
        id: 146071 + index, episode_number: index + 1,
        title: "Season 2 Episode " + (index + 1)
      })) });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const cacheKey = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/17950");
    await globalThis.caches.default.put(cacheKey, Response.json({
      id: "17950", type: "SERIES", title: "الدبور", _cinemaboxDetails: true,
      _cinemaboxSeriesVideos: false, _cinemaboxSourceId: "17950"
    }));
    const response = await worker.fetch(new Request(
      "https://example.test/meta/series/cbx_17950.json"
    ));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.videos.length, 69);
    assert.equal(meta.videos.filter(video => video.season === 1).length, 34);
    assert.equal(meta.videos.filter(video => video.season === 2).length, 35);
    assert.ok(observedHeaders.length > 0);
    for (const headers of observedHeaders) {
      assert.equal(headers.get("app-version"), "4.6.12");
      assert.equal(headers.get("device-id"), "cinemabox-library");
      assert.equal(headers.get("device-store"), "googleplay");
      assert.equal(headers.get("x-local-before"), "false");
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("series metadata returns every episode across all published seasons", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/shows/shows/dynamic/17950") {
      return Response.json({
        post_info: { id: "17950", type: "SERIES", title: "الدبور", current_season_id: 6138 },
        sections: [{ section_type: "normalPoster", title: "Season cards", data: [
          { id: 6138, card_type: "seasonPoster", title: "1", season_number: 1 },
          { id: 6139, card_type: "seasonPoster", title: "2", season_number: 2 }
        ] }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6138") {
      return Response.json({ episodes: Array.from({ length: 34 }, (_, index) => ({
        id: 146037 + index, episode_number: index + 1,
        title: "Season 1 Episode " + (index + 1)
      })) });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6139") {
      return Response.json({ episodes: Array.from({ length: 35 }, (_, index) => ({
        id: 146071 + index, episode_number: index + 1,
        title: "Season 2 Episode " + (index + 1)
      })) });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const cacheKey = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/17950");
    await globalThis.caches.default.put(cacheKey, Response.json({
      id: "17950", type: "SERIES", title: "الدبور", _cinemaboxDetails: true,
      _cinemaboxSeriesVideos: false, _cinemaboxSourceId: "17950"
    }));
    const response = await worker.fetch(new Request(
      "https://example.test/meta/series/cbx_17950.json"
    ));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.videos.length, 69);
    assert.equal(meta.videos.filter(video => video.season === 1).length, 34);
    assert.equal(meta.videos.filter(video => video.season === 2).length, 35);
    assert.deepEqual(
      [meta.videos[0].episode, meta.videos[33].episode, meta.videos[34].episode, meta.videos[68].episode],
      [1, 34, 1, 35]
    );
    assert.equal(meta.videos[68].id, "cbx_17950:2:35");
    const saved = await (await globalThis.caches.default.match(cacheKey)).json();
    assert.equal(saved._cinemaboxSeriesVideos, true);
    assert.equal(saved._cinemaboxEpisodes.length, 69);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("series metadata stays incomplete when a listed season has no episode response", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.href);
    if (url.pathname === "/api/v4/shows/shows/dynamic/17951" && !url.searchParams.has("season_id")) {
      return Response.json({
        post_info: { id: "17951", type: "SERIES", title: "Incomplete Season Test" },
        sections: [{ section_type: "normalPoster", title: "Seasons", data: [
          { id: 6201, card_type: "seasonPoster", title: "1", season_number: 1 },
          { id: 6202, card_type: "seasonPoster", title: "2", season_number: 2 }
        ] }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6201") {
      return Response.json({ episodes: [
        { id: 62011, episode_number: 1, title: "Episode 01" }
      ] });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6202") {
      return Response.json({ episodes: [] });
    }
    if (url.pathname === "/api/v4/shows/shows/dynamic/17951" && url.searchParams.has("season_id")) {
      return Response.json({
        post_info: { id: "17951", type: "SERIES", title: "Incomplete Season Test" },
        episodes: []
      });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const cacheKey = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/17951");
    await globalThis.caches.default.put(cacheKey, Response.json({
      id: "17951", type: "SERIES", title: "Incomplete Season Test",
      _cinemaboxDetails: true, _cinemaboxSeriesVideos: false,
      _cinemaboxSourceId: "17951"
    }));
    for (let request = 0; request < 2; request++) {
      const response = await worker.fetch(new Request(
        "https://example.test/meta/series/cbx_17951.json"
      ));
      assert.equal(response.status, 200);
      const meta = (await response.json()).meta;
      assert.deepEqual(meta.videos.map(video => [video.season, video.episode]), [[1, 1]]);
      const saved = await (await globalThis.caches.default.match(cacheKey)).json();
      assert.equal(saved._cinemaboxSeriesVideos, false);
    }
    assert.equal(
      calls.filter(value => new URL(value).pathname === "/api/v4/shows/seasons/player/6202").length,
      4,
      "an empty season must be retried on the next metadata request, not cached as complete"
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("series metadata resolves a direct episodes section as the current season", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const playerEpisodes = [
    { id: 139516, episode_number: 1, title: "Episode 01.mp4" },
    { id: 278411, episode_number: 1, title: "Episode 01" },
    ...Array.from({ length: 29 }, (_, index) => ({
      id: 139517 + index, episode_number: index + 2,
      title: "Episode " + String(index + 2).padStart(2, "0") + ".mp4"
    }))
  ];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/shows/shows/dynamic/17714") {
      return Response.json({
        post_info: {
          id: "17714", type: "SERIES", title: "عبور",
          current_season_id: 5848, season_number: 1
        },
        sections: [{
          title: "Episoedes", section_type: "episodes",
          data: [
            { id: 139516, title: "Episode 01.mp4", type: "episode", card_type: "episode" },
            { id: 278411, title: "Episode 01", type: "episode", card_type: "episode" }
          ]
        }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/5848") {
      return Response.json({ episodes: playerEpisodes });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const cacheKey = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/17714");
    await globalThis.caches.default.put(cacheKey, Response.json({
      id: "17714", type: "SERIES", title: "عبور", _cinemaboxDetails: true,
      _cinemaboxSeriesVideos: false, _cinemaboxSourceId: "17714"
    }));
    const response = await worker.fetch(new Request("https://example.test/meta/series/cbx_17714.json"));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.videos.length, 30, "duplicate episode-number entries should collapse");
    assert.ok(meta.videos.every(video => video.season === 1));
    assert.deepEqual(meta.videos.slice(0, 3).map(video => video.episode), [1, 2, 3]);
    assert.equal(meta.videos[0].title, "Episode 01.mp4");
    assert.equal(meta.videos[29].episode, 30);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("series episodes remain available when optional episode metadata is absent", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/shows/shows/dynamic/18888") {
      return Response.json({
        post_info: { id: "18888", type: "SERIES", title: "Sparse Metadata Series" },
        sections: [{ section_type: "seasons", title: "Seasons", data: [
          { id: 6888, type: "season", title: "Season 1", season_number: 1 }
        ] }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/6888") {
      return Response.json({ episodes: [
        { id: 901, episode_number: 1 },
        { id: 902, episode_number: 2, title: "Second Episode" },
        { id: 903, episode_number: 3, title: "Runtime Hours", runtime: "1h 30min" },
        { id: 904, episode_number: 4, title: "Runtime Clock", runtime: "01:45:00" }
      ] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const key = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/18888");
    await globalThis.caches.default.put(key, Response.json({
      id: "18888", type: "SERIES", title: "Sparse Metadata Series",
      _cinemaboxDetails: true, _cinemaboxSeriesVideos: false, _cinemaboxSourceId: "18888"
    }));
    const response = await worker.fetch(new Request("https://example.test/meta/series/cbx_18888.json"));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.deepEqual(meta.videos.map(video => [video.season, video.episode]), [[1, 1], [1, 2], [1, 3], [1, 4]]);
    assert.equal(meta.videos[0].title, "Episode 01");
    assert.equal(meta.videos[1].title, "Second Episode");
    assert.equal(meta.videos[0].available, true);
    assert.equal(meta.videos[0].thumbnail, undefined);
    assert.equal(meta.videos[0].runtime, undefined);
    assert.equal(meta.videos[0].rating, undefined);
    assert.equal(meta.videos[2].runtime, 90);
    assert.equal(meta.videos[3].runtime, 105);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("series meta resolves episodes with the requested TMDB ID prefix", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/shows/shows/dynamic/17950") return Response.json({
      post_info: { id: "17950", type: "SERIES", title: "الدبور" },
      sections: [{ section_type: "seasons", title: "Seasons", data: [{ id: 6138, type: "season", title: "1" }] }]
    });
    if (url.pathname === "/api/v4/shows/seasons/player/6138") return Response.json({
      episodes: [{ id: 146037, episode_number: 1, title: "Episode 01", videos: [{ url: "https://stream.invalid/one.m3u8" }] }]
    });
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const key = new Request("https://example.test/__internal/external-meta/1.4.56/series/ar/US/tmdb%3A123");
    await globalThis.caches.default.put(key, Response.json({
      id: "17950", type: "SERIES", title: "الدبور", tmdb_id: 123,
      _cinemaboxSourceId: "17950", _cinemaboxDetails: true, _cinemaboxSeriesVideos: false
    }));
    const response = await worker.fetch(new Request("https://example.test/meta/series/tmdb:123.json"));
    const meta = (await response.json()).meta;
    assert.equal(meta.videos.length, 1);
    assert.equal(meta.videos[0].id, "tmdb:123:1:1");
    assert.ok(!JSON.stringify(meta).includes("stream.invalid"));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("CinemaBox poster URLs are routed through the cacheable image proxy", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "movies-section", title: "Movies", pagination: { total_pages: 1 },
      data: [{ id: "987", type: "MOVIE", title: "Proxy Poster Movie",
        imdb_id: "tt1234567", image: "https://online01.albox.co/shows/12345678-abcd-1234-abcd-123456789012.jpg" }]
    }] } });
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    const poster = new URL(body.metas[0].poster);
    assert.equal(poster.origin, "https://example.test");
    assert.equal(poster.pathname, "/_image");
    assert.equal(poster.searchParams.get("url"),
      "https://online01.albox.co/shows/12345678-abcd-1234-abcd-123456789012.jpg");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("image proxy replaces upstream no-cache headers with a cacheable response", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "online02.albox.co");
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
        etag: '"source-etag"'
      }
    });
  };
  try {
    const imageUrl = "https://online02.albox.co/shows/12345678-abcd-1234-abcd-123456789012.jpg";
    const response = await worker.fetch(new Request(
      "https://example.test/_image?url=" + encodeURIComponent(imageUrl)
    ));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"),
      "public, max-age=2592000, s-maxage=2592000");
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([255, 216, 255, 217]));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("image proxy rejects hosts and paths outside the CinemaBox image allowlist", async () => {
  const response = await worker.fetch(new Request(
    "https://example.test/_image?url=" + encodeURIComponent("https://evil.example/shows/image.jpg")
  ));
  assert.equal(response.status, 403);
});


test("native home shelves keep preview items when the source rejects pagination", async () => {
  const originalFetch = globalThis.fetch;
  const sections = [
    { id: 144, title: "Featured", data: Array.from({ length: 11 }, (_, index) => ({
      id: String(9000 + index), type: "MOVIE",
      title: "Featured Preview " + index,
      imdb_id: "tt" + String(9000000 + index)
    })) },
    { id: 112, title: "Movies Must See", section_type: "circlePoster",
      data: Array.from({ length: 11 }, (_, index) => ({
        id: String(9100 + index), type: "MOVIE",
        title: "Must See Preview " + index,
        imdb_id: "tt" + String(9100000 + index)
      }))
    }
  ];
  const paginationAttempts = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ sections });
    if (url.pathname === "/api/v4/home/section/144/more" ||
        url.pathname === "/api/v4/home/section/112/more") {
      paginationAttempts.push(url.origin + url.pathname);
      return Response.json({ message: "error" }, { status: 400 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };

  try {
    for (const [id, expectedPrefix] of [
      ["cinemabox-featured-movies", "tt900"],
      ["cinemabox-movies-must-see", "tt910"]
    ]) {
      const response = await worker.fetch(new Request(
        "https://example.test/catalog/movie/" + id + ".json"
      ));
      assert.equal(response.status, 200, id);
      const body = await response.json();
      assert.equal(body.metas.length, 11, id);
      assert.ok(body.metas.every(meta => meta.id.startsWith(expectedPrefix)), id);
      assert.equal(body.error, undefined, id);
    }
    assert.equal(paginationAttempts.length, 8,
      "both API hosts should be attempted for page 1 and page 2 of each unsupported shelf");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("series metadata remains available when no season list exists and current-season playback fails", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/shows/shows/dynamic/17950") {
      return Response.json({ post_info: {
        id: "17950", type: "SERIES", title: "الدبور",
        current_season_id: 6138, season_number: 1,
        description: "Series description", image: "https://img.test/dabbour.jpg"
      }, sections: [{ title: "Related", section_type: "normalPoster", data: [] }] });
    }
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/shows/seasons/player/6138") {
      return new Response("player temporarily unavailable", { status: 503 });
    }
    if (url.hostname === "cinema.albox.co") {
      return new Response("Not Found", { status: 404 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const cacheKey = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/17950");
    await globalThis.caches.default.put(cacheKey, Response.json({
      id: "17950", type: "SERIES", title: "الدبور",
      _cinemaboxDetails: true, _cinemaboxSeriesVideos: false, _cinemaboxSourceId: "17950"
    }));
    const response = await worker.fetch(new Request("https://example.test/meta/series/cbx_17950.json"));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.meta.id, "cbx_17950");
    assert.equal(body.meta.type, "series");
    assert.equal(body.meta.name, "الدبور");
    assert.equal(body.meta.description, "Series description");
    assert.equal(body.meta.poster, "https://img.test/dabbour.jpg");
    assert.equal(body.meta.videos, undefined, "failed episode lookup must not erase the series metadata or fabricate videos");
    const saved = await (await globalThis.caches.default.match(cacheKey)).json();
    assert.equal(saved.title, "الدبور");
    assert.equal(saved._cinemaboxSeriesVideos, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});


test("series details merge season lists across API hosts and fall back per season for episode retrieval", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  const calls = [];
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.hostname + url.pathname);
    if (url.pathname === "/api/v4/shows/shows/dynamic/555") {
      if (url.hostname === "pucinema.albox.co") return Response.json({
        post_info: { id: "555", type: "SERIES", title: "Merged Series", imdb_id: "tt7654321", description: "Primary description", last_air_date: "2025-06-15" },
        sections: [{ section_type: "seasons", title: "Seasons", data: [
          { id: 7001, type: "season", title: "Season 1", season_number: 1, image: "https://cdn6.albox.co/season-1.jpg" }
        ] }]
      });
      if (url.hostname === "cinema.albox.co") return Response.json({
        post_info: { id: "555", type: "SERIES", title: "Merged Series", image: "https://img.test/merged.jpg" },
        sections: [{ section_type: "seasons", title: "Seasons", data: [
          { id: 7001, type: "season", title: "Season 1", season_number: 1 },
          { id: 7002, type: "season", title: "Season 2", season_number: 2, image: "https://cdn6.albox.co/season-2.jpg" }
        ] }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/7001") {
      return Response.json({ episodes: [
        { id: 1, episode_number: 1, title: "S1 Episode 1", image: "https://cdn6.albox.co/episode-1.jpg", runtime: "42 min", rating: "8.4", released: "2024-02-01", available: false, imdb_id: "tt1234567", imdbSeason: 1, imdbEpisode: 1 }
      ] });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/7002") {
      if (url.hostname === "pucinema.albox.co") return new Response("temporary failure", { status: 503 });
      return Response.json({ episodes: [
        { id: 2, episode_number: 1, title: "S2 Episode 1" },
        { id: 3, episode_number: 2, title: "S2 Episode 2" }
      ] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const cacheKey = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/555");
    await globalThis.caches.default.put(cacheKey, Response.json({
      id: "555", type: "SERIES", title: "Merged Series",
      _cinemaboxDetails: true, _cinemaboxSeriesVideos: false, _cinemaboxSourceId: "555"
    }));
    const response = await worker.fetch(new Request("https://example.test/meta/series/cbx_555.json"));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.name, "Merged Series");
    assert.equal(meta.description, "Primary description");
    assert.equal(meta.poster, "https://img.test/merged.jpg");
    assert.deepEqual(meta.videos.map(video => [video.season, video.episode]), [
      [1, 1], [2, 1], [2, 2]
    ]);
    assert.equal(meta.imdb_id, "tt7654321");
    assert.equal(meta.lastAirDate, "2025-06-15");
    assert.deepEqual(meta.app_extras.seasonPosters, {
      "1": "https://cdn6.albox.co/season-1.jpg",
      "2": "https://cdn6.albox.co/season-2.jpg"
    });
    assert.equal(meta.videos[0].thumbnail, "https://cdn6.albox.co/episode-1.jpg");
    assert.equal(meta.videos[0].seasonPoster, "https://cdn6.albox.co/season-1.jpg");
    assert.equal(meta.videos[0].runtime, 42);
    assert.equal(meta.videos[0].rating, 8.4);
    assert.equal(meta.videos[0].available, false);
    assert.equal(meta.videos[0].imdb_id, "tt1234567");
    assert.equal(meta.videos[0].imdbSeason, 1);
    assert.equal(meta.videos[0].imdbEpisode, 1);
    assert.ok(calls.includes("pucinema.albox.co/api/v4/shows/shows/dynamic/555"));
    assert.ok(calls.includes("cinema.albox.co/api/v4/shows/shows/dynamic/555"));
    assert.ok(calls.includes("cinema.albox.co/api/v4/shows/seasons/player/7002"),
      "the second host should supply a season unavailable from the primary host");
    const saved = await (await globalThis.caches.default.match(cacheKey)).json();
    assert.equal(saved._cinemaboxSeriesVideos, true);
    assert.equal(saved._cinemaboxEpisodes.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("native home shelves continue when CinemaBox caps page_size below the requested 25 rows", async () => {
  const originalFetch = globalThis.fetch;
  const items = Array.from({ length: 40 }, (_, index) => ({
    id: String(32000 + index), type: "MOVIE",
    title: "Capped Page Movie " + index, year: 2025
  }));
  const requestedPages = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "movies-capped-page", title: "Movies", data: items.slice(0, 8)
    }] } });
    if (url.pathname === "/api/v4/home/section/movies-capped-page/more") {
      const page = Number(url.searchParams.get("page_number"));
      if (url.hostname === "pucinema.albox.co") requestedPages.push(page);
      const start = (page - 1) * 20;
      return Response.json({ results: items.slice(start, start + 20) });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 40);
    assert.deepEqual(requestedPages, [1, 2, 3]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native home shelves continue through full source pages when pagination totals are omitted", async () => {
  const originalFetch = globalThis.fetch;
  const items = Array.from({ length: 60 }, (_, index) => ({
    id: String(30000 + index), type: "MOVIE",
    title: "Paged Movie " + index, year: 2024
  }));
  const requestedPages = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "movies-no-total", title: "Movies", data: items.slice(0, 8)
    }] } });
    if (url.pathname === "/api/v4/home/section/movies-no-total/more") {
      const page = Number(url.searchParams.get("page_number"));
      if (url.hostname === "pucinema.albox.co") requestedPages.push(page);
      const start = (page - 1) * 25;
      return Response.json({ results: items.slice(start, start + 25) });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 60,
      "all source items should be returned even without pagination.total_pages");
    assert.deepEqual(requestedPages, [1, 2, 3, 4]);
    assert.equal(new Set(body.metas.map(meta => meta.id)).size, 60,
      "pagination must not duplicate source items");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native home shelves preserve CinemaBox source ordering across release years", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const sourceItems = [
    { id: "71001", type: "MOVIE", title: "Older First", release_date: "2020-01-01" },
    { id: "71002", type: "MOVIE", title: "Newer Second", release_date: "2025-01-01" },
    { id: "71003", type: "MOVIE", title: "Middle Third", release_date: "2022-01-01" }
  ];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "source-order-test", title: "Movies", data: sourceItems
    }] } });
    if (url.pathname === "/api/v4/home/section/source-order-test/more") {
      return Response.json({ results: sourceItems, pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.metas.map(meta => meta.name),
      ["Older First", "Newer Second", "Middle Third"],
      "catalog order should follow CinemaBox's source sequence, not a per-page year sort");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("native catalogs keep valid CinemaBox items when year and artwork are missing", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const sourceItems = [
    { id: "81011", type: "MOVIE", title: "No Year Or Poster" },
    { id: "81012", type: "MOVIE", title: "Complete Preview", year: 2024,
      image: "https://img.test/complete.jpg" }
  ];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "optional-fields-test", title: "Movies", data: sourceItems
    }] } });
    if (url.pathname === "/api/v4/home/section/optional-fields-test/more") {
      return Response.json({ results: sourceItems,
        pagination: { current_page: 1, total_pages: 1 } });
    }
    if (url.pathname === "/api/v4/shows/shows/dynamic/81011") {
      return new Response("details unavailable", { status: 404 });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.metas.map(meta => meta.name),
      ["No Year Or Poster", "Complete Preview"]);
    const incomplete = body.metas[0];
    assert.equal(incomplete.id, "cbx_81011");
    assert.equal(incomplete.releaseInfo, undefined);
    assert.equal(incomplete.poster, undefined);
    assert.equal(body.metas[1].releaseInfo, "2024");
    assert.equal(body.metas[1].poster, "https://img.test/complete.jpg");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("paged CinemaBox catalogs preserve order and deduplicate overlapping source pages across Nuvio skips", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const requestedPages = [];
  const makeMovie = id => ({
    id, type: "MOVIE", title: "Movie " + id,
    imdb_id: "tt" + String(1000000 + id)
  });
  const pages = {
    1: Array.from({ length: 25 }, (_, i) => makeMovie(51000 + i)),
    2: [
      ...Array.from({ length: 5 }, (_, i) => makeMovie(51020 + i)),
      ...Array.from({ length: 20 }, (_, i) => makeMovie(52000 + i))
    ],
    3: Array.from({ length: 25 }, (_, i) => makeMovie(53000 + i)),
    4: Array.from({ length: 25 }, (_, i) => makeMovie(54000 + i)),
    5: Array.from({ length: 10 }, (_, i) => makeMovie(55000 + i))
  };
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/41/shows/more") {
      const page = Number(url.searchParams.get("page_number"));
      if (url.hostname === "pucinema.albox.co") requestedPages.push(page);
      return Response.json({
        results: pages[page] || [],
        pagination: { current_page: page, total_pages: 5 }
      });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const firstResponse = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-talk-shows-movies.json"
    ));
    assert.equal(firstResponse.status, 200);
    const first = (await firstResponse.json()).metas;
    assert.equal(first.length, 100);
    assert.equal(new Set(first.map(meta => meta.id)).size, 100);
    assert.deepEqual(requestedPages, [1, 2, 3, 4, 5]);

    const secondResponse = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-talk-shows-movies.json?skip=100"
    ));
    assert.equal(secondResponse.status, 200);
    const second = (await secondResponse.json()).metas;
    assert.equal(second.length, 5);
    assert.equal(new Set([...first, ...second].map(meta => meta.id)).size, 105);
    assert.deepEqual(
      [...first, ...second].map(meta => meta.name),
      [...pages[1], ...pages[2].slice(5), ...pages[3], ...pages[4], ...pages[5]]
        .map(item => item.title)
    );
    assert.deepEqual(requestedPages, [1, 2, 3, 4, 5],
      "the cached continuation should serve the next Nuvio skip without replay");
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});


test("movie details accept FEATURE_FILM and preserve alternate artwork and release fields", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/shows/shows/dynamic/47420") {
      return Response.json({ post_info: {
        id: 47420, type: "FEATURE_FILM", title: "Detail Alias Movie",
        poster_path: "https://img.test/detail-poster.jpg",
        backdrop_path: "https://img.test/detail-backdrop.jpg",
        premiere_date: "2025-08-17", imdb_rating: 7.9
      }});
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/meta/movie/cbx_47420.json"));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.id, "cbx_47420");
    assert.equal(meta.type, "movie");
    assert.equal(meta.poster, "https://img.test/detail-poster.jpg");
    assert.equal(meta.background, "https://img.test/detail-backdrop.jpg");
    assert.equal(meta.releaseInfo, "2025");
    assert.equal(meta.released, "2025-08-17");
    assert.equal(meta.imdbRating, "7.9");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("series details accept TV_SHOW and preserve alternate artwork and air dates", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/shows/shows/dynamic/81234") {
      return Response.json({ post_info: {
        id: 81234, type: "TV_SHOW", title: "Detail Alias Series",
        poster_url: "https://img.test/detail-series-poster.jpg",
        backgroundImage: "https://img.test/detail-series-backdrop.jpg",
        first_air_date: "2024-11-03", imdb_rating: 8.1
      }, sections: [] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/meta/series/cbx_81234.json"));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.id, "cbx_81234");
    assert.equal(meta.type, "series");
    assert.equal(meta.poster, "https://img.test/detail-series-poster.jpg");
    assert.equal(meta.background, "https://img.test/detail-series-backdrop.jpg");
    assert.equal(meta.releaseInfo, "2024");
    assert.equal(meta.released, "2024-11-03");
    assert.equal(meta.imdbRating, "8.1");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});


test("series metadata recognizes alternate season and episode card shapes and artwork aliases", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/shows/shows/dynamic/90125") {
      return Response.json({
        post_info: { id: "90125", type: "SERIES", title: "Season Shape Test" },
        sections: [{ section_type: "season_list", title: "Available Seasons", items: [
          { id: 9101, card_type: "season_poster", season_number: 1,
            poster_path: "https://img.test/season-1.jpg" },
          { id: 9102, item_type: "tv_season", seasonNumber: 2,
            cover_image: "https://img.test/season-2.jpg" }
        ] }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/9101") {
      return Response.json({ data: { episodes: [{
        id: 9201, episode_number: 1, title: "Episode One",
        poster_path: "https://img.test/episode-1.jpg",
        plot: "Episode overview", airDate: "2025-02-03"
      }] } });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/9102") {
      return Response.json({ results: [{
        id: 9202, episodeNumber: 1, title: "Second Season Episode",
        image_url: "https://img.test/episode-2.jpg"
      }] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const key = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/90125");
    await globalThis.caches.default.put(key, Response.json({
      id: "90125", type: "SERIES", title: "Season Shape Test",
      _cinemaboxDetails: true, _cinemaboxSeriesVideos: false, _cinemaboxSourceId: "90125"
    }));
    const response = await worker.fetch(new Request("https://example.test/meta/series/cbx_90125.json"));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.videos.length, 2);
    assert.deepEqual(meta.videos.map(video => [video.season, video.episode]), [[1, 1], [2, 1]]);
    assert.equal(meta.videos[0].thumbnail, "https://img.test/episode-1.jpg");
    assert.equal(meta.videos[0].overview, "Episode overview");
    assert.equal(meta.videos[0].released, "2025-02-03");
    assert.equal(meta.videos[1].thumbnail, "https://img.test/episode-2.jpg");
    assert.deepEqual(meta.app_extras.seasonPosters, {
      "1": "https://img.test/season-1.jpg",
      "2": "https://img.test/season-2.jpg"
    });
    const saved = await (await globalThis.caches.default.match(key)).json();
    assert.equal(saved._cinemaboxSeriesVideos, true);
    assert.equal(saved._cinemaboxEpisodes.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});


test("series metadata retries an unresolved season and upgrades partial cache after recovery", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  let recovered = false;
  const seasonTwoCalls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/shows/shows/dynamic/90330") {
      return Response.json({
        post_info: { id: "90330", type: "SERIES", title: "Recovery Cache Test" },
        sections: [{ section_type: "seasons", title: "Seasons", data: [
          { id: 93301, type: "season", season_number: 1, title: "Season 1" },
          { id: 93302, type: "season", season_number: 2, title: "Season 2" }
        ] }]
      });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/93301") {
      return Response.json({ episodes: [{ id: 933011, episode_number: 1, title: "S1E1" }] });
    }
    if (url.pathname === "/api/v4/shows/seasons/player/93302") {
      seasonTwoCalls.push(url.hostname);
      if (!recovered) return Response.json({ episodes: [] });
      return Response.json({ episodes: [{ id: 933021, episode_number: 1, title: "S2E1" }] });
    }
    if (url.pathname === "/api/v4/shows/shows/dynamic/90330" && url.searchParams.has("season_id")) {
      return Response.json({ post_info: { id: "90330", type: "SERIES" }, episodes: [] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const key = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/90330");
    await globalThis.caches.default.put(key, Response.json({
      id: "90330", type: "SERIES", title: "Recovery Cache Test",
      _cinemaboxDetails: true, _cinemaboxSeriesVideos: false, _cinemaboxSourceId: "90330"
    }));
    const first = await worker.fetch(new Request("https://example.test/meta/series/cbx_90330.json"));
    const firstMeta = (await first.json()).meta;
    assert.deepEqual(firstMeta.videos.map(video => [video.season, video.episode]), [[1, 1]]);
    let saved = await (await globalThis.caches.default.match(key)).json();
    assert.equal(saved._cinemaboxSeriesVideos, false);
    assert.equal(saved._cinemaboxEpisodes.length, 1);

    recovered = true;
    const second = await worker.fetch(new Request("https://example.test/meta/series/cbx_90330.json"));
    const secondMeta = (await second.json()).meta;
    assert.deepEqual(secondMeta.videos.map(video => [video.season, video.episode]), [[1, 1], [2, 1]]);
    saved = await (await globalThis.caches.default.match(key)).json();
    assert.equal(saved._cinemaboxSeriesVideos, true);
    assert.equal(saved._cinemaboxEpisodes.length, 2);
    assert.equal(seasonTwoCalls.length, 4,
      "both hosts should be checked again on retry and merged after recovery");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});


test("CinemaBox metadata selects the year-matched IMDb entry when titles are duplicated", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const requestedMetaIds = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "v3-cinemeta.strem.io" &&
        url.pathname === "/catalog/series/top/search=Shared%20Title.json") {
      return Response.json({ metas: [
        { id: "tt1111111", type: "series", name: "Shared Title", releaseInfo: "1998–2001" },
        { id: "tt2222222", type: "series", name: "Shared Title", releaseInfo: "2020–2022" }
      ] });
    }
    if (url.hostname === "v3-cinemeta.strem.io" && url.pathname.startsWith("/meta/series/")) {
      const id = url.pathname.split("/").pop().replace(".json", "");
      requestedMetaIds.push(id);
      return Response.json({ meta: {
        id, type: "series", name: "Shared Title",
        poster: "https://img.test/" + id + ".jpg"
      }});
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const key = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/90331");
    await globalThis.caches.default.put(key, Response.json({
      id: "90331", type: "SERIES", title: "Shared Title", release_year: 2020,
      imdb_id: "", _cinemaboxDetails: true, _cinemaboxSeriesVideos: true,
      _cinemaboxEpisodes: [{ season: 1, episode: 1, title: "Episode 1" }],
      _cinemaboxSourceId: "90331"
    }));
    const response = await worker.fetch(new Request(
      "https://example.test/meta/series/cbx_90331.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.meta.id, "cbx_90331", "CinemaBox source identity must remain stable");
    assert.equal(body.meta.type, "series");
    assert.equal(body.meta.videos[0].id, "cbx_90331:1:1");
    assert.deepEqual(requestedMetaIds, ["tt2222222"],
      "the release-year-matched title must be used instead of the earlier remake");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});


test("search stays inside its native home shelf and merges both CinemaBox hosts", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: 104, title: "Movies", data: []
    }] } });
    if (url.pathname === "/api/v4/home/section/104/more") {
      assert.equal(url.searchParams.get("page_number"), "1");
      if (url.hostname === "pucinema.albox.co") return Response.json({
        results: [
          { id: 811, type: "MOVIE", title: "The Matrix", release_year: 1999, image: "https://img.test/matrix.jpg" },
          { id: 812, type: "MOVIE", title: "The Matrix Reloaded", release_year: 2003 },
          { id: 813, type: "SERIES", title: "Matrix Series" }
        ],
        pagination: { current_page: 1, total_pages: 1 }
      });
      return Response.json({
        results: [
          { id: 811, type: "MOVIE", title: "The Matrix", description: "Secondary host description" },
          { id: 814, type: "FILM", title: "The Matrix Resurrections", release_year: 2021 }
        ],
        pagination: { current_page: 1, total_pages: 1 }
      });
    }
    if (url.pathname.endsWith("/search")) throw new Error("native shelf search must not use global search");
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json?search=matrix"
    ));
    assert.equal(response.status, 200, await response.clone().text());
    const metas = (await response.json()).metas;
    assert.deepEqual(metas.map(meta => meta.id), ["cbx_811", "cbx_812", "cbx_814"]);
    assert.equal(new Set(metas.map(meta => meta.id)).size, 3);
    assert.equal(metas[0].name, "The Matrix");
    assert.equal(metas[0].description, "Secondary host description",
      "missing primary fields should be enriched from the second host");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native shelf search paginates within its section when the fallback host returns a definitive 404", async () => {
  const originalFetch = globalThis.fetch;
  const requestedPrimaryPages = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: 104, title: "Movies", data: []
    }] } });
    if (url.pathname === "/api/v4/home/section/104/more") {
      if (url.hostname === "cinema.albox.co") return new Response("Not Found", { status: 404 });
      const page = Number(url.searchParams.get("page_number"));
      requestedPrimaryPages.push(page);
      const start = page === 1 ? 0 : 5;
      const count = page === 1 ? 5 : 20;
      return Response.json({
        results: Array.from({ length: count }, (_, index) => {
          const id = 83000 + start + index;
          return { id, type: "MOVIE", title: "Search Page Matrix Movie " + id };
        }),
        pagination: { current_page: page, total_pages: 2 }
      });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json?search=matrix"
    ));
    assert.equal(response.status, 200, await response.clone().text());
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 25,
      "a missing fallback route must not prevent later pages in the same native shelf");
    assert.deepEqual(requestedPrimaryPages, [1, 2]);
    assert.equal(metas[0].id, "cbx_83000");
    assert.equal(metas.at(-1).id, "cbx_83024");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native shelf search can be retried after a temporary CinemaBox host failure", async () => {
  const originalFetch = globalThis.fetch;
  let secondaryRecovered = false;
  const primaryPages = [];
  const secondaryPages = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: 104, title: "Movies", data: []
    }] } });
    if (url.pathname === "/api/v4/home/section/104/more") {
      const page = Number(url.searchParams.get("page_number"));
      if (url.hostname === "pucinema.albox.co") {
        primaryPages.push(page);
        return Response.json({
          results: [{ id: 821, type: "MOVIE", title: "Retry Matrix", release_year: 2000 }],
          pagination: { current_page: page, total_pages: 1 }
        });
      }
      secondaryPages.push(page);
      if (!secondaryRecovered) return new Response("temporarily unavailable", { status: 503 });
      return Response.json({
        results: [
          { id: 821, type: "MOVIE", title: "Retry Matrix", description: "Recovered enrichment" },
          { id: 822, type: "MOVIE", title: "Recovered Matrix Result", release_year: 2022 }
        ],
        pagination: { current_page: page, total_pages: 1 }
      });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const requestUrl = "https://example.test/catalog/movie/cinemabox-movies-new.json?search=matrix";
    const first = await worker.fetch(new Request(requestUrl));
    assert.equal(first.status, 200, await first.clone().text());
    assert.deepEqual((await first.json()).metas.map(meta => meta.id), ["cbx_821"]);
    assert.deepEqual(primaryPages, [1]);
    assert.deepEqual(secondaryPages, [1]);

    secondaryRecovered = true;
    const second = await worker.fetch(new Request(requestUrl));
    assert.equal(second.status, 200);
    const metas = (await second.json()).metas;
    assert.deepEqual(metas.map(meta => meta.id), ["cbx_821", "cbx_822"]);
    assert.equal(metas[0].description, "Recovered enrichment");
    assert.deepEqual(primaryPages, [1, 1]);
    assert.deepEqual(secondaryPages, [1, 1]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("CinemaBox native movie metadata wins conflicts while alternate aliases normalize", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const sourceKey = new Request("https://example.test/__internal/source-meta/1.4.56/movie/ar/US/47431");
  await globalThis.caches.default.put(sourceKey, Response.json({
    id: "47431", type: "MOVIE", title: "CinemaBox Native Title",
    imdb_id: "tt4743100",
    cover_image: "https://img.test/native-cover.jpg",
    backdropPath: "https://img.test/native-backdrop.jpg",
    synopsis: "CinemaBox native synopsis",
    release_year: 2004, release_date: "2004-06-18",
    duration: 124, vote_average: 7.4, genres: ["Drama", "Mystery"],
    _cinemaboxDetails: true, _cinemaboxSourceId: "47431"
  }));
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "v3-cinemeta.strem.io" && url.pathname === "/meta/movie/tt4743100.json") {
      return Response.json({ meta: {
        id: "tt4743100", type: "movie", name: "External Wrong Title",
        poster: "https://img.test/external-poster.jpg",
        background: "https://img.test/external-background.jpg",
        description: "External description", releaseInfo: "2021",
        released: "2021-01-01", runtime: "99", genres: ["Action"],
        imdbRating: "9.1", director: ["External Director"]
      }});
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/movie/cbx_47431.json"
    ));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.id, "cbx_47431");
    assert.equal(meta.type, "movie");
    assert.equal(meta.name, "CinemaBox Native Title");
    assert.equal(meta.poster, "https://img.test/native-cover.jpg");
    assert.equal(meta.background, "https://img.test/native-backdrop.jpg");
    assert.equal(meta.description, "CinemaBox native synopsis");
    assert.equal(meta.releaseInfo, "2004");
    assert.equal(meta.released, "2004-06-18");
    assert.equal(meta.runtime, "124");
    assert.equal(meta.imdbRating, "9.1", "IMDb rating should come from Cinemeta when the native value is only a TMDB vote average");
    assert.deepEqual(meta.genres, ["Drama", "Mystery"]);
    assert.deepEqual(meta.director, ["External Director"],
      "external metadata should fill native fields that CinemaBox does not provide");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("CinemaBox native series identity and episode data survive conflicting external metadata", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const sourceKey = new Request("https://example.test/__internal/source-meta/1.4.56/series/ar/US/47432");
  await globalThis.caches.default.put(sourceKey, Response.json({
    id: "47432", type: "TV_SHOW", title: "CinemaBox Native Series",
    imdb_id: "tt4743200", image_url: "https://img.test/native-series.jpg",
    first_air_date: "2018-09-10", overview: "Native series overview",
    _cinemaboxDetails: true, _cinemaboxSeriesVideos: true,
    _cinemaboxEpisodes: [{ season: 2, episode: 3, title: "Native Episode Three" }],
    _cinemaboxSourceId: "47432"
  }));
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "v3-cinemeta.strem.io" && url.pathname === "/meta/series/tt4743200.json") {
      return Response.json({ meta: {
        id: "tt4743200", type: "series", name: "External Series Title",
        poster: "https://img.test/external-series.jpg",
        releaseInfo: "2022", description: "External overview",
        status: "Ended", cast: ["External Cast"]
      }});
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/series/cbx_47432.json"
    ));
    assert.equal(response.status, 200);
    const meta = (await response.json()).meta;
    assert.equal(meta.id, "cbx_47432");
    assert.equal(meta.type, "series");
    assert.equal(meta.name, "CinemaBox Native Series");
    assert.equal(meta.poster, "https://img.test/native-series.jpg");
    assert.equal(meta.releaseInfo, "2018");
    assert.equal(meta.description, "Native series overview");
    assert.deepEqual(meta.videos.map(video => [video.id, video.season, video.episode, video.title]), [
      ["cbx_47432:2:3", 2, 3, "Native Episode Three"]
    ]);
    assert.equal(meta.status, "Ended",
      "external metadata may fill a field missing from the CinemaBox record");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});


test("catalog previews normalize CinemaBox poster, backdrop, summary, and date aliases", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const sourceItems = [
    {
      id: "83201", type: "MOVIE", title: "Alias Preview Film",
      posterUrl: "https://img.test/poster-url.jpg",
      backdrop_url: "https://img.test/backdrop-url.jpg",
      summary: "Preview summary from CinemaBox",
      releaseYear: "2019", releaseDate: "2019-08-21",
      runtime: 111, imdb_rating: 7.8,
      genres: [{ name: "Adventure" }, { label: "Family" }]
    },
    {
      id: "83202", type: "MOVIE", title: "Cover Preview Film",
      cover_url: "https://img.test/cover-url.jpg",
      coverLandscape: "https://img.test/cover-landscape.jpg",
      released: "2022-10-11"
    }
  ];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "preview-alias-test", title: "Movies", data: sourceItems
    }] } });
    if (url.pathname === "/api/v4/home/section/preview-alias-test/more") {
      return Response.json({ results: sourceItems,
        pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 2);
    assert.equal(metas[0].id, "cbx_83201");
    assert.equal(metas[0].poster, "https://img.test/poster-url.jpg");
    assert.equal(metas[0].background, "https://img.test/backdrop-url.jpg");
    assert.equal(metas[0].banner, "https://img.test/backdrop-url.jpg");
    assert.equal(metas[0].description, "Preview summary from CinemaBox");
    assert.equal(metas[0].releaseInfo, "2019");
    assert.equal(metas[0].released, "2019-08-21");
    assert.equal(metas[0].runtime, "111");
    assert.equal(metas[0].imdbRating, "7.8");
    assert.deepEqual(metas[0].genres, ["Adventure", "Family"]);
    assert.equal(metas[1].poster, "https://img.test/cover-url.jpg");
    assert.equal(metas[1].background, "https://img.test/cover-landscape.jpg");
    assert.equal(metas[1].releaseInfo, "2022");
    assert.equal(metas[1].released, "2022-10-11");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});


test("CinemaBox host merging treats MOVIE and FILM as the same type and recovers missing preview fields", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/47/shows/more") {
      const rows = url.hostname === "pucinema.albox.co"
        ? [{ id: 4788, type: "MOVIE", title: "Primary Cartoon Film" }]
        : [{
            id: 4788, type: "FILM",
            poster_url: "https://img.test/recovered-cartoon-poster.jpg",
            release_year: 2021,
            synopsis: "Recovered details from the secondary host"
          }];
      return Response.json({ results: rows,
        pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-dubbed-animation-movies.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 1, "equivalent media type aliases must not create duplicate cards");
    assert.equal(metas[0].id, "cbx_4788");
    assert.equal(metas[0].name, "Primary Cartoon Film");
    assert.equal(metas[0].poster, "https://img.test/recovered-cartoon-poster.jpg");
    assert.equal(metas[0].releaseInfo, "2021");
    assert.equal(metas[0].description, "Recovered details from the secondary host");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("category pagination does not stop when one CinemaBox host omits total_pages", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname !== "/api/v4/categories/47/shows/more") {
      throw new Error("Unexpected mocked request: " + url.href);
    }
    const page = Number(url.searchParams.get("page_number"));
    requested.push(url.hostname + ":" + page);
    if (url.hostname === "pucinema.albox.co") {
      if (page === 1) return Response.json({
        results: [{ id: 47101, type: "MOVIE", title: "First host page one" }],
        pagination: { current_page: 1, total_pages: 1 }
      });
      return Response.json({ results: [], pagination: { current_page: page, total_pages: 1 } });
    }
    if (page === 1) return Response.json({
      results: [{ id: 47201, type: "MOVIE", title: "Second host page one" }]
    });
    if (page === 2) return Response.json({
      results: [{ id: 47202, type: "MOVIE", title: "Second host page two" }]
    });
    return Response.json({ results: [] });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-dubbed-animation-movies.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.deepEqual(metas.map(meta => meta.name), [
      "First host page one", "Second host page one", "Second host page two"
    ]);
    assert.ok(requested.includes("cinema.albox.co:2"));
    assert.ok(requested.includes("cinema.albox.co:3"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("category pagination enriches a buffered item when a richer duplicate appears on a later source page", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname !== "/api/v4/categories/47/shows/more") {
      throw new Error("Unexpected mocked request: " + url.href);
    }
    const page = Number(url.searchParams.get("page_number"));
    if (url.hostname === "pucinema.albox.co") {
      if (page === 1) return Response.json({
        results: [{ id: 47991, type: "MOVIE", title: "Buffered Cartoon Film" }],
        pagination: { current_page: 1, total_pages: 2 }
      });
      if (page === 2) return Response.json({
        results: [
          { id: 47991, type: "FILM", title: "Buffered Cartoon Film", poster_url: "https://img.test/later-poster.jpg",
            release_year: 2022, synopsis: "Recovered from the later source page" },
          { id: 47992, type: "MOVIE", title: "Second Cartoon Film", release_year: 2021 }
        ],
        pagination: { current_page: 2, total_pages: 2 }
      });
    }
    return Response.json({ results: [],
      pagination: { current_page: page, total_pages: 2 } });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-dubbed-animation-movies.json"
    ));
    assert.equal(response.status, 200, await response.clone().text());
    const metas = (await response.json()).metas;
    assert.deepEqual(metas.map(meta => meta.id), ["cbx_47991", "cbx_47992"]);
    assert.equal(metas[0].name, "Buffered Cartoon Film");
    assert.equal(metas[0].poster, "https://img.test/later-poster.jpg");
    assert.equal(metas[0].releaseInfo, "2022");
    assert.equal(metas[0].description, "Recovered from the later source page");
    assert.equal(new Set(metas.map(meta => meta.id)).size, metas.length);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("category catalog preserves primary-host ordering and appends secondary-only results deterministically", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname !== "/api/v4/categories/47/shows/more") {
      throw new Error("Unexpected mocked request: " + url.href);
    }
    const rows = url.hostname === "pucinema.albox.co"
      ? [
          { id: 47801, type: "MOVIE", title: "Primary first", imdb_id: "tt1478001" },
          { id: 47802, type: "MOVIE", title: "Shared primary order", imdb_id: "tt1478002" },
          { id: 47803, type: "MOVIE", title: "Primary third", imdb_id: "tt1478003" }
        ]
      : [
          { id: 47804, type: "FILM", title: "Secondary first", imdb_id: "tt1478004" },
          { id: 47802, type: "FILM", title: "Shared secondary duplicate", imdb_id: "tt1478002" },
          { id: 47805, type: "FILM", title: "Secondary last", imdb_id: "tt1478005" }
        ];
    return Response.json({ results: rows,
      pagination: { current_page: 1, total_pages: 1 } });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-dubbed-animation-movies.json"
    ));
    assert.equal(response.status, 200);
    const metas = (await response.json()).metas;
    assert.deepEqual(metas.map(meta => meta.id), [
      "tt1478001", "tt1478002", "tt1478003", "tt1478004", "tt1478005"
    ]);
    assert.equal(metas[1].name, "Shared primary order");
    assert.equal(new Set(metas.map(meta => meta.id)).size, metas.length);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("native home shelves separate every recognized movie and series type alias", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [
      { id: "mixed-movies", title: "Movies", data: [] },
      { id: "mixed-series", title: "Series", data: [] }
    ] } });
    if (url.pathname === "/api/v4/home/section/mixed-movies/more" ||
        url.pathname === "/api/v4/home/section/mixed-series/more") {
      return Response.json({ results: [
        { id: 83701, media_type: "TV_SHOW", title: "Series alias must not enter movie shelf", year: 2024 },
        { id: 83702, content_type: "FEATURE_FILM", title: "Movie alias must not enter series shelf", year: 2023 }
      ], pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const movieResponse = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(movieResponse.status, 200);
    const movieMetas = (await movieResponse.json()).metas;
    assert.deepEqual(movieMetas.map(meta => meta.name), [
      "Movie alias must not enter series shelf"
    ]);

    const seriesResponse = await worker.fetch(new Request(
      "https://example.test/catalog/series/cinemabox-series-new.json"
    ));
    assert.equal(seriesResponse.status, 200);
    const seriesMetas = (await seriesResponse.json()).metas;
    assert.deepEqual(seriesMetas.map(meta => meta.name), [
      "Series alias must not enter movie shelf"
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("all 50 public catalogs resolve their configured source route and isolate media types", async () => {
  const originalFetch = globalThis.fetch;
  const catalogs = [...HOME_CATALOGS, ...VERIFIED_SOURCE_CATALOGS];
  assert.equal(catalogs.length, 50);
  const requestedPaths = [];
  let activeCatalog = null;
  let activeIndex = 0;

  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requestedPaths.push(url.pathname);
    const expectedType = activeCatalog.type;
    const matchingRow = expectedType === "movie"
      ? { id: 900000 + activeIndex * 2, content_type: "FEATURE_FILM",
          title: "Matrix match " + activeCatalog.id, year: 2024 }
      : { id: 900000 + activeIndex * 2, media_type: "TV_SHOW",
          title: "Matrix match " + activeCatalog.id, year: 2024 };
    const oppositeRow = expectedType === "movie"
      ? { id: 900001 + activeIndex * 2, media_type: "TV_SHOW",
          title: "Wrong series " + activeCatalog.id, year: 2023 }
      : { id: 900001 + activeIndex * 2, content_type: "FEATURE_FILM",
          title: "Wrong movie " + activeCatalog.id, year: 2023 };

    if (url.pathname === "/api/v4/home" && activeCatalog.source === "home") {
      return Response.json({ Discover: { sections: [{
        id: "matrix-" + activeCatalog.id,
        title: activeCatalog.sectionNames[0],
        data: []
      }] } });
    }
    if (url.pathname === "/api/v4/home/section/matrix-" + activeCatalog.id + "/more") {
      return Response.json({ results: [matchingRow, oppositeRow],
        pagination: { current_page: 1, total_pages: 1 } });
    }

    let expectedPath = "";
    if (activeCatalog.source === "search") {
      expectedPath = "/api/v4/search";
    } else if (activeCatalog.source === "category") {
      expectedPath = "/api/v4/categories/" + activeCatalog.categoryId + "/shows/more";
    } else if (activeCatalog.source === "genre") {
      expectedPath = "/api/v4/shows/genres/" + activeCatalog.genreId + "/shows/more";
    } else if (activeCatalog.source === "collection") {
      expectedPath = "/api/v4/shows/collections/" + activeCatalog.collectionId + "/more";
    }
    if (expectedPath && url.pathname === expectedPath) {
      if (activeCatalog.source === "search") {
        assert.equal(url.searchParams.get("category_id"), String(activeCatalog.categoryId));
        assert.equal(url.searchParams.get("q"), "");
        assert.equal(url.searchParams.get("page_number"), "1");
      }
      return Response.json({ results: [matchingRow, oppositeRow],
        pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request for " + activeCatalog.id + ": " + url.href);
  };

  try {
    for (let index = 0; index < catalogs.length; index++) {
      activeCatalog = catalogs[index];
      activeIndex = index;
      requestedPaths.length = 0;
      const response = await worker.fetch(new Request(
        "https://example.test/catalog/" + activeCatalog.type + "/" + activeCatalog.id + ".json"
      ));
      assert.equal(response.status, 200, activeCatalog.id + " returned a non-200 response");
      const body = await response.json();
      assert.deepEqual(
        body.metas.map(meta => meta.name),
        ["Matrix match " + activeCatalog.id],
        activeCatalog.id + " should return only its configured media type"
      );
      assert.ok(requestedPaths.length > 0, activeCatalog.id + " made no source requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("native home discovery merges shelves from both hosts when the primary host is incomplete", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.hostname + url.pathname);
    if (url.pathname === "/api/v4/home" && url.hostname === "pucinema.albox.co") {
      return Response.json({ Discover: { sections: [
        { id: "shared-movies", title: "Movies", data: [
          { id: 9501, type: "MOVIE", title: "Primary preview movie" }
        ] }
      ] } });
    }
    if (url.pathname === "/api/v4/home" && url.hostname === "cinema.albox.co") {
      return Response.json({ Discover: { sections: [
        { id: "shared-movies", title: "Movies", data: [
          { id: 9501, type: "MOVIE", poster_url: "https://img.test/enriched.jpg" },
          { id: 9502, type: "MOVIE", title: "Secondary-only movie" }
        ] },
        { id: "secondary-featured", title: "Featured Movies", data: [
          { id: 9503, type: "MOVIE", title: "Secondary featured movie" }
        ] }
      ] } });
    }
    if (url.pathname === "/api/v4/home/section/shared-movies/more" ||
        url.pathname === "/api/v4/home/section/secondary-featured/more") {
      return Response.json({ results: [], pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const movies = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(movies.status, 200);
    const movieMetas = (await movies.json()).metas;
    assert.deepEqual(movieMetas.map(item => item.id), ["cbx_9501", "cbx_9502"]);
    assert.equal(movieMetas[0].poster, "https://img.test/enriched.jpg");
    assert.ok(calls.includes("pucinema.albox.co/api/v4/home"));
    assert.ok(calls.includes("cinema.albox.co/api/v4/home"));

    const featured = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-featured-movies.json"
    ));
    assert.equal(featured.status, 200);
    const featuredMetas = (await featured.json()).metas;
    assert.deepEqual(featuredMetas.map(item => item.id), ["cbx_9503"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("catalog search decodes plus-encoded path extras as spaces", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/search") {
      assert.equal(url.searchParams.get("q"), "The Matrix");
      assert.equal(url.searchParams.get("category_id"), "18");
      return Response.json({
        results: [{ id: 48101, type: "MOVIE", title: "The Matrix", imdb_id: "tt0133093", year: 1999 }],
        pagination: { current_page: 1, total_pages: 1 }
      });
    }
    throw new Error("Unexpected search request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-movies/search=The+Matrix.json"
    ));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).metas.map(meta => meta.name), ["The Matrix"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("complete movie and series catalogs pass search and genre filters to CinemaBox native search", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/search") {
      const categoryId = url.searchParams.get("category_id");
      requests.push({
        host: url.hostname,
        term: url.searchParams.get("q"),
        categoryId,
        genre: url.searchParams.get("genre"),
        page: url.searchParams.get("page_number")
      });
      const movie = categoryId === "18";
      return Response.json({
        results: [{
          id: movie ? 48001 : 48002,
          type: movie ? "MOVIE" : "SERIES",
          title: movie ? "Matrix Action" : "Gonul Dagi",
          imdb_id: movie ? "tt0133093" : "tt12400000",
          year: movie ? 1999 : 2024
        }],
        pagination: { current_page: 1, total_pages: 1 }
      });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const movieResponse = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-movies.json?search=Matrix&genre=Action"
    ));
    const seriesResponse = await worker.fetch(new Request(
      "https://example.test/catalog/series/cinemabox-category-series.json?search=Gonul&genre=Drama"
    ));
    assert.equal(movieResponse.status, 200);
    assert.equal(seriesResponse.status, 200);
    assert.deepEqual((await movieResponse.json()).metas.map(meta => meta.name), ["Matrix Action"]);
    assert.deepEqual((await seriesResponse.json()).metas.map(meta => meta.name), ["Gonul Dagi"]);
    assert.equal(requests.length, 4, "both CinemaBox hosts should be queried for each feed");
    assert.ok(requests.some(request =>
      request.term === "Matrix" && request.categoryId === "18" &&
      request.genre === "Action" && request.page === "1"
    ));
    assert.ok(requests.some(request =>
      request.term === "Gonul" && request.categoryId === "20" &&
      request.genre === "Drama" && request.page === "1"
    ));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Nuvio-style language config path is applied to CinemaBox catalog API requests", async () => {
  const originalFetch = globalThis.fetch;
  const seenLanguages = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    seenLanguages.push(init.headers?.["accept-language"]);
    if (url.pathname === "/api/v4/home") {
      return Response.json({ sections: [{
        id: 104, title: "Movies", data: []
      }] });
    }
    if (url.pathname === "/api/v4/home/section/104/more") {
      return Response.json({
        results: [{ id: 99101, type: "MOVIE", title: "Locale Test", year: 2024 }],
        pagination: { current_page: 1, total_pages: 1 }
      });
    }
    throw new Error("Unexpected locale test request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/language=fr-FR/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1);
    assert.equal(body.metas[0].name, "Locale Test");
    assert.ok(seenLanguages.length >= 2);
    assert.ok(seenLanguages.every(language => language === "fr-FR"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("configured Nuvio manifest path accepts language and region before manifest routing", async () => {
  const response = await worker.fetch(new Request(
    "https://example.test/language=fr-FR/region=CA/manifest.json"
  ));
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.equal(manifest.id, "tv.hashimfaisal.cinemabox.library");
  assert.deepEqual(manifest.config.map(entry => entry.key), ["language", "region"]);
  assert.equal(manifest.config[0].default, "ar");
  assert.equal(manifest.config[1].default, "US");
});

test("configured movie metadata forwards Nuvio language to CinemaBox details", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  const seen = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/shows/shows/dynamic/71001")) {
      seen.push(init.headers?.["accept-language"]);
      return Response.json({ post_info: {
        id: 71001, type: "MOVIE", title: "Locale Movie", release_year: 2024
      }});
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      return Response.json({ meta: { id: "tt1234567", type: "movie", name: "Locale Movie" }});
    }
    throw new Error("Unexpected locale metadata request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/language=fr-FR/region=CA/meta/movie/cbx_71001.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.meta.name, "Locale Movie");
    assert.ok(seen.length >= 1);
    assert.ok(seen.every(value => value === "fr-FR"));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

test("homogeneous category skip jumps directly to its CinemaBox page without Cloudflare cache", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/24/shows/more") {
      const page = Number(url.searchParams.get("page_number"));
      requested.push(url.hostname + ":" + page);
      return Response.json({
        results: Array.from({ length: 20 }, (_, index) => ({
          id: 240000 + page * 100 + index,
          type: "MOVIE",
          title: "Arabic Movie " + page + " " + index
        })),
        pagination: { current_page: page, total_pages: 120 }
      });
    }
    throw new Error("Unexpected stateless pagination request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-arabic-movies.json?skip=2000"
    ));
    assert.equal(response.status, 200, await response.clone().text());
    const metas = (await response.json()).metas;
    assert.equal(metas.length, 100);
    assert.ok(metas[0].name.startsWith("Arabic Movie 101 "));
    assert.ok(metas.at(-1).name.startsWith("Arabic Movie 105 "));
    assert.ok(requested.includes("pucinema.albox.co:1"));
    assert.ok(requested.includes("pucinema.albox.co:101"));
    assert.ok(requested.includes("pucinema.albox.co:105"));
    assert.ok(!requested.includes("pucinema.albox.co:2"));
    assert.ok(!requested.includes("pucinema.albox.co:100"));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

test("mixed cartoon category continuation crosses the former twenty-page scan boundary", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = {
    default: {
      match: async request => cache.get(request.url)?.clone() || null,
      put: async (request, response) => { cache.set(request.url, response.clone()); }
    }
  };
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/categories/39/shows/more") {
      const page = Number(url.searchParams.get("page_number"));
      if (url.hostname === "pucinema.albox.co") requested.push(page);
      return Response.json({
        results: [
          { id: 390000 + page, type: "MOVIE", title: "Cartoon Feature " + page },
          ...Array.from({ length: 19 }, (_, index) => ({
            id: 391000 + page * 100 + index, type: "SERIES",
            title: "Cartoon Series " + page + " " + index
          }))
        ],
        pagination: { current_page: page, total_pages: 25 }
      });
    }
    throw new Error("Unexpected mixed pagination request: " + url.href);
  };
  try {
    const first = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-cartoon-movies.json"
    ));
    assert.equal(first.status, 200);
    const firstMetas = (await first.json()).metas;
    assert.equal(firstMetas.length, 20);
    assert.equal(firstMetas[0].name, "Cartoon Feature 1");
    assert.equal(firstMetas.at(-1).name, "Cartoon Feature 20");

    const second = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-category-cartoon-movies.json?skip=20"
    ));
    assert.equal(second.status, 200);
    const secondMetas = (await second.json()).metas;
    assert.equal(secondMetas.length, 5);
    assert.equal(secondMetas[0].name, "Cartoon Feature 21");
    assert.equal(secondMetas.at(-1).name, "Cartoon Feature 25");
    assert.deepEqual(requested, Array.from({ length: 25 }, (_, index) => index + 1));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

test("cartoon shelves distinguish curated home previews from full cartoon and dubbed-animation categories", () => {
  const manifest = MANIFEST;
  const homeSeries = manifest.catalogs.find(entry => entry.id === "cinemabox-cartoon");
  const homeMovies = manifest.catalogs.find(entry => entry.id === "cinemabox-home-cartoon-movies");
  const dubbed = manifest.catalogs.find(entry => entry.id === "cinemabox-cartoon-movies");
  const fullCartoonMovies = manifest.catalogs.find(entry => entry.id === "cinemabox-category-cartoon-movies");
  const fullCartoonSeries = manifest.catalogs.find(entry => entry.id === "cinemabox-category-cartoon-series");
  assert.equal(homeSeries.name.includes("مميز"), true);
  assert.equal(homeMovies.name.includes("مميز"), true);
  assert.equal(dubbed.name.includes("مدبلجة"), true);
  assert.equal(fullCartoonMovies.name.includes("الكارتون"), true);
  assert.equal(fullCartoonSeries.name.includes("الكارتون"), true);
  assert.equal(new Set(manifest.catalogs.map(entry => entry.id)).size, manifest.catalogs.length);
});


test("CinemaBox metadata maps rich actor, director, writer, certification, and IMDb credit fields", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/shows/shows/dynamic/77881")) {
      return Response.json({ post_info: {
        id: 77881,
        type: "MOVIE",
        title: "Nuvio Credit Mapping",
        release_year: 2024,
        cast: ["Actor Name"],
        actors: [{
          name: "Actor Name",
          character: "Lead",
          profile_path: "https://online01.albox.co/shows/actor.jpg"
        }],
        directors: [{
          name: "Director Name",
          profile_image: "https://online01.albox.co/shows/director.jpg"
        }],
        writers: [{ name: "Writer Name", photo: "https://img.test/writer.jpg" }],
        age_rating: "PG-13",
        imdb_rating: "8.2"
      }});
    }
    throw new Error("Unexpected metadata mapping request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/movie/cbx_77881.json"
    ));
    assert.equal(response.status, 200);
    const { meta } = await response.json();
    assert.equal(meta.releaseInfo, "2024");
    assert.deepEqual(meta.cast, ["Actor Name"]);
    assert.equal(meta.imdbRating, "8.2");
    assert.equal(meta.ageRating, "PG-13");
    assert.equal(meta.app_extras.certification, "PG-13");
    assert.deepEqual(meta.app_extras.cast, [{
      name: "Actor Name",
      character: "Lead",
      photo: "https://example.test/_image?url=https%3A%2F%2Fonline01.albox.co%2Fshows%2Factor.jpg"
    }]);
    assert.deepEqual(meta.app_extras.directors, [{
      name: "Director Name",
      photo: "https://example.test/_image?url=https%3A%2F%2Fonline01.albox.co%2Fshows%2Fdirector.jpg"
    }]);
    assert.deepEqual(meta.app_extras.writers, [{
      name: "Writer Name",
      photo: "https://img.test/writer.jpg"
    }]);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

test("CinemaBox does not expose generic provider scores as IMDb ratings", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/shows/shows/dynamic/77882")) {
      return Response.json({ post_info: {
        id: 77882, type: "MOVIE", title: "Generic Rating", rating: 8.4,
        vote_average: 7.9, tmdb_rating: 8.1
      }});
    }
    throw new Error("Unexpected generic rating request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/movie/cbx_77882.json"
    ));
    assert.equal(response.status, 200);
    const { meta } = await response.json();
    assert.equal(meta.imdbRating, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});


test("CinemaBox name-only cast, director, and writer credits still produce Nuvio people cards", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/shows/shows/dynamic/77883")) {
      return Response.json({ post_info: {
        id: 77883, type: "MOVIE", title: "Name Only Credits",
        cast: ["Actor One", "Actor Two"],
        directors: ["Director One"],
        writers: "Writer One, Writer Two"
      }});
    }
    throw new Error("Unexpected name-only credits request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/movie/cbx_77883.json"
    ));
    assert.equal(response.status, 200);
    const { meta } = await response.json();
    assert.deepEqual(meta.app_extras.cast, [
      { name: "Actor One" }, { name: "Actor Two" }
    ]);
    assert.deepEqual(meta.app_extras.directors, [{ name: "Director One" }]);
    assert.deepEqual(meta.app_extras.writers, [
      { name: "Writer One" }, { name: "Writer Two" }
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});


test("CinemaBox series metadata discovers every season from the official LAST_SEASONS shelf", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  const requestedPlayers = [];
  let urlSearchParamsSeen = false;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/shows/dynamic/17950") {
      const info = {
        id: 17950, type: "SERIES", title: "الدبور",
        current_season_id: 6138, release_year: 2007, imdb_rating: "7.6"
      };
      if (url.searchParams.has("season_id")) urlSearchParamsSeen = true;
      return Response.json({
        post_info: info,
        sections: [{
          title: "Last Seasons",
          section_type: "LAST_SEASONS",
          data: [
            { id: 6138, title: "Season 1", season_number: 1, card_type: "seasonPoster" },
            { id: 6139, title: "Season 2", season_number: 2, card_type: "seasonPoster" }
          ]
        }]
      });
    }
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname.startsWith("/api/v4/shows/seasons/player/")) {
      const seasonId = url.pathname.split("/").at(-1);
      requestedPlayers.push(seasonId);
      const count = seasonId === "6138" ? 34 : 35;
      const season = seasonId === "6138" ? 1 : 2;
      return Response.json({
        episodes: Array.from({ length: count }, (_, index) => ({
          id: 146000 + (season === 1 ? index : 34 + index),
          title: "Episode " + (index + 1),
          episode_number: index + 1,
          image: "https://img.test/episode-" + season + "-" + (index + 1) + ".jpg"
        }))
      });
    }
    if (url.hostname === "cinema.albox.co") {
      return new Response("Not found", { status: 404 });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      return Response.json({ metas: [] });
    }
    throw new Error("Unexpected series metadata request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/series/cbx_17950.json"
    ));
    assert.equal(response.status, 200);
    const { meta } = await response.json();
    assert.equal(meta.releaseInfo, "2007");
    assert.equal(meta.imdbRating, "7.6");
    assert.equal(meta.videos.length, 69);
    assert.deepEqual(
      [...new Set(meta.videos.map(video => video.season))],
      [1, 2]
    );
    assert.equal(meta.videos.filter(video => video.season === 1).length, 34);
    assert.equal(meta.videos.filter(video => video.season === 2).length, 35);
    assert.equal(meta.videos[0].id, "cbx_17950:1:1");
    assert.equal(meta.videos.at(-1).id, "cbx_17950:2:35");
    assert.deepEqual(requestedPlayers, ["6138", "6139"]);
    assert.equal(urlSearchParamsSeen, false, "season discovery must use the ordinary dynamic response");
    assert.equal(meta.videos.some(video => "streams" in video), false,
      "CinemaBox Library must remain metadata-only");
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});


test("a one-season LAST_SEASONS shelf discovers only adjacent seasons verified to the same series", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  const requestedPlayers = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/shows/dynamic/17950") {
      return Response.json({
        post_info: {
          id: "17950", type: "SERIES", title: "الدبور",
          current_season_id: 6138, release_year: 2007
        },
        sections: [{
          section_type: "LAST_SEASONS",
          data: [{ id: 6138, title: "Season 1", season_number: 1 }]
        }]
      });
    }
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname.startsWith("/api/v4/shows/seasons/player/")) {
      const seasonId = url.pathname.split("/").at(-1);
      requestedPlayers.push(seasonId);
      if (seasonId === "6138") return Response.json({
        season: { id: 6138, season_number: 1 },
        episodes: Array.from({ length: 34 }, (_, index) => ({
          id: 146000 + index, episode_number: index + 1, season_number: 1
        }))
      });
      if (seasonId === "6139") return Response.json({
        show_id: "17950", show_title: "الدبور",
        season: { id: 6139, season_number: 2 },
        episodes: Array.from({ length: 35 }, (_, index) => ({
          id: 146100 + index, episode_number: index + 1, season_number: 2
        }))
      });
      if (seasonId === "6140") return Response.json({
        show_id: "99999", show_title: "مسلسل آخر",
        season: { id: 6140, season_number: 2 },
        episodes: [{ id: 146200, episode_number: 1, season_number: 2 }]
      });
      return new Response("Not found", { status: 404 });
    }
    if (url.hostname === "cinema.albox.co") return new Response("Not found", { status: 404 });
    if (url.hostname === "v3-cinemeta.strem.io") return Response.json({ metas: [] });
    throw new Error("Unexpected season discovery request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/meta/series/cbx_17950.json"
    ));
    assert.equal(response.status, 200);
    const { meta } = await response.json();
    assert.equal(meta.videos.filter(video => video.season === 1).length, 34);
    assert.equal(meta.videos.filter(video => video.season === 2).length, 35);
    assert.equal(meta.videos.length, 69);
    assert.ok(requestedPlayers.includes("6139"), "the adjacent season should be probed");
    assert.ok(requestedPlayers.includes("6140"), "a mismatched series candidate should be rejected");
    assert.ok(!meta.videos.some(video => video.season === 3),
      "episodes from another series must never be added");
    assert.equal(meta.videos.some(video => "streams" in video), false);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});


test("incomplete CinemaBox seasons are supplemented by matching Cinemeta episodes", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/shows/dynamic/17951") {
      return Response.json({ post_info: {
        id: 17951, type: "SERIES", title: "Partial Season Coverage",
        current_season_id: 7001, imdb_id: "tt0108778"
      }});
    }
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/seasons/player/7001") {
      return Response.json({ episodes: [
        { id: 1, title: "CinemaBox Pilot", episode_number: 1, description: "Native summary" },
        { id: 2, title: "CinemaBox Episode Two", episode_number: 2 }
      ]});
    }
    if (url.hostname === "cinema.albox.co") return new Response("Not found", { status: 404 });
    if (url.hostname === "v3-cinemeta.strem.io" &&
        url.pathname === "/meta/series/tt0108778.json") {
      return Response.json({ meta: {
        id: "tt0108778", type: "series", name: "External Series",
        releaseInfo: "1994", imdbRating: "8.9",
        videos: [
          { id: "tt0108778:1:1", title: "External Pilot", season: 1, episode: 1 },
          { id: "tt0108778:1:2", title: "External Episode Two", season: 1, episode: 2 },
          { id: "tt0108778:2:1", title: "Season Two Pilot", season: 2, episode: 1 },
          { id: "tt0108778:2:2", title: "Season Two Episode Two", season: 2, episode: 2 }
        ]
      }});
    }
    throw new Error("Unexpected metadata request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/meta/series/cbx_17951.json"));
    assert.equal(response.status, 200);
    const { meta } = await response.json();
    assert.equal(meta.releaseInfo, "1994");
    assert.equal(meta.imdbRating, "8.9");
    assert.equal(meta.videos.length, 4);
    assert.deepEqual(meta.videos.map(video => video.id), [
      "cbx_17951:1:1", "cbx_17951:1:2", "cbx_17951:2:1", "cbx_17951:2:2"
    ]);
    assert.equal(meta.videos[0].title, "CinemaBox Pilot");
    assert.equal(meta.videos[0].overview, "Native summary");
    assert.equal(meta.videos[2].title, "Season Two Pilot");
    assert.equal(meta.videos.some(video => "streams" in video), false);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});


test("CinemaBox nested rating sources expose only the explicitly IMDb-labeled score and age rating", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = undefined;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "pucinema.albox.co" &&
        url.pathname === "/api/v4/shows/shows/dynamic/17952") {
      return Response.json({ post_info: {
        id: 17952,
        type: "MOVIE",
        title: "Nested Rating Source Movie",
        release_date: "946684800000",
        rating: {
          value: 6.2,
          age: "PG-13",
          sources: [
            { title: "IMDb", value: 7.6, max_value: 10 },
            { title: "TMDB", value: 6.2, max_value: 10 }
          ]
        }
      }});
    }
    if (url.hostname === "cinema.albox.co") return new Response("Not found", { status: 404 });
    if (url.hostname === "v3-cinemeta.strem.io") return Response.json({ metas: [] });
    throw new Error("Unexpected metadata request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/meta/movie/cbx_17952.json"));
    assert.equal(response.status, 200);
    const { meta } = await response.json();
    assert.equal(meta.releaseInfo, "2000");
    assert.equal(meta.imdbRating, "7.6");
    assert.equal(meta.ageRating, "PG-13");
    assert.equal(meta.app_extras.certification, "PG-13");
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});


test("catalog cards hydrate missing year and IMDb rating from one CinemaBox detail lookup", async () => {
  let detailCalls = 0;
  const item = {
    id: 501, type: "MOVIE", title: "Card Without Metadata",
    style: { image: "https://online02.albox.co/shows/card.jpg" }
  };
  const meta = await mapHomeItem(item, { type: "movie" }, "", item,
    "https://example.test", false, {
      matchesGenre: () => true,
      yearOf: value => {
        const date = new Date(Number(value));
        return Number.isFinite(date.getTime()) ? String(date.getUTCFullYear()) : "";
      },
      dateTextOf: value => {
        const date = new Date(Number(value));
        return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : String(value);
      },
      findImdbMeta: async () => null,
      writeSourceMeta: async () => {},
      proxyCinemaBoxImage: value => value,
      genreNames: () => [],
      getCatalogDetails: async () => {
        detailCalls++;
        return {
          id: 501, type: "MOVIE", title: "Card Without Metadata",
          release_date: "946684800000",
          rating: { value: 6.2, sources: [
            { title: "IMDb", value: 7.6 },
            { title: "TMDB", value: 6.2 }
          ]}
        };
      }
    });
  assert.equal(detailCalls, 1);
  assert.equal(meta.releaseInfo, "2000");
  assert.equal(meta.imdbRating, "7.6");
});
