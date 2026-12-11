// Title page extras (3.22.0, src/extras.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyFranchise, applyWatchTime, collectionParts, franchiseOf, markNewEpisodes, presentMeta, watchTimeText } from "../src/extras.js";

const body = {
  id: 1241,
  name: "هاري بوتر - السلسلة",
  parts: [
    { id: 674, title: "هاري بوتر وكأس النار", release_date: "2005-11-16" },
    { id: 671, title: "هاري بوتر وحجر الفيلسوف", release_date: "2001-11-16" },
    { id: 672, title: "Harry Potter and the Chamber of Secrets", release_date: "2002-11-13" },
  ],
};

test("franchise: parts in release order, availability, links to the parts CinemaBox has", async () => {
  assert.deepEqual(collectionParts(body).parts.map((p) => p.tmdb), [671, 672, 674]);
  assert.equal(collectionParts(body).name, "هاري بوتر");
  const { franchiseName } = await import("../src/extras.js");
  assert.equal(franchiseName("مجموعة : جون ويك"), "جون ويك");
  assert.equal(franchiseName("John Wick Collection"), "John Wick");
  assert.equal(collectionParts({ id: 1, parts: [{ id: 2, title: "x" }] }), null, "one part is no franchise");
  const calls = [];
  const tmdb = { get: async (path) => (calls.push(path), path === "movie/672" ? { belongs_to_collection: { id: 1241 } } : path === "collection/1241" ? body : null) };
  const registry = { resolveMany: async (items) => items.map((i) => (i.ext === 671 ? { cbx: 11, type: "movie" } : i.ext === 672 ? { cbx: 12, type: "movie" } : null)) };
  const kept = new Map();
  const edge = { get: async (k) => kept.get(k) ?? null, put: async (k, v) => void kept.set(k, v) };
  const f = await franchiseOf({ tmdb, registry, edge, tmdbId: 672, known: undefined });
  assert.equal(f.position, 2);
  assert.equal(f.total, 3);
  assert.deepEqual(f.parts.map((p) => p.cbx), [11, 12, null]);
  await franchiseOf({ tmdb, registry, edge, tmdbId: 672 });
  assert.deepEqual(calls, ["movie/672", "collection/1241"], "TMDB asked once, then the edge copy");
  assert.equal(await franchiseOf({ tmdb, registry, edge, tmdbId: 5, known: null }), null, "a film known to have no franchise: no request");

  const meta = applyFranchise({ type: "movie", description: "قصة\n\n— معلومات إضافية —\nالحالة: صدر" }, f);
  assert.match(meta.description, /^قصة\n\n— ضمن سلسلة: هاري بوتر — الجزء 2 من 3 —\n• 1\. هاري بوتر وحجر الفيلسوف \(2001\) — متوفر\n• 2\. .* ← هذا الفيلم\n• 3\. .* — غير متوفر\n\n— معلومات إضافية —/);
  assert.deepEqual(meta.links, [{ name: "هاري بوتر وحجر الفيلسوف (2001)", category: "السلسلة", url: "stremio:///detail/movie/cbx_11" }]);
  assert.equal(meta.app_extras.collection.parts[0].id, "cbx_11");
});

test("series: new episodes marked, watch time listed, stored page left as it is", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const stored = {
    type: "series",
    runtime: "50 min",
    description: "قصة\n\n— معلومات إضافية —\nعدد المواسم: 1 — عدد الحلقات: 3\nبلد الإنتاج: x",
    videos: [
      { id: "a:1:1", title: "E1", season: 1, episode: 1, released: "2026-11-01T00:00:00.000Z" },
      { id: "a:1:2", title: "E2", season: 1, episode: 2, released: "2026-12-08T00:00:00.000Z" },
      { id: "a:1:3", title: "E3", season: 1, episode: 3, released: "2026-12-20T00:00:00.000Z" },
      { id: "a:0:1", title: "S", season: 0, episode: 1 },
    ],
  };
  const out = presentMeta(stored, now);
  assert.deepEqual(out.videos.map((v) => v.title), ["E1", "E2 [جديد]", "E3", "S"]);
  assert.equal(stored.videos[1].title, "E2", "the stored page is not changed");
  assert.match(out.description, /عدد المواسم: 1 — عدد الحلقات: 3\nمدة المشاهدة الكاملة: نحو 3 ساعات \(3 حلقات متوفرة\)\nبلد الإنتاج/);
  assert.equal(presentMeta(out, now).videos[1].title, "E2 [جديد]", "marked once");
  assert.equal(markNewEpisodes({ type: "movie" }), 0);
  assert.equal(watchTimeText({ minutes: 45 * 73, episodes: 73 }), "مدة المشاهدة الكاملة: نحو 55 ساعة (73 حلقة متوفرة)");
  assert.equal(applyWatchTime({ type: "series", videos: [] }).app_extras, undefined);
});

