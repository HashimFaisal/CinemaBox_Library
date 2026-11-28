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
  assert.equal(body.version, "1.1.0");
});

test("manifest exposes the curated movie and series catalogs", async () => {
  const response = await worker.fetch(new Request("https://example.test/manifest.json"));
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.equal(manifest.version, "1.1.0");
  assert.equal(manifest.name, "CinemaBox Library");
  assert.deepEqual(manifest.types, ["movie", "series"]);
  assert.equal(manifest.catalogs.length, 36);\n  assert.ok(manifest.catalogs.some(catalog => catalog.id === "horror-movies" && catalog.type === "movie"));\n  assert.ok(manifest.catalogs.some(catalog => catalog.id === "magic-series" && catalog.type === "series"));\n  assert.ok(manifest.catalogs.some(catalog => catalog.id === "netflix-movies" && catalog.type === "movie"));\n  assert.ok(manifest.catalogs.some(catalog => catalog.id === "netflix-series" && catalog.type === "series"));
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
