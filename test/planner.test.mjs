import test from "node:test";
import assert from "node:assert/strict";
import { daysUntil, whenText, applyCountdown, airing, airingLines, applyAiring, bingePlan, nonstop, applyBingePlan, runtimeText, applyRuntime } from "../src/planner.js";
import { presentMeta } from "../src/extras.js";

const now = Date.UTC(2026, 11, 11, 15);

test("days and words", () => {
  assert.equal(daysUntil("2026-12-13", now), 2);
  assert.equal(daysUntil("2026-12-11T00:00:00.000Z", now), 0);
  assert.equal(daysUntil("x", now), null);
  assert.deepEqual([0, 1, -1, 2, 7, 12, -3, 75, 800].map(whenText), ["اليوم", "غداً", "أمس", "بعد يومين", "بعد 7 أيام", "بعد 12 يوماً", "قبل 3 أيام", "بعد نحو 3 أشهر", "بعد نحو سنتين"]);
});

test("countdown on the next episode / season lines and an upcoming film", () => {
  const meta = applyCountdown({ type: "series", description: "الحلقة القادمة (الموسم 38 الحلقة 11): 2026-12-13\n\nقصة\nالموسم القادم: الموسم 4 — 2027-03-01 (8 حلقات)\nالحلقة القادمة: الموسم 3 الحلقة 2 — 2026-12-01", app_extras: {} }, now);
  const rows = meta.description.split("\n");
  assert.equal(rows[0], "الحلقة القادمة (الموسم 38 الحلقة 11): 2026-12-13 (بعد يومين)");
  assert.equal(rows[3], "الموسم القادم: الموسم 4 — 2027-03-01 (بعد نحو 3 أشهر) (8 حلقات)");
  assert.equal(rows[4], "الحلقة القادمة: الموسم 3 الحلقة 2 — 2026-12-01");
  assert.equal(meta.app_extras.countdown, 2);
  const film = applyCountdown({ type: "movie", released: "2026-12-23T00:00:00.000Z", description: "تاريخ الإصدار: 2026-12-23", app_extras: {} }, now);
  assert.equal(film.description, "تاريخ الإصدار: 2026-12-23 (يُعرض بعد 12 يوماً)");
  const out = applyCountdown({ type: "movie", released: "2008-07-16", description: "تاريخ الإصدار: 2008-07-16", app_extras: {} }, now);
  assert.equal(out.app_extras.countdown, undefined);
});

test("last aired episode and current season of a running series", () => {
  const videos = [1, 2, 3].map((e) => ({ id: `tt1:1:${e}`, season: 1, episode: e, released: `2026-11-${20 + e}T00:00:00.000Z` }));
  videos.push({ id: "tt1:1:4", season: 1, episode: 4, released: "2026-12-20T00:00:00.000Z", upcoming: true });
  const base = { type: "series", status: "مستمر", videos, app_extras: { seasonsInfo: [{ season: 1, episodes: 8 }] } };
  const a = airing(base, now);
  assert.deepEqual(a, { last: { season: 1, episode: 3, date: "2026-11-23", days: -18 }, progress: { season: 1, aired: 3, total: 8 } });
  assert.deepEqual(airingLines(a), ["آخر حلقة عُرضت: الموسم 1 الحلقة 3 — 2026-11-23 (قبل 18 يوماً)", "الموسم الحالي (1): عُرض 3 من 8 حلقات، وبقي 5 حلقات"]);
  // TMDB's dates first (CinemaBox episodes without a date).
  const tm = airing({ ...base, videos: [{ id: "tt1:9:1", season: 9, episode: 1 }], app_extras: { lastAirDate: "2026-12-06", nextEpisode: { season: 9, episode: 11, airDate: "2026-12-13" }, seasonsInfo: [{ season: 9, episodes: 15 }] } }, now);
  assert.deepEqual(tm.last, { season: 9, episode: 10, date: "2026-12-06", days: -5 });
  assert.deepEqual(tm.progress, { season: 9, aired: 10, total: 15 });
  assert.equal(airing({ ...base, status: "منتهي" }, now), null);
  const page = applyAiring({ ...base, description: "عدد المواسم: 1\nالحلقات في كل موسم:\n• الموسم 1" }, now);
  assert.equal(page.description.split("\n")[1], "آخر حلقة عُرضت: الموسم 1 الحلقة 3 — 2026-11-23 (قبل 18 يوماً)");
});

