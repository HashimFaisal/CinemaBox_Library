import { test } from "node:test";
import assert from "node:assert/strict";
import { globalBuilt, readGlobal, writeGlobal } from "../src/ixglobal.js";

function sharedStore(data) {
  return {
    persistent: true,
    async get(key) { return data.has(key) ? structuredClone(data.get(key)) : null; },
    async put(key, value) { data.set(key, structuredClone(value)); },
    async delete(key) { data.delete(key); },
  };
}

test("catalog index snapshot is shared across independent store clients", async () => {
  const data = new Map();
  const writer = sharedStore(data);
  const reader = sharedStore(data);
  const built = Date.now();
  const head = { v: "ix7", type: "series", key: "c34", built, count: 3, segments: 2, complete: true };
  const segments = [[ [101, 2025], [102, 2024] ], [ [103, 2023] ]];
  assert.equal(await writeGlobal(writer, head, segments), true);
  assert.equal(await globalBuilt(reader, "ix7", "series", "c34"), built);
  const stored = await readGlobal(reader, "ix7", "series", "c34");
  assert.deepEqual(stored.head, head);
  assert.deepEqual(stored.segs, segments);
});
