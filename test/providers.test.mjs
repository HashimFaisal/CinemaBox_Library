// Streaming-service rows (3.14.0, src/providers.js, scripts/build-providers.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { clearProviderCache, directNuvioSlice, directProviderSlice, providerIds, providerSlice, rankItems, useProviderAssets } from "../src/providers.js";
import { serviceHits } from "../scripts/build-providers.mjs";
import { HOME_CATALOGS, discoverOptions } from "../src/config.js";
import { findCatalog } from "../src/catalogs.js";
import { buildManifest } from "../src/addon.js";

test("services are found by their TMDB names", () => {
  const ids = providerIds([
    { provider_id: 8, provider_name: "Netflix" },
    { provider_id: 1715, provider_name: "Shahid VIP" },
    { provider_id: 629, provider_name: "OSN+" },
    { provider_id: 1, provider_name: "Other" },
  ]);
  // Disney+ is always looked up by its known TMDB id (3.45.1: the row was empty).
  assert.deepEqual(ids, { netflix: [8], shahid: [1715], osn: [629], disney: [337] });
  assert.deepEqual(providerIds([{ provider_id: 337, provider_name: "Disney Plus" }]).disney, [337]);
});

test("streaming rows: the most popular titles, shown newest release date first", () => {
  const hits = [
    { t: "m", cbx: 1, pop: 90, date: "2004-05-01" }, { t: "s", cbx: 2, pop: 80, date: "2026-01-10" },
    { t: "m", cbx: 3, pop: 70, date: "" }, { t: "m", cbx: 4, pop: 60, date: "2025-03-02" }, { t: "m", cbx: 5, pop: 1, date: "2026-12-01" },
  ];
  assert.deepEqual(rankItems(hits, 4, { newest: true }), [["s", 2], ["m", 4], ["m", 1], ["m", 3]]);
  assert.deepEqual(rankItems(hits, 4), [["m", 1], ["s", 2], ["m", 3], ["m", 4]]);
});

test("rank: most popular first, one entry per title across regions", () => {
  const items = rankItems([
    { t: "m", cbx: 1, pop: 10 }, { t: "s", cbx: 2, pop: 50 }, { t: "m", cbx: 1, pop: 90 }, { t: "s", cbx: 1, pop: 5 },
  ]);
  assert.deepEqual(items, [["m", 1], ["s", 2], ["s", 1]]);
});

test("build: only titles the registry links are kept, pages stop at the end", async () => {
  const calls = [];
  const tmdb = {
    async get(p, q) {
      calls.push(q.page);
      return q.page === 1 ? { total_pages: 2, results: [{ id: 5, popularity: 3 }, { id: 6, popularity: 9, first_air_date: "2025-02-01" }] } : { total_pages: 2, results: [{ id: 7, popularity: 1 }] };
    },
  };
  const hits = await serviceHits(tmdb, "tv", [8], "SA", new Map([[6, 60], [7, 70]]), 10);
  assert.deepEqual(hits, [{ t: "s", cbx: 60, pop: 9, date: "2025-02-01" }, { t: "s", cbx: 70, pop: 1, date: "" }]);
  assert.deepEqual(calls, [1, 2]);
});

test("rows: pages read from the static data, each item with its own type", async () => {
  clearProviderCache();
  let reads = 0;
  useProviderAssets({ async fetch() { reads++; return new Response(JSON.stringify({ items: Array.from({ length: 30 }, (_, i) => [i % 2 ? "s" : "m", i + 1]) })); } });
  const first = await providerSlice({ key: "netflix" }, 0);
  assert.equal(first[0].type, "MOVIE");
  assert.equal(first[1].type, "SERIES");
  const later = await providerSlice({ key: "netflix" }, 25);
  assert.deepEqual(later.map((r) => r.id), [26, 27, 28, 29, 30]);
  assert.equal(reads, 1);
  assert.equal(first.provisional, undefined, "a built row is cached normally");
  clearProviderCache();
  useProviderAssets({ async fetch() { return new Response("", { status: 404 }); } });
  const none = await providerSlice({ key: "osn" }, 0);
  assert.equal(none.length, 0, "no data yet: empty row");
  assert.equal(none.provisional, true, "no data yet: short cache");
  clearProviderCache();
});


