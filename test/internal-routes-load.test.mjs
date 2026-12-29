import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAddon } from "../src/addon.js";
import { memoryStore } from "../src/store.js";
import { linkKey } from "../src/ids.js";
import { imdbXrefKey } from "../src/registry.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

function localUpstream() {
  const calls = [];
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    calls.push(path);
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("Not Found", { status: 404 });

    const probe = /^shows\/shows\/dynamic\/(\d+)\?season_id=(\d+)$/.exec(path);
    if (probe) {
      const body = fixture("details_series_43292.json");
      body.post_info.id = Number(probe[1]);
      body.post_info.current_season_id = Number(probe[2]);
      body.post_info.season_number = 2;
      body.post_info.image = "https://online02.albox.co/seasons/25466.jpg";
      body.sections = [];
      return Response.json(body);
    }
    if (path === "shows/shows/dynamic/43365") return Response.json(fixture("details_movie_43365.json"));
    if (path === "shows/shows/dynamic/43292") return Response.json(fixture("details_series_43292.json"));
    if (path === "shows/seasons/player/25465" || path === "shows/seasons/player/25466") {
      return Response.json(fixture("season_25465.json"));
    }
    if (path.startsWith("search?")) {
      const params = new URLSearchParams(path.slice(7));
      const page = Number(params.get("page_number") || 1);
      return Response.json({
        pagination: { current_page: page, total_pages: 3 },
        results: Array.from({ length: 5 }, (_, i) => ({
          id: 5000 + (page - 1) * 5 + i,
          type: params.get("type") || "MOVIE",
          title: `Local title ${page}-${i}`,
          year: 2024,
        })),
      });
    }
    const plain = /^shows\/shows\/dynamic\/(\d+)$/.exec(path);
    if (plain) return Response.json({
      post_info: { id: Number(plain[1]), type: "MOVIE", title: `Local ${plain[1]}`, release_date: "2024-01-01" },
      sections: [],
    });
    return new Response(JSON.stringify({ message: "unknown local fixture route", path }), { status: 404 });
  };
  return { fetchImpl, calls };
}

test("internal read and batch routes tolerate concurrent request bursts without changing their contracts", async () => {
  const upstream = localUpstream();
  const store = memoryStore();
  await store.put(linkKey("movie", 43365), { imdb: "tt16358384", tmdb: 12345 });
  await store.put(linkKey("series", 43292), { imdb: "tt76543210", tmdb: 54321 });
  await store.put(imdbXrefKey("tt16358384"), { cbx: 43365, type: "movie" });

  const addon = createAddon({ fetchImpl: upstream.fetchImpl, store });
  const routes = [
    ["/_cbx/links/m43365,s43292.json", (b) => assert.deepEqual(Object.keys(b.links).sort(), ["movie:43365", "series:43292"])],
    ["/_cbx/xref/imdb/tt16358384.json", (b) => assert.deepEqual([b.cbx, b.id, b.type], [43365, "cbx_43365", "movie"])],
    ["/_cbx/registry/status.json", (b) => { assert.equal(b.backend, "memory"); assert.equal(b.persistent, false); }],
    ["/_cbx/ixpages/movie/all/1-3.json", (b) => { assert.equal(b.ids.length, 15); assert.equal(b.complete, true); }],
    ["/_cbx/ixyears/movie/43365,43366.json", (b) => assert.ok(b.years && typeof b.complete === "boolean")],
    ["/_cbx/cards/43365,43366.json", (b) => assert.ok(b.cards && typeof b.complete === "boolean"), "public"],
    ["/_cbx/episodes/25465,25466.json", (b) => assert.deepEqual(Object.keys(b.seasons).sort(), ["25465", "25466"]), "public"],
    ["/_cbx/probe/43292/25466/1.json?streak=0", (b) => assert.ok(Array.isArray(b.found) && ("next" in b))],
    ["/_cbx/report/43292/25466.json", (b) => assert.ok(Number.isInteger(b.added) && Number.isInteger(b.rejected) && Number.isInteger(b.pending))],
    ["/_cbx/sync/next.json?total=50", (b) => assert.ok(Number.isInteger(b.page) && Array.isArray(b.wanted))],
  ];

  for (const [path, validate, cacheMode = "no-store"] of routes) {
    const requests = Array.from({ length: 8 }, () =>
      addon.handle(new Request(`https://library.test${path}`)),
    );
    const responses = await Promise.all(requests);
    for (const response of responses) {
      assert.equal(response.status, 200, path);
      if (cacheMode === "public") assert.match(response.headers.get("cache-control"), /^public, max-age=\d+, s-maxage=\d+$/, path);
      else assert.equal(response.headers.get("cache-control"), "no-store", path);
      validate(await response.json());
    }
  }

  assert.ok(upstream.calls.length > 0, "the burst exercised the local CinemaBox stub");
  assert.ok(upstream.calls.every((path) => !path.includes("tmdb") && !path.includes("omdb")));
});

test("internal route validation rejects malformed batches without touching upstream", async () => {
  const upstream = localUpstream();
  const addon = createAddon({ fetchImpl: upstream.fetchImpl, store: memoryStore() });
  const paths = [
    "/_cbx/links/m0.json",
    "/_cbx/episodes/1,0.json",
    "/_cbx/cards/1,2,0.json",
    "/_cbx/report/43292/abc.json",
    "/_cbx/probe/43292/25466/0.json",
    "/_cbx/ixpages/movie/all/0-99.json",
    "/_cbx/ixyears/actor/1.json",
  ];
  for (const path of paths) {
    const response = await addon.handle(new Request(`https://library.test${path}`));
    assert.equal(response.status, 404, path);
  }
  assert.equal(upstream.calls.length, 0, "invalid requests must not call CinemaBox");
});
