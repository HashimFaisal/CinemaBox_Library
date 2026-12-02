// Linking priority (3.6.0): the titles shown on the home screen are linked
// first, position by position across the rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { backfillStep, homeTargets } from "../src/backfill.js";
import { LINKER_VERSION } from "../src/linker.js";
import { d1Registry } from "../src/registry.js";
import { runBackfill } from "../scripts/backfill-scheduler.mjs";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";

const d1test = hasSqlite ? test : test.skip;
const quiet = { error() {} };

const lists = {
  a: [1, 2, 3, 4],
  b: [10, 2, 11],
  s: [50, 51],
};
const readEntries = async (type, key, from, to) => ({ entries: (lists[key] || []).slice(from, to).map((n) => [n, 2024]), count: (lists[key] || []).length, built: 1 });
const readCollection = async () => [{ id: 70, type: "movie" }, { id: 71, type: "series" }, { id: 3, type: "movie" }];
const rows = [{ type: "movie", key: "a" }, { type: "series", key: "s" }, { type: "movie", key: "b" }, { type: "movie", collection: 6 }];

test("homeTargets: first card of every row, then the second..., once each, own type only", async () => {
  const got = await homeTargets({ rows, type: "movie", readEntries, readCollection });
  assert.deepEqual(got.ids, [1, 10, 70, 2, 3, 11, 4]);
  assert.equal(got.complete, true);
  const depth = await homeTargets({ rows, type: "movie", readEntries, readCollection, depth: 1 });
  assert.deepEqual(depth.ids, [1, 10, 70]);
});

d1test("home mode: collects the home titles, then links them with a cursor until the end", async () => {
  const d1 = fakeD1();
  const reg = d1Registry(d1, { log: quiet });
  const handled = [];
  const enrichOne = async (type, id) => {
    handled.push(id);
    await reg.publish(type, id, { status: "none", reason: "x", linker: LINKER_VERSION });
    return { status: "none" };
  };
  const step = () => backfillStep({ registry: reg, readEntries, readCollection, homeRows: rows, enrichOne, type: "movie", mode: "home", scan: 3, max: 20 });
  let r = await step();
  assert.equal(r.collected, 7);
  assert.equal(handled.length, 0, "collecting does not link");
  r = await step();
  assert.deepEqual([r.from, r.next, r.wrapped], [0, 3, false]);
  r = await step();
  r = await step();
  assert.equal(r.wrapped, true);
  assert.deepEqual(handled, [1, 10, 70, 2, 3, 11, 4], "home order, every title once");
});

test("scheduler: home mode runs until its end, after recent", async () => {
  const calls = [];
  const byType = {};
  await runBackfill({
    modes: ["recent", "home"], budget: 400, deadline: Infinity,
    step: async (type, mode) => {
      calls.push(`${mode}/${type}`);
      if (mode === "recent") return { linked: 0, none: 0, error: 0, scanned: 10, from: 0, count: 10, pending: 0, titles: [] };
      byType[type] = (byType[type] || 0) + 1;
      if (byType[type] === 1) return { linked: 0, none: 0, error: 0, scanned: 0, from: 0, count: 6, pending: 6, collected: 6, titles: [] };
      return { linked: 3, none: 0, error: 0, scanned: 3, from: 0, count: 6, pending: 0, wrapped: byType[type] === 3, titles: [] };
    },
  });
  assert.deepEqual(calls.filter((c) => c.startsWith("home/series")).length, 3);
  assert.deepEqual(calls.filter((c) => c.startsWith("home/movie")).length, 3);
  assert.ok(calls.indexOf("home/series") > calls.indexOf("recent/movie"));
});
