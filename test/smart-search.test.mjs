// Smart search (src/smartsearch.js): TMDB results turned back into CinemaBox
// titles through the identity registry, CinemaBox title lookups for unlinked
// TMDB results, people, IMDb ids, and CinemaBox's own results kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { containsQuery, exactTitle, looksLikeName, smartSearch, smartSearchPage } from "../src/smartsearch.js";
import { memoryStore } from "../src/store.js";

// CinemaBox: q matched as a case-insensitive substring of the title.
function fakeClient(titles) {
  const calls = [];
  return {
    calls,
    async search({ q, type }) {
      calls.push(q);
      const needle = String(q).toLowerCase();
      const results = titles.filter((t) => t.type === type && t.title.toLowerCase().includes(needle));
      return { pagination: { total_pages: 1 }, results };
    },
  };
}

function fakeTmdb({ movies = {}, people = {}, credits = {}, find = {}, slow = false } = {}) {
  const calls = [];
  const later = (v) => (slow ? new Promise(() => {}) : Promise.resolve(v));
  return {
    calls,
    search(kind, q, language) {
      calls.push(`search/${kind}:${q}:${language}`);
      return later({ results: movies[q.toLowerCase()] || [] });
    },
    get(path, params) {
      calls.push(path);
      // Like TMDB: the name comes in the asked language (name_ar for "ar").
      if (path === "search/person") return later({ results: (people[params.query.toLowerCase()] || []).map((p) => (params.language === "ar" && p.name_ar ? { ...p, name: p.name_ar, original_name: p.name } : p)) });
      const m = /^person\/(\d+)\/(movie|tv)_credits$/.exec(path);
      if (m) return later(credits[m[1]] || { cast: [], crew: [] });
      return later(null);
    },
    findImdb(tt) {
      calls.push(`find/${tt}`);
      return later(find[tt] || { movie_results: [], tv_results: [] });
    },
  };
}

// Registry: tmdb movie id -> cbx id, imdb -> cbx id.
function fakeRegistry({ tmdb = {}, imdb = {} } = {}) {
  return {
    async resolve(scheme, ext, type) {
      const cbx = scheme === "imdb" ? imdb[ext] : tmdb[ext];
      return cbx ? { cbx, type } : null;
    },
    async resolveMany(items) {
      return items.map(({ ext, type }) => (tmdb[ext] ? { cbx: tmdb[ext], type } : null));
    },
  };
}

const M = (id, title, year = 2020) => ({ id, type: "MOVIE", title, year });

test("query helpers: whole query without spaces, every word, names", () => {
  assert.ok(containsQuery("Spider Man 3", "spiderman"));
  assert.ok(containsQuery("The Dark Knight", "dark knight"));
  assert.ok(!containsQuery("Mank", "Tom Hanks"));
  assert.ok(!containsQuery("Tank", "Tom Hanks"));
  assert.ok(exactTitle("Spider-Man", "spider man"));
  assert.ok(looksLikeName("Tom Hanks"));
  assert.ok(!looksLikeName("Avengers"));
  assert.ok(!looksLikeName("Spider-Man 3: (2007)"));
});

test("'spiderman' finds the linked Spider-Man titles CinemaBox search misses", async () => {
  const client = fakeClient([M(11, "Spider-Man", 2002), M(12, "Spider-Man 2", 2004), M(13, "Mank")]);
  const tmdb = fakeTmdb({ movies: { spiderman: [{ id: 557, title: "Spider-Man", release_date: "2002-05-01" }, { id: 558, title: "Spider-Man 2", release_date: "2004-06-25" }] } });
  const registry = fakeRegistry({ tmdb: { 557: 11, 558: 12 } });
  const out = await smartSearch({ client, tmdb, registry, type: "movie", query: "spiderman" });
  assert.deepEqual(out.map((r) => r.id), [11, 12]);
  assert.equal(out[0].title, "Spider-Man", "TMDB title shows until the card loads");
});

