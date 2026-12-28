// Identity ownership in direct API mode.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, ownedIds } from "../src/registry.js";
import { memoryStore } from "../src/store.js";

const linked = (imdb, tmdb) => ({ status: "linked", imdb, tmdb, method: "test", evidence: { year: true } });
const none = { status: "none", imdb: null, tmdb: null, reason: "no_title_match" };

test("ownedIds publishes only IDs the title actually owns", () => {
  assert.deepEqual(ownedIds({ imdb: "tt0000001", tmdb: 11, ownsImdb: true, ownsTmdb: true }), { imdb: "tt0000001", tmdb: 11 });
  assert.deepEqual(ownedIds({ imdb: "tt0000001", tmdb: 11, ownsImdb: true, ownsTmdb: false }), { imdb: "tt0000001" });
  assert.deepEqual(ownedIds({ imdb: "tt0000001", tmdb: 11, ownsImdb: false, ownsTmdb: true }), {});
  assert.deepEqual(ownedIds({ imdb: null, tmdb: 11, ownsTmdb: true }), { tmdb: 11 });
});

test("memory registry publishes and resolves IMDb/TMDB IDs", async () => {
  const store = memoryStore();
  const reg = createRegistry({ store });
  assert.equal(reg.kind, "memory");
  assert.deepEqual(await reg.publish("movie", 1, linked("tt0000001", 11)), { imdb: "tt0000001", tmdb: 11 });
  assert.deepEqual(await reg.owned("movie", 1), { imdb: "tt0000001", tmdb: 11 });
  assert.deepEqual(await reg.resolve("imdb", "tt0000001"), { cbx: 1, type: "movie" });
  assert.deepEqual(await reg.resolve("tmdb", 11, "movie"), { cbx: 1, type: "movie" });
  assert.equal(await reg.resolve("tmdb", 11, "series"), null);
  assert.deepEqual((await reg.ownedMany([["movie", 1], ["series", 2]])).stale, new Set());
});

test("original title takes ownership from dubbed copy; copy cannot reclaim IDs", async () => {
  const reg = createRegistry({ store: memoryStore() });
  assert.deepEqual(await reg.publish("series", 2, linked("tt0000002", 22), { dubbed: true }), { imdb: "tt0000002", tmdb: 22 });
  assert.deepEqual(await reg.publish("series", 1, linked("tt0000002", 22)), { imdb: "tt0000002", tmdb: 22 });
  assert.deepEqual(await reg.owned("series", 2), {}, "previous owner is cleared");
  assert.deepEqual(await reg.resolve("imdb", "tt0000002"), { cbx: 1, type: "series" });
  assert.deepEqual(await reg.publish("series", 2, linked("tt0000002", 22), { dubbed: true }), {});
  assert.deepEqual(await reg.owned("series", 1), { imdb: "tt0000002", tmdb: 22 });
});

test("corrected or removed links release old claims", async () => {
  const reg = createRegistry({ store: memoryStore() });
  await reg.publish("movie", 5, linked("tt0000005", 55));
  await reg.publish("movie", 5, linked("tt0000006", 66));
  assert.equal(await reg.resolve("imdb", "tt0000005"), null);
  assert.equal(await reg.resolve("tmdb", 55, "movie"), null);
  assert.deepEqual(await reg.owned("movie", 5), { imdb: "tt0000006", tmdb: 66 });
  assert.deepEqual(await reg.publish("movie", 5, none), {});
  assert.equal(await reg.resolve("imdb", "tt0000006"), null);
  assert.equal(await reg.resolve("tmdb", 66, "movie"), null);
  assert.deepEqual(await reg.owned("movie", 5), {});
});

test("TMDB movie and TV IDs are kept in separate namespaces", async () => {
  const reg = createRegistry({ store: memoryStore() });
  assert.deepEqual(await reg.publish("series", 9, linked(null, 900)), { tmdb: 900 });
  assert.deepEqual(await reg.publish("movie", 10, linked(null, 900)), { tmdb: 900 });
  assert.deepEqual(await reg.resolve("tmdb", 900, "series"), { cbx: 9, type: "series" });
  assert.deepEqual(await reg.resolve("tmdb", 900, "movie"), { cbx: 10, type: "movie" });
});

test("poster availability is cached in the same runtime store", async () => {
  const reg = createRegistry({ store: memoryStore() });
  await reg.savePosterStatus([["tt0000001", { ok: true, at: 123 }]], () => 3600);
  assert.deepEqual([...await reg.posterStatus(["tt0000001", "tt0000002"])], [["tt0000001", { ok: true, at: 123 }]]);
});