test("coming episodes: the rest of a running season and the next season in the episode list", async () => {
  const { addUpcomingEpisodes, seasonsInfo } = await import("../src/enrich-meta.js");
  const now = Date.parse("2026-12-11T12:00:00Z");
  const record = {
    type: "series",
    status: "Returning Series",
    seasons: [
      { number: 1, airDate: "2026-11-01", episodeCount: 3 },
      { number: 2, airDate: "2027-03-01", episodeCount: 2 },
    ],
    episodes: { 1: [{ e: 1, airDate: "2026-11-01" }, { e: 2, airDate: "2026-12-01" }, { e: 3, airDate: "2026-12-20", name: "Finale" }] },
    nextEpisode: { season: 1, episode: 3, airDate: "2026-12-20" },
  };
  const meta = { id: "tt1", type: "series", videos: [{ id: "tt1:1:1", season: 1, episode: 1 }, { id: "tt1:1:2", season: 1, episode: 2 }] };
  assert.equal(addUpcomingEpisodes(meta, record, now), 3);
  assert.deepEqual(meta.videos.map((v) => `${v.id} ${v.title || ""}`), ["tt1:1:1 ", "tt1:1:2 ", "tt1:1:3 Finale [قريباً]", "tt1:2:1 الحلقة 1 [قريباً]", "tt1:2:2 الحلقة 2 [قريباً]"]);
  assert.equal(meta.videos[2].released, "2026-12-20T00:00:00.000Z");
  assert.equal(meta.videos[3].released, "2027-03-01T00:00:00.000Z");
  assert.equal(meta.videos[4].released, undefined);
  assert.match(meta.videos[4].overview, /لم يُعلن/);
  assert.equal(meta.behaviorHints.hasScheduledVideos, true);
  assert.equal(meta.videos[2].available, false, "Nuvio: not out yet");
  assert.equal(presentMeta({ type: "movie", background: "b" }).landscapePoster, "b");
  assert.equal(seasonsInfo(record, meta.videos, now).seasons[0].available, 2, "coming episodes are not counted as available");
  assert.equal(addUpcomingEpisodes(meta, record, now), 0, "added once");
  // A season announced without a date or episodes: one coming episode.
  const sev = { id: "tt2", type: "series", videos: [{ id: "tt2:1:1", season: 1, episode: 1 }] };
  addUpcomingEpisodes(sev, { type: "series", status: "Returning Series", seasons: [{ number: 1, airDate: "2020-01-01", episodeCount: 1 }, { number: 2, airDate: null, episodeCount: 0 }], episodes: {} }, now);
  assert.deepEqual(sev.videos.map((v) => v.id), ["tt2:1:1", "tt2:2:1"]);
});

test("presentMeta cleans the franchise name of pages stored before 3.22.4", async () => {
  const { presentMeta } = await import("../src/extras.js");
  const m = presentMeta({ type: "movie", description: "قصة\n\n— ضمن سلسلة: مجموعة : جون ويك — الجزء 1 من 4 —\n• 1. جون ويك", app_extras: { collection: { name: "مجموعة : جون ويك" } } });
  assert.match(m.description, /— ضمن سلسلة: جون ويك — الجزء 1 من 4 —/);
  assert.equal(m.app_extras.collection.name, "جون ويك");
});
