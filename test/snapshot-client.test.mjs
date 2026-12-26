import test from "node:test";
import assert from "node:assert/strict";
import { loadSnapshot, snapshotStorageKey } from "../src/snapshot-client.js";

const first = { schema: 1, version: "v1", generatedAt: "a", sections: [
  { id: 1, title: "A", data: [{ id: 1 }] },
  { id: 2, title: "B", data: [] },
], catalogs: [
  { id: "cat-a", type: "movie", name: "A", sectionId: 1, itemCount: 1, metas: [{ id: "cbx_1", type: "movie", name: "One" }] },
  { id: "cat-b", type: "series", name: "B", sectionId: 2, itemCount: 0, metas: [] },
] };
const manifest = { schema: 1, version: "v2", previousVersion: "v1", generatedAt: "b",
  sectionCount: 2, sections: [{ id: 1 }, { id: 3 }],
  catalogCount: 2, catalogs: [{ id: "cat-a" }, { id: "cat-c" }] };
const delta = { schema: 1, from: "v1", to: "v2",
  upsert: [{ id: 3, title: "C", data: [{ id: 9 }] }], removed: [2],
  catalogUpsert: [{ id: "cat-c", type: "movie", name: "C", sectionId: 3, itemCount: 1, metas: [{ id: "cbx_9", type: "movie", name: "Nine" }] }],
  catalogRemoved: ["cat-b"] };
const current = { schema: 1, version: "v2", generatedAt: "b", source: "CinemaBox API", sections: [
  { id: 1, title: "A", data: [{ id: 1 }] },
  { id: 3, title: "C", data: [{ id: 9 }] },
], catalogs: [
  { id: "cat-a", type: "movie", name: "A", sectionId: 1, itemCount: 1, metas: [{ id: "cbx_1", type: "movie", name: "One" }] },
  { id: "cat-c", type: "movie", name: "C", sectionId: 3, itemCount: 1, metas: [{ id: "cbx_9", type: "movie", name: "Nine" }] },
] };

function harness(files, initial = first) {
  const values = new Map([[snapshotStorageKey, initial]]);
  const calls = [];
  return {
    values, calls,
    storage: { get: async (key) => values.get(key) || null, set: async (key, value) => values.set(key, value) },
    fetchImpl: async (url) => {
      const name = String(url).split("/").pop();
      calls.push(name);
      if (!(name in files)) return new Response("", { status: 404 });
      return new Response(JSON.stringify(files[name]), { status: 200 });
    },
  };
}

test("applies matching delta and removes obsolete sections without downloading full snapshot", async () => {
  const h = harness({ "manifest.json": manifest, "delta.json": delta });
  const result = await loadSnapshot({ baseUrl: "https://static.test/", storage: h.storage, fetchImpl: h.fetchImpl });
  assert.deepEqual(result, current);
  assert.deepEqual(h.calls, ["manifest.json", "delta.json"]);
  assert.deepEqual(h.values.get(snapshotStorageKey), current);
});

test("falls back to complete snapshot when saved version cannot use delta", async () => {
  const h = harness({ "manifest.json": manifest, "delta.json": { ...delta, from: "wrong" }, "current.json": current });
  const result = await loadSnapshot({ baseUrl: "https://static.test", storage: h.storage, fetchImpl: h.fetchImpl });
  assert.deepEqual(result, current);
  assert.deepEqual(h.calls, ["manifest.json", "delta.json", "current.json"]);
});

test("uses the last complete local snapshot when offline", async () => {
  const h = harness({});
  const result = await loadSnapshot({ baseUrl: "https://static.test", storage: h.storage, fetchImpl: h.fetchImpl });
  assert.deepEqual(result, first);
});

test("rejects invalid storage configuration", async () => {
  await assert.rejects(() => loadSnapshot({ baseUrl: "https://static.test" }), /persistent storage/);
});

test("rejects duplicate ids in a manifest delta and falls back to current snapshot", async () => {
  const duplicateManifest = { ...manifest, catalogs: [{ id: "cat-a" }, { id: "cat-a" }] };
  const h = harness({ "manifest.json": duplicateManifest, "delta.json": delta, "current.json": current });
  const result = await loadSnapshot({ baseUrl: "https://static.test", storage: h.storage, fetchImpl: h.fetchImpl });
  assert.deepEqual(result, current);
  assert.deepEqual(h.calls, ["manifest.json", "delta.json", "current.json"]);
});
