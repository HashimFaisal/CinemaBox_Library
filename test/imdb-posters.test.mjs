// IMDb poster source (IMDB_POSTER_TEMPLATE, applyImdbPoster): one central
// place for every catalog card and every title page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon, buildManifest } from "../src/addon.js";
import { ENRICH, IMDB_POSTER_TEMPLATE } from "../src/config.js";
import { applyImdbPoster, imdbPosterUrl } from "../src/mappers.js";
import { memoryStore } from "../src/store.js";
import { validateCatalogResponse, validateMetaResponse } from "../scripts/nuvio-schema.mjs";
import { fakeCinemaBox, fakeSources } from "./enrich-fakes.mjs";

ENRICH.waitMs = 400;
ENRICH.imdbLookupWaitMs = 400;
ENRICH.tmdbTimeoutMs = 250;
ENRICH.omdbTimeoutMs = 250;

const ENV = { TMDB_API_KEY: "test-key", OMDB_API_KEY: "omdb-key" };
const IMDB_PATH = /^\/poster-q\/imdb\/poster-default\/(tt[0-9]{5,})\.jpg$/;
const posterUrl = (id, now = Date.now()) => `${IMDB_POSTER_TEMPLATE.replace("{imdb_id}", id)}?t=${Math.floor(now / 86400000)}`;

function setup() {
  const store = memoryStore();
  const cbx = fakeCinemaBox();
  const src = fakeSources({});
  const addon = createAddon({ fetchImpl: cbx.fetchImpl, sourceFetch: src.fetchImpl, store });
  const get = async (path) => {
    const ctx = { waitUntil: () => {} };
    const res = await addon.handle(new Request(`https://cinemabox-library.pages.dev${path}`), ENV, ctx);
    return { res, body: await res.json() };
  };
  return { get, store };
}

// Image behind a poster URL (direct, or the source inside a wsrv proxy URL).
function posterSource(poster) {
  if (typeof poster !== "string" || !poster) return null;
  const u = new URL(poster);
  return u.origin === "https://wsrv.nl" ? new URL(u.searchParams.get("url")) : u;
}

test("template is the requested IMDb poster URL", () => {
  assert.equal(IMDB_POSTER_TEMPLATE, "https://btttr.cc/poster-q/imdb/poster-default/{imdb_id}.jpg");
  assert.equal(imdbPosterUrl("tt1234567"), posterUrl("tt1234567"));
  assert.equal(imdbPosterUrl(" tt0903747 "), posterUrl("tt0903747"));
});

test("poster URL refresh token is stable within a UTC day and changes the next day", () => {
  const day = Date.UTC(2026, 0, 1);
  const token = Math.floor(day / 86400000);
  const expected = `https://btttr.cc/poster-q/imdb/poster-default/tt1234567.jpg?t=${token}`;
  assert.equal(imdbPosterUrl("tt1234567", day), expected);
  assert.equal(imdbPosterUrl("tt1234567", day + 86400000 - 1), expected);
  assert.notEqual(imdbPosterUrl("tt1234567", day + 86400000), expected);
});

test("no id is guessed: malformed or missing ids give no IMDb poster", () => {
  for (const id of [null, undefined, "", "tt", "tt12", "1234567", "TT1234567", "tmdb:550", "tt1234567x", "tt1234567/../tt7654321", 1234567]) {
    assert.equal(imdbPosterUrl(id), "", String(id));
    const meta = { type: "movie", poster: "https://cbx.example/p.jpg" };
    applyImdbPoster(meta, id);
    assert.equal(meta.poster, "https://cbx.example/p.jpg", `fallback poster kept for ${String(id)}`);
  }
});

test("only poster fields change: name, description, year, rating and episodes are untouched", () => {
  const videos = [{ id: "tt0903747:1:1", season: 1, episode: 1, title: "Pilot", thumbnail: "https://x/t.jpg", seasonPoster: "https://x/s1.jpg" }];
  const meta = {
    id: "tt0903747", type: "series", name: "Breaking Bad", description: "desc", releaseInfo: "2008",
    imdbRating: "9.5", genres: ["Drama"], background: "https://x/b.jpg", logo: "https://x/l.png",
    poster: "https://cbx.example/p.jpg", videos, app_extras: { seasonPosters: { 1: "https://x/s1.jpg" } },
  };
  const before = structuredClone(meta);
  applyImdbPoster(meta, "tt0903747", 1396);
  const { poster, posterShape, ...rest } = meta;
  const { poster: _p, ...restBefore } = before;
  assert.deepEqual(rest, restBefore);
  assert.equal(posterShape, "poster");
  assert.equal(poster, posterUrl("tt0903747"));
});

test("each title gets the poster of its own id (same name, different ids)", () => {
  const a = { type: "movie", name: "Dune", poster: "https://cbx.example/a.jpg" };
  const b = { type: "movie", name: "Dune", poster: "https://cbx.example/b.jpg" };
  applyImdbPoster(a, "tt0087182");
  applyImdbPoster(b, "tt1160419");
  assert.equal(a.poster, posterUrl("tt0087182"));
  assert.equal(b.poster, posterUrl("tt1160419"));
});

