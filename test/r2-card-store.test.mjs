import test from "node:test";
import assert from "node:assert/strict";
import { createCardStore } from "../src/r2cardstore.js";

function fakeBucket() {
  const m = new Map();
  return {
    m,
    async get(k) { const v = m.get(k); return v ? { text: async () => v.body, customMetadata: v.meta } : null; },
    async put(k, body, opts) { m.set(k, { body, meta: opts?.customMetadata || {} }); },
  };
}

test("R2 card store: a card missing in R2 is read from D1 once and copied with its time", async () => {
  const bucket = fakeBucket();
  const at = Math.floor(Date.now() / 1000) - 60;
  let d1Reads = 0;
  const d1 = { async getMany(ids) { d1Reads += ids.length; return new Map(ids.filter((id) => id === 7).map((id) => [id, { card: { name: "Old" }, at, fresh: true }])); } };
  const store = createCardStore(bucket, d1);
  const first = await store.getMany([7, 8]);
  assert.equal(first.get(7).card.name, "Old");
  assert.equal(first.has(8), false);
  assert.equal(bucket.m.get("cards/7.json").meta.fetched_at, String(at));
  d1Reads = 0;
  const second = await store.getMany([7]);
  assert.equal(second.get(7).card.name, "Old");
  assert.equal(second.get(7).at, at);
  assert.equal(d1Reads, 0);
});

test("R2 card store: new cards are written to R2 only", async () => {
  const bucket = fakeBucket();
  let d1Writes = 0;
  const store = createCardStore(bucket, { async getMany() { return new Map(); }, async putMany() { d1Writes++; } });
  assert.equal(await store.putMany({ 5: { name: "New" } }), 1);
  assert.equal(d1Writes, 0);
  assert.equal((await store.getMany([5])).get(5).card.name, "New");
});

test("R2 card store: repeated card reads use the per-card edge cache", async () => {
  const bucket = fakeBucket();
  let r2Reads = 0;
  const originalGet = bucket.get.bind(bucket);
  bucket.get = async (key) => { r2Reads++; return originalGet(key); };
  const values = new Map();
  const cache = {
    async match(key) { const v = values.get(key.url); return v?.clone() || null; },
    async put(key, response) { values.set(key.url, response.clone()); },
  };
  const store = createCardStore(bucket, null, null, { cache, origin: "https://x.dev" });
  await store.putMany({ 5: { title: "Cached" } });
  const first = await store.getMany([5]);
  const second = await store.getMany([5]);
  assert.equal(first.get(5).card.title, "Cached");
  assert.equal(second.get(5).card.title, "Cached");
  assert.equal(r2Reads, 0, "putMany also primes the edge cache");
  values.clear();
  await store.getMany([5]);
  await store.getMany([5]);
  assert.equal(r2Reads, 1, "only the first edge miss reads R2");
});

test("R2 card store: repeated catalog batches use one batch edge-cache entry", async () => {
  const bucket = fakeBucket();
  let r2Reads = 0;
  const originalGet = bucket.get.bind(bucket);
  bucket.get = async (key) => { r2Reads++; return originalGet(key); };
  const values = new Map();
  let cacheMatches = 0;
  const cache = {
    async match(key) { cacheMatches++; const v = values.get(key.url); return v?.clone() || null; },
    async put(key, response) { values.set(key.url, response.clone()); },
  };
  const store = createCardStore(bucket, null, null, { cache, origin: "https://x.dev" });
  await store.putMany({ 11: { title: "A" }, 12: { title: "B" }, 13: { title: "C" } });
  const first = await store.getMany([11, 12, 13]);
  assert.equal(first.size, 3);
  const beforeWarmRead = cacheMatches;
  const reordered = await store.getMany([13, 11, 12]);
  assert.equal([...reordered.keys()].join(","), "13,11,12", "batch hits preserve the caller ID order");
  assert.equal(cacheMatches, beforeWarmRead + 1, "a reordered warm batch needs one cache lookup");
  assert.equal(r2Reads, 0, "putMany primes both per-card and batch cache");
});

test("R2 card store: without a bucket there is no R2 store", () => {
  assert.equal(createCardStore(null, {}), null);
});
