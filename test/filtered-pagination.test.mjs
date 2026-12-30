import { test } from "node:test";
import assert from "node:assert/strict";
import { filteredPagedSlice } from "../src/catalogs.js";

const movie = (id) => ({ id, type: "MOVIE" });
const series = (id) => ({ id, type: "SERIES" });

test("filtered pagination applies skip after separating mixed CinemaBox result pages", async () => {
  const pages = new Map([
    [1, [series(1), movie(101), series(2), movie(102)]],
    // CinemaBox may repeat an item at a page boundary.
    [2, [series(2), movie(103), series(3), movie(104)]],
    [3, [series(4), movie(105), series(5), movie(106)]],
  ]);
  const calls = [];
  const fetchPage = async (page, pageSize) => {
    calls.push([page, pageSize]);
    return { pagination: { total_pages: 3 }, results: pages.get(page) || [] };
  };

  const first = await filteredPagedSlice(0, fetchPage, (item) => item.type === "SERIES", {
    sourcePageSize: 4,
    resultPageSize: 3,
  });
  const second = await filteredPagedSlice(3, fetchPage, (item) => item.type === "SERIES", {
    sourcePageSize: 4,
    resultPageSize: 3,
  });

  assert.deepEqual(first.map((item) => item.id), [1, 2, 3]);
  assert.deepEqual(second.map((item) => item.id), [4, 5]);
  assert.equal(new Set([...first, ...second].map((item) => item.id)).size, 5);
  assert.ok(calls.some(([page]) => page === 3), "logical page two must continue through source page three");
});

test("filtered pagination marks an interrupted source scan provisional", async () => {
  const page = await filteredPagedSlice(
    0,
    async (number) => {
      if (number === 1) return { pagination: { total_pages: 3 }, results: [series(1), movie(2)] };
      throw new Error("temporary upstream failure");
    },
    (item) => item.type === "SERIES",
    { sourcePageSize: 2, resultPageSize: 3 },
  );
  assert.deepEqual(page.map((item) => item.id), [1]);
  assert.equal(page.provisional, true);
});
