// Custom TMDB lists (3.18.0, src/tmdblists.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { listEntries, listItems, normalizeLists, parseListCatalogId, parseListInput } from "../src/tmdblists.js";
import { configSegment, parseConfigSegment } from "../src/userconfig.js";
import { buildManifest } from "../src/addon.js";
import { findCatalog } from "../src/catalogs.js";

test("list links and ids", () => {
  assert.equal(parseListInput("8704342"), 8704342);
  assert.equal(parseListInput("https://www.themoviedb.org/list/8704342-best-of"), 8704342);
  assert.equal(parseListInput("https://www.themoviedb.org/ar/list/12"), 12);
  assert.equal(parseListInput("https://www.themoviedb.org/4/list/77"), 77);
  assert.equal(parseListInput("https://example.com/list/5"), null);
  assert.equal(parseListInput("0"), null);
  assert.equal(parseListCatalogId("cbx-tl-42"), 42);
  assert.equal(parseListCatalogId("cbx-tl-x"), null);
});

test("settings: lists survive the URL, are unique, named and capped at 10", () => {
  const lists = normalizeLists([[1, "  أفلامي  "], [1, "مكرر"], ["https://www.themoviedb.org/list/2", ""], ...Array.from({ length: 20 }, (_, i) => [100 + i, "x"])]);
  assert.equal(lists.length, 10);
  assert.deepEqual(lists[0], { id: 1, name: "أفلامي" });
  assert.deepEqual(lists[1], { id: 2, name: "قائمة 2" });
  const seg = configSegment({ lists });
  assert.deepEqual(parseConfigSegment(seg).lists, lists);
  assert.deepEqual(parseConfigSegment(configSegment({})).lists, []);
});

test("manifest: list rows only with TMDB; the catalog id is found as a list", () => {
  const config = parseConfigSegment(configSegment({ lists: [{ id: 9, name: "قائمتي" }] }));
  const withTmdb = buildManifest("", { imdb: true, config });
  const row = withTmdb.catalogs.find((c) => c.id === "cbx-tl-9");
  assert.deepEqual(row, { type: "movie", id: "cbx-tl-9", name: "قائمتي", extra: [{ name: "skip", isRequired: false }], pageSize: 50 });
  assert.equal(buildManifest("", { imdb: false, config }).catalogs.some((c) => c.id === "cbx-tl-9"), false);
  assert.deepEqual(findCatalog("movie", "cbx-tl-9"), { kind: "tmdblist", def: { id: "cbx-tl-9", type: "movie", listId: 9 } });
  assert.equal(findCatalog("series", "cbx-tl-9"), null);
});

test("list items: pages in order, only CinemaBox titles, mixed types, failures are partial", async () => {
  const pages = {
    1: { items: [{ id: 10, media_type: "movie" }, { id: 20, media_type: "tv" }, { id: 30, media_type: "person" }, { id: 10, media_type: "movie" }], total_pages: 2 },
    2: { items: [{ id: 40, media_type: "movie" }], total_pages: 2 },
  };
  const tmdb = { get: async (path, q) => (assert.equal(path, "list/5"), pages[q.page]) };
  const { entries, complete } = await listEntries(tmdb, 5);
  assert.equal(complete, true);
  assert.deepEqual(entries, [{ ext: 10, type: "movie" }, { ext: 20, type: "series" }, { ext: 40, type: "movie" }]);
  const owned = { "movie:10": 101, "series:20": 202 };
  const registry = { resolveMany: async (items) => items.map((i) => (owned[`${i.type}:${i.ext}`] ? { cbx: owned[`${i.type}:${i.ext}`], type: i.type } : null)) };
  const got = await listItems({ registry, tmdb, listId: 5 });
  assert.equal(got.complete, true);
  assert.deepEqual(got.raw.map((r) => r.id), [101, 202]);
  assert.notEqual(got.raw[0].type, got.raw[1].type);
  const broken = { get: async () => { throw new Error("down"); } };
  assert.equal((await listItems({ registry, tmdb: broken, listId: 5 })).complete, false);
  const missing = { get: async () => null };
  assert.deepEqual(await listItems({ registry, tmdb: missing, listId: 5 }), { raw: [], complete: true });
});
