// Library review (3.1.x): layered store freshness, TMDB trailers fallback,
// TMDB errors on the main routes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore, newer } from "../src/store.js";
import { pickTrailers, buildRecord } from "../src/enrich.js";
import { applyEnrichment } from "../src/enrich-meta.js";
import { ENRICH } from "../src/config.js";

// Store ---------------------------------------------------------------------

function fakeKv(initial = {}) {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    data,
    async get(key) {
      return data.has(key) ? JSON.parse(data.get(key)) : null;
    },
    async put(key, value) {
      data.set(key, value);
    },
  };
}

function fakeCache(initial = {}) {
  const data = new Map();
  const keyOf = (req) => decodeURIComponent(new URL(req.url).pathname.slice(1));
  for (const [k, v] of Object.entries(initial)) data.set(k, JSON.stringify(v));
  return {
    async match(req) {
      const k = keyOf(req);
      return data.has(k) ? new Response(data.get(k)) : undefined;
    },
    async put(req, res) {
      data.set(keyOf(req), await res.text());
    },
  };
}

async function withCaches(cache, fn) {
  const had = "caches" in globalThis;
  const prev = globalThis.caches;
  globalThis.caches = { default: cache };
  try {
    return await fn();
  } finally {
    if (had) globalThis.caches = prev;
    else delete globalThis.caches;
  }
}

test("newer compares updatedAt only when both copies have one", () => {
  assert.equal(newer({ updatedAt: "2026-11-30T00:00:00Z" }, { updatedAt: "2026-11-01T00:00:00Z" }), true);
  assert.equal(newer({ updatedAt: "2026-11-01T00:00:00Z" }, { updatedAt: "2026-11-30T00:00:00Z" }), false);
  assert.equal(newer({ updatedAt: "2026-11-30T00:00:00Z" }, { a: 1 }), false);
  assert.equal(newer(null, { updatedAt: "2026-11-30T00:00:00Z" }), false);
  assert.equal(newer([1], "x"), false);
});

test("layered store: a newer edge-only record wins over an old KV copy", async () => {
  const old = { v: "kv", updatedAt: "2026-10-01T00:00:00Z" };
  const fresh = { v: "edge", updatedAt: "2026-11-30T00:00:00Z" };
  const store = await withCaches(fakeCache({ k: fresh }), () => createStore({ CBX_DATA: fakeKv({ k: old }) }));
  assert.equal(store.kind, "kv+cache");
  assert.deepEqual(await store.get("k"), fresh);
});

test("layered store: KV wins when it is newer or when dates are missing", async () => {
  const kvNew = { v: "kv", updatedAt: "2026-11-30T00:00:00Z" };
  const edgeOld = { v: "edge", updatedAt: "2026-10-01T00:00:00Z" };
  let store = await withCaches(fakeCache({ k: edgeOld }), () => createStore({ CBX_DATA: fakeKv({ k: kvNew }) }));
  assert.deepEqual(await store.get("k"), kvNew);

  store = await withCaches(fakeCache({ k: { v: "edge" } }), () => createStore({ CBX_DATA: fakeKv({ k: { v: "kv" } }) }));
  assert.deepEqual(await store.get("k"), { v: "kv" });
});

test("layered store: falls back to whichever layer has the key", async () => {
  const store = await withCaches(fakeCache({ a: { v: "edge" } }), () => createStore({ CBX_DATA: fakeKv({ b: { v: "kv" } }) }));
  assert.deepEqual(await store.get("a"), { v: "edge" });
  assert.deepEqual(await store.get("b"), { v: "kv" });
  assert.equal(await store.get("missing"), null);
});

// Trailers ------------------------------------------------------------------

const video = (key, extra = {}) => ({ key, site: "YouTube", type: "Trailer", official: true, iso_639_1: "en", name: key, published_at: "2026-01-01T00:00:00.000Z", ...extra });

test("pickTrailers keeps YouTube trailers and teasers, best first, limited", () => {
  const details = {
    videos: {
      results: [
        video("teaserAAAAA", { type: "Teaser" }),
        video("clipBBBBBBB", { type: "Clip" }),
        video("vimeoCCCCCC", { site: "Vimeo" }),
        video("badkey"),
        video("unofficialD", { official: false }),
        video("englishEEEE", { published_at: "2026-03-01T00:00:00.000Z" }),
        video("arabicFFFFF", { iso_639_1: "ar", published_at: "2025-01-01T00:00:00.000Z" }),
        video("englishEEEE"),
        video("olderGGGGGG", { published_at: "2025-06-01T00:00:00.000Z" }),
      ],
    },
  };
  const keys = pickTrailers(details).map((t) => t.key);
  assert.deepEqual(keys, ["arabicFFFFF", "englishEEEE", "olderGGGGGG", "teaserAAAAA"].slice(0, ENRICH.trailerLimit));
  const first = pickTrailers(details)[0];
  assert.deepEqual(first, { key: "arabicFFFFF", name: "arabicFFFFF", type: "Trailer", official: true, publishedAt: "2025-01-01T00:00:00.000Z", lang: "ar" });
});

