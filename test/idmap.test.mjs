import test from "node:test";
import assert from "node:assert/strict";
import { buildIdMap, shardOf, rowsOf } from "../scripts/export-idmap.mjs";

test("shards by the last two digits of the id", () => {
  assert.equal(shardOf("tt0944947"), "47");
  assert.equal(shardOf("1399"), "99");
  assert.equal(shardOf("5"), "05");
});

test("builds imdb and tmdb shards from verified claims only", () => {
  const rows = rowsOf([{ success: true, results: [
    { scheme: "imdb", ext: "tt0944947", type: "series", cbx: 120, dubbed: 0 },
    { scheme: "tmdb:tv", ext: "1399", type: "series", cbx: 120, dubbed: 0 },
    { scheme: "tmdb:movie", ext: "27205", type: "movie", cbx: 77, dubbed: 2 },
    { scheme: "tmdb:movie", ext: "99", type: "series", cbx: 5, dubbed: 0 },
    { scheme: "imdb", ext: "nope", type: "movie", cbx: 1, dubbed: 0 },
  ] }]);
  const { files, counts } = buildIdMap(rows);
  assert.deepEqual(files.get("imdb/47.json"), { tt0944947: [120, "series", 0] });
  assert.deepEqual(files.get("tmdb/tv/99.json"), { 1399: [120, 0] });
  assert.deepEqual(files.get("tmdb/movie/05.json"), { 27205: [77, 2] });
  assert.deepEqual(files.get("tmdb/movie/99.json"), {});
  assert.equal(counts.skipped, 2);
  assert.equal(files.size, 300);
});
