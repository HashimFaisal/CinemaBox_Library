import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildStaticAddon,
  catalogPlans,
  catalogRoute,
  catalogRefreshTtl,
  catalogRetryDelay,
  staticManifest,
} from "../scripts/build-static-addon.mjs";

const sourceManifest = {
  id: "tv.hashimfaisal.cinemabox.library",
  version: "3.47.24",
  name: "CinemaBox Library",
  description: "CinemaBox catalog and search",
  types: ["movie", "series"],
  resources: ["catalog", { name: "meta", types: ["movie", "series"] }],
  behaviorHints: { configurable: true, configurationRequired: false },
  catalogs: [
    { type: "movie", id: "films", name: "Films", pageSize: 2, extra: [{ name: "skip" }, { name: "search", isRequired: false }] },
    { type: "series", id: "by-genre", name: "By genre", pageSize: 2, extra: [
      { name: "genre", isRequired: true, options: ["Drama", "Comedy"] },
      { name: "skip", isRequired: false },
    ] },
    { type: "movie", id: "search-only", name: "Search", extra: [{ name: "search", isRequired: true }] },
  ],
};

test("static manifest removes dynamic search and configuration instead of advertising broken routes", () => {
  const manifest = staticManifest(sourceManifest);
  assert.equal(manifest.behaviorHints.configurable, false);
  assert.equal(manifest.catalogs.some((catalog) => catalog.id === "search-only"), false);
  assert.equal(manifest.catalogs.some((catalog) => catalog.extra.some((extra) => extra.name === "search")), false);
  assert.equal(manifest.catalogs.length, 2);
});


test("static manifest exposes movie and series variants for the mixed provider Discover catalog", () => {
  const manifest = staticManifest({
    ...sourceManifest,
    catalogs: [{
      type: "movie",
      id: "cbx-browse-providers",
      name: "Streaming providers",
      extra: [
        { name: "genre", isRequired: true, options: ["Netflix", "Disney+"] },
        { name: "skip", isRequired: false },
      ],
    }],
  });
  assert.deepEqual(manifest.catalogs.map((item) => item.type), ["movie", "series"]);
  const plans = catalogPlans(manifest);
  assert.equal(plans.length, 4);
  assert.ok(plans.every((plan) => plan.mixedProvider));
  assert.deepEqual(plans.filter((plan) => plan.type === "series").map((plan) => plan.values.genre), ["Netflix", "Disney+"]);
});

test("catalog plans enumerate required finite extras and produce Nuvio-compatible paths", () => {
  const manifest = staticManifest(sourceManifest);
  const plans = catalogPlans(manifest);
  const genrePlans = plans.filter((plan) => plan.id === "by-genre");
  assert.deepEqual(genrePlans.map((plan) => plan.values.genre), ["Drama", "Comedy"]);
  assert.equal(catalogRoute(genrePlans[0]), "/catalog/series/by-genre/genre=Drama.json");
  assert.equal(catalogRoute(genrePlans[0], 2), "/catalog/series/by-genre/genre=Drama&skip=2.json");
});


