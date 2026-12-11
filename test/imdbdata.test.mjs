// Official IMDb ratings table (3.12.0, src/imdbdata.js, scripts/build-ratings.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { IMR_SHARDS, clearRatingCache, imdbDatasetRating, imrShard, parseRatingLine, ratingOf, ttNumber, useRatingAssets, withDatasetRating } from "../src/imdbdata.js";
import { buildShards } from "../scripts/build-ratings.mjs";

test("dataset lines: header, bad rows and titles under the vote floor are dropped", () => {
  assert.equal(parseRatingLine("tconst\taverageRating\tnumVotes"), null);
  assert.deepEqual(parseRatingLine("tt0111161\t9.3\t3272662"), [111161, 93, 3272662]);
  assert.equal(parseRatingLine("tt0000001\t5.7\t4"), null);
  assert.equal(parseRatingLine("tt0000001\t0\t100"), null);
  assert.equal(ttNumber("tt12345678"), 12345678);
  assert.equal(ttNumber("cbx_5"), null);
  assert.deepEqual(ratingOf([93, 10]), { value: 9.3, votes: 10, source: "imdb" });
});

test("build: rows land in the shard the Worker reads", async () => {
  async function* lines() {
    yield "tconst\taverageRating\tnumVotes";
    yield "tt0111161\t9.3\t3272662";
    yield "tt0068646\t9.2\t2280000";
  }
  const { shards, rows } = await buildShards(lines());
  assert.equal(rows, 2);
  assert.equal(shards.length, IMR_SHARDS);
  assert.deepEqual(shards[imrShard(111161)][111161], [93, 3272662]);
});

test("lookup: one asset read per shard, shared by every title of the isolate", async () => {
  clearRatingCache();
  let reads = 0;
  useRatingAssets({
    async fetch(req) {
      reads++;
      const n = Number(new URL(req.url).pathname.match(/\/imr\/(\d+)\.json/)[1]);
      const body = n === imrShard(111161) ? { 111161: [93, 3272662] } : {};
      return new Response(JSON.stringify(body));
    },
  });
  assert.deepEqual(await imdbDatasetRating("tt0111161"), { value: 9.3, votes: 3272662, source: "imdb" });
  assert.deepEqual(await imdbDatasetRating("tt0111161"), { value: 9.3, votes: 3272662, source: "imdb" });
  assert.equal(reads, 1);
  assert.equal(await imdbDatasetRating("tt9999999"), null);
  assert.equal(await imdbDatasetRating("bad"), null);
  clearRatingCache();
});

test("record: the dataset value replaces a stale OMDb value without touching the stored record", () => {
  const stored = { ids: { imdb: "tt0111161" }, ratings: { imdb: { value: 9.2, votes: 2000000 }, tmdb: { value: 8.7 } } };
  const next = withDatasetRating(stored, { value: 9.3, votes: 3272662 });
  assert.deepEqual(next.ratings.imdb, { value: 9.3, votes: 3272662 });
  assert.deepEqual(next.ratings.tmdb, { value: 8.7 });
  assert.equal(stored.ratings.imdb.value, 9.2);
  assert.equal(withDatasetRating({ none: true }, { value: 1, votes: 1 }).none, true);
  assert.equal(withDatasetRating(stored, null), stored);
});