test("Nuvio genre pages treat successful unmatched TMDB results as complete empty pages", async () => {
  const tmdb = {
    async get(path, query) {
      assert.equal(path, "discover/tv");
      assert.equal(query.with_genres, 10763, "News genre filter is preserved");
      return { total_pages: 1, results: [{ id: 991, name: "A TMDB News title", first_air_date: "2024-01-01" }] };
    },
  };
  const client = { async search() { return { results: [] }; } };
  const result = await directNuvioSlice({ client, tmdb, id: "trending-series", type: "series", genre: "News" });
  assert.equal(result.length, 0);
  assert.equal(result.provisional, undefined, "a successful lookup with no CinemaBox match is a definitive empty page");
});

test("Nuvio genre pages remain provisional when CinemaBox bridge searches fail", async () => {
  const tmdb = {
    async get() {
      return { total_pages: 1, results: [{ id: 992, name: "A TMDB News title", first_air_date: "2024-01-01", genre_ids: [10763] }] };
    },
  };
  const client = { async search() { throw new Error("temporary CinemaBox timeout"); } };
  const result = await directNuvioSlice({ client, tmdb, id: "trending-series", type: "series", genre: "News" });
  assert.equal(result.length, 0);
  assert.equal(result.provisional, true, "failed CinemaBox matching must remain retryable");
});

test("direct provider rows scan past unmatched TMDB pages and cache the mixed result", async () => {
  clearProviderCache();
  const requested = [];
  const tmdb = {
    async get(path, query) {
      if (path.startsWith("watch/providers/")) return { results: [{ provider_id: 8, provider_name: "Netflix" }] };
      requested.push({ path, page: query.page });
      if (query.page === 1) {
        return path === "discover/movie"
          ? { total_pages: 2, results: [{ id: 1, title: "No CinemaBox match", release_date: "2020-01-01" }] }
          : { total_pages: 2, results: [] };
      }
      return path === "discover/tv"
        ? { total_pages: 2, results: [{ id: 22, name: "Series Hit", first_air_date: "2024-01-01" }] }
        : { total_pages: 2, results: [] };
    },
  };
  const client = {
    async search({ q }) {
      return q === "Series Hit"
        ? { results: [{ id: 220, type: "SERIES", title: "Series Hit", year: 2024 }] }
        : { results: [] };
    },
  };
  const first = await directProviderSlice({ client, tmdb, key: "netflix", skip: 0, region: "IQ" });
  assert.equal(first.length, 1);
  assert.equal(first[0].id, 220);
  assert.equal(first[0].type, "SERIES");
  assert.equal(first.provisional, undefined, "a source that was fully scanned is complete even if its first page had no match");
  const next = await directProviderSlice({ client, tmdb, key: "netflix", skip: 20, region: "IQ" });
  assert.equal(next.length, 0);
  assert.equal(next.provisional, undefined);
  assert.ok(requested.some((x) => x.path === "discover/tv" && x.page === 2));
  assert.equal(requested.filter((x) => x.page === 1).length, 2, "each type page is fetched once and reused for its second half");
  clearProviderCache();
});


test("direct provider rows retry CinemaBox bridge failures instead of treating them as no matches", async () => {
  clearProviderCache();
  let searchCalls = 0;
  const tmdb = {
    async get(path) {
      if (path.startsWith("watch/providers/")) return { results: [{ provider_id: 8, provider_name: "Netflix" }] };
      return path === "discover/movie"
        ? { total_pages: 1, results: [{ id: 31, title: "Retry Hit", release_date: "2025-01-01" }] }
        : { total_pages: 1, results: [] };
    },
  };
  const client = {
    async search() {
      searchCalls++;
      if (searchCalls === 1) throw new Error("temporary CinemaBox timeout");
      return { results: [{ id: 310, type: "MOVIE", title: "Retry Hit", year: 2025 }] };
    },
  };
  const first = await directProviderSlice({ client, tmdb, key: "netflix", skip: 0, region: "IQ" });
  assert.equal(first.length, 0);
  assert.equal(first.provisional, true, "failed matching is not a complete empty page");
  const retry = await directProviderSlice({ client, tmdb, key: "netflix", skip: 0, region: "IQ" });
  assert.equal(retry.length, 1);
  assert.equal(retry[0].id, 310);
  assert.equal(retry.provisional, undefined);
  assert.equal(searchCalls, 2);
  clearProviderCache();
});

