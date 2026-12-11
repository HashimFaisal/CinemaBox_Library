// "Similar titles" (3.13.0, src/similar.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSimilarId, similarItems, tmdbNeighbours, SIMILAR_CATALOGS } from "../src/similar.js";
import { buildManifest } from "../src/addon.js";
import { findCatalog } from "../src/catalogs.js";

function fakeTmdb(pages) {
  const calls = [];
  return {
    calls,
    async get(path) {
      calls.push(path);
      if (!(path in pages)) throw new Error("404");
      return { results: pages[path].map((id) => ({ id })) };
    },
  };
}

const registry = {
  async resolve(scheme, ext) { return scheme === "imdb" && ext === "tt0111161" ? { cbx: 10, type: "movie" } : null; },
  async tmdbOf(type, cbx) { return cbx === 10 ? 278 : null; },
  async resolveMany(items) {
    const own = { 238: 20, 240: 30, 424: 10, 680: 40 };
    return items.map(({ ext }) => (own[ext] ? { cbx: own[ext], type: "movie" } : null));
  },
};

test("ids: tt, tmdb: and cbx_ are understood", () => {
  assert.deepEqual(parseSimilarId("tt0111161"), { imdb: "tt0111161" });
  assert.deepEqual(parseSimilarId("tmdb:278"), { tmdb: 278 });
  assert.deepEqual(parseSimilarId("cbx_10"), { cbx: 10 });
  assert.equal(parseSimilarId("x"), null);
});

test("similar: TMDB recommendations kept only when CinemaBox has them, best first, without the title itself", async () => {
  const tmdb = fakeTmdb({ "movie/278/recommendations": [238, 999, 240, 424], "movie/278/similar": [680, 238] });
  const { raw, complete } = await similarItems({ registry, tmdb, type: "movie", similar: "tt0111161" });
  assert.equal(complete, true);
  assert.deepEqual(raw.map((r) => r.id), [20, 30, 40]);
  assert.ok(raw.every((r) => r.type === "MOVIE"));
});

test("similar: \"similar\" is only asked when recommendations are few", async () => {
  const many = Array.from({ length: 15 }, (_, i) => 1000 + i);
  const tmdb = fakeTmdb({ "tv/1/recommendations": many });
  const { ids } = await tmdbNeighbours(tmdb, "series", 1);
  assert.equal(ids.length, 15);
  assert.deepEqual(tmdb.calls, ["tv/1/recommendations"]);
});

test("similar: unknown title or no TMDB answers an empty, cacheable list", async () => {
  assert.deepEqual(await similarItems({ registry, tmdb: fakeTmdb({}), type: "movie", similar: "tt9999999" }), { raw: [], complete: true });
  assert.deepEqual(await similarItems({ registry, tmdb: null, type: "movie", similar: "tt0111161" }), { raw: [], complete: true });
  const down = await similarItems({ registry, tmdb: fakeTmdb({}), type: "movie", similar: "cbx_10" });
  assert.equal(down.complete, false, "TMDB down: short cache");
});

test("manifest: one similar catalog per type, off the home screen, only with TMDB", () => {
  const on = buildManifest("https://x.dev", { imdb: true }).catalogs.filter((c) => c.id === "cbx-similar");
  assert.equal(on.length, SIMILAR_CATALOGS.length);
  for (const c of on) {
    assert.deepEqual(c.extra, [{ name: "similar", isRequired: true }]);
    assert.equal(c.showInHome, false);
  }
  assert.equal(buildManifest("https://x.dev", { imdb: false }).catalogs.some((c) => c.id === "cbx-similar"), false);
  assert.equal(findCatalog("series", "cbx-similar").kind, "similar");
});

test("tmdb: one retry after 429 / 5xx, none after a client error", async () => {
  const { createTmdb } = await import("../src/tmdb.js");
  const seq = [429, 200, 403, 503, 503];
  let calls = 0;
  const fetchImpl = async () => {
    const status = seq[calls++];
    return new Response(status === 200 ? "{\"ok\":1}" : "{}", { status, headers: status === 429 ? { "Retry-After": "0.01" } : {} });
  };
  const tmdb = createTmdb({ credentials: { apiKey: "k" }, fetchImpl });
  assert.deepEqual(await tmdb.get("movie/1"), { ok: 1 });
  assert.equal(calls, 2);
  await assert.rejects(tmdb.get("movie/2"), /tmdb_http_403/);
  assert.equal(calls, 3);
  await assert.rejects(tmdb.get("movie/3"), /tmdb_http_503/);
  assert.equal(calls, 5);
});