test("static provider catalogs split mixed movie and series results into contiguous typed routes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-provider-"));
  const outDir = path.join(dir, "static-addon");
  const manifest = {
    ...sourceManifest,
    catalogs: [{ type: "movie", id: "cbx-on-netflix", name: "On Netflix", pageSize: 2, extra: [{ name: "skip" }] }],
  };
  const mixed = [
    { id: "cbx_1", type: "movie", name: "Movie One" },
    { id: "cbx_3", type: "series", name: "Series One" },
    { id: "cbx_4", type: "series", name: "Series Two" },
    { id: "cbx_2", type: "movie", name: "Movie Two" },
  ];
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json(manifest);
      if (pathname === "/catalog/movie/cbx-on-netflix.json") return Response.json({ metas: mixed.slice(0, 2) }, { headers: {
        "Cache-Control": "public, s-maxage=1800", "X-CBX-Refresh-TTL": "1800",
      } });
      if (pathname === "/catalog/movie/cbx-on-netflix/skip=2.json") return Response.json({ metas: mixed.slice(2, 4) }, { headers: {
        "Cache-Control": "public, s-maxage=1800", "X-CBX-Refresh-TTL": "1800",
      } });
      if (pathname === "/catalog/movie/cbx-on-netflix/skip=4.json") return Response.json({ metas: [] }, { headers: {
        "Cache-Control": "public, s-maxage=1800", "X-CBX-Refresh-TTL": "1800",
      } });
      const match = new RegExp("^/meta/(movie|series)/(cbx_\\d+)\\.json$").exec(pathname);
      if (match) {
        const meta = mixed.find((item) => item.id === match[2] && item.type === match[1]);
        return meta ? Response.json({ meta: { ...meta, ...(match[1] === "series" ? { videos: [] } : {}) } }, { headers: {
          "Cache-Control": "public, s-maxage=3600",
        } }) : new Response("not found", { status: 404 });
      }
      return new Response("not found", { status: 404 });
    },
  };
  try {
    const result = await buildStaticAddon({ addon, outDir, concurrency: 1, maxPages: 5 });
    assert.equal(result.titleCount, 4);
    assert.equal(result.movieCount, 2);
    assert.equal(result.seriesCount, 2);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, "catalog/movie/cbx-on-netflix.json"), "utf8")).metas.map((x) => x.id), ["cbx_1", "cbx_2"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, "catalog/series/cbx-on-netflix.json"), "utf8")).metas.map((x) => x.id), ["cbx_3", "cbx_4"]);
    const built = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
    assert.ok(built.catalogs.some((x) => x.id === "cbx-on-netflix" && x.type === "series"));
    assert.ok(built.catalogs.every((x) => !Object.hasOwn(x, "staticMixedProvider")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("catalog retries wait until incomplete upstream cache entries expire", () => {
  assert.equal(catalogRetryDelay(10, 0), 12000);
  assert.equal(catalogRetryDelay(10, 1), 12000);
  assert.equal(catalogRetryDelay(0, 0), 2000);
  assert.equal(catalogRetryDelay(120, 0), 122000);
});

test("catalog refresh TTL distinguishes terminal empty pages from partial empty responses", () => {
  const terminal = new Response(null, { headers: {
    "Cache-Control": "public, s-maxage=112",
    "X-CBX-Refresh-TTL": "1800",
  } });
  const partial = new Response(null, { headers: {
    "Cache-Control": "public, s-maxage=10",
    "X-CBX-Refresh-TTL": "10",
  } });
  const cappedPartial = new Response(null, { headers: {
    "Cache-Control": "public, s-maxage=112",
    "X-CBX-Refresh-TTL": "120",
  } });
  assert.equal(catalogRefreshTtl(terminal), 1800);
  assert.equal(catalogRefreshTtl(partial), 10);
  assert.equal(catalogRefreshTtl(cappedPartial), 120);
});

test("static build accepts a confirmed terminal empty page when s-maxage is hour-capped", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-terminal-"));
  const outDir = path.join(dir, "static-addon");
  const manifest = {
    ...sourceManifest,
    catalogs: [{ type: "movie", id: "terminal", name: "Terminal", pageSize: 50, extra: [{ name: "skip" }] }],
  };
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json(manifest);
      if (pathname === "/catalog/movie/terminal.json") return Response.json({ metas: [] }, { headers: {
        "Cache-Control": "public, s-maxage=112",
        "X-CBX-Refresh-TTL": "1800",
      } });
      return new Response("not found", { status: 404 });
    },
  };
  try {
    const result = await buildStaticAddon({ addon, outDir, concurrency: 1, maxPages: 5 });
    assert.equal(result.titleCount, 0);
    assert.equal(result.catalogPages, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, "catalog/movie/terminal.json"), "utf8")), { metas: [] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("static build fails closed when source pagination repeats without new titles", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-stalled-"));
  const outDir = path.join(dir, "static-addon");
  const manifest = {
    ...sourceManifest,
    catalogs: [{ type: "movie", id: "stalled", name: "Stalled", pageSize: 2, extra: [{ name: "skip" }] }],
  };
  const repeated = [
    { id: "cbx_1", type: "movie", name: "One" },
    { id: "cbx_2", type: "movie", name: "Two" },
  ];
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json(manifest);
      if (pathname.startsWith("/catalog/movie/stalled")) return Response.json({ metas: repeated }, { headers: {
        "Cache-Control": "public, s-maxage=1800",
        "X-CBX-Refresh-TTL": "1800",
      } });
      return new Response("not found", { status: 404 });
    },
  };
  try {
    await assert.rejects(
      () => buildStaticAddon({ addon, outDir, concurrency: 1, maxPages: 10 }),
      /pagination made no progress for 3 consecutive pages/,
    );
    assert.equal(fs.existsSync(outDir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("static build writes every catalog page and matching metadata, then computes a no-op delta", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-"));
  const outDir = path.join(dir, "static-addon");
  const metas = [
    { id: "cbx_1", type: "movie", name: "One" },
    { id: "cbx_2", type: "movie", name: "Two" },
    { id: "cbx_3", type: "movie", name: "Three" },
  ];
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json(sourceManifest);
      if (pathname === "/catalog/movie/films.json") return Response.json({ metas: metas.slice(0, 2) }, { headers: { "Cache-Control": "public, s-maxage=1800" } });
      if (pathname === "/catalog/movie/films/skip=2.json") return Response.json({ metas: metas.slice(2) }, { headers: { "Cache-Control": "public, s-maxage=1800" } });
      if (pathname.startsWith("/catalog/series/by-genre/genre=")) return Response.json({ metas: [] }, { headers: { "Cache-Control": "public, s-maxage=1800" } });
      const match = /^\/meta\/movie\/(cbx_\d+)\.json$/.exec(pathname);
      if (match) {
        const meta = metas.find((item) => item.id === match[1]);
        return meta ? Response.json({ meta }, { headers: { "Cache-Control": "public, s-maxage=3600" } }) : new Response("not found", { status: 404 });
      }
      return new Response("not found", { status: 404 });
    },
  };

  try {
    const first = await buildStaticAddon({ addon, outDir, concurrency: 1, maxPages: 5, now: new Date("2026-12-26T00:00:00.000Z") });
    assert.equal(first.titleCount, 3);
    assert.equal(first.metadataCount, 3);
    assert.equal(first.catalogPages, 2 + 2); // Two film pages plus both required genre variants.
    assert.ok(fs.existsSync(path.join(outDir, "catalog/movie/films.json")));
    assert.ok(fs.existsSync(path.join(outDir, "catalog/movie/films/skip=2.json")));
    assert.ok(fs.existsSync(path.join(outDir, "meta/movie/cbx_3.json")));
    const builtManifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
    assert.equal(builtManifest.catalogs.some((catalog) => catalog.id === "search-only"), false);
    assert.equal(builtManifest.behaviorHints.configurable, false);

    const second = await buildStaticAddon({ addon, outDir, concurrency: 1, maxPages: 5, now: new Date("2026-12-27T00:00:00.000Z") });
    assert.equal(second.changedRoutes, 0);
    assert.equal(second.removedRoutes, 0);
    const delta = JSON.parse(fs.readFileSync(path.join(outDir, "delta.json"), "utf8"));
    assert.equal(delta.from, first.version);
    assert.equal(delta.to, second.version);
    assert.deepEqual(delta.upsert, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("static build prunes catalog titles whose metadata endpoint returns 404", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-stale-meta-"));
  const outDir = path.join(dir, "static-addon");
  const manifest = {
    ...sourceManifest,
    catalogs: [{ type: "movie", id: "films", name: "Films", pageSize: 2, extra: [{ name: "skip" }] }],
  };
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json(manifest);
      if (pathname === "/catalog/movie/films.json") return Response.json({ metas: [
        { id: "cbx_404", type: "movie", name: "Removed title" },
        { id: "cbx_200", type: "movie", name: "Available title" },
      ] }, { headers: { "Cache-Control": "public, s-maxage=1800" } });
      if (pathname === "/catalog/movie/films/skip=2.json") return Response.json({ metas: [] }, { headers: {
        "Cache-Control": "public, s-maxage=1800",
      } });
      if (pathname === "/meta/movie/cbx_404.json") return new Response("not found", { status: 404 });
      if (pathname === "/meta/movie/cbx_200.json") return Response.json({ meta: {
        id: "cbx_200", type: "movie", name: "Available title",
      } }, { headers: { "Cache-Control": "public, s-maxage=3600" } });
      return new Response("not found", { status: 404 });
    },
  };
  try {
    const result = await buildStaticAddon({ addon, outDir, concurrency: 1, metadataConcurrency: 1, maxPages: 3 });
    assert.equal(result.titleCount, 1);
    assert.equal(result.metadataCount, 1);
    const catalog = JSON.parse(fs.readFileSync(path.join(outDir, "catalog/movie/films.json"), "utf8"));
    assert.deepEqual(catalog.metas.map((meta) => meta.id), ["cbx_200"]);
    assert.ok(fs.existsSync(path.join(outDir, "meta/movie/cbx_200.json")));
    assert.equal(fs.existsSync(path.join(outDir, "meta/movie/cbx_404.json")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("static build retries a temporarily incomplete metadata response", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-meta-retry-"));
  const outDir = path.join(dir, "static-addon");
  let metadataCalls = 0;
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json({
        ...sourceManifest,
        catalogs: [{ type: "movie", id: "films", name: "Films", pageSize: 2, extra: [{ name: "skip" }] }],
      });
      if (pathname === "/catalog/movie/films.json") return Response.json({ metas: [{ id: "cbx_9", type: "movie", name: "Nine" }] }, { headers: {
        "Cache-Control": "public, s-maxage=1800",
      } });
      if (pathname === "/meta/movie/cbx_9.json") {
        metadataCalls++;
        if (metadataCalls === 1) return new Response("rate limited", { status: 429 });
        const age = metadataCalls === 2 ? 30 : 3600;
        return Response.json({ meta: { id: "cbx_9", type: "movie", name: "Nine" } }, { headers: {
          "Cache-Control": "public, s-maxage=" + age,
        } });
      }
      return new Response("not found", { status: 404 });
    },
  };
  try {
    const result = await buildStaticAddon({
      addon, outDir, concurrency: 1, metadataConcurrency: 1,
      metadataRetryDelays: [0, 0], maxPages: 3,
    });
    assert.equal(result.metadataCount, 1);
    assert.equal(metadataCalls, 3);
    assert.ok(fs.existsSync(path.join(outDir, "meta/movie/cbx_9.json")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("static build accepts valid partial movie metadata and refreshes it on the next build", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-pending-movie-"));
  const outDir = path.join(dir, "static-addon");
  let metadataCalls = 0;
  const manifest = {
    ...sourceManifest,
    catalogs: [{ type: "movie", id: "films", name: "Films", pageSize: 2, extra: [{ name: "skip" }] }],
  };
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json(manifest);
      if (pathname === "/catalog/movie/films.json") return Response.json({ metas: [
        { id: "cbx_22486", type: "movie", name: "Nine" },
      ] }, { headers: { "Cache-Control": "public, s-maxage=1800" } });
      if (pathname === "/catalog/movie/films/skip=1.json") return Response.json({ metas: [] }, {
        headers: { "Cache-Control": "public, s-maxage=1800" },
      });
      if (pathname === "/meta/movie/cbx_22486.json") {
        metadataCalls++;
        const age = metadataCalls === 1 ? 120 : 3600;
        return Response.json({ meta: {
          id: "cbx_22486", type: "movie", name: "Nine", poster: "https://example.test/nine.jpg",
        } }, { headers: { "Cache-Control": `public, s-maxage=${age}` } });
      }
      return new Response("not found", { status: 404 });
    },
  };
  try {
    const first = await buildStaticAddon({
      addon, outDir, concurrency: 1, metadataConcurrency: 1, metadataRetryDelays: [],
      maxPages: 3, now: new Date("2026-12-26T00:00:00.000Z"),
    });
    assert.equal(first.metadataCount, 1);
    assert.equal(metadataCalls, 1, "a valid 120-second movie page must not wait/retry in the same build");
    const firstIndex = JSON.parse(fs.readFileSync(path.join(outDir, "library-index.json"), "utf8"));
    assert.ok(firstIndex.pendingMetadata["movie:cbx_22486"]);

    const second = await buildStaticAddon({
      addon, outDir, concurrency: 1, metadataConcurrency: 1, metadataRetryDelays: [],
      maxPages: 3, now: new Date("2026-12-27T00:00:00.000Z"),
    });
    assert.equal(second.metadataCount, 1);
    assert.equal(metadataCalls, 2, "the pending movie must be refreshed instead of reused from the previous snapshot");
    const secondIndex = JSON.parse(fs.readFileSync(path.join(outDir, "library-index.json"), "utf8"));
    assert.equal(Object.hasOwn(secondIndex.pendingMetadata, "movie:cbx_22486"), false);

    await buildStaticAddon({
      addon, outDir, concurrency: 1, metadataConcurrency: 1, metadataRetryDelays: [],
      maxPages: 3, now: new Date("2026-12-28T00:00:00.000Z"),
    });
    assert.equal(metadataCalls, 2, "a fully refreshed movie page should be reused by later builds");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("static build refuses incomplete catalog pages and preserves the previous output", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-invalid-"));
  const outDir = path.join(dir, "static-addon");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "keep.txt"), "previous");
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json({
        ...sourceManifest,
        catalogs: [{ type: "movie", id: "broken", name: "Broken", extra: [] }],
      });
      if (pathname === "/catalog/movie/broken.json") return Response.json({ error: "missing metas" });
      return new Response("not found", { status: 404 });
    },
  };
  try {
    await assert.rejects(() => buildStaticAddon({ addon, outDir, concurrency: 1 }), /incomplete catalog page|no metas array/);
    assert.equal(fs.readFileSync(path.join(outDir, "keep.txt"), "utf8"), "previous");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("static build resumes metadata routes from the append-only checkpoint journal", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-meta-journal-"));
  const outDir = path.join(dir, "static-addon");
  const manifest = {
    ...sourceManifest,
    catalogs: [{ type: "movie", id: "films", name: "Films", pageSize: 2, extra: [{ name: "skip" }] }],
  };
  let failSecond = true;
  let firstCalls = 0;
  let secondCalls = 0;
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json(manifest);
      if (pathname === "/catalog/movie/films.json") return Response.json({ metas: [
        { id: "cbx_first", type: "movie", name: "First title" },
        { id: "cbx_second", type: "movie", name: "Second title" },
      ] }, { headers: { "Cache-Control": "public, s-maxage=1800" } });
      if (pathname === "/catalog/movie/films/skip=2.json") return Response.json({ metas: [] }, {
        headers: { "Cache-Control": "public, s-maxage=1800" },
      });
      if (pathname === "/meta/movie/cbx_first.json") {
        firstCalls++;
        return Response.json({ meta: { id: "cbx_first", type: "movie", name: "First title" } }, { headers: { "Cache-Control": "public, s-maxage=3600" } });
      }
      if (pathname === "/meta/movie/cbx_second.json") {
        secondCalls++;
        if (failSecond) return new Response("temporary failure", { status: 500 });
        return Response.json({ meta: { id: "cbx_second", type: "movie", name: "Second title" } }, { headers: { "Cache-Control": "public, s-maxage=3600" } });
      }
      return new Response("not found", { status: 404 });
    },
  };
  try {
    await assert.rejects(
      buildStaticAddon({ addon, outDir, concurrency: 1, metadataConcurrency: 1, metadataRetryDelays: [] }),
      /HTTP 500/,
    );
    const journal = path.join(outDir + ".checkpoint", "metadata-routes.jsonl");
    assert.ok(fs.existsSync(journal));
    assert.equal(firstCalls, 1);

    failSecond = false;
    const result = await buildStaticAddon({
      addon, outDir, concurrency: 1, metadataConcurrency: 1, metadataRetryDelays: [],
    });
    assert.equal(result.metadataCount, 2);
    assert.equal(firstCalls, 1, "the completed first metadata route is resumed from the journal");
    assert.equal(secondCalls, 2, "only the failed second metadata route is retried");
    assert.ok(fs.existsSync(path.join(outDir, "meta/movie/cbx_first.json")));
    assert.ok(fs.existsSync(path.join(outDir, "meta/movie/cbx_second.json")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("static build resumes completed catalogs after a failed later catalog", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-resume-"));
  const outDir = path.join(dir, "static-addon");
  const manifest = {
    ...sourceManifest,
    catalogs: [
      { type: "movie", id: "first", name: "First", pageSize: 2, extra: [{ name: "skip" }] },
      { type: "movie", id: "second", name: "Second", pageSize: 2, extra: [{ name: "skip" }] },
    ],
  };
  let firstCalls = 0;
  let secondCalls = 0;
  let secondReady = false;
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json(manifest);
      if (pathname === "/catalog/movie/first.json") {
        firstCalls++;
        return Response.json({ metas: [{ id: "cbx_101", type: "movie", name: "First title" }] }, { headers: {
          "Cache-Control": "public, s-maxage=1800", "X-CBX-Refresh-TTL": "1800",
        } });
      }
      if (pathname === "/catalog/movie/second.json") {
        secondCalls++;
        if (!secondReady) return new Response("temporary upstream failure", { status: 503 });
        return Response.json({ metas: [{ id: "cbx_102", type: "movie", name: "Second title" }] }, { headers: {
          "Cache-Control": "public, s-maxage=1800", "X-CBX-Refresh-TTL": "1800",
        } });
      }
      const match = /^\/meta\/movie\/(cbx_\d+)\.json$/.exec(pathname);
      if (match) return Response.json({ meta: {
        id: match[1], type: "movie", name: match[1] === "cbx_101" ? "First title" : "Second title",
      } }, { headers: { "Cache-Control": "public, s-maxage=3600" } });
      return new Response("not found", { status: 404 });
    },
  };
  try {
    await assert.rejects(
      () => buildStaticAddon({ addon, outDir, concurrency: 1, metadataConcurrency: 1, maxPages: 5 }),
      /HTTP 503/,
    );
    assert.equal(firstCalls, 1);
    assert.ok(fs.existsSync(outDir + ".checkpoint/checkpoint.json"));
    secondReady = true;
    const result = await buildStaticAddon({ addon, outDir, concurrency: 1, metadataConcurrency: 1, maxPages: 5 });
    assert.equal(firstCalls, 1, "the first completed catalog must not be fetched again");
    assert.equal(secondCalls, 4, "the failed catalog is retried, while the completed catalog is resumed");
    assert.equal(result.titleCount, 2);
    assert.ok(fs.existsSync(path.join(outDir, "meta/movie/cbx_101.json")));
    assert.ok(fs.existsSync(path.join(outDir, "meta/movie/cbx_102.json")));
    assert.equal(fs.existsSync(outDir + ".checkpoint"), false, "completed checkpoint is cleaned after atomic publish");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("static build skips opposite-type records leaked into a typed CinemaBox catalog", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-static-addon-cross-type-"));
  const outDir = path.join(dir, "static-addon");
  const manifest = {
    ...sourceManifest,
    catalogs: [{ type: "movie", id: "documentaries", name: "Documentaries", pageSize: 50, extra: [] }],
  };
  const addon = {
    async handle(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/manifest.json") return Response.json(manifest);
      if (pathname === "/catalog/movie/documentaries.json") return Response.json({ metas: [
        { id: "cbx_movie_1", type: "movie", name: "A Documentary" },
        { id: "cbx_series_1", type: "series", name: "Beyond Society" },
      ] }, { headers: {
        "Cache-Control": "public, s-maxage=1800",
        "X-CBX-Refresh-TTL": "1800",
      } });
      if (pathname === "/meta/movie/cbx_movie_1.json") return Response.json({ meta: {
        id: "cbx_movie_1", type: "movie", name: "A Documentary",
      } }, { headers: { "Cache-Control": "public, s-maxage=3600" } });
      return new Response("not found", { status: 404 });
    },
  };
  try {
    const result = await buildStaticAddon({ addon, outDir, concurrency: 1, metadataConcurrency: 1, maxPages: 3 });
    assert.equal(result.titleCount, 1);
    assert.equal(result.movieCount, 1);
    assert.equal(result.seriesCount, 0);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(outDir, "catalog/movie/documentaries.json"), "utf8")).metas.map((item) => item.id),
      ["cbx_movie_1"],
    );
    assert.equal(fs.existsSync(path.join(outDir, "meta/series/cbx_series_1.json")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
