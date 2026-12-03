import test from "node:test";
import assert from "node:assert/strict";
import { normalizePageRows, shouldStopAfterPage, uniqueRows } from "../scripts/build-static-library-incremental.mjs";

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
