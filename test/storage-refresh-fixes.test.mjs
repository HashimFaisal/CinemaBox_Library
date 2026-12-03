import { test } from "node:test";
import assert from "node:assert/strict";
import { packRecord, unpackRecord } from "../src/records.js";
import { createMetaStore, metaRecord } from "../src/metastore.js";
import { dueForRefresh, REFRESH_AHEAD, scheduleRefresh } from "../src/worker.js";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";

test("record compression compares packed text against UTF-8 JSON bytes", async () => {
  // Each distinct Arabic pair is repeated four times. The LZ4 payload is
  // larger than JS string.length but smaller than the UTF-8 JSON byte count.
  const value = Array.from({ length: 1500 }, (_, i) => {
    const a = String.fromCharCode(0x0600 + (i % 256));
    const b = String.fromCharCode(0x0700 + Math.floor(i / 256));
    return (a + b).repeat(4);
  }).join("");
  const record = { value };
  const json = JSON.stringify(record);
  assert.ok(new TextEncoder().encode(json).length > json.length * 1.9);
  const packed = await packRecord(record);
  assert.match(packed, /^l:/, "compressed representation is smaller in stored UTF-8 bytes");
  assert.deepEqual(await unpackRecord(packed), record);
});

const d1test = hasSqlite ? test : test.skip;

d1test("an expired metadata read deletes the page and its parts immediately", async () => {
  const d1 = fakeD1();
  const store = createMetaStore(d1);
  const now = Date.UTC(2026, 11, 3);
  const record = metaRecord({
    type: "movie",
    meta: { id: "cbx_9901", name: "عنوان", app_extras: { cast: [{ name: "ممثل" }] } },
    publicId: "cbx_9901",
    version: "test",
    sources: "",
    complete: true,
    now,
  });
  assert.equal(await store.put("movie", 9901, record), true);
  d1.db.prepare("UPDATE meta_store SET expires_at = ? WHERE type = ? AND cbx = ?")
    .run(Math.floor(now / 1000) - 1, "movie", 9901);
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM meta_parts WHERE type = 'movie' AND cbx = 9901")[0].n, 1);

  assert.equal(await store.get("movie", 9901, now), null);
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM meta_store WHERE type = 'movie' AND cbx = 9901")[0].n, 0);
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM meta_parts WHERE type = 'movie' AND cbx = 9901")[0].n, 0);
});


test("hour-boundary cache TTL does not trigger a shrinking refresh-ahead loop", () => {
  const built = 1_800_000;
  const response = new Response("catalog", {
    headers: {
      "Cache-Control": "public, max-age=60, s-maxage=60",
      "X-CBX-Built": String(built),
      "X-CBX-Refresh-TTL": "1800",
    },
  });

  // At the old 90%-of-60s threshold, the cache was refreshed again and again
  // as epochLeft shrank. The real catalog TTL is 30 minutes, not 60 seconds.
  assert.equal(dueForRefresh(response, built + 55_000), false);
  assert.equal(dueForRefresh(response, built + 1_620_000), true);
});

test("refresh-ahead queues a fourth due catalog and starts it when a slot frees", async () => {
  assert.equal(REFRESH_AHEAD.maxConcurrent, 3);
  const starts = [];
  const releases = new Map();
  const waits = [];
  const ctx = { waitUntil: (promise) => waits.push(promise) };
  for (let i = 1; i <= 4; i++) {
    const id = `catalog-${i}`;
    assert.equal(scheduleRefresh(id, () => {
      starts.push(i);
      return new Promise((resolve) => releases.set(i, resolve));
    }, ctx), true);
  }

  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(starts, [1, 2, 3], "only the configured three builds run at once");
  assert.equal(scheduleRefresh("catalog-4", async () => {}, ctx), false, "queued keys are deduplicated");

  releases.get(1)();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(starts, [1, 2, 3, 4], "the queued fourth build starts as soon as a slot frees");

  releases.get(2)();
  releases.get(3)();
  releases.get(4)();
  await Promise.all(waits);
});
