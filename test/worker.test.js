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
test("manifest declares Nuvio movie and series catalogs", async () => {
  const response = await worker.fetch(new Request("https://example.test/manifest.json"));
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.deepEqual(manifest.types, ["movie", "series"]);
  assert.equal(manifest.catalogs.length, 14);
  assert.ok(manifest.catalogs.some(c => c.id === "cinemabox-movies-new" && c.name.includes("أحدث الأفلام")));
  assert.ok(manifest.catalogs.some(c => c.id === "cinemabox-series-new" && c.name.includes("أحدث المسلسلات")));
  assert.ok(manifest.catalogs.some(c => c.id === "cinemabox-horror-movies"));
  assert.ok(manifest.catalogs.some(c => c.id === "cinemabox-horror-series"));
  assert.ok(manifest.catalogs.some(c => c.id === "cinemabox-trending-series"));
  assert.ok(manifest.catalogs.some(c => c.id === "cinemabox-anime"));
  assert.ok(manifest.catalogs.every(c => c.extra.some(e => e.name === "skip")));
  assert.ok(manifest.catalogs.find(c => c.id === "cinemabox-movies").extra.some(e => e.name === "search"));
  assert.ok(manifest.catalogs.find(c => c.id === "cinemabox-series").extra.some(e => e.name === "search"));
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
