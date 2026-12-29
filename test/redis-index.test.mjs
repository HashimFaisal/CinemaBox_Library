import test from "node:test";
import assert from "node:assert/strict";
import { indexResponse } from "../src/catindex.js";
import { redisStore } from "../src/store.js";

function sharedRedis() {
  const data = new Map();
  const commands = [];
  const fetchImpl = async (_url, init) => {
    const command = JSON.parse(init.body);
    commands.push(command);
    const [op, key, value] = command;
    if (op === "GET") return Response.json({ result: data.get(key) ?? null });
    if (op === "SET") {
      data.set(key, value);
      return Response.json({ result: "OK" });
    }
    throw new Error(`Unexpected Redis command: ${op}`);
  };
  return { data, commands, fetchImpl };
}

test("catalog index head is reused by a separate Vercel instance through shared Redis", async () => {
  const redis = sharedRedis();
  const options = {
    url: "https://redis.example.test",
    token: "test-token",
    fetchImpl: redis.fetchImpl,
  };
  const firstInstance = redisStore(options);
  const secondInstance = redisStore(options);
  let upstreamSearches = 0;
  const firstClient = {
    async search() {
      upstreamSearches++;
      return {
        pagination: { current_page: 1, total_pages: 0 },
        results: [],
      };
    },
  };

  const built = await indexResponse({
    client: firstClient,
    fanout: null,
    store: firstInstance,
    type: "movie",
    key: "all",
  });
  assert.equal(built.head.complete, true);
  assert.equal(upstreamSearches, 1);

  const secondClient = {
    async search() {
      throw new Error("A second instance must reuse the shared index, not rebuild it");
    },
  };
  const reused = await indexResponse({
    client: secondClient,
    fanout: null,
    store: secondInstance,
    type: "movie",
    key: "all",
  });
  assert.deepEqual(reused.head, built.head);
  assert.ok(redis.commands.some(([op, key]) => op === "SET" && key.endsWith(":head")));
  assert.ok(redis.commands.some(([op, key]) => op === "GET" && key.endsWith(":head")));
});
