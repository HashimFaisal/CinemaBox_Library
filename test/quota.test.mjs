// Daily request quota and saver mode (3.11.0, src/quota.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createQuotaGate, currentQuota, parseQuota, quotaRecord, quotaSummary } from "../src/quota.js";
import { DATA_VERSION, ADDON_VERSION, QUOTA, edgeCacheKey } from "../src/config.js";
import { cachedHandle } from "../src/worker.js";

const NOW = Date.parse("2026-12-11T15:00:00Z");

test("quota record: today's reading, share and saver mode from 80%", () => {
  const rec = quotaRecord({ used: 81234.4, now: NOW });
  assert.deepEqual(rec, { used: 81234, limit: QUOTA.daily, day: "2026-12-11", at: NOW });
  const q = currentQuota(JSON.stringify(rec), NOW + 60e3);
  assert.equal(q.saver, true);
  assert.ok(Math.abs(q.share - 0.81234) < 1e-9);
  assert.equal(currentQuota(quotaRecord({ used: 79999, now: NOW }), NOW).saver, false);
  assert.equal(quotaRecord({ used: "x" }), null);
  assert.equal(quotaRecord({ used: -1 }), null);
});

test("quota: yesterday's or a stale reading is ignored (the quota resets at midnight UTC)", () => {
  const rec = quotaRecord({ used: 99000, now: NOW });
  assert.equal(currentQuota(rec, Date.parse("2026-12-12T00:00:01Z")), null, "new UTC day");
  assert.equal(currentQuota(rec, NOW + QUOTA.staleMs + 1), null, "workflow stopped");
  assert.equal(parseQuota("{bad"), null);
  const s = quotaSummary(null, NOW);
  assert.equal(s.known, false);
  assert.equal(s.saver, false);
  assert.equal(s.resetsIn, 9 * 3600);
});

test("quota gate: one read per memo window, shared by every request of the isolate", async () => {
  let reads = 0;
  let clock = NOW;
  const gate = createQuotaGate(async () => {
    reads++;
    return JSON.stringify(quotaRecord({ used: 90000, now: NOW }));
  }, { memoMs: 1000, clock: () => clock });
  assert.equal(await gate.saver(), true);
  await Promise.all([gate.saver(), gate.saver(), gate.state()]);
  assert.equal(reads, 1);
  clock += 1001;
  await gate.saver();
  assert.equal(reads, 2);
  gate.set(quotaRecord({ used: 10, now: clock }));
  assert.equal(await gate.saver(), false, "a reading written through the isolate is used at once");
  assert.equal(reads, 2);
  const broken = createQuotaGate(async () => { throw new Error("d1 down"); });
  assert.equal(await broken.saver(), false, "no reading: never saver");
});

test("cache epoch: cached pages are keyed by the data version, not the release", () => {
  const key = new URL(edgeCacheKey("https://x.dev/catalog/movie/cbx-trending/skip=100.json").url);
  assert.equal(key.searchParams.get("__cbx_v"), `catalog${ADDON_VERSION}`);
  assert.ok(typeof ADDON_VERSION === "string" && ADDON_VERSION.length > 0);
});

test("saver mode: a due catalog is answered from the edge without an early rebuild", async () => {
  const store = new Map();
  const cache = {
    async match(req) { return store.get(req.url)?.clone() || null; },
    async put(req, res) { store.set(req.url, res); },
  };
  const url = "https://x.dev/catalog/movie/cbx-trending/skip=100.json";
  const key = edgeCacheKey(url);
  const old = new Response("{\"metas\":[]}", { headers: { "Cache-Control": "public, max-age=100, s-maxage=100", "X-CBX-Built": String(Date.now() - 99e3), "X-CBX-Refresh-TTL": "100" } });
  await cache.put(key, old);
  const waits = [];
  const env = {
    CBX_IDS: {
      prepare: () => ({ bind: () => ({ first: async () => JSON.stringify(quotaRecord({ used: 95000 })) }) }),
    },
  };
  const res = await cachedHandle(new Request(url), env, { waitUntil: (p) => waits.push(p) }, cache);
  assert.equal(res.status, 200);
  assert.equal(waits.length, 0, "no refresh-ahead in saver mode");
});
