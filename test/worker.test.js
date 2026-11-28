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
  assert.equal(manifest.version, "0.4.0");
  assert.equal(manifest.catalogs.length, 38);
  for (const id of ["cinemabox-movies-new", "cinemabox-series-new", "cinemabox-featured-movies", "cinemabox-trending-series", "cinemabox-movies-must-see", "cinemabox-shows-must-watch", "cinemabox-anime", "cinemabox-top-anime", "cinemabox-tv-shows", "cinemabox-cartoon", "cinemabox-movies-2026", "cinemabox-series-2026", "cinemabox-arabic-series", "cinemabox-horror-movies-2026", "cinemabox-horror-series-2026", "cinemabox-iraq-trending", "cinemabox-netflix-movies", "cinemabox-apple-tv-plus-series", "cinemabox-prime-video-movies", "cinemabox-disney-plus-series", "cinemabox-hbo-movies", "cinemabox-paramount-plus-series", "cinemabox-hulu-movies", "cinemabox-warner-bros", "cinemabox-universal-pictures", "cinemabox-sony-pictures", "cinemabox-lionsgate", "cinemabox-20th-century-studios", "cinemabox-mgm"]) {
    assert.ok(manifest.catalogs.some(c => c.id === id), "missing " + id);
  }
  assert.ok(manifest.catalogs.every(c => c.extra.some(e => e.name === "skip")));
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
