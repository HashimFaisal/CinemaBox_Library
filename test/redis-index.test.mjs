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
      if (command.includes("NX") && data.has(key)) return Response.json({ result: null });
      data.set(key, value);
      return Response.json({ result: "OK" });
    }
    if (op === "DEL") return Response.json({ result: data.delete(key) ? 1 : 0 });
    throw new Error(`Unexpected Redis command: ${op}`);
  };
  return { data, commands, fetchImpl };
}

test("catalog index header and non-empty segments are reused by a separate instance through shared Redis", async () => {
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
    remaining: () => 100,
    async search({ page }) {
      upstreamSearches++;
      return page === 1
        ? {
            pagination: { current_page: 1, total_pages: 1 },
            results: [{ id: 12345, type: "movie", year: 2025 }],
          }
        : {
            pagination: { current_page: page, total_pages: 1 },
            results: [],
          };
    },
    async details(id) {
      return {
        post_info: {
          id,
          type: "movie",
          title: "Redis index test title",
          release_date: "2025-05-12",
          genres: ["Drama"],
          views: 10,
        },
      };
    },
  };

  const built = await indexResponse({
    client: firstClient,
    fanout: null,
    store: firstInstance,
    type: "movie",
    key: "all",
    want: [0],
  });
  assert.equal(built.head.complete, true);
  assert.equal(built.head.count, 1);
  assert.equal(built.segments[0][0][0], 12345);
  const firstSearchCount = upstreamSearches;
  assert.ok(firstSearchCount >= 2);

  const secondClient = {
    async search() {
      throw new Error("A second instance must reuse the shared index, not rebuild it");
    },
    async details() {
      throw new Error("A second instance must reuse the stored segment");
    },
  };
  const reused = await indexResponse({
    client: secondClient,
    fanout: null,
    store: secondInstance,
    type: "movie",
    key: "all",
    want: [0],
  });
  assert.deepEqual(reused.head, built.head);
  assert.deepEqual(reused.segments[0], built.segments[0]);
  assert.ok(redis.commands.some(([op, key]) => op === "SET" && key.endsWith(":head")));
  assert.ok(redis.commands.some(([op, key]) => op === "SET" && key.includes(":0")));
  assert.ok(redis.commands.some(([op, key]) => op === "GET" && key.endsWith(":head")));
  assert.ok(redis.commands.some(([op, key]) => op === "GET" && key.includes(":0")));
  assert.equal(upstreamSearches, firstSearchCount);
});
