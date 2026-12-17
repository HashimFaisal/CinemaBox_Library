import { test } from "node:test";
import assert from "node:assert/strict";
import { runBackfill } from "../scripts/backfill-scheduler.mjs";
import { backfillStep, BACKFILL } from "../src/backfill.js";

function response(count = 20, extra = {}) {
  return { linked: count, none: 0, error: 0, scanned: count, from: 0, count: 10000, pending: 1, wrapped: false, titles: [], ...extra };
}

test("recent mode gives both series and movies a turn", async () => {
  const calls = [];
  await runBackfill({
    modes: ["recent"], budget: 400, deadline: Infinity,
    step: async (type, mode, limit) => { calls.push({ type, mode, limit }); return response(1, { pending: 0, wrapped: true }); },
  });
  assert.deepEqual(calls.map((x) => x.type), ["series", "movie"]);
});

test("popular and full alternate types instead of starving movies", async () => {
  const calls = [];
  await runBackfill({
    modes: ["popular", "full"], budget: 240, deadline: Infinity,
    step: async (type, mode) => {
      calls.push(`${mode}/${type}`);
      const turnsForType = calls.filter((x) => x === `${mode}/${type}`).length;
      return response(20, { wrapped: turnsForType >= 3 });
    },
  });
  assert.deepEqual(calls.slice(0, 6), [
    "popular/series", "popular/movie", "popular/series",
    "popular/movie", "popular/series", "popular/movie",
  ]);
  assert.ok(calls.includes("full/series"), "full mode must also process series");
  assert.ok(calls.includes("full/movie"), "full mode must also process movies");
});

test("the final batch is capped so the configured budget is never exceeded", async () => {
  const limits = [];
  const total = await runBackfill({
    modes: ["popular"], budget: 25, deadline: Infinity,
    step: async (type, mode, limit) => { limits.push(limit); return response(limit); },
  });
  assert.deepEqual(limits, [20, 5]);
  assert.equal(total.linked, 25);
  assert.equal(total.linked + total.none + total.error, 25);
});

test("one type failing twice does not block the other type", async () => {
  const calls = [];
  const total = await runBackfill({
    modes: ["popular"], budget: 100, deadline: Infinity,
    step: async (type) => {
      calls.push(type);
      if (type === "series") return response(1, { linked: 0, error: 1 });
      if (calls.filter((x) => x === "series").length >= 2) return response(20, { wrapped: true });
      return response(1);
    },
  });
  assert.ok(calls.includes("movie"));
  assert.equal(total.error, 2);
});

test("recent backfill scans its full cursor instead of stopping at the first clean chunk", async () => {
  const calls = [];
  const total = await runBackfill({
    modes: ["recent"], budget: 10, deadline: Infinity,
    step: async (type) => {
      calls.push(type);
      const pass = calls.filter((x) => x === type).length;
      return response(0, { linked: 0, none: 0, error: 0, scanned: 200, pending: 0, count: 400, wrapped: pass >= 2 });
    },
  });
  assert.deepEqual(calls, ["series", "movie", "series", "movie"]);
  assert.equal(total.scanned, 800);
});

test("backfill index failures stop cleanly instead of looping until the deadline", async () => {
  const calls = [];
  await runBackfill({
    modes: ["recent"], budget: 100, deadline: Infinity,
    step: async (type) => { calls.push(type); return { error: "index_unavailable" }; },
  });
  assert.deepEqual(calls, ["series", "movie"]);
});

test("registry backfill uses expanded recent and popular index keys", () => {
  assert.deepEqual(BACKFILL.lists, { recent: "screated_at.p50", popular: "sviews.p50", full: "all" });
});

test("recent backfill cursor advances and resets when the index generation changes", async () => {
  const state = new Map();
  const starts = [];
  const registry = {
    getState: async (key) => state.get(key) ?? null,
    setState: async (key, value) => state.set(key, value),
    needsLink: async () => [],
  };
  const readEntries = async (type, key, from, to) => {
    starts.push(from);
    return { entries: Array.from({ length: Math.min(to - from, 200) }, (_, i) => [from + i + 1]), count: 5000, built: "generation-1" };
  };
  const args = { registry, readEntries, enrichOne: async () => ({ status: "linked" }), type: "movie", mode: "recent", scan: 200, max: 20, now: 1 };
  const first = await backfillStep(args);
  assert.equal(first.from, 0);
  assert.equal(first.next, 200);
  const second = await backfillStep(args);
  assert.equal(second.from, 200);
  const changed = await backfillStep({ ...args, readEntries: async (type, key, from, to) => {
    starts.push(from);
    return { entries: Array.from({ length: Math.min(to - from, 200) }, (_, i) => [from + i + 1]), count: 5000, built: "generation-2" };
  }});
  assert.equal(changed.from, 0);
  assert.deepEqual(starts, [0, 200, 400, 0]);
});