test("unlinked TMDB result: found in CinemaBox by its exact title (year within one year)", async () => {
  const client = fakeClient([M(21, "Spider-Man: Homecoming", 2017), M(22, "Spider-Man: Homecoming", 1990)]);
  // Arabic query: TMDB answers with the Arabic title; the English search gives the CinemaBox title.
  const hit = { id: 315635, title: "سبايدر مان: العودة للوطن", original_title: "Spider-Man: Homecoming", release_date: "2017-07-05" };
  const tmdb = fakeTmdb({ movies: { "سبايدر مان": [hit] } });
  const out = await smartSearch({ client, tmdb, registry: fakeRegistry(), type: "movie", query: "سبايدر مان" });
  assert.deepEqual(out.map((r) => r.id), [21], "only the copy of the same year");
});

test("actor name: the person's works from the registry, not the look-alike titles", async () => {
  const client = fakeClient([M(31, "Mank"), M(32, "Tank"), M(33, "Forrest Gump", 1994)]);
  const tmdb = fakeTmdb({
    people: { "tom hanks": [{ id: 31, name: "Tom Hanks", popularity: 40 }] },
    credits: { 31: { cast: [{ id: 13, title: "Forrest Gump", popularity: 50, release_date: "1994-07-06" }, { id: 862, title: "Toy Story", popularity: 60 }], crew: [] } },
  });
  const registry = fakeRegistry({ tmdb: { 13: 33 } });
  const out = await smartSearch({ client, tmdb, registry, type: "movie", query: "Tom Hanks" });
  assert.deepEqual(out.map((r) => r.id), [33], "Mank / Tank left out once real results exist");
  const people = await smartSearch({ client, tmdb, registry, type: "movie", query: "Tom Hanks", people: true });
  assert.deepEqual(people.map((r) => r.id), [33]);
});

test("actor name in English or Arabic: TMDB answering with the Arabic name still matches", async () => {
  const client = fakeClient([M(33, "Forrest Gump", 1994)]);
  const hanks = { id: 31, name: "Tom Hanks", name_ar: "توم هانكس", popularity: 40 };
  const tmdb = fakeTmdb({
    people: { "tom hanks": [hanks], "توم هانكس": [hanks] },
    credits: { 31: { cast: [{ id: 13, title: "Forrest Gump", popularity: 50 }], crew: [] } },
  });
  const registry = fakeRegistry({ tmdb: { 13: 33 } });
  for (const query of ["Tom Hanks", "TOM HANKS", "توم هانكس"]) {
    const people = await smartSearch({ client, tmdb, registry, type: "movie", query, people: true });
    assert.deepEqual(people.map((r) => r.id), [33], query);
  }
});

test("series of an actor: their own shows (most episodes) before guest roles in popular shows", async () => {
  const client = fakeClient([]);
  const tmdb = fakeTmdb({
    people: { "bryan cranston": [{ id: 17419, name: "Bryan Cranston", popularity: 30 }] },
    credits: { 17419: { cast: [{ id: 1100, name: "Modern Family", popularity: 300, episode_count: 1 }, { id: 1396, name: "Breaking Bad", popularity: 200, episode_count: 62 }], crew: [] } },
  });
  const registry = fakeRegistry({ tmdb: { 1100: 71, 1396: 72 } });
  const out = await smartSearch({ client, tmdb, registry, type: "series", query: "Bryan Cranston", people: true });
  assert.deepEqual(out.map((r) => r.id), [72, 71]);
});

test("exact CinemaBox titles come first and CinemaBox's results stay", async () => {
  const client = fakeClient([M(41, "Dune Drifter"), M(42, "Dune", 2021)]);
  const tmdb = fakeTmdb({ movies: { dune: [{ id: 438631, title: "Dune", release_date: "2021-09-15" }] } });
  const out = await smartSearch({ client, tmdb, registry: fakeRegistry({ tmdb: { 438631: 42 } }), type: "movie", query: "Dune" });
  assert.deepEqual(out.map((r) => r.id), [42, 41]);
});

