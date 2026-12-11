// Top rated on IMDb rows (3.19.0, scripts/build-toprated.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOP_MIN_VOTES, topItems, weighted } from "../scripts/build-toprated.mjs";

test("weighted rating: few votes are pulled to the mean", () => {
  assert.ok(weighted(9.0, 2_000_000, 25000) > weighted(9.5, 26000, 25000));
  assert.ok(Math.abs(weighted(8, 25000, 25000, 7) - 7.5) < 1e-9);
});

test("top items: per type, enough votes, best score first, one entry per title", () => {
  const ratings = {
    tt0000001: { value: 9.3, votes: 3_000_000 },
    tt0000002: { value: 9.8, votes: 30000 },
    tt0000003: { value: 9.9, votes: 100 },
    tt0000004: { value: 8.9, votes: 500000 },
    tt0000005: { value: 9.5, votes: 2_000_000 },
    tt0000006: { value: 8.0, votes: TOP_MIN_VOTES.series },
  };
  const claims = [
    { ext: "tt0000001", cbx: 1, type: "movie" },
    { ext: "tt0000002", cbx: 2, type: "movie" },
    { ext: "tt0000003", cbx: 3, type: "movie" },
    { ext: "tt0000004", cbx: 4, type: "movie" },
    { ext: "tt0000005", cbx: 5, type: "series" },
    { ext: "tt0000006", cbx: 6, type: "series" },
    { ext: "tt0000009", cbx: 9, type: "series" },
  ];
  const top = topItems(claims, (tt) => ratings[tt] || null);
  assert.deepEqual(top.movie, [["m", 1], ["m", 4], ["m", 2]]);
  assert.deepEqual(top.series, [["s", 5], ["s", 6]]);
  assert.equal(topItems(claims, () => null).movie.length, 0);
});
