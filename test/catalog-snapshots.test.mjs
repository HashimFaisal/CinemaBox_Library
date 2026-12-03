import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { catalogSnapshotPath, withSnapshotRoutes } from "../scripts/catalog-snapshots.mjs";
import { buildManifest, createAddon } from "../src/addon.js";

test("home catalog snapshots use the exact Nuvio catalog route", () => {
  assert.equal(catalogSnapshotPath({ type: "movie", id: "latest-movies" }), "/catalog/movie/cbx-home-latest-movies.json");
  assert.equal(catalogSnapshotPath({ type: "series", id: "cbx-latest-series" }), "/catalog/series/cbx-home-latest-series.json");
  assert.throws(() => catalogSnapshotPath({ type: "person", id: "latest" }), /Invalid home catalog row/);
  assert.throws(() => catalogSnapshotPath({ type: "movie", id: "../manifest" }), /Invalid home catalog row/);
});


test("static home aliases do not advertise pagination, while original IDs remain dynamic in Discover", () => {
  const manifest = buildManifest("https://library.test", { staticHome: true });
  const snapshot = manifest.catalogs.find((item) => item.id === "cbx-home-trending");
  const dynamic = manifest.catalogs.find((item) => item.id === "cbx-latest-movies");
  assert.ok(snapshot);
  assert.deepEqual(snapshot.extra, []);
  assert.ok(dynamic);
  assert.match(dynamic.name, /^تصفح كامل:/);
  assert.ok(dynamic.extra.some((item) => item.name === "skip"));
  assert.ok(dynamic.extra.some((item) => item.name === "genre"));
  assert.ok(dynamic.extra.some((item) => item.name === "search"));
  assert.equal(manifest.catalogs.some((item) => item.id === "cbx-home-latest-movies"), true);
});

test("configured manifests retain the original paginated home catalog IDs", () => {
  const manifest = buildManifest("https://library.test", { staticHome: false });
  const original = manifest.catalogs.find((item) => item.id === "cbx-trending");
  assert.ok(original);
  assert.ok(original.extra.some((item) => item.name === "skip"));
  assert.equal(manifest.catalogs.some((item) => item.id === "cbx-home-trending"), false);
});

test("snapshot routes exclude only exact static pages and preserve existing rules", () => {
  const current = { version: 1, include: ["/*"], exclude: ["/", "/index.html"] };
  const next = withSnapshotRoutes(current, [
    "/catalog/movie/cbx-home-latest-movies.json",
    "/catalog/series/cbx-home-latest-series.json",
    "/catalog/movie/cbx-home-latest-movies.json",
  ]);
  assert.deepEqual(next.include, ["/*"]);
  assert.deepEqual(next.exclude, [
    "/",
    "/catalog/movie/cbx-home-latest-movies.json",
    "/catalog/series/cbx-home-latest-series.json",
    "/index.html",
  ]);
});

test("Pages route budget is checked before deployment", () => {
  assert.throws(() => withSnapshotRoutes({ include: ["/*"], exclude: [] }, Array.from({ length: 100 }, (_, i) => `/catalog/movie/${i}.json`)), /at most 100 rules/);
});

test("Pages Functions router remains enabled and Advanced Mode worker is absent", () => {
  assert.ok(existsSync(new URL("../functions/[[path]].js", import.meta.url)));
  assert.equal(existsSync(new URL("../public/_worker.js", import.meta.url)), false);
  const routes = JSON.parse(readFileSync(new URL("../public/_routes.json", import.meta.url), "utf8"));
  assert.deepEqual(routes.include, ["/*"]);
  assert.ok(routes.exclude.includes("/"));
});

test("home alias falls back to the original dynamic resolver before its static file is deployed", async () => {
  const calls = [];
  const addon = createAddon({
    fetchImpl: async (url) => {
      calls.push(String(url));
      return Response.json({ pagination: { current_page: 1, total_pages: 0 }, results: [] });
    },
  });
  const response = await addon.handle(new Request("https://library.test/catalog/movie/cbx-home-latest-movies.json"));
  assert.equal(response.status, 200);
  assert.ok(Array.isArray((await response.json()).metas));
  assert.equal(calls.length, 1);
});

test("snapshot refresh route is admin-only and uses the live catalog resolver", async () => {
  const calls = [];
  const addon = createAddon({
    fetchImpl: async (url) => {
      calls.push(String(url));
      return Response.json({ pagination: { current_page: 1, total_pages: 0 }, results: [] });
    },
  });
  const env = { CBX_ADMIN_TOKEN: "snapshot-test-token" };
  const url = "https://library.test/_cbx/snapshot/movie/cbx-latest-movies.json";
  const denied = await addon.handle(new Request(url), env);
  assert.equal(denied.status, 404);
  assert.equal(calls.length, 0);

  const allowed = await addon.handle(new Request(url, { headers: { "X-CBX-Admin": "snapshot-test-token" } }), env);
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.ok(Array.isArray(body.metas));
  assert.equal(typeof body.complete, "boolean");
  assert.equal(calls.length, 1);
});