test("movie and series title pages use the IMDb poster of their verified id", async () => {
  const { get } = setup();
  const movie = (await get("/meta/movie/cbx_3413.json")).body;
  assert.deepEqual(validateMetaResponse(movie, "movie", "cbx_3413"), []);
  assert.equal(movie.meta.imdb_id, "tt4154796");
  assert.equal(movie.meta.poster, posterUrl("tt4154796"));

  const series = (await get("/meta/series/cbx_21315.json")).body;
  assert.deepEqual(validateMetaResponse(series, "series", "cbx_21315"), []);
  const id = series.meta.imdb_id;
  assert.match(id, /^tt[0-9]{5,}$/);
  assert.equal(series.meta.poster, posterUrl(id));
  assert.ok(series.meta.videos.length > 0, "episodes are kept");
  for (const v of series.meta.videos) {
    assert.ok(Number.isInteger(v.season) && Number.isInteger(v.episode), "integer season/episode");
    assert.ok(!String(v.thumbnail || "").includes("btttr.cc"), "episode thumbnails are not replaced");
  }

  // Opened by its IMDb id: same poster, same episodes.
  const byImdb = (await get(`/meta/series/${id}.json`)).body.meta;
  assert.equal(byImdb.poster, posterUrl(id));
  assert.equal(byImdb.videos.length, series.meta.videos.length);
});

test("every catalog: linked cards use their own IMDb poster, unlinked cards keep the library poster", async () => {
  const { get } = setup();
  await get("/meta/movie/cbx_3413.json"); // verifies the link tt4154796
  const manifest = buildManifest(ENV);
  let cards = 0;
  let imdbCards = 0;
  const checked = new Set();
  for (const c of manifest.catalogs) {
    const required = (c.extra || []).find((e) => e.isRequired);
    let path = `/catalog/${c.type}/${c.id}.json`;
    if (required?.name === "search") path = `/catalog/${c.type}/${c.id}/search=${encodeURIComponent("Avengers: Endgame")}.json`;
    else if (required?.name === "genre") {
      const option = (required.options || [])[0];
      if (!option) continue;
      path = `/catalog/${c.type}/${c.id}/genre=${encodeURIComponent(option)}.json`;
    }
    const { res, body } = await get(path);
    if (res.status !== 200) continue;
    if (body.metas.length) checked.add(c.id);
    assert.deepEqual(validateCatalogResponse(body, c.type), [], path);
    for (const m of body.metas) {
      cards++;
      assert.ok(m.poster, `${path} ${m.id}: has a poster`);
      const source = posterSource(m.poster);
      assert.ok(source, `${path} ${m.id}: poster is a URL`);
      const imdb = IMDB_PATH.exec(source.pathname);
      if (/^tt[0-9]{5,}$/.test(m.id)) {
        assert.ok(imdb, `${path} ${m.id}: linked card uses the IMDb poster`);
        assert.equal(imdb[1], m.id, `${path}: poster id matches the card id`);
        assert.equal(m.poster, posterUrl(m.id), `${path}: exact template, not proxied`);
        imdbCards++;
      } else {
        assert.ok(!(source.hostname === "btttr.cc" && source.pathname.includes("/imdb/")), `${path} ${m.id}: no IMDb poster without a verified id`);
      }
    }
  }
  console.log(`checked ${checked.size} catalogs, ${cards} cards, ${imdbCards} IMDb-linked`);
  assert.ok(cards > 0, "catalogs were checked");
  assert.ok(imdbCards > 0, "at least one linked card was checked");
});

// Real captured CinemaBox responses (home rows, a section, a collection).
import { readFileSync } from "node:fs";
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
function fixtureUpstream() {
  const routes = {
    "home": () => fixture("home.json"),
    "home/section/104/more?page_size=50&page_number=1": () => fixture("section104_p1.json"),
    "home/section/104/more?page_size=50&page_number=2": () => fixture("section104_p2.json"),
    "shows/collections/38/more?page_size=100&page_number=1": () => fixture("collection38.json"),
    "shows/collections/6/more?page_size=100&page_number=1": () => fixture("collection38.json"),
    "shows/collections/19/more?page_size=100&page_number=1": () => fixture("collection38.json"),
    "shows/shows/dynamic/43365": () => fixture("details_movie_43365.json"),
    "shows/shows/dynamic/43292": () => fixture("details_series_43292.json"),
    "shows/shows/dynamic/15335": () => fixture("details_series_15335_cast.json"),
  };
  return async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("Not Found", { status: 404 });
    let route = routes[path];
    if (!route && path.startsWith("search?")) route = () => fixture("search_onepiece_series.json");
    // Any other title exists with bare details (no images): its card keeps the list image.
    const plain = /^shows\/shows\/dynamic\/(\d+)$/.exec(path);
    if (!route && plain) route = () => ({ post_info: { id: Number(plain[1]), type: "MOVIE", title: `Title ${plain[1]}`, release_date: "-2208988800000" }, sections: [] });
    if (!route) return new Response(JSON.stringify({ message: "error" }), { status: 400 });
    return new Response(JSON.stringify(route()), { status: 200, headers: { "Content-Type": "application/json" } });
  };
}

