import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";

test("Upstash is selected only after a successful health check", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response("unavailable", { status: 503 });
    const store = createStore({ KV_REST_API_URL: "https://redis.example", KV_REST_API_TOKEN: "test" });
    assert.equal(await store.ready, false);
    assert.equal(store.persistent, false);
    assert.equal(store.kind, "memory");
    await store.put("sample", { ok: true }, 60);
    assert.deepEqual(await store.get("sample"), { ok: true });
  } finally {
    globalThis.fetch = original;
  }
});

test("healthy Upstash store shares JSON values and atomic locks", async () => {
  const original = globalThis.fetch;
  const values = new Map();
  try {
    globalThis.fetch = async (_url, init) => {
      const [op, key, value, mode, ttl] = JSON.parse(init.body);
      let result = "OK";
      if (op === "PING") result = "PONG";
      else if (op === "SET" && mode === "NX") {
        if (values.has(key)) result = null;
        else values.set(key, value);
      } else if (op === "SET") values.set(key, value);
      else if (op === "GET") result = values.get(key) ?? null;
      else if (op === "DEL") { values.delete(key); result = 1; }
      else if (op === "SADD" || op === "SREM") result = 1;
      else if (op === "SMEMBERS") result = [];
      return new Response(JSON.stringify({ result }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = createStore({ KV_REST_API_URL: "https://redis.example", KV_REST_API_TOKEN: "test" });
    assert.equal(await store.ready, true);
    assert.equal(store.persistent, true);
    await store.put("sample", { value: 7 }, 60);
    assert.deepEqual(await store.get("sample"), { value: 7 });
    assert.equal(await store.putIfAbsent("lock", "a", 30), true);
    assert.equal(await store.putIfAbsent("lock", "b", 30), false);
  } finally {
    globalThis.fetch = original;
  }
});
