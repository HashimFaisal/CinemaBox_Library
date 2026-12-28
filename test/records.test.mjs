// Compression compatibility and direct-runtime enrichment record storage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { packRecord, recordStore, unpackRecord } from "../src/records.js";
import { memoryStore } from "../src/store.js";

test("records are packed as plain JSON under 2 KB, lz4 above, gzip on request", async () => {
  const record = { v: 3, cast: [{ name: "ممثل", id: 7001, photo: "https://image.tmdb.org/t/p/w185/a.jpg" }], overview: "x".repeat(5000) };
  const packed = await packRecord(record);
  assert.match(packed, /^l:\d+:/);
  assert.ok(packed.length < 800, `compressed (${packed.length})`);
  assert.deepEqual(await unpackRecord(packed), record);
  const small = { v: 3, name: "قصير" };
  assert.equal(await packRecord(small), JSON.stringify(small));
  const gz = await packRecord(record, "gzip");
  assert.match(gz, /^g:/);
  assert.deepEqual(await unpackRecord(gz), record);
  assert.equal(await unpackRecord("l:999:AAAA"), null);
  assert.deepEqual(await unpackRecord(JSON.stringify({ a: 1 })), { a: 1 });
  assert.equal(await unpackRecord("g:not base64!"), null);
});

test("recordStore is the same disposable runtime store", async () => {
  const store = memoryStore();
  assert.equal(recordStore(store), store);
  await recordStore(store).put("x1:movie:5101", { v: 1, cast: [] }, 60);
  assert.deepEqual(await store.get("x1:movie:5101"), { v: 1, cast: [] });
});
