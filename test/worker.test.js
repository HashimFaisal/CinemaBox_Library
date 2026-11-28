import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { onRequest } from "../functions/[[path]].js";

test("health endpoint responds with service identity", async () => {
  const response = await worker.fetch(new Request("https://example.test/health"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, "CinemaBox Library");
  assert.equal(body.version, "1.3.0");
});

test("manifest exposes the curated movie and series catalogs", async () => {
  const response = await worker.fetch(new Request("https://example.test/manifest.json"));
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.equal(manifest.version, "1.3.0");
  assert.equal(manifest.name, "CinemaBox Library");
  assert.deepEqual(manifest.types, ["movie", "series"]);
  assert.equal(manifest.catalogs.length, 40);
  assert.ok(manifest.catalogs.some(catalog => catalog.id === "horror-movies" && catalog.type === "movie"));
  assert.ok(manifest.catalogs.some(catalog => catalog.id === "magic-series" && catalog.type === "series"));
  assert.ok(manifest.catalogs.some(catalog => catalog.id === "netflix-series" && catalog.type === "series"));
  assert.ok(manifest.resources.some(resource => resource.name === "meta"));

  const catalogResource = manifest.resources.find(resource => resource.name === "catalog");
  const metaResource = manifest.resources.find(resource => resource.name === "meta");
  assert.deepEqual(catalogResource.types, ["movie", "series"]);
  assert.equal(Object.hasOwn(catalogResource, "idPrefixes"), false);
  assert.deepEqual(metaResource.idPrefixes, ["tt"]);
  assert.ok(manifest.catalogs.every(catalog =>
    catalog.extra?.some(extra => extra.name === "skip") && catalog.pageSize === 20
  ));
  assert.ok(manifest.catalogs.filter(catalog =>
    ["netflix-series", "hbo-series", "marvel-movies", "disney-movies"].includes(catalog.id)
  ).every(catalog => catalog.extra.length === 1));
  const collectionIds = new Set(["netflix-series", "hbo-series", "marvel-movies", "disney-movies"]);
  const homeIds = new Set([
    "cinemabox-movies-new", "cinemabox-series-new", "cinemabox-featured-movies",
    "cinemabox-trending-series", "cinemabox-movies-must-see", "cinemabox-shows-must-watch",
    "cinemabox-anime", "cinemabox-top-anime", "cinemabox-tv-shows", "cinemabox-cartoon"
  ]);
  assert.ok(manifest.catalogs.filter(catalog => !collectionIds.has(catalog.id) && !homeIds.has(catalog.id))
    .every(catalog => catalog.extra.some(extra => extra.name === "search")));
  assert.ok(manifest.catalogs.every(catalog => catalog.extra.every(extra => extra.isRequired === false)));
});

test("all ten native CinemaBox home sections are restored and return mapped catalog items", async () => {
  const originalFetch = globalThis.fetch;
  const sections = [
    ["Movies", "1001", "MOVIE", "Latest Film"],
    ["Series", "1002", "SERIES", "Latest Series"],
    ["Featured Movies", "1003", "MOVIE", "Featured Film"],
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
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections } });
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
      "cinemabox-anime", "cinemabox-top-anime", "cinemabox-tv-shows", "cinemabox-cartoon"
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
      assert.ok(/^tt\d+$/.test(body.metas[0].id), id);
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

test("latest movie catalog sends source filters and preserves CinemaBox release year", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requested.push(url);
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/search") {
      return Response.json({ results: [{ id: 111, type: "MOVIE", title: "Sample Film", year: 2026 }] });
    }
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/shows/shows/dynamic/111") {
      return Response.json({ post_info: {
        id: 111, type: "MOVIE", title: "Sample Film", release_date: 1767225600000,
        genres: ["Adventure"], image: "https://images.example/poster.jpg"
      } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      return Response.json({ metas: [{
        id: "tt1234567", type: "movie", name: "Sample Film", releaseInfo: "2026",
        poster: "https://images.example/cinemeta-poster.jpg"
      }] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };

  try {
    const response = await worker.fetch(new Request("https://example.test/catalog/movie/latest-movies.json"));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1);
    assert.equal(body.metas[0].id, "tt1234567");
    assert.equal(body.metas[0].releaseInfo, "2026");
    const search = requested.find(url => url.pathname === "/api/v4/search");
    assert.ok(search);
    assert.equal(search.searchParams.get("category_id"), "18");
    assert.equal(search.searchParams.get("sort"), "release_date");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Magic series scan uses Cartoon category and verifies detail genres", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requested.push(url);
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/search") {
      return Response.json({ results: [{ id: 26899, type: "SERIES", title: "انا وميا", year: 2016 }] });
    }
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/shows/shows/dynamic/26899") {
      return Response.json({ post_info: {
        id: 26899, type: "SERIES", title: "انا وميا", release_date: 1478563200000,
        genres: ["Adventure", "Magic"], current_season_id: 1234, season_number: 1
      } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      return Response.json({ metas: [{
        id: "tt7654321", type: "series", name: "انا وميا", releaseInfo: "2016"
      }] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };

  try {
    const response = await worker.fetch(new Request("https://example.test/catalog/series/magic-series.json"));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1);
    assert.equal(body.metas[0].id, "tt7654321");
    assert.ok(body.metas[0].genres.includes("Magic"));
    const search = requested.find(url => url.pathname === "/api/v4/search");
    assert.ok(search);
    assert.equal(search.searchParams.get("category_id"), "39");
    assert.equal(search.searchParams.has("genre"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("verified platform shelves use native CinemaBox collection IDs and actual content types", async () => {
  const originalFetch = globalThis.fetch;
  const fixtures = {
    27: { id: 13734, type: "SERIES", title: "Lupin" },
    32: { id: 15406, type: "SERIES", title: "Betty" },
    6: { id: 24271, type: "MOVIE", title: "Venom: Let There Be Carnage" },
    25: { id: 10464, type: "MOVIE", title: "Coco" }
  };
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requested.push(url);
    const match = url.pathname.match(/\/api\/v4\/shows\/collections\/(\d+)\/more$/);
    if (url.hostname === "pucinema.albox.co" && match) {
      const item = fixtures[Number(match[1])];
      if (!item) throw new Error("Unknown collection " + match[1]);
      return Response.json({ results: [item], pagination: { current_page: 1, total_pages: 1 }, info: {} });
    }
    if (url.hostname === "pucinema.albox.co" && url.pathname.startsWith("/api/v4/shows/shows/dynamic/")) {
      const id = Number(url.pathname.split("/").pop());
      const item = Object.values(fixtures).find(value => value.id === id);
      if (!item) throw new Error("Unknown CinemaBox item " + id);
      return Response.json({ post_info: {
        id, type: item.type, title: item.title, release_date: 1704067200000,
        genres: ["Drama"], image: "https://images.example/" + id + ".jpg"
      } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      const title = decodeURIComponent((url.pathname.split("search=")[1] || "").replace(/\.json$/i, ""));
      return Response.json({ metas: [{
        id: "tt" + String(1000000 + Object.values(fixtures).findIndex(item => item.title === title)),
        type: url.pathname.includes("/series/") ? "series" : "movie",
        name: title, releaseInfo: "2024"
      }] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };

  const cases = [
    ["series", "netflix-series", 27, "Lupin"],
    ["series", "hbo-series", 32, "Betty"],
    ["movie", "marvel-movies", 6, "Venom: Let There Be Carnage"],
    ["movie", "disney-movies", 25, "Coco"]
  ];
  try {
    for (const [type, id, collectionId, expectedTitle] of cases) {
      const response = await worker.fetch(new Request(`https://example.test/catalog/${type}/${id}.json`));
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body.metas.map(meta => meta.name), [expectedTitle], id);
      assert.ok(requested.some(url => url.pathname === `/api/v4/shows/collections/${collectionId}/more`));
    }
    assert.equal(requested.some(url => url.pathname === "/api/v4/home"), false);
    assert.equal(requested.some(url => url.pathname.includes("/api/v4/search")), false);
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
  assert.equal(manifest.catalogs.length, 40);
});
