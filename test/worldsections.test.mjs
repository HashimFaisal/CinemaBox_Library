// World sections (3.39.0): foreign movies and series, every title on one section.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HOME_CATALOGS, discoverOptions } from "../src/config.js";
import { WORLD_SECTIONS, assignWorld, worldGenres, worldSectionOf } from "../src/worldsections.js";
import { directWorldSlice } from "../src/catalogs.js";

test("world sections: every title on exactly one section, the most telling genre wins", () => {
  assert.equal(worldSectionOf("movie", ["Comedy", "Horror"]), "horror");
  assert.equal(worldSectionOf("movie", ["Romance", "Comedy", "Drama"]), "romance");
  assert.equal(worldSectionOf("movie", ["Adventure", "Family", "Comedy"]), "family");
  assert.equal(worldSectionOf("movie", ["Action", "Crime", "Thriller"]), "action");
  assert.equal(worldSectionOf("movie", ["Drama"]), "drama");
  assert.equal(worldSectionOf("movie", []), "more");
  assert.equal(worldSectionOf("series", ["Crime", "Drama"]), "crime");
  assert.equal(worldSectionOf("series", ["Animation", "Comedy"]), "animation");
  const order = [5, 4, 3, 2, 1];
  const out = assignWorld("movie", order, { Horror: new Set([4]), Comedy: new Set([4, 3]), Drama: new Set([3, 2, 9]) });
  assert.deepEqual(out.horror, [4]);
  assert.deepEqual(out.comedy, [3]);
  assert.deepEqual(out.drama, [2, 9], "a title only in a genre list is placed after the ordered ones");
  assert.deepEqual(out.more, [5, 1]);
  const all = Object.values(out).flat();
  assert.equal(all.length, new Set(all).size, "no title twice");
});

test("world sections: one home row and one Discover option per section", () => {
  for (const type of ["movie", "series"]) {
    const rows = HOME_CATALOGS.filter((c) => c.world && c.type === type);
    assert.deepEqual(rows.map((r) => r.key), WORLD_SECTIONS[type].map((s) => `ws/${type}-${s.key}`));
    assert.equal(new Set(WORLD_SECTIONS[type].map((s) => s.rank)).size, WORLD_SECTIONS[type].length, "ranks are unique");
    const options = discoverOptions(type === "movie" ? "cbx-browse-movies-world" : "cbx-browse-series-world");
    assert.deepEqual(options.map((o) => o.key), rows.map((r) => r.key));
    assert.ok(worldGenres(type).length >= 10);
  }
  for (const old of ["cbx-movies-foreign", "cbx-series-foreign", "cbx-popular-action", "cbx-popular-horror", "cbx-series-horror"]) {
    assert.ok(!HOME_CATALOGS.some((c) => c.id === old), `${old} removed`);
  }
});

test("world sections: new titles (in no CinemaBox genre list) are placed from their details", async () => {
  const { detailGenres } = await import("../scripts/build-world.mjs");
  assert.deepEqual(detailGenres("movie", { genres: ["ترقب", "رعب"] }), ["Thriller", "Horror"]);
  assert.equal(worldSectionOf("movie", detailGenres("movie", { genres: ["ترقب", "رعب"] })), "horror");
  assert.equal(worldSectionOf("series", detailGenres("series", { genres: ["جريمة", "دراما"] })), "crime");
  assert.equal(worldSectionOf("movie", detailGenres("movie", { genres: [] })), "more");
});


test("direct world shelves request enough upstream results for Nuvio's 50-card pages", async () => {
  const def = HOME_CATALOGS.find((row) => row.id === "cbx-world-movie-action");
  const calls = [];
  const client = {
    async search(params) {
      calls.push(params);
      const count = params.genre === "Action" ? params.pageSize : params.genre ? 0 : params.pageSize;
      const start = (params.page - 1) * params.pageSize;
      return {
        results: Array.from({ length: count }, (_, i) => ({
          id: start + i + 1,
          type: "MOVIE",
        })),
      };
    },
  };

  const got = await directWorldSlice(client, def, 50, {});
  assert.equal(got.raw.length, 50);
  assert.deepEqual(got.raw.map((item) => item.id), Array.from({ length: 50 }, (_, i) => i + 51));
  assert.ok(calls.length > 1);
  assert.ok(calls.every((params) => params.pageSize === 500));
  assert.ok(calls.every((params) => params.page === 1));
  assert.ok(calls.every((params) => params.sort === "release_date"));
});

test("direct world shelves classify new titles from details when CinemaBox genre search omits them", async () => {
  const def = HOME_CATALOGS.find((row) => row.id === "cbx-world-movie-action");
  const items = [
    { id: 43773, type: "MOVIE", title: "Revenge", year: 2026 },
    { id: 43764, type: "MOVIE", title: "After the Silence", year: 2026 },
    { id: 43728, type: "MOVIE", title: "Crappy Birthday to You", year: 2026 },
    { id: 43574, type: "MOVIE", title: "How to Rob a Bank", year: 2026 },
  ];
  const calls = [];
  const client = { async search(params) { calls.push(params); return { results: items }; } };
  const detailGenres = {
    43773: ["Thriller", "Comedy", "Crime"],
    43764: ["Thriller", "Mystery"],
    43728: ["Comedy"],
    43574: ["Action", "Thriller", "Crime"],
  };
  const fanout = async (path) => {
    const match = /\/_cbx\/cards\/([0-9,]+)\.json/.exec(path);
    assert.ok(match, path);
    const cards = Object.fromEntries(match[1].split(",").map((id) => [id, { genres: detailGenres[id] || [] }]));
    return { ok: true, async json() { return { cards, complete: true }; } };
  };
  const got = await directWorldSlice(client, def, 0, { fanout });
  assert.deepEqual(got.raw.map((item) => item.id), [43574]);
  assert.equal(got.cards.size, 4);
  assert.equal(got.complete, true);
  assert.equal(calls.length, 1, "direct mode uses the category page, not incomplete genre-filtered pages");
  assert.equal(calls[0].pageSize, 500);
  assert.equal(calls[0].sort, "release_date");
});