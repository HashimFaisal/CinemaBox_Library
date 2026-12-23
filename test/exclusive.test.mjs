// Exclusive sections (3.49.0): Arabic, Turkish, Indian, anime and cartoon
// titles stay in their own rows and out of the general rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findCatalog } from "../src/catalogs.js";
import { exclusiveApplies, exclusiveSources, exclusiveTitles, clearExclusiveCache, unionExclude } from "../src/exclusive.js";
import { useProviderAssets, clearProviderCache } from "../src/providers.js";

const applies = (type, id, extra) => exclusiveApplies(findCatalog(type, id), extra);

test("exclusive: general rows apply, own rows do not", () => {
  for (const id of ["cbx-latest-movies", "cbx-new-movies", "popular-movies", "cbx-world-movie-action"]) assert.equal(applies("movie", id), true, id);
  assert.equal(applies("series", "cbx-latest-series"), true);
  for (const [t, id] of [["series", "cbx-series-arabic"], ["movie", "cbx-movies-arabic"], ["series", "cbx-series-turkish"], ["movie", "cbx-movies-indian"], ["series", "cbx-anime"], ["series", "cbx-cartoon"], ["series", "cbx-on-shahid"], ["movie", "cbx-documentaries"]]) {
    const f = findCatalog(t, id);
    if (f) assert.equal(exclusiveApplies(f), false, id);
  }
  assert.equal(applies("movie", "cbx-latest-movies", { search: "x" }), false, "row search is untouched");
  assert.equal(exclusiveApplies(null), false);
});

test("exclusive: sources cover the five sections", () => {
  const ids = new Set(exclusiveSources().map((s) => Number(s.params.categoryId)));
  for (const c of [24, 34, 50, 26, 35, 27, 36, 8, 31, 32, 39]) assert.ok(ids.has(c), `category ${c}`);
  for (const c of [44, 9, 46, 25, 33]) assert.ok(!ids.has(c), `category ${c} left alone`);
});

test("exclusive: union without copying", () => {
  const a = new Set(["m1"]); a.incomplete = true;
  const b = new Set(["s2", "m3"]);
  const u = unionExclude(a, b);
  assert.equal(u.size, 3);
  assert.ok(u.has("m1") && u.has("s2") && !u.has("m9"));
  assert.equal(u.incomplete, true);
  assert.equal(unionExclude(null, b), b);
  assert.equal(unionExclude(a, null), a);
});

test("exclusive: titles from the static file, last good copy kept", async () => {
  clearExclusiveCache(); clearProviderCache();
  let file = { keys: ["m10", "s20"] };
  useProviderAssets({ fetch: async () => (file ? new Response(JSON.stringify(file)) : new Response("", { status: 404 })) });
  const set = await exclusiveTitles();
  assert.ok(set.has("m10") && set.has("s20"));
  clearExclusiveCache(); clearProviderCache();
  file = null;
  assert.equal(await exclusiveTitles(), null, "no file: rule off");
  useProviderAssets(null);
});
