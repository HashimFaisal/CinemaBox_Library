// 3.45.0: home rows rebuilt from the whole CinemaBox library.
import test from "node:test";
import assert from "node:assert/strict";
import { buildManifest } from "../src/addon.js";
import { DISCOVER_CATALOGS, HOME_CATALOGS, discoverOptions } from "../src/config.js";
import { WORLD_SECTIONS, worldAssetKey, worldRowId } from "../src/worldsections.js";
import { catalogNameEn } from "../src/i18n.js";
import { nuvioCollections } from "../src/collections.js";

// Every CinemaBox category that holds titles of a type (full count of the
// library, December 2026). World categories 25 / 33 are split into sections.
const CATEGORIES = {
  movie: [24, 26, 27, 28, 31, 32, 44, 46, 47],
  series: [8, 9, 34, 35, 36, 37, 39, 50],
};
const LIBRARY_WIDE = new Set(["cbx-new-movies", "cbx-latest-movies", "cbx-latest-series"]);

const sourcesOf = (c) => (c.kind === "mixed" ? c.sources : c.kind === "list" ? [{ type: c.type, params: c.params }] : []);

test("home layout: new, horror, popular and streaming, then every origin, world sections, family and TV", () => {
  const ids = HOME_CATALOGS.map((c) => c.id);
  assert.deepEqual(ids.slice(0, 13), [
    "cbx-new-movies", "cbx-latest-movies", "cbx-latest-series", "cbx-world-movie-horror", "cbx-world-series-horror",
    "popular-movies", "popular-series", "cbx-on-netflix", "cbx-on-netflix-series", "cbx-on-shahid",
    "cbx-on-shahid-series", "cbx-on-osn", "cbx-on-osn-series",
  ]);
  assert.equal(new Set(ids).size, ids.length, "no row twice");
  assert.deepEqual(HOME_CATALOGS.filter((c) => c.nuvio).map((c) => c.id), ["popular-movies", "popular-series"], "Popular Movies and Popular Series are home rows");
  for (const key of ["netflix", "shahid", "osn", "disney", "prime", "apple", "starz"]) {
    const row = HOME_CATALOGS.find((c) => c.id === `cbx-on-${key}`);
    assert.equal(row.kind, "provider");
    assert.equal(row.key, key);
    const seriesRow = HOME_CATALOGS.find((c) => c.id === `cbx-on-${key}-series`);
    assert.equal(seriesRow.kind, "provider");
    assert.equal(seriesRow.type, "series");
    assert.equal(seriesRow.key, key);
  }
});

test("every CinemaBox category has exactly one home row (each title one section)", () => {
  for (const type of ["movie", "series"]) {
    for (const cat of CATEGORIES[type]) {
      const rows = HOME_CATALOGS.filter((c) => !LIBRARY_WIDE.has(c.id) && sourcesOf(c).some((s) => s.type === type && s.params?.categoryId === cat && !s.params.genre));
      assert.equal(rows.length, 1, `${type} category ${cat}: ${rows.map((r) => r.id)}`);
    }
  }
});

test("world sections: one home row each; the world horror sections are the horror rows", () => {
  for (const type of ["movie", "series"]) {
    for (const s of WORLD_SECTIONS[type]) {
      const on = HOME_CATALOGS.filter((c) => c.id === worldRowId(type, s.key));
      assert.equal(on.length, 1, `${type} ${s.key}`);
    }
    const browse = DISCOVER_CATALOGS.find((c) => c.id === `cbx-browse-${type === "movie" ? "movies" : "series"}-world`);
    assert.equal(discoverOptions(browse.id).length, WORLD_SECTIONS[type].length);
  }
});

test("new rows: newly added movies and horror movies / series", () => {
  const byId = new Map(HOME_CATALOGS.map((c) => [c.id, c]));
  const added = byId.get("cbx-new-movies");
  assert.equal(added.type, "movie");
  assert.equal(added.params.sort, "created_at");
  assert.equal(added.params.newest, true, "shown newest release first");
  // Horror rows: foreign horror only (world categories 25 / 33), not Arabic,
  // Indian, Turkish or Asian horror.
  for (const [id, type] of [["cbx-world-movie-horror", "movie"], ["cbx-world-series-horror", "series"]]) {
    const row = byId.get(id);
    assert.equal(row.type, type);
    assert.equal(row.kind, "provider");
    assert.equal(row.key, worldAssetKey(type, "horror"));
    assert.equal(row.params, undefined, "no library-wide genre list");
    assert.ok(/رعب/.test(row.name), row.name);
  }
  assert.equal(HOME_CATALOGS.some((c) => /^cbx-horror-/.test(c.id)), false);
  // Category rows have no sort: newest release date first (catindex.js).
  for (const c of HOME_CATALOGS) if (c.kind === "list" && c.id !== "cbx-new-movies") assert.equal(c.params.sort, undefined, c.id);
});

test("every home row has an English name and a Nuvio collection folder", () => {
  for (const c of HOME_CATALOGS) if (!c.nuvio) assert.ok(catalogNameEn(c), c.id);
  const manifest = buildManifest("https://example.test");
  const folders = nuvioCollections(manifest).flatMap((g) => g.folders.map((f) => f.catalogSources[0].catalogId));
  assert.deepEqual([...folders].sort(), HOME_CATALOGS.map((c) => c.id).sort());
  const more = nuvioCollections(manifest).find((g) => g.id === "cbx-col-more");
  assert.equal(more, undefined, "every row sits in a named group");
});
