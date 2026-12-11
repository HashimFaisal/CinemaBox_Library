// Pages of titles CinemaBox does not have (3.21.1, src/fallback.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fallbackMeta, NOT_ON_CINEMABOX, STILL_LOOKING } from "../src/fallback.js";

const tmdb = {
  async findImdb(tt) {
    return tt === "tt0111161" ? { movie_results: [{ id: 278 }], tv_results: [] } : { movie_results: [], tv_results: [{ id: 1399 }] };
  },
  async movie(id) {
    return { id, title: "الخلاص من شاوشانك", overview: "قصة", release_date: "1994-09-23", runtime: 142, genres: [{ name: "دراما" }], poster_path: "/p.jpg", external_ids: { imdb_id: "tt0111161" } };
  },
  async tv(id) {
    return { id, name: "صراع العروش", overview: "قصة", first_air_date: "2011-04-17", status: "Ended", seasons: [], external_ids: { imdb_id: "tt0944947" } };
  },
};

test("a movie CinemaBox lacks: TMDB page, the requested id kept, a note first", async () => {
  const meta = await fallbackMeta(tmdb, "movie", "tt0111161", { kind: "imdb", value: "tt0111161" });
  assert.equal(meta.id, "tt0111161");
  assert.equal(meta.name, "الخلاص من شاوشانك");
  assert.ok(meta.description.startsWith(NOT_ON_CINEMABOX));
  assert.equal(meta.releaseInfo, "1994");
  assert.ok(meta.poster.endsWith("/p.jpg"));
  assert.equal(meta.behaviorHints.defaultVideoId, "tt0111161");
  assert.equal(meta.app_extras.cinemabox, "missing");
});

test("a series by tmdb id, still being looked up: no episodes, short-lived note", async () => {
  const meta = await fallbackMeta(tmdb, "series", "tmdb:1399", { kind: "tmdb", value: 1399 }, { pending: true });
  assert.equal(meta.id, "tmdb:1399");
  assert.deepEqual(meta.videos, []);
  assert.equal(meta.behaviorHints.hasScheduledVideos, true);
  assert.ok(meta.description.startsWith(STILL_LOOKING));
});

test("unknown on TMDB or no TMDB: no page (the 404 stays)", async () => {
  assert.equal(await fallbackMeta(null, "movie", "tt1", { kind: "imdb", value: "tt1" }), null);
  const empty = { ...tmdb, async findImdb() { return { movie_results: [], tv_results: [] }; } };
  assert.equal(await fallbackMeta(empty, "movie", "tt2", { kind: "imdb", value: "tt2" }), null);
});

test("CinemaBox slow: the given note", async () => {
  const { UPSTREAM_SLOW } = await import("../src/fallback.js");
  const meta = await fallbackMeta(tmdb, "series", "tt0944947", { kind: "imdb", value: "tt0944947" }, { note: UPSTREAM_SLOW });
  assert.ok(meta.description.startsWith(UPSTREAM_SLOW));
  assert.equal(meta.app_extras.cinemabox, "slow");
});
