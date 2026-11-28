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
  assert.equal(body.version, "1.2.0");
});

test("manifest exposes the curated movie and series catalogs", async () => {
  const response = await worker.fetch(new Request("https://example.test/manifest.json"));
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.equal(manifest.version, "1.2.0");
  assert.equal(manifest.name, "CinemaBox Library");
  assert.deepEqual(manifest.types, ["movie", "series"]);
  assert.equal(manifest.catalogs.length, 36);
  assert.ok(manifest.catalogs.some(catalog => catalog.id === "horror-movies" && catalog.type === "movie"));
  assert.ok(manifest.catalogs.some(catalog => catalog.id === "magic-series" && catalog.type === "series"));
  assert.ok(manifest.catalogs.some(catalog => catalog.id === "netflix-movies" && catalog.type === "movie"));
  assert.ok(manifest.catalogs.some(catalog => catalog.id === "netflix-series" && catalog.type === "series"));
  assert.ok(manifest.resources.some(resource => resource.name === "meta"));
});

test("legacy catalog identifiers remain disabled", async () => {
  const ids = [
    "cinemabox-movies-new", "cinemabox-series-new", "cinemabox-featured-movies",
    "cinemabox-trending-series", "cinemabox-movies-must-see", "cinemabox-shows-must-watch",
    "cinemabox-anime", "cinemabox-top-anime", "cinemabox-tv-shows", "cinemabox-cartoon",
    "cinemabox-movies", "cinemabox-series"
  ];
  for (const type of ["movie", "series"]) {
    for (const id of ids) {
      const response = await worker.fetch(new Request(`https://example.test/catalog/${type}/${id}.json`));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { metas: [] });
    }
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

test("platform shelves use native CinemaBox home sections and split by actual content type", async () => {
  const originalFetch = globalThis.fetch;
  const records = {
    101: { type: "SERIES", title: "Lupin" },
    102: { type: "MOVIE", title: "Netflix Sample Film" },
    201: { type: "SERIES", title: "Betty" },
    202: { type: "MOVIE", title: "HBO Sample Film" },
    301: { type: "MOVIE", title: "Venom" },
    302: { type: "SERIES", title: "Marvel Sample Series" },
    401: { type: "MOVIE", title: "Coco" },
    402: { type: "SERIES", title: "Disney Sample Series" },
    501: { type: "MOVIE", title: "Apple TV Sample Film" },
    502: { type: "SERIES", title: "Apple TV Sample Series" }
  };
  const brands = [
    ["Netflix", 101, 102, 9001],
    ["HBO", 201, 202, 9002],
    ["Marvel", 302, 301, 9003],
    ["Disney", 402, 401, 9004],
    ["Apple TV", 502, 501, 9005]
  ];
  const sections = brands.flatMap(([title, firstId, secondId, linkerId], index) => [
    {
      id: 700 + index * 2, title: title + " Series", type: "section", section_type: "poster",
      linker: { id: linkerId, type: "section" },
      data: [{ id: firstId, type: records[firstId].type, title: records[firstId].title }]
    },
    {
      id: 701 + index * 2, title: title + " Movies", type: "section", section_type: "poster",
      linker: { id: linkerId + 100, type: "section" },
      data: [{ id: secondId, type: records[secondId].type, title: records[secondId].title }]
    }
  ]);
  const cases = [
    ["series", "netflix-series", "Lupin"],
    ["movie", "netflix-movies", "Netflix Sample Film"],
    ["series", "hbo-series", "Betty"],
    ["movie", "hbo-movies", "HBO Sample Film"],
    ["movie", "marvel-movies", "Venom"],
    ["series", "marvel-series", "Marvel Sample Series"],
    ["movie", "disney-movies", "Coco"],
    ["series", "disney-series", "Disney Sample Series"],
    ["movie", "apple-tv-movies", "Apple TV Sample Film"],
    ["series", "apple-tv-series", "Apple TV Sample Series"]
  ];
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requested.push(url);
    if (url.hostname === "pucinema.albox.co" && url.pathname === "/api/v4/home") {
      return Response.json({ Discover: { sections } });
    }
    if (url.hostname === "pucinema.albox.co" && url.pathname.startsWith("/api/v4/shows/shows/dynamic/")) {
      const id = Number(url.pathname.split("/").pop());
      const record = records[id];
      if (!record) throw new Error("Unknown CinemaBox fixture " + id);
      return Response.json({ post_info: {
        id, type: record.type, title: record.title, release_date: 1704067200000,
        genres: ["Drama"], image: "https://images.example/" + id + ".jpg"
      } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      const encoded = url.pathname.split("search=")[1] || "";
      const title = decodeURIComponent(encoded.replace(/\.json$/i, ""));
      return Response.json({ metas: [{
        id: "tt" + String(1000000 + Object.keys(records).find(id => records[id].title === title)),
        type: url.pathname.includes("/series/") ? "series" : "movie",
        name: title, releaseInfo: "2024"
      }] });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };

  try {
    for (const [type, id, expectedTitle] of cases) {
      const response = await worker.fetch(new Request(`https://example.test/catalog/${type}/${id}.json`));
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body.metas.map(meta => meta.name), [expectedTitle], id);
    }
    assert.ok(requested.filter(url => url.pathname === "/api/v4/home").length >= cases.length);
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
  assert.equal(manifest.catalogs.length, 36);
});
