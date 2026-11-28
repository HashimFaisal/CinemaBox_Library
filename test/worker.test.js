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
});
test("manifest declares the approved curated catalog set", async () => {
  const response = await worker.fetch(new Request("https://example.test/manifest.json"));
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.deepEqual(manifest.types, ["movie", "series"]);
  assert.equal(manifest.version, "0.9.0");
  assert.equal(manifest.catalogs.length, 12);
  for (const id of ["cinemabox-movies-new", "cinemabox-series-new", "cinemabox-featured-movies", "cinemabox-trending-series", "cinemabox-movies-must-see", "cinemabox-shows-must-watch", "cinemabox-anime", "cinemabox-top-anime", "cinemabox-tv-shows", "cinemabox-cartoon"]) {
    assert.ok(manifest.catalogs.some(c => c.id === id), "missing " + id);
  }
  assert.ok(manifest.catalogs.every(c => c.extra.some(e => e.name === "skip")));
  assert.ok(!manifest.catalogs.some(c => /2026|horror|arabic|netflix|disney|hbo|warner|universal|sony|lionsgate|mgm|iraq/i.test(c.id)), "curated/extra shelves should be removed");
  assert.ok(manifest.catalogs.every(c => {
    const genre = c.extra.find(e => e.name === "genre");
    return genre && genre.options.includes("Drama") && genre.options.includes("Horror");
  }), "every catalog should expose Nuvio genre filters");
  assert.ok(manifest.catalogs.find(c => c.id === "cinemabox-movies").extra.some(e => e.name === "search"));
  assert.ok(manifest.catalogs.find(c => c.id === "cinemabox-series").extra.some(e => e.name === "search"));
});
test("home catalogs resolve live section titles instead of fixed section IDs", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/home")) {
      return new Response(JSON.stringify({ sections: [
        { id: "changed-id-1", title: "Movies", data: [
          { id: "cinema-90001", type: "MOVIE", title: "The Matrix", style: { image: "https://img.test/matrix.jpg" } }
        ] }
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname.includes("/shows/shows/dynamic/cinema-90001")) {
      return new Response(JSON.stringify({ post_info: {
        id: "cinema-90001", type: "MOVIE", title: "The Matrix",
        release_date: "1999-03-31", image: "https://img.test/matrix.jpg"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      return new Response(JSON.stringify({ metas: [
        { id: "tt0133093", type: "movie", name: "The Matrix", releaseInfo: "1999",
          poster: "https://img.test/matrix-poster.jpg" }
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1);
    assert.equal(body.metas[0].id, "tt0133093");
    assert.equal(body.metas[0].name, "The Matrix");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("home catalogs extract shelves from the official Discover.sections response", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/home")) {
      return new Response(JSON.stringify({ Discover: { sections: [
        { id: "discover-movies-42", title: "Movies", data: [
          { id: "cinema-discover-1", type: "MOVIE", title: "Discover shelf movie" }
        ] }
      ] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname.includes("/shows/shows/dynamic/cinema-discover-1")) {
      return new Response(JSON.stringify({ post_info: {
        id: "cinema-discover-1", type: "MOVIE", title: "Discover shelf movie",
        release_date: "2024-01-01"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      return new Response(JSON.stringify({ metas: [
        { id: "tt9900042", type: "movie", name: "Discover shelf movie", releaseInfo: "2024" }
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1);
    assert.equal(body.metas[0].id, "tt9900042");
    assert.equal(body.metas[0].name, "Discover shelf movie");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("native shelves continue from the source cursor using Nuvio's returned-item skip", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const memory = new Map();
  globalThis.caches = { default: {
    async match(request) {
      const response = memory.get(typeof request === "string" ? request : request.url);
      return response ? response.clone() : undefined;
    },
    async put(request, response) {
      memory.set(typeof request === "string" ? request : request.url, response.clone());
    }
  }};
  let requestedSectionPage = "";
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/home")) {
      return new Response(JSON.stringify({ sections: [
        { id: 77, title: "Movies", pagination: { total_pages: 3 }, data: [
          { id: "cinema-first-page", type: "MOVIE", title: "First page movie" }
        ] }
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname.endsWith("/home/section/77/more")) {
      requestedSectionPage = url.search;
      return new Response(JSON.stringify({ results: [
        { id: "cinema-second-page", type: "MOVIE", title: "Second page movie" }
      ], pagination: { current_page: 2, total_pages: 3 } }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    if (url.pathname.includes("/shows/shows/dynamic/cinema-first-page")) {
      return new Response(JSON.stringify({ post_info: {
        id: "cinema-first-page", type: "MOVIE", title: "First page movie",
        release_date: "2025-01-01"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname.includes("/shows/shows/dynamic/cinema-second-page")) {
      return new Response(JSON.stringify({ post_info: {
        id: "cinema-second-page", type: "MOVIE", title: "Second page movie",
        release_date: "2025-01-01"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      const first = url.href.includes(encodeURIComponent("First page movie"));
      return new Response(JSON.stringify({ metas: [
        { id: first ? "tt9000001" : "tt9000002", type: "movie",
          name: first ? "First page movie" : "Second page movie", releaseInfo: "2025" }
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const firstResponse = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    const firstBody = await firstResponse.json();
    assert.equal(firstBody.metas.length, 1);
    assert.equal(firstBody.metas[0].id, "tt9000001");

    const nextResponse = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json/skip=1"
    ));
    const nextBody = await nextResponse.json();
    assert.equal(requestedSectionPage, "?page_size=20&page_number=2");
    assert.equal(nextBody.metas.length, 1);
    assert.equal(nextBody.metas[0].id, "tt9000002");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test("search uses the official 25-item query without a forced type parameter", async () => {
  const originalFetch = globalThis.fetch;
  let requestedSearch = null;
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/search")) {
      requestedSearch = url;
      return new Response(JSON.stringify({
        results: [{ id: "cinema-search-1", type: "MOVIE", title: "The Matrix" }],
        pagination: { current_page: 1, total_pages: 1 }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname.includes("/shows/shows/dynamic/cinema-search-1")) {
      return new Response(JSON.stringify({ post_info: {
        id: "cinema-search-1", type: "MOVIE", title: "The Matrix",
        release_date: "1999-03-31"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      return new Response(JSON.stringify({ metas: [
        { id: "tt0133093", type: "movie", name: "The Matrix", releaseInfo: "1999" }
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies.json/search=matrix"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(requestedSearch.searchParams.get("page_size"), "25");
    assert.equal(requestedSearch.searchParams.get("page_number"), "1");
    assert.equal(requestedSearch.searchParams.get("term"), "matrix");
    assert.equal(requestedSearch.searchParams.has("type"), false);
    assert.equal(body.metas.length, 1);
    assert.equal(body.metas[0].id, "tt0133093");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("search catalogs apply Nuvio genre filters and return string genre names", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/search")) {
      return new Response(JSON.stringify({
        results: [{ id: "cinema-genre-1", type: "MOVIE", title: "Drama Example" }],
        pagination: { current_page: 1, total_pages: 1 }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname.includes("/shows/shows/dynamic/cinema-genre-1")) {
      return new Response(JSON.stringify({ post_info: {
        id: "cinema-genre-1", type: "MOVIE", title: "Drama Example",
        release_date: "2024-01-01", genres: [{ id: 18, name: "Drama" }]
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      return new Response(JSON.stringify({ metas: [
        { id: "tt9000018", type: "movie", name: "Drama Example", releaseInfo: "2024" }
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies.json/search=drama&genre=Drama"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.metas.length, 1);
    assert.deepEqual(body.metas[0].genres, ["Drama"]);
    const filteredOut = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies.json/search=drama&genre=Action"
    ));
    assert.equal((await filteredOut.json()).metas.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("home movie shelves show CinemaBox release years and sort newest first", async () => {
  const originalFetch = globalThis.fetch;
  const records = [
    { id: "cinema-old", title: "Older Example", release_date: "2020-04-01" },
    { id: "cinema-new", title: "Newest Example", release_date: "2026-02-10" },
    { id: "cinema-mid", title: "Middle Example", release_date: "2023-08-15" }
  ];
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/home")) {
      return new Response(JSON.stringify({ Discover: { sections: [
        { id: "movies-sort-test", title: "Movies", data: records.map(item => ({
          id: item.id, type: "MOVIE", title: item.title
        })) }
      ] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const detail = records.find(item => url.pathname.endsWith("/shows/shows/dynamic/" + item.id));
    if (detail) {
      return new Response(JSON.stringify({ post_info: {
        id: detail.id, type: "MOVIE", title: detail.title, release_date: detail.release_date
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.hostname === "v3-cinemeta.strem.io") {
      const title = records.find(item => url.href.includes(encodeURIComponent(item.title)))?.title;
      return new Response(JSON.stringify({ metas: title ? [{
        id: title === "Older Example" ? "tt9100001" :
          title === "Newest Example" ? "tt9100002" : "tt9100003",
        type: "movie", name: title, releaseInfo: "1999"
      }] : [] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    const body = await response.json();
    assert.deepEqual(body.metas.map(meta => meta.id), ["tt9100002", "tt9100003", "tt9100001"]);
    assert.deepEqual(body.metas.map(meta => meta.releaseInfo), ["2026", "2023", "2020"]);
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
});
