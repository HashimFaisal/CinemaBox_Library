// TMDB seasons in the episode list (src/enrich-meta.js addTmdbSeasons, 3.37.0).
import test from "node:test";
import assert from "node:assert/strict";
import { addTmdbSeasons } from "../src/enrich-meta.js";

const NOW = Date.parse("2026-12-14T00:00:00Z");
const ep = (s, e) => ({ id: `cbx:1:${s}:${e}`, season: s, episode: e, title: `e${e}` });
const tmdbEps = (n, date = "2022-06-28") => Array.from({ length: n }, (_, i) => ({ e: i + 1, name: `Episode ${i + 1}`, airDate: date }));
const record = (over = {}) => ({
  type: "series", status: "Ended",
  seasons: [{ number: 1, episodeCount: 10, airDate: "2021-08-31" }, { number: 2, episodeCount: 10, airDate: "2022-06-28" }, { number: 3, episodeCount: 10, airDate: "2023-08-08" }],
  episodes: { 1: tmdbEps(10, "2021-08-31"), 2: tmdbEps(10), 3: tmdbEps(10, "2023-08-08") },
  ...over,
});
const meta = (videos) => ({ id: "cbx:1", type: "series", videos });

test("seasons CinemaBox does not name outside Iraq are listed from TMDB", () => {
  const m = meta(Array.from({ length: 10 }, (_, i) => ep(1, i + 1)));
  assert.equal(addTmdbSeasons(m, record(), { now: NOW }), 20);
  assert.deepEqual([...new Set(m.videos.map((v) => v.season))], [1, 2, 3]);
  assert.equal(m.videos.find((v) => v.season === 2 && v.episode === 1).id, "cbx:1:2:1");
  assert.equal(m.videos.filter((v) => v.season === 1)[0].title, "e1", "CinemaBox episodes are kept");
});

test("only aired TMDB episodes are added", () => {
  const r = record({ status: "Returning Series", episodes: { 1: tmdbEps(10, "2021-08-31"), 2: [...tmdbEps(3), { e: 4, airDate: "2027-01-01" }] }, seasons: [{ number: 1, episodeCount: 10 }, { number: 2, episodeCount: 4 }] });
  const m = meta(Array.from({ length: 10 }, (_, i) => ep(1, i + 1)));
  assert.equal(addTmdbSeasons(m, r, { now: NOW }), 3);
});

test("other numbering (CinemaBox season longer than TMDB's) adds nothing", () => {
  const m = meta(Array.from({ length: 20 }, (_, i) => ep(1, i + 1)));
  assert.equal(addTmdbSeasons(m, record(), { now: NOW }), 0);
  const unknown = meta([ep(7, 1)]);
  assert.equal(addTmdbSeasons(unknown, record(), { now: NOW }), 0, "a CinemaBox season TMDB does not list");
});

test("dubbed copies and unlinked series are left as CinemaBox lists them", () => {
  const m = meta([ep(1, 1)]);
  assert.equal(addTmdbSeasons(m, record(), { cbxName: "جرائم قتل مدبلج", now: NOW }), 0);
  assert.equal(addTmdbSeasons(m, { none: true }, { now: NOW }), 0);
});