test("IMDb id and tmdb:N queries open the title that owns the id", async () => {
  const client = fakeClient([]);
  const registry = fakeRegistry({ imdb: { tt0111161: 51 }, tmdb: { 278: 51 } });
  assert.deepEqual((await smartSearch({ client, tmdb: fakeTmdb(), registry, type: "movie", query: "tt0111161" })).map((r) => r.id), [51]);
  assert.deepEqual((await smartSearch({ client, tmdb: fakeTmdb(), registry, type: "movie", query: "tmdb:278" })).map((r) => r.id), [51]);
  assert.deepEqual(client.calls, [], "no CinemaBox search for an id");
});

test("without TMDB, or when TMDB does not answer, CinemaBox's results come back as before", async () => {
  const client = fakeClient([M(61, "Mank"), M(62, "Tank")]);
  const alone = await smartSearch({ client, tmdb: null, registry: null, type: "movie", query: "an" });
  assert.deepEqual(alone.map((r) => r.id), [61, 62]);
  const t0 = Date.now();
  const store = memoryStore();
  const page = await smartSearchPage({ store, skip: 0, pageSize: 50, client, tmdb: fakeTmdb({ slow: true }), registry: fakeRegistry(), type: "movie", query: "Tom Hanks" });
  assert.ok(Date.now() - t0 < 4000);
  assert.deepEqual(page.map((r) => r.id), [], "no look-alike matches 'Tom Hanks'");
  assert.equal(page.provisional, true, "cached briefly");
  assert.equal(await store.get("ss3:t:movie:tom hanks"), null, "not kept");
});

test("pages of a query read the kept list (skip)", async () => {
  const titles = Array.from({ length: 70 }, (_, i) => M(100 + i, `Love ${i}`));
  const client = fakeClient(titles);
  const store = memoryStore();
  const args = { store, client, tmdb: fakeTmdb(), registry: fakeRegistry(), type: "movie", query: "love" };
  const p1 = await smartSearchPage({ ...args, skip: 0, pageSize: 50 });
  const before = client.calls.length;
  const p2 = await smartSearchPage({ ...args, skip: 50, pageSize: 50 });
  assert.equal(p1.length, 50);
  assert.equal(p2.length, 20);
  assert.equal(client.calls.length, before, "second page from the kept list");
  assert.equal(new Set([...p1, ...p2].map((r) => r.id)).size, 70);
});


test("unlinked TMDB title bridges are looked up concurrently without changing result order", async () => {
  const hits = Array.from({ length: 4 }, (_, i) => ({
    id: 800 + i,
    title: `Film ${i + 1}`,
    original_title: `Film ${i + 1}`,
    release_date: "2020-06-01",
  }));
  let active = 0;
  let maxActive = 0;
  const client = {
    async search({ q }) {
      if (q === "mystery query") return { pagination: { total_pages: 1 }, results: [] };
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 40));
      active--;
      const n = Number(q.slice("Film ".length));
      return { pagination: { total_pages: 1 }, results: n ? [M(200 + n, q)] : [] };
    },
  };
  const tmdb = fakeTmdb({ movies: { "mystery query": hits } });
  const out = await smartSearch({ client, tmdb, registry: fakeRegistry(), type: "movie", query: "mystery query" });
  assert.deepEqual(out.map((r) => r.id), [201, 202, 203, 204]);
  assert.ok(maxActive >= 3, `TMDB bridge lookups should overlap (max concurrency: ${maxActive})`);
});

test("CinemaBox search down (timeout, open breaker): TMDB-linked titles still found, answer marked partial", async () => {
  const client = { async search() { throw new Error("circuit open"); } };
  const tmdb = fakeTmdb({ movies: { avatar: [{ id: 19995, title: "Avatar", release_date: "2009-12-15" }] } });
  const out = await smartSearch({ client, tmdb, registry: fakeRegistry({ tmdb: { 19995: 77 } }), type: "movie", query: "avatar" });
  assert.deepEqual(out.map((r) => r.id), [77]);
  assert.equal(out.partial, true, "cached briefly, asked again soon");
});
