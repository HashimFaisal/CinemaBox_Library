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
