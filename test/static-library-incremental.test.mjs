import test from "node:test";
import assert from "node:assert/strict";
import { filterStaticRows, mergeStaticRows, normalizePageRows, shouldStopAfterPage, uniqueRows } from "../scripts/build-static-library-incremental.mjs";
import { HOME_CATALOGS } from "../src/config.js";

test("inventory keeps only the requested CinemaBox type", () => {
  const rows = normalizePageRows({
    results: [
      { id: 1, type: "MOVIE" },
      { id: 2, type: "SERIES" },
      { id: 3, type: "movie" },
    ],
  }, "movie");
  assert.deepEqual(rows.map((row) => row.id), [1, 3]);
});

test("inventory rejects malformed search payloads", () => {
  assert.throws(() => normalizePageRows({ data: [] }, "movie"), /missing_results/);
});

test("pagination stops on empty, short, or final declared page", () => {
  assert.equal(shouldStopAfterPage({ pagination: { total_pages: 10 } }, [], 1, 100), true);
  assert.equal(shouldStopAfterPage({}, [{ id: 1 }], 1, 100), true);
  assert.equal(shouldStopAfterPage({ pagination: { total_pages: 4 } }, Array(100).fill({}), 4, 100), true);
  assert.equal(shouldStopAfterPage({ pagination: { total_pages: 4 }, results: Array(100).fill({}) }, Array(100).fill({}), 3, 100), false);
  assert.equal(shouldStopAfterPage({ results: Array(100).fill({}) }, [{ id: 1 }], 3, 100), false);
});

test("inventory removes duplicate and invalid ids without mixing types", () => {
  const rows = uniqueRows([
    { id: 1, type: "MOVIE" },
    { id: "1", type: "MOVIE" },
    { id: 2, type: "SERIES" },
    { id: 0, type: "MOVIE" },
    { id: 3, type: "MOVIE" },
  ], "movie");
  assert.deepEqual(rows.map((row) => row.id), [1, 3]);
});


test("static home rank rows alternate movies and series without losing type", () => {
  const merged = mergeStaticRows([
    [{ id: 1, type: "MOVIE" }, { id: 2, type: "MOVIE" }],
    [{ id: 3, type: "SERIES" }, { id: 4, type: "SERIES" }],
  ], "rank");
  assert.deepEqual(merged.map((row) => row.id), [1, 3, 2, 4]);
  assert.deepEqual(merged.map((row) => row.type), ["MOVIE", "SERIES", "MOVIE", "SERIES"]);
});

test("static year-ordered mixed rows sort newest first and keep stable ties", () => {
  const merged = mergeStaticRows([
    [{ id: 1, type: "MOVIE", year: 2022 }, { id: 2, type: "MOVIE", year: 2020 }],
    [{ id: 3, type: "SERIES", year: 2024 }, { id: 4, type: "SERIES", year: 2022 }],
  ], "year");
  assert.deepEqual(merged.map((row) => row.id), [3, 1, 4, 2]);
});

test("static section filtering keeps only its type, removes duplicates, and applies year window", () => {
  const rows = filterStaticRows([
    { id: 1, type: "MOVIE", year: 2026 },
    { id: 2, type: "MOVIE", year: 2021 },
    { id: 3, type: "SERIES", year: 2026 },
    { id: 1, type: "MOVIE", year: 2026 },
  ], "movie", { years: 3 }, new Date("2026-12-03T00:00:00Z"));
  assert.deepEqual(rows.map((row) => row.id), [1]);
});


test("static manifest source preserves every primary home catalog id exactly once", () => {
  const ids = HOME_CATALOGS.map((catalog) => catalog.id);
  assert.ok(ids.length > 2);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(HOME_CATALOGS.every((catalog) => ["movie", "series"].includes(catalog.type)));
});
