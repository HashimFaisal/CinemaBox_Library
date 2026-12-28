import test from "node:test";
import assert from "node:assert/strict";
import { createDelta, buildSnapshot } from "../scripts/build-snapshot.mjs";
import { splitMetadataBatches, metadataRetryDelay, mapLimit } from "../scripts/build-static-addon.mjs";

test("metadata batches contain 5,000 titles each and preserve every title exactly once", () => {
  const titles = Array.from({ length: 12037 }, (_, id) => ({ id }));
  const batches = splitMetadataBatches(titles, 5000);
  assert.deepEqual(batches.map((batch) => batch.length), [5000, 5000, 2037]);
  assert.deepEqual(batches.flat(), titles);
});

test("metadata batch splitter handles empty input and clamps invalid sizes", () => {
  assert.deepEqual(splitMetadataBatches([]), []);
  assert.deepEqual(splitMetadataBatches([1, 2, 3], 0), [[1], [2], [3]]);
});

test("metadata retries wait for the upstream partial cache to expire", () => {
  assert.equal(metadataRetryDelay(3000, 120), 122000);
  assert.equal(metadataRetryDelay(30000, 0), 30000);
  assert.equal(metadataRetryDelay(180000, 120), 180000);
});

test("mapLimit stops scheduling new work after the first failure and drains in-flight work", async () => {
  const started = [];
  let release;
  const inFlight = new Promise((resolve) => { release = resolve; });
  const run = mapLimit([0, 1, 2, 3, 4], 2, async (item) => {
    started.push(item);
    if (item === 0) throw new Error("stop batch");
    await inFlight;
    return item;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, [0, 1]);
  release();
  await assert.rejects(run, /stop batch/);
  assert.deepEqual(started, [0, 1]);
});

test("delta includes only changed/new sections and removed ids", () => {
  const previous = { version: "old", sections: [
    { id: 1, title: "A", data: [{ id: 1 }] },
    { id: 2, title: "B", data: [] },
  ] };
  const current = { version: "new", generatedAt: "2026-12-26T00:00:00.000Z", sections: [
    { id: 1, title: "A", data: [{ id: 1 }] },
    { id: 3, title: "C", data: [{ id: 9 }] },
  ] };
  const delta = createDelta(previous, current);
  assert.equal(delta.from, "old");
  assert.deepEqual(delta.upsert.map((s) => s.id), [3]);
  assert.deepEqual(delta.removed, [2]);
});

test("snapshot builder calls home once and writes complete section set", async () => {
  const calls = [];
  const home = { sections: [
    { id: 10, title: "Home shelf", section_type: "normalPoster", data: [
      { id: 99, type: "MOVIE", title: "Example Movie", image: "https://images.test/movie.jpg" },
      { id: 100, type: "SERIES", title: "Example Series", image: "https://images.test/series.jpg" },
      { id: 101, type: "UNKNOWN", title: "Ignored type" },
    ] },
    { id: 11, title: "Empty shelf", section_type: "normalPoster", data: [] },
  ] };
  const report = await buildSnapshot({
    outDir: new URL("../.tmp-snapshot-test", import.meta.url).pathname,
    now: new Date("2026-12-26T00:00:00.000Z"),
    fetchImpl: async (url) => { calls.push(String(url)); return new Response(JSON.stringify(home), { status: 200 }); },
    bases: ["https://api.test"],
  });
  assert.equal(calls.length, 1);
  assert.equal(report.sectionCount, 2);
  assert.equal(report.itemCount, 3);
  assert.equal(report.catalogCount, 2);
  assert.equal(report.changedSections, 2);
  const fs = await import("node:fs");
  const manifest = JSON.parse(fs.readFileSync(new URL("../.tmp-snapshot-test/manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.sectionCount, 2);
  assert.equal(manifest.files.catalogs, "catalogs.json");
  const catalogIndex = JSON.parse(fs.readFileSync(new URL("../.tmp-snapshot-test/catalogs.json", import.meta.url), "utf8"));
  assert.equal(catalogIndex.catalogCount, 2);
  assert.deepEqual(catalogIndex.catalogs.map((c) => c.type), ["movie", "series"]);
  const movieCatalog = JSON.parse(fs.readFileSync(new URL("../.tmp-snapshot-test/catalogs/cbx-snapshot-10-movie.json", import.meta.url), "utf8"));
  assert.equal(movieCatalog.metas[0].id, "cbx_99");
  assert.equal(movieCatalog.metas[0].poster, "https://images.test/movie.jpg");
  assert.equal(movieCatalog.metas[0].poster.includes("IMAGE_PROXY"), false);
  const seriesCatalog = JSON.parse(fs.readFileSync(new URL("../.tmp-snapshot-test/catalogs/cbx-snapshot-10-series.json", import.meta.url), "utf8"));
  assert.equal(seriesCatalog.metas[0].type, "series");
  fs.rmSync(new URL("../.tmp-snapshot-test", import.meta.url), { recursive: true, force: true });
});

test("incomplete home response fails instead of publishing an empty snapshot", async () => {
  await assert.rejects(() => buildSnapshot({
    outDir: new URL("../.tmp-snapshot-invalid", import.meta.url).pathname,
    fetchImpl: async () => new Response(JSON.stringify({ sections: [] }), { status: 200 }),
    bases: ["https://api.test"],
  }), /incomplete/);
});

test("duplicate section ids are rejected before snapshot publication", async () => {
  await assert.rejects(() => buildSnapshot({
    outDir: new URL("../.tmp-snapshot-duplicate", import.meta.url).pathname,
    fetchImpl: async () => new Response(JSON.stringify({ sections: [
      { id: 10, title: "First", data: [] },
      { id: 10, title: "Duplicate", data: [] },
    ] }), { status: 200 }),
    bases: ["https://api.test"],
  }), /incomplete/);
});