test("catalogs: every streaming service on home and in Discover", () => {
  assert.deepEqual(HOME_CATALOGS.filter((c) => c.kind === "provider").filter((c) => !c.world).map((c) => c.key), ["netflix", "shahid", "osn", "disney", "prime", "apple", "starz"]);
  const options = discoverOptions("cbx-browse-providers");
  assert.deepEqual(options.map((o) => o.key), ["netflix", "shahid", "osn", "disney", "prime", "apple", "starz"]);
  assert.equal(findCatalog("movie", "cbx-on-netflix").kind, "home");
});


test("provider Discover manifest uses the live 20-item page size", () => {
  const manifest = buildManifest("https://example.test", { imdb: true });
  const catalog = manifest.catalogs.find((item) => item.id === "cbx-browse-providers");
  assert.ok(catalog);
  assert.equal(catalog.pageSize, 20);
});

test("this week: the last 7 days up to today, series only", async () => {
  const { weekWindow } = await import("../src/providers.js");
  const { weekHits } = await import("../scripts/build-providers.mjs");
  assert.deepEqual(weekWindow(new Date("2026-12-11T10:00:00Z")), { from: "2026-12-05", to: "2026-12-11" });
  let asked = null;
  const tmdb = { async get(p, q) { asked = q; return { total_pages: 1, results: [{ id: 1, popularity: 5 }, { id: 2, popularity: 7 }] }; } };
  const hits = await weekHits(tmdb, new Map([[2, 20]]), new Date("2026-12-11T10:00:00Z"));
  assert.deepEqual(hits, [{ t: "s", cbx: 20, pop: 7 }]);
  assert.equal(asked["air_date.gte"], "2026-12-05");
});

test("coming this week: the next 7 days from tomorrow (UTC), same discover query", async () => {
  const { soonWindow } = await import("../src/providers.js");
  const { weekHits } = await import("../scripts/build-providers.mjs");
  assert.deepEqual(soonWindow(new Date("2026-12-11T23:30:00Z")), { from: "2026-12-12", to: "2026-12-18" });
  const seen = [];
  const tmdb = { get: async (p, q) => (seen.push(q), { results: [{ id: 5, popularity: 9 }, { id: 6, popularity: 3 }], total_pages: 1 }) };
  const hits = await weekHits(tmdb, new Map([[5, 50]]), new Date("2026-12-11T10:00:00Z"), 3, soonWindow);
  assert.deepEqual(hits, [{ t: "s", cbx: 50, pop: 9 }]);
  assert.equal(seen[0]["air_date.gte"], "2026-12-12");
  assert.equal(seen[0]["air_date.lte"], "2026-12-18");
});

test("streaming rows: a title CinemaBox removed or listed twice leaves no gap or repeat between pages (3.47.3)", async () => {
  const { createAddon } = await import("../src/addon.js");
  const { memoryStore } = await import("../src/store.js");
  clearProviderCache();
  // 120 titles, one listed twice (id 13) and one CinemaBox no longer has (id 12).
  const items = [];
  for (let i = 0; i < 120; i++) items.push(["m", i + 1]);
  items.splice(13, 0, ["m", 13]);
  useProviderAssets({ async fetch() { return new Response(JSON.stringify({ items })); } });
  const fetchImpl = async (url) => {
    const m = /shows\/shows\/dynamic\/(\d+)$/.exec(String(url));
    if (!m) return new Response(JSON.stringify({ results: [] }), { status: 200 });
    const id = Number(m[1]);
    if (id === 12) return new Response(JSON.stringify({ message: "show not exist" }), { status: 400 });
    return new Response(JSON.stringify({ post_info: { id, type: "MOVIE", title: `M${id}`, release_date: String(Date.UTC(2025, 0, 1)) }, sections: [] }), { status: 200 });
  };
  let addon;
  addon = createAddon({ fetchImpl, store: memoryStore(), selfFetch: (req) => addon.handle(req) });
  const page = async (skip) => (await (await addon.handle(new Request(`https://x.dev/catalog/movie/cbx-on-osn/skip=${skip}.json`))).json()).metas.map((m) => m.id);
  const first = await page(0);
  assert.equal(first.length, 50, "page 1 stays full");
  assert.ok(!first.includes("cbx_12"));
  const second = await page(first.length);
  assert.equal(new Set([...first, ...second]).size, first.length + second.length, "no title repeated on page 2");
  assert.equal(second[0], "cbx_52");
  clearProviderCache();
});
