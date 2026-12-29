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

test("Upstash store: shared Redis is selected and persists JSON values", async () => {
  const previousFetch = globalThis.fetch;
  const data = new Map();
  globalThis.fetch = async (_url, init) => {
    const [command, ...args] = JSON.parse(init.body);
    let result = null;
    if (command === "PING") result = "PONG";
    else if (command === "SET") { data.set(args[0], args[1]); result = "OK"; }
    else if (command === "GET") result = data.get(args[0]) ?? null;
    return new Response(JSON.stringify({ result }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const store = createStore({ KV_REST_API_URL: "https://redis.example.test", KV_REST_API_TOKEN: "test-token" });
    await store.ready;
    assert.equal(store.kind, "redis");
    assert.equal(store.persistent, true);
    await store.put("k", { v: "shared" }, 60);
    assert.deepEqual(await store.get("k"), { v: "shared" });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("store: without Upstash credentials, tests use isolated memory storage", async () => {
  const store = createStore({});
  assert.equal(store.kind, "memory");
  assert.equal(store.persistent, false);
  await store.put("k", { v: "local" });
  assert.deepEqual(await store.get("k"), { v: "local" });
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