test("all sections (home rows, collections, browse, search): poster follows each card's own verified id", async () => {
  const store = memoryStore();
  let addon;
  const selfFetch = (req) => addon.handle(req, ENV, { waitUntil: () => {} });
  addon = createAddon({ fetchImpl: fixtureUpstream(), sourceFetch: async () => new Response("{}", { status: 404 }), store, selfFetch });
  const get = async (path) => {
    const res = await addon.handle(new Request(`https://cinemabox-library.pages.dev${path}`), ENV, { waitUntil: () => {} });
    return { res, body: await res.json() };
  };
  const paths = [];
  for (const c of buildManifest(ENV).catalogs) {
    const required = (c.extra || []).find((e) => e.isRequired);
    if (required?.name === "search") paths.push([c.type, `/catalog/${c.type}/${c.id}/search=${encodeURIComponent("one piece")}.json`]);
    else if (required?.name === "genre") for (const o of (required.options || []).slice(0, 3)) paths.push([c.type, `/catalog/${c.type}/${c.id}/genre=${encodeURIComponent(o)}.json`]);
    else paths.push([c.type, `/catalog/${c.type}/${c.id}.json`]);
  }
  // First pass: unlinked library. Collect titles and their library posters.
  const library = new Map();
  for (const [type, path] of paths) {
    const { res, body } = await get(path);
    if (res.status !== 200) continue;
    for (const m of body.metas) if (/^cbx_\d+$/.test(m.id)) library.set(`${type}:${m.id.slice(4)}`, m.poster);
  }
  assert.ok(library.size >= 10, `enough titles from the fixtures (${library.size})`);
  // Verified links: 1/3 IMDb, 1/3 TMDB only, 1/3 none. Every IMDb id is unique.
  const expected = new Map();
  let i = 0;
  for (const key of library.keys()) {
    const [type, n] = key.split(":");
    const mode = i++ % 3;
    if (mode === 0) {
      const imdb = `tt${String(9000000 + Number(n)).padStart(7, "0")}`;
      await store.put(`idlink:${type}:${n}`, { imdb, tmdb: 100000 + Number(n) });
      expected.set(key, { imdb });
    } else if (mode === 1) {
      await store.put(`idlink:${type}:${n}`, { tmdb: 200000 + Number(n) });
      expected.set(key, { tmdb: 200000 + Number(n) });
    } else expected.set(key, {});
  }
  const seen = { imdb: 0, tmdb: 0, none: 0, catalogs: new Set() };
  for (const [type, path] of paths) {
    const { res, body } = await get(path);
    if (res.status !== 200) continue;
    assert.deepEqual(validateCatalogResponse(body, type), [], path);
    if (body.metas.length) seen.catalogs.add(path);
    for (const m of body.metas) {
      if (/^cbx_\d+$/.test(m.id)) {
        const key = `${type}:${m.id.slice(4)}`;
        assert.equal(m.poster, library.get(key), `${path} ${m.id}: library poster unchanged`);
        assert.ok(!m.poster || !posterSource(m.poster) || posterSource(m.poster).hostname !== "btttr.cc", `${path} ${m.id}: no BTTTR poster without a verified id`);
        seen.none++;
        continue;
      }
      if (/^tt\d+$/.test(m.id)) assert.ok(m.poster, `${path} ${m.id}: IMDb-linked card always has a poster`);
      const source = m.poster ? posterSource(m.poster) : null;
      const imdbMatch = source && IMDB_PATH.exec(source.pathname);
      if (/^tt\d+$/.test(m.id)) {
        assert.ok(imdbMatch, `${path} ${m.id}: IMDb poster`);
        assert.equal(imdbMatch[1], m.id, `${path}: poster id == card id`);
        assert.equal(m.poster, posterUrl(m.id), `${path}: exact template, not proxied`);
        seen.imdb++;
      } else if (/^tmdb:\d+$/.test(m.id)) {
        const k = [...expected.keys()].find((x) => expected.get(x).tmdb && `tmdb:${expected.get(x).tmdb}` === m.id);
        assert.ok(k, `${path} ${m.id}: known TMDB-only title`);
        assert.equal(m.poster, library.get(k), `${path} ${m.id}: no IMDb id -> library poster unchanged`);
        assert.ok(!source || source.hostname !== "btttr.cc", `${path} ${m.id}: no BTTTR poster without an IMDb id`);
        seen.tmdb++;
      } else assert.fail(`${path}: unexpected id ${m.id}`);
    }
  }
  console.log(`checked ${seen.catalogs.size} catalog pages: ${seen.imdb} IMDb, ${seen.tmdb} TMDB-only, ${seen.none} library posters`);
  assert.ok(seen.imdb > 0 && seen.tmdb > 0 && seen.none > 0);
});
