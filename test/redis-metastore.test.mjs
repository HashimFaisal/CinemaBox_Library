import { test } from "node:test";
import assert from "node:assert/strict";
import { createMetaStore, metaRecord } from "../src/metastore.js";
import { memoryStore } from "../src/store.js";

test("shared-store metadata adapter persists, reports freshness, and drops pages", async () => {
  const store = memoryStore();
  store.persistent = true;
  const meta = createMetaStore(store);
  assert.ok(meta);
  const now = Date.now();
  const record = metaRecord({
    type: "movie",
    meta: { id: "cbx_123", type: "movie", name: "Example", description: "وصف عربي" },
    publicId: "cbx_123",
    version: "test-v1",
    sources: "t",
    complete: true,
    now,
  });
  assert.equal(await meta.put("movie", 123, record), true);
  const loaded = await meta.get("movie", 123, now + 1);
  assert.equal(loaded.meta.name, "Example");
  assert.equal(loaded.publicId, "cbx_123");
  assert.deepEqual(await meta.needs("movie", [123, 124], now + 1, "test-v1"), [{ cbx: 124, why: "missing" }]);
  const status = await meta.status();
  assert.equal(status.movie.stored, 1);
  assert.equal(status.movie.complete, 1);
  await meta.drop("movie", 123);
  assert.equal(await meta.get("movie", 123), null);
});

test("shared-store metadata adapter marks old versions for refresh", async () => {
  const store = memoryStore();
  store.persistent = true;
  const meta = createMetaStore(store);
  const record = metaRecord({
    type: "series",
    meta: { id: "cbx_456", type: "series", name: "Series", description: "وصف" },
    publicId: "cbx_456",
    version: "old",
    sources: "",
    complete: true,
  });
  await meta.put("series", 456, record);
  assert.deepEqual(await meta.needs("series", [456], Date.now(), "new"), [{ cbx: 456, why: "version" }]);
});