test("pickTrailers tolerates missing videos", () => {
  assert.deepEqual(pickTrailers({}), []);
  assert.deepEqual(pickTrailers(null), []);
  assert.deepEqual(pickTrailers({ videos: { results: "x" } }), []);
});

test("buildRecord stores the TMDB trailers of the link", () => {
  const details = { id: 1, title: "Film", videos: { results: [video("abcdefghijk")] } };
  const record = buildRecord({ cbxId: 1, type: "movie", link: { tmdbId: 1, kind: "movie", details, method: "imdb", evidence: {} } });
  assert.deepEqual(record.trailers.map((t) => t.key), ["abcdefghijk"]);
  const none = buildRecord({ cbxId: 2, type: "movie" });
  assert.deepEqual(none.trailers ?? [], []);
});

const record = (trailers) => ({
  type: "movie",
  titles: { ar: "فلم" },
  ratings: {},
  money: {},
  sources: { primary: "tmdb", tmdb: "x" },
  trailers,
});

test("applyEnrichment adds TMDB trailers only when CinemaBox has none", () => {
  const trailers = [{ key: "abcdefghijk", name: "Official Trailer", type: "Trailer", official: true, publishedAt: "2026-01-01" }];
  const meta = { id: "tt1", type: "movie", name: "x" };
  applyEnrichment(meta, record(trailers));
  assert.deepEqual(meta.trailers, [
    { source: "abcdefghijk", ytId: "abcdefghijk", site: "YouTube", type: "Trailer", name: "Official Trailer", official: true, published_at: "2026-01-01" },
  ]);

  const own = [{ source: "cbxTrailer1", type: "Trailer" }];
  const withOwn = { id: "tt2", type: "movie", name: "x", trailers: own };
  applyEnrichment(withOwn, record(trailers));
  assert.deepEqual(withOwn.trailers, own, "CinemaBox trailers are kept");

  const bare = { id: "tt3", type: "movie", name: "x" };
  applyEnrichment(bare, record(undefined));
  assert.equal(bare.trailers, undefined, "old records without trailers change nothing");
});

test("TMDB teasers and clips are sent with the type Stremio accepts (3.47.1)", () => {
  const meta = { id: "tt4", type: "movie", name: "x" };
  applyEnrichment(meta, record([
    { key: "teaser00001", type: "Teaser" },
    { key: "clip0000001", type: "Clip" },
    { key: "trailer0001", type: "Trailer" },
  ]));
  assert.deepEqual(meta.trailers.map((t) => [t.source, t.type]), [["teaser00001", "Trailer"], ["trailer0001", "Trailer"]]);
  const onlyClips = { id: "tt5", type: "movie", name: "x" };
  applyEnrichment(onlyClips, record([{ key: "clip0000001", type: "Featurette" }]));
  assert.deepEqual(onlyClips.trailers.map((t) => t.type), ["Trailer"]);
});

test("no genre option of a row opens an empty list (3.47.1)", async () => {
  const { buildManifest } = await import("../src/addon.js");
  const { EMPTY_GENRES } = await import("../src/emptygenres.js");
  const { rowGenre } = await import("../src/config.js");
  for (const lang of ["ar", "en"]) {
    const m = buildManifest("", { config: { ...(await import("../src/userconfig.js")).DEFAULT_CONFIG, lang } });
    const plays = m.catalogs.find((c) => c.id === "cbx-plays");
    const genre = plays?.extra.find((e) => e.name === "genre");
    assert.ok(genre, "plays has a genre filter");
    {
      assert.ok(!genre.options.some((o) => rowGenre("movie", o) === "Action"), lang + ": Action is empty in plays");
      assert.ok(genre.options.some((o) => rowGenre("movie", o) === "Comedy"), lang + ": Comedy stays");
    }
    const docs = m.catalogs.find((c) => c.id === "documentaries");
    const dg = docs?.extra.find((e) => e.name === "genre");
    assert.ok(dg, "documentaries has a genre filter");
    assert.ok(!dg.options.includes("Western") && dg.options.includes("History"));
  }
  assert.ok(EMPTY_GENRES["cbx-plays"].includes("Action"));
  assert.equal(rowGenre("movie", "أكشن"), "Action", "older manifests still resolve the option");
});

test("stored pages with TMDB teaser types are answered with the Trailer type (3.47.1)", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../src/addon.js", import.meta.url), "utf8");
  assert.match(src, /meta\.trailers = meta\.trailers\.map\(\(t\) => \(\{ \.\.\.t, type: "Trailer" \}\)\)/);
});
