import test from "node:test";
import assert from "node:assert/strict";
import { createStore, isPersistentStore, memoryStore, redisStore } from "../src/store.js";

function fakeRedis() {
  const data = new Map();
  const commands = [];
  const fetchImpl = async (_url, init) => {
    const command = JSON.parse(init.body);
    commands.push(command);
    const [op, key, value, ...options] = command;
    if (op === "SET") {
      if (options.includes("NX") && data.has(key)) return Response.json({ result: null });
      data.set(key, value);
      return Response.json({ result: "OK" });
    }
    if (op === "GET") return Response.json({ result: data.get(key) ?? null });
    if (op === "DEL") return Response.json({ result: data.delete(key) ? 1 : 0 });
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


test("verified season lists persist across independent Redis instances without TTL", async () => {
  const { reportSeasons, knownSeasons } = await import("../src/seasons.js");
  const redis = fakeRedis();
  const options = { env: { KV_REST_API_URL: "https://redis.example.test", KV_REST_API_TOKEN: "test-token" }, fetchImpl: redis.fetchImpl };
  const firstInstance = createStore(options);
  const secondInstance = createStore(options);
  const client = {
    remaining: () => 20,
    async detailsSeason(showId, seasonId) {
      const number = seasonId === 701 ? 1 : 2;
      return { post_info: { id: showId, current_season_id: seasonId, season_number: number, image: "" } };
    },
  };

  const result = await reportSeasons(client, firstInstance, 77, [701, 702]);
  assert.equal(result.complete, true);
  const known = await knownSeasons(secondInstance, 77);
  assert.deepEqual(known.ids.sort((a, b) => a - b), [701, 702]);
  assert.equal(known.reported, true);

  const saved = redis.commands.find((command) => command[0] === "SET" && command[1] === "cbx:v1:seasons2:77");
  assert.ok(saved, "season ledger record should be written to shared Redis");
  assert.equal(saved.length, 3, "verified season ledger must not receive a Redis expiry");
});


test("only a shared Upstash backend enables persistent catalog indexing", () => {
  assert.equal(isPersistentStore({ kind: "upstash-redis" }), true);
  assert.equal(isPersistentStore(memoryStore()), false);
  assert.equal(isPersistentStore(null), false);
});


test("Redis writes keep the per-instance front cache short regardless of shared TTL", async () => {
  const redis = fakeRedis();
  const localWrites = [];
  const local = {
    async get() { return null; },
    async put(key, value, ttl) { localWrites.push({ key, ttl }); },
  };
  const store = redisStore({ url: "https://redis.example.test", token: "test-token", fetchImpl: redis.fetchImpl, local });
  await store.put("catalog-index", { count: 9000 }, 48 * 3600);
  await store.put("verified-seasons", { ids: [1, 2] });
  assert.deepEqual(localWrites, [
    { key: "catalog-index", ttl: 60 },
    { key: "verified-seasons", ttl: 60 },
  ]);
  assert.deepEqual(redis.commands.map((command) => command.slice(0, 3)), [
    ["SET", "cbx:v1:catalog-index", JSON.stringify({ count: 9000 })],
    ["SET", "cbx:v1:verified-seasons", JSON.stringify({ ids: [1, 2] })],
  ]);
  assert.equal(redis.commands[0][3], "EX");
  assert.equal(redis.commands[1].length, 3, "permanent shared records remain without Redis expiry");
});


test("Redis build locks use atomic SET NX so only one independent instance acquires them", async () => {
  const redis = fakeRedis();
  const options = { url: "https://redis.example.test", token: "test-token", fetchImpl: redis.fetchImpl };
  const first = redisStore(options);
  const second = redisStore(options);
  const results = await Promise.all([
    first.putIfAbsent("catalog:lock", { owner: "first" }, 45),
    second.putIfAbsent("catalog:lock", { owner: "second" }, 45),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  const lockCommand = redis.commands.find((command) => command[0] === "SET");
  assert.deepEqual(lockCommand.slice(3), ["NX", "EX", "45"]);
  const stored = JSON.parse(redis.data.get("cbx:v1:catalog:lock"));
  assert.ok(stored.owner === "first" || stored.owner === "second");
});


test("deleting a Redis lock allows another instance to acquire it immediately", async () => {
  const redis = fakeRedis();
  const options = { url: "https://redis.example.test", token: "test-token", fetchImpl: redis.fetchImpl };
  const first = redisStore(options);
  const second = redisStore(options);
  assert.equal(await first.putIfAbsent("catalog:lock", { owner: "first" }, 45), true);
  await first.delete("catalog:lock");
  assert.equal(await second.putIfAbsent("catalog:lock", { owner: "second" }, 45), true);
  assert.equal(JSON.parse(redis.data.get("cbx:v1:catalog:lock")).owner, "second");
});
