import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore, storeParts } from "../src/store.js";

function withCaches(cache, fn) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: cache ? { default: cache } : undefined,
  });
  return Promise.resolve()
    .then(() => fn(cache))
    .finally(() => {
      if (descriptor) Object.defineProperty(globalThis, "caches", descriptor);
      else delete globalThis.caches;
    });
}

function fakeEdgeCache({ failPut = false } = {}) {
  const entries = new Map();
  return {
    entries,
    async match(request) {
      const response = entries.get(request.url);
      return response ? response.clone() : undefined;
    },
    async put(request, response) {
      if (failPut) throw new Error("edge cache unavailable");
      entries.set(request.url, response.clone());
    },
  };
}

function fakeKv({ failGet = false, failPut = false } = {}) {
  const entries = new Map();
  const writes = [];
  return {
    entries,
    writes,
    async get(key, options) {
      if (failGet) throw new Error("KV read unavailable");
      assert.equal(options?.type, "json");
      const value = entries.get(key);
      return value === undefined ? null : JSON.parse(value);
    },
    async put(key, value, options) {
      writes.push({ key, value, options });
      if (failPut) throw new Error("KV write limit reached");
      entries.set(key, value);
    },
  };
}

test("Cloudflare store writes through to KV and Edge Cache and reads the newest record", async () => {
  await withCaches(fakeEdgeCache(), async (cache) => {
    const kv = fakeKv();
    const store = createStore({ CBX_DATA: kv });
    const parts = storeParts(store);
    assert.equal(store.kind, "kv+cache");
    assert.equal(parts.kv.kind, "kv");
    assert.equal(parts.edge.kind, "cache");

    await store.put("seasons2:43292", { seasons: [{ id: 25465 }], updatedAt: "2026-12-01T10:00:00.000Z" }, 86400);
    assert.deepEqual(await store.get("seasons2:43292"), {
      seasons: [{ id: 25465 }],
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    assert.equal(kv.writes.length, 1);
    assert.equal(kv.writes[0].key, "seasons2:43292");
    assert.equal(kv.writes[0].options.expirationTtl, 86400);
    assert.equal(kv.entries.has("seasons2:43292"), true);
    assert.equal(cache.entries.size, 1);

    // Edge-only writes may be newer than KV; reads must not return the stale KV copy.
    const edgeOnly = { seasons: [{ id: 25465 }, { id: 25466 }], updatedAt: "2026-12-01T10:05:00.000Z" };
    const edge = parts.edge;
    await edge.put("seasons2:43292", edgeOnly, 86400);
    assert.deepEqual(await store.get("seasons2:43292"), edgeOnly);
  });
});

test("KV write failure does not stop Edge Cache persistence or break reads", async () => {
  await withCaches(fakeEdgeCache(), async (cache) => {
    const kv = fakeKv({ failPut: true, failGet: true });
    const store = createStore({ CBX_DATA: kv });
    const value = { cast: ["Actor"], updatedAt: "2026-12-01T11:00:00.000Z" };

    await assert.doesNotReject(store.put("cast:15335", value, 3600));
    assert.deepEqual(await store.get("cast:15335"), value);
    assert.equal(cache.entries.size, 1);
  });
});

test("Edge Cache write failure does not make the KV-backed store fail", async () => {
  await withCaches(fakeEdgeCache({ failPut: true }), async () => {
    const kv = fakeKv();
    const store = createStore({ CBX_DATA: kv });
    const value = { seasons: [{ id: 25465 }] };

    await assert.doesNotReject(store.put("seasons2:43292", value, 3600));
    assert.deepEqual(await store.get("seasons2:43292"), value);
    assert.equal(kv.entries.has("seasons2:43292"), true);
  });
});

test("store keeps the existing single-backend fallbacks when only KV or Edge Cache exists", async () => {
  const kv = fakeKv();
  await withCaches(null, async () => {
    const store = createStore({ CBX_DATA: kv });
    assert.equal(store.kind, "kv");
    await store.put("key", { value: 1 }, 60);
    assert.deepEqual(await store.get("key"), { value: 1 });
  });

  await withCaches(fakeEdgeCache(), async () => {
    const store = createStore({});
    assert.equal(store.kind, "cache");
    await store.put("key", { value: 2 }, 60);
    assert.deepEqual(await store.get("key"), { value: 2 });
  });
});
