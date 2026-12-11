// Circuit breaker and Nuvio collections (3.16.0).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as breaker from "../src/breaker.js";
import { createTmdb } from "../src/tmdb.js";
import { nuvioCollections } from "../src/collections.js";
import { buildManifest } from "../src/addon.js";

test("breaker: opens after consecutive failures, lets one trial through, closes on success", () => {
  breaker.enableBreakers();
  const t0 = 1_000_000;
  for (let i = 0; i < breaker.BREAKER_FAILS - 1; i++) breaker.failure("x", t0);
  assert.equal(breaker.allow("x", t0), true, "not open yet");
  breaker.failure("x", t0);
  assert.equal(breaker.allow("x", t0 + 1), false, "open");
  const later = t0 + breaker.BREAKER_OPEN_MS + 1;
  assert.equal(breaker.allow("x", later), true, "one trial");
  assert.equal(breaker.allow("x", later), false, "only one trial at a time");
  breaker.success("x");
  assert.equal(breaker.allow("x", later), true, "closed");
  breaker.enableBreakers(false);
  for (let i = 0; i < 10; i++) breaker.failure("y");
  assert.equal(breaker.allow("y"), true, "disabled breakers never block");
});

test("breaker: TMDB stops calling a failing upstream and fails fast", async () => {
  breaker.enableBreakers();
  let calls = 0;
  const tmdb = createTmdb({
    credentials: { apiKey: "k" },
    budget: 100,
    fetchImpl: async () => {
      calls++;
      throw new Error("down");
    },
  });
  for (let i = 0; i < breaker.BREAKER_FAILS; i++) await assert.rejects(tmdb.get("movie/1"));
  const before = calls;
  await assert.rejects(tmdb.get("movie/1"), /tmdb_circuit_open/);
  assert.equal(calls, before, "no request while open");
  breaker.enableBreakers(false);
});

test("nuvio collections: every folder points at a home row of this addon", () => {
  const manifest = buildManifest("");
  const list = nuvioCollections(manifest);
  const rows = new Set(manifest.catalogs.filter((c) => !(c.extra || []).some((e) => e.isRequired)).map((c) => `${c.type}/${c.id}`));
  assert.ok(list.length >= 5);
  const seen = new Set();
  for (const col of list) {
    assert.ok(col.id && col.title && Array.isArray(col.folders) && col.folders.length);
    assert.ok(["TABBED_GRID", "ROWS", "FOLLOW_LAYOUT"].includes(col.viewMode));
    for (const f of col.folders) {
      const [src] = f.catalogSources;
      assert.equal(src.addonId, manifest.id);
      assert.ok(rows.has(`${src.type}/${src.catalogId}`), `${src.catalogId} is a home row`);
      assert.deepEqual(f.sources[0], { provider: "addon", ...src });
      assert.ok(!seen.has(f.id), "no folder twice");
      seen.add(f.id);
    }
  }
  assert.equal(seen.size, rows.size, "every home row is in a collection");
  const file = JSON.parse(fs.readFileSync(new URL("../public/nuvio-collections.json", import.meta.url), "utf8"));
  assert.deepEqual(file, list, "public/nuvio-collections.json is up to date (node scripts/build-collections.mjs)");
});
