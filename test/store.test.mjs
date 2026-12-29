import test from "node:test";
import assert from "node:assert/strict";
import { createStore, memoryStore, redisStore } from "../src/store.js";

function fakeRedis() {
  const data = new Map();
  const commands = [];
  const fetchImpl = async (_url, init) => {
    const command = JSON.parse(init.body);
    commands.push(command);
    const [op, key, value, expiry, seconds] = command;
    if (op === "SET") {
      data.set(key, value);
      return Response.json({ result: "OK" });
    }
    if (op === "GET") return Response.json({ result: data.get(key) ?? null });
    throw new Error("Unexpected Redis command");
  };
  return { data, commands, fetchImpl };
}

test("Upstash adapter persists JSON between independent function instances", async () => {
  const redis = fakeRedis();
  const options = { url: "https://redis.example.test", token: "test-token", fetchImpl: redis.fetchImpl };
  const firstInstance = redisStore(options);
  const secondInstance = redisStore(options);
  const record = { meta: { id: "cbx_42", name: "Shared title" }, keep: 123456789 };

  await firstInstance.put("mk:series:cbx_42", record, 3600);
  assert.equal(await secondInstance.get("mk:series:cbx_42").then((x) => x.meta.name), "Shared title");
  assert.deepEqual(redis.commands[0], ["SET", "cbx:v1:mk:series:cbx_42", JSON.stringify(record), "EX", "3600"]);
  assert.deepEqual(redis.commands[1], ["GET", "cbx:v1:mk:series:cbx_42"]);
});

test("Upstash adapter keeps a short per-instance front cache but reads shared data on cold instances", async () => {
  const redis = fakeRedis();
  const options = { url: "https://redis.example.test", token: "test-token", fetchImpl: redis.fetchImpl };
  await redisStore(options).put("k", { v: 1 }, 120);
  const instance = redisStore(options);
  assert.deepEqual(await instance.get("k"), { v: 1 });
  assert.deepEqual(await instance.get("k"), { v: 1 });
  assert.equal(redis.commands.filter((x) => x[0] === "GET").length, 1);
});

test("createStore selects durable Redis only when both Upstash variables exist", async () => {
  const redis = fakeRedis();
  const persistent = createStore({
    env: { UPSTASH_REDIS_REST_URL: "https://redis.example.test", UPSTASH_REDIS_REST_TOKEN: "test-token" },
    fetchImpl: redis.fetchImpl,
  });
  assert.equal(persistent.kind, "upstash-redis");
  const local = createStore({ env: {}, fetchImpl: redis.fetchImpl });
  assert.equal(local.kind, "memory");
  assert.equal(memoryStore().kind, "memory");
});


test("createStore recognizes Vercel Marketplace KV_REST_API variables", () => {
  const redis = fakeRedis();
  const store = createStore({
    env: { KV_REST_API_URL: "https://redis.example.test", KV_REST_API_TOKEN: "test-token" },
    fetchImpl: redis.fetchImpl,
  });
  assert.equal(store.kind, "upstash-redis");
});


test("registry status reports the configured shared backend accurately", async () => {
  const { createRegistry } = await import("../src/registry.js");
  assert.deepEqual(await createRegistry({ store: { kind: "upstash-redis" } }).status(), {
    backend: "upstash-redis",
    persistent: true,
  });
  assert.deepEqual(await createRegistry({ store: { kind: "memory" } }).status(), {
    backend: "memory",
    persistent: false,
  });
});
