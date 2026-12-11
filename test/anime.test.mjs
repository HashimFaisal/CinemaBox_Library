// Anime ids (3.15.0, src/anime.js, scripts/build-anime.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { animeEntry, animeIds, applyAnimeIds, clearAnimeCache, anShard, useAnimeAssets } from "../src/anime.js";
import { buildAnimeShards } from "../scripts/build-anime.mjs";

const AOT = { mal_id: 16498, anilist_id: 16498, kitsu_id: 7442, anidb_id: 9541, themoviedb_id: { tv: 1429 }, season: { tmdb: 1 } };

test("entries: first season or the whole show; later seasons and unmapped entries dropped", () => {
  assert.deepEqual(animeEntry(AOT), ["tv:1429", [16498, 16498, 7442, 9541]]);
  assert.equal(animeEntry({ ...AOT, season: { tmdb: 2 } }), null);
  assert.equal(animeEntry({ mal_id: 1 }), null);
  assert.deepEqual(animeEntry({ mal_id: 5, themoviedb_id: { movie: 129 } }), ["movie:129", [5, 0, 0, 0]]);
  const { shards, rows } = buildAnimeShards([AOT, { ...AOT, mal_id: 1 }]);
  assert.equal(rows, 1);
  assert.equal(shards[anShard(1429)]["tv:1429"][0], 16498, "first entry wins");
});

test("meta: ids in app_extras and MyAnimeList / AniList links", async () => {
  clearAnimeCache();
  useAnimeAssets({ async fetch() { return new Response(JSON.stringify({ "tv:1429": [16498, 16498, 7442, 9541] })); } });
  const ids = await animeIds("series", 1429);
  assert.deepEqual(ids, { mal: 16498, anilist: 16498, kitsu: 7442, anidb: 9541 });
  assert.equal(await animeIds("movie", 1429), null);
  const meta = applyAnimeIds({ id: "tt2560140" }, ids);
  assert.deepEqual(meta.app_extras.animeIds, ids);
  assert.deepEqual(meta.links.map((l) => l.url), ["https://myanimelist.net/anime/16498", "https://anilist.co/anime/16498"]);
  clearAnimeCache();
});

test("fillers: compact entries, marks counted across seasons, gaps leave the show unmarked", async () => {
  const { fillerEntry, applyFillers, animeFillers, clearFillerCache, countable } = await import("../src/anime.js");
  const { buildFillers } = await import("../scripts/build-anime.mjs");
  assert.equal(fillerEntry({ episodes: 5, canon: [1, 2] }), null);
  assert.deepEqual(fillerEntry({ episodes: 5, filler: [4, "3", 3], recap: [5], canon: [1] }), { n: 5, f: [3, 4], r: [5] });
  assert.deepEqual(Object.keys(buildFillers({ shows: { 20: { episodes: 3, filler: [2] }, x: { filler: [1] }, 21: { canon: [1] } } })), ["20"]);

  const ep = (season, episode) => ({ id: `tt1:${season}:${episode}`, title: `E${episode}`, season, episode });
  const meta = { videos: [ep(0, 1), ep(1, 1), ep(1, 2), ep(2, 1), ep(2, 2), ep(2, 3)] };
  assert.equal(applyFillers(meta, { n: 4, f: [3], m: [4], r: [2, 5] }), 3);
  assert.deepEqual(meta.videos.map((v) => v.title), ["E1", "E1", "E2 [ملخص]", "E1 [فلر]", "E2 [مختلط]", "E3"], "past the known count is left alone; specials are not counted");
  assert.equal(meta.videos[3].fillerType, "filler");
  assert.deepEqual(meta.app_extras.fillers, { filler: 1, mixed: 1, recap: 1 });

  assert.equal(countable([ep(1, 1), ep(1, 2), ep(2, 3)]), true, "numbering that goes on from the season before");
  assert.equal(countable([ep(1, 1), ep(1, 3)]), false);
  assert.equal(countable([ep(2, 1)]), false);
  const gap = { videos: [ep(1, 1), ep(3, 1)] };
  assert.equal(applyFillers(gap, { n: 2, f: [2] }), 0);
  assert.equal(gap.videos[1].title, "E1");
  // One missing episode in show-wide numbering (Naruto 215): the rest marked.
  const naruto = { videos: [ep(1, 1), ep(1, 2), ep(1, 4), ep(1, 5)] };
  assert.equal(applyFillers(naruto, { n: 5, f: [2, 5] }), 2);
  assert.deepEqual(naruto.videos.map((v) => v.title), ["E1", "E2 [فلر]", "E4", "E5 [فلر]"]);
  const restart = { videos: [ep(1, 1), ep(1, 3), ep(2, 1)] };
  assert.equal(applyFillers(restart, { n: 3, f: [3] }), 0, "a season restarting at 1 after a gap cannot be counted");

  clearFillerCache();
  useAnimeAssets({ async fetch(req) { return new Response(req.url.endsWith("/fillers.json") ? JSON.stringify({ 20: { n: 220, f: [26] } }) : "{}"); } });
  assert.deepEqual(await animeFillers(20), { n: 220, f: [26] });
  assert.equal(await animeFillers(99), null);
  clearFillerCache();
});
