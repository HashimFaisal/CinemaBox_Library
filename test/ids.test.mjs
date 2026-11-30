import test from "node:test";
import assert from "node:assert/strict";
import { canonicalId, claimXref, isDubbed, parseAnyId } from "../src/ids.js";
import { memoryStore } from "../src/store.js";

test("parseAnyId and canonicalId", () => {
  assert.deepEqual(parseAnyId("cbx_12"), { kind: "cbx", value: 12 });
  assert.deepEqual(parseAnyId("tt0903747:1:2"), { kind: "imdb", value: "tt0903747" });
  assert.deepEqual(parseAnyId("tmdb:1396"), { kind: "tmdb", value: 1396 });
  assert.equal(parseAnyId("kitsu:1"), null);
  assert.equal(canonicalId(5, { imdb: "tt1", tmdb: 9 }), "tt1");
  assert.equal(canonicalId(5, { tmdb: 9 }), "tmdb:9");
  assert.equal(canonicalId(5, {}), "cbx_5");
  assert.ok(isDubbed("Frozen مدبلج") && !isDubbed("Frozen"));
});

test("one external id per title: the original wins over a dubbed copy", async () => {
  const store = memoryStore();
  const key = "xref:imdb:tt1";
  assert.equal(await claimXref(store, key, { cbx: 2, type: "movie", dubbed: true }), true);
  assert.equal(await claimXref(store, key, { cbx: 1, type: "movie", dubbed: false }), true, "original takes over");
  assert.equal(await claimXref(store, key, { cbx: 2, type: "movie", dubbed: true }), false, "copy keeps cbx_");
  assert.equal(await claimXref(store, key, { cbx: 3, type: "movie", dubbed: false }), false, "first original stays");
  assert.equal((await store.get(key)).cbx, 1);
});
