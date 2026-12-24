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

test("R2 card store: without a bucket there is no R2 store", () => {
  assert.equal(createCardStore(null, {}), null);
});
