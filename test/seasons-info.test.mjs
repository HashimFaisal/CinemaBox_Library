// Seasons of a series on its page (3.21.0, enrich-meta.js seasonsInfo).
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEnrichment, seasonLines, seasonsInfo } from "../src/enrich-meta.js";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const v = (season, episode) => ({ id: `cbx_1:${season}:${episode}`, title: `E${episode}`, season, episode });
const videos = [v(0, 1), ...[1, 2, 3].map((e) => v(1, e)), v(2, 1), v(2, 2)];
const record = (extra = {}) => ({
  type: "series",
  status: "Returning Series",
  titles: { ar: "مسلسل" },
  seasons: [
    { number: 0, episodeCount: 4, airDate: "2020-01-01" },
    { number: 1, episodeCount: 3, airDate: "2024-01-01" },
    { number: 2, episodeCount: 8, airDate: "2025-05-01" },
    { number: 3, episodeCount: 10, airDate: "2027-03-15" },
    { number: 4, episodeCount: 0, airDate: null },
  ],
  ...extra,
});

test("episodes per season against what CinemaBox has, and the next season (later ones not named)", () => {
  const info = seasonsInfo(record(), videos, NOW);
  assert.deepEqual(info.seasons, [
    { season: 1, episodes: 3, available: 3, airDate: "2024-01-01" },
    { season: 2, episodes: 8, available: 2, airDate: "2025-05-01" },
  ]);
  assert.deepEqual(info.nextSeason, { season: 3, airDate: "2027-03-15", episodes: 10 });
  assert.equal(info.nextEpisode, null);
  const { headline, lines } = seasonLines(info);
  assert.equal(headline, "الموسم 3 قادم: يبدأ عرضه 2027-03-15 (10 حلقات)");
  assert.deepEqual(lines, [
    "الموسم القادم: الموسم 3 — 2027-03-15 (10 حلقات)",
    "الحلقات في كل موسم:",
    "• الموسم 1: 3 حلقات — متوفرة كلها",
    "• الموسم 2: 8 حلقات — المتوفر 2",
  ]);
});

test("next episode inside a running season; a first episode makes it the next season", () => {
  const running = seasonsInfo(record({ seasons: record().seasons.slice(0, 3), nextEpisode: { season: 2, episode: 3, airDate: "2026-12-14" } }), videos, NOW);
  assert.equal(running.nextSeason, null);
  assert.deepEqual(running.nextEpisode, { season: 2, episode: 3, airDate: "2026-12-14" });
  assert.equal(seasonLines(running).headline, "الحلقة القادمة (الموسم 2 الحلقة 3): 2026-12-14");

  const premiere = seasonsInfo(record({ nextEpisode: { season: 3, episode: 1, airDate: "2027-03-14" } }), videos, NOW);
  assert.deepEqual(premiere.nextSeason, { season: 3, airDate: "2027-03-14", episodes: 10 });
  assert.equal(premiere.nextEpisode, null);
});

test("announced season without a date; ended series name no next season", () => {
  const seasons = [{ number: 1, episodeCount: 3, airDate: "2024-01-01" }, { number: 2, episodeCount: 8, airDate: "2025-05-01" }, { number: 3, episodeCount: 0, airDate: null }];
  const info = seasonsInfo(record({ seasons }), videos, NOW);
  assert.deepEqual(info.nextSeason, { season: 3, airDate: null, episodes: null });
  assert.equal(seasonLines(info).headline, "الموسم 3 قادم: موعده لم يُعلن بعد");
  const ended = seasonsInfo(record({ status: "Ended", seasons }), videos, NOW);
  assert.equal(ended.nextSeason, null);
  assert.deepEqual(ended.seasons.map((s) => [s.season, s.available]), [[1, 3], [2, 2]]);
});

test("the page: headline above the story, lines in the block, data in app_extras", () => {
  const meta = { id: "cbx_1", type: "series", name: "x", description: "قصة", videos };
  applyEnrichment(meta, record({ overview: "القصة" }), { now: NOW });
  assert.ok(meta.description.startsWith("الموسم 3 قادم: يبدأ عرضه 2027-03-15 (10 حلقات)\n\nالقصة"));
  assert.ok(meta.description.includes("• الموسم 2: 8 حلقات — المتوفر 2"));
  assert.deepEqual(meta.app_extras.nextSeason, { season: 3, airDate: "2027-03-15", episodes: 10 });
  assert.equal(meta.app_extras.seasonsInfo.length, 2);
  const movie = { id: "cbx_2", type: "movie", name: "y" };
  applyEnrichment(movie, { type: "movie", titles: { ar: "فيلم" }, overview: "قصة" }, { now: NOW });
  assert.equal(movie.app_extras.seasonsInfo, undefined);
});

test("a page stored before 3.21.0 gets the seasons lines once", async () => {
  const { applySeasons } = await import("../src/enrich-meta.js");
  const meta = { type: "series", videos, description: "القصة\n\n— معلومات إضافية —\nعدد المواسم: 3 — عدد الحلقات: 21\nبلد الإنتاج: x" };
  applySeasons(meta, record(), NOW);
  const rows = meta.description.split("\n");
  assert.equal(rows[0], "الموسم 3 قادم: يبدأ عرضه 2027-03-15 (10 حلقات)");
  assert.equal(rows[rows.indexOf("عدد المواسم: 3 — عدد الحلقات: 21") + 1], "الموسم القادم: الموسم 3 — 2027-03-15 (10 حلقات)");
  assert.ok(rows.includes("• الموسم 2: 8 حلقات — المتوفر 2"));
  const once = meta.description;
  applySeasons(meta, record(), NOW);
  assert.equal(meta.description, once);
});