test("binge plan", () => {
  assert.equal(nonstop(45), "45 دقيقة");
  assert.equal(nonstop(300), "5 ساعات");
  assert.equal(nonstop(62 * 48), "يومان وساعتان");
  assert.equal(bingePlan({ minutes: 100, episodes: 2 }), null);
  assert.equal(bingePlan({ minutes: 62 * 48, episodes: 62 }).text, "خطة المشاهدة: حلقة يومياً ← 62 يوماً · 3 حلقات يومياً ← 21 يوماً · متواصلة: يومان وساعتان");
  const short = bingePlan({ minutes: 6 * 30, episodes: 6 });
  assert.equal(short.evening, "يُشاهد كاملاً في سهرة واحدة");
  const meta = applyBingePlan({ type: "series", description: "مدة المشاهدة الكاملة: نحو 3 ساعات (6 حلقات متوفرة)\nبلد", app_extras: { watchTime: { minutes: 180, episodes: 6 } } });
  assert.equal(meta.description.split("\n")[1], "خطة المشاهدة: حلقة يومياً ← 6 أيام · متواصلة: 3 ساعات — يُشاهد كاملاً في سهرة واحدة");
  assert.equal(meta.app_extras.quickWatch, true);
});

test("film length", () => {
  assert.equal(runtimeText("152 min").text, "ساعتان و32 دقيقة — فيلم طويل");
  assert.equal(runtimeText("90 min").text, "ساعة و30 دقيقة");
  assert.equal(runtimeText("120").text, "ساعتان");
  assert.equal(runtimeText("75 min").text, "ساعة و15 دقيقة — فيلم قصير");
  assert.equal(runtimeText("181 min").text, "3 ساعات ودقيقة واحدة — فيلم طويل");
  assert.equal(runtimeText(""), null);
  const meta = applyRuntime({ type: "movie", runtime: "152 min", description: "تاريخ الإصدار: 2008-07-16\nبلد", app_extras: {} });
  assert.equal(meta.description.split("\n")[1], "مدة الفيلم: ساعتان و32 دقيقة — فيلم طويل");
});

test("presentMeta applies the planner once", () => {
  const meta = { id: "cbx_1", type: "movie", name: "x", runtime: "152 min", released: "2008-07-16", description: "قصة\n\n— معلومات إضافية —\nتاريخ الإصدار: 2008-07-16\nبلد الإنتاج: x", app_extras: {} };
  const out = presentMeta(meta, now);
  assert.equal(out.description.split("مدة الفيلم:").length, 2);
  assert.equal(meta.description.includes("مدة الفيلم"), false);
});

import { reminder, applyReminder, applySeasonTimes, REMINDER_CATEGORY } from "../src/planner.js";
import { themeTags } from "../src/highlights.js";

test("calendar reminder for the next episode, season or film", () => {
  const series = { type: "series", name: "آل سيمبسون", app_extras: { nextEpisode: { season: 38, episode: 11, airDate: "2026-12-13" }, nextSeason: { season: 39, airDate: "2027-09-27" } } };
  const r = reminder(series, now);
  assert.equal(r.date, "2026-12-13");
  assert.equal(r.text, "آل سيمبسون — الموسم 38 الحلقة 11");
  const u = new URL(r.url);
  assert.equal(u.host, "calendar.google.com");
  assert.equal(u.searchParams.get("dates"), "20261213/20261214");
  const page = applyReminder({ ...series, links: [] }, now);
  assert.equal(page.links[0].category, REMINDER_CATEGORY);
  assert.equal(applyReminder(page, now).links.length, 1);
  assert.equal(reminder({ type: "movie", name: "x", released: "2008-07-16" }, now), null);
  assert.equal(reminder({ type: "movie", name: "x", released: "2026-12-31T00:00:00.000Z" }, now).text, "x — موعد العرض");
  assert.equal(reminder({ type: "series", name: "x", app_extras: { nextEpisode: { season: 1, episode: 2, airDate: "2026-12-01" } } }, now), null);
});

test("watch time of every season", () => {
  const videos = [
    ...[1, 2, 3].map((e) => ({ season: 1, episode: e, runtime: 60 })),
    ...[1, 2].map((e) => ({ season: 2, episode: e })),
    { season: 2, episode: 3, upcoming: true },
    { season: 0, episode: 1, runtime: 90 },
  ];
  const meta = applySeasonTimes({ type: "series", runtime: "45 min", videos, description: "الحلقات في كل موسم:\n• الموسم 1: 3 حلقات — متوفرة كلها\n• الموسم 2: 3 حلقات — المتوفر 2", app_extras: {} });
  assert.deepEqual(meta.description.split("\n").slice(1), ["• الموسم 1: 3 حلقات — متوفرة كلها — نحو 3 ساعات", "• الموسم 2: 3 حلقات — المتوفر 2 — نحو 90 دقيقة"]);
  assert.deepEqual(meta.app_extras.seasonMinutes, { 1: 180, 2: 90 });
});

test("new themes: adaptations, remakes, sequels", () => {
  assert.deepEqual(themeTags([9717, 9663, 9714, 33465]), ["مقتبس من قصص مصورة", "إعادة إنتاج", "جزء ثانٍ", "عوالم موازية"]);
});
