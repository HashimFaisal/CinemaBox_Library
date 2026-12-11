// Title page features of the big platforms (3.23.0, src/highlights.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ageGuide,
  ageText,
  applyAgeAndThemes,
  applyEpisodeHighlights,
  BEST_MARK,
  episodeHighlights,
  ratingAge,
  themeTags,
  tmdbCertification,
  tmdbKeywords,
  warningTags,
} from "../src/highlights.js";
import { presentMeta } from "../src/extras.js";
import { applyEnrichment } from "../src/enrich-meta.js";
import { buildRecord } from "../src/enrich.js";

test("age guide: every rating system read as an age with an Arabic note", () => {
  assert.equal(ratingAge("PG-13"), 13);
  assert.equal(ratingAge("TV-MA"), 18);
  assert.equal(ratingAge("R"), 17);
  assert.equal(ratingAge("R15"), 15);
  assert.equal(ratingAge("PG12"), 12);
  assert.equal(ratingAge("16+"), 16);
  assert.equal(ratingAge("G"), 0);
  assert.equal(ratingAge("TV-Y7"), 7);
  assert.equal(ratingAge("Not Rated"), null);
  assert.equal(ratingAge(""), null);
  assert.equal(ratingAge("Approved"), null);
  assert.equal(ageText(ageGuide("PG-13")), "PG-13 — +13: غير مناسب لمن هم دون 13 سنة");
  assert.equal(ageText(ageGuide("G")), "G — مناسب لكل الأعمار");
  assert.equal(ageGuide("TV-MA").note, "للكبار فقط");
  assert.equal(ageGuide("PG").family, true);
  assert.equal(ageGuide("R").family, false);
});

test("age rating from TMDB: Saudi / UAE first, then the US one", () => {
  const movie = {
    release_dates: {
      results: [
        { iso_3166_1: "US", release_dates: [{ type: 3, certification: "PG-13" }] },
        { iso_3166_1: "SA", release_dates: [{ type: 1, certification: "" }, { type: 3, certification: "PG15" }] },
      ],
    },
  };
  assert.deepEqual(tmdbCertification(movie, "movie"), { value: "PG15", region: "SA" });
  const tv = { content_ratings: { results: [{ iso_3166_1: "GB", rating: "15" }, { iso_3166_1: "US", rating: "TV-14" }] } };
  assert.deepEqual(tmdbCertification(tv, "tv"), { value: "TV-14", region: "US" });
  assert.equal(tmdbCertification({ content_ratings: { results: [{ iso_3166_1: "US", rating: "NR" }] } }, "tv"), null);
});

test("themes and warnings: TMDB keywords as Arabic tags, at most 5 themes", () => {
  assert.deepEqual(tmdbKeywords({ keywords: { keywords: [{ id: 9672 }, { id: 9748 }, { id: 9672 }] } }), [9672, 9748]);
  assert.deepEqual(tmdbKeywords({ keywords: { results: [{ id: 4379 }] } }), [4379]);
  assert.deepEqual(themeTags([9748, 9672, 1]), ["مبني على قصة حقيقية", "انتقام"]);
  assert.deepEqual(themeTags([9715, 180734]), ["أبطال خارقون"], "one tag for both superhero keywords");
  assert.equal(themeTags([9672, 5565, 818, 9715, 33637, 4379, 10051]).length, 5);
  assert.deepEqual(warningTags([10292, 236]), ["مشاهد دموية", "انتحار"]);
});

test("record: keywords and the Gulf age rating read from the same TMDB request", () => {
  const details = {
    id: 5,
    title: "فيلم",
    release_date: "2020-01-01",
    keywords: { keywords: [{ id: 9672 }, { id: 10292 }] },
    release_dates: { results: [{ iso_3166_1: "AE", release_dates: [{ type: 3, certification: "18+" }] }] },
  };
  const record = buildRecord({ cbxId: 1, type: "movie", link: { tmdbId: 5, details, kind: "movie" }, omdb: { Rated: "R" } });
  assert.deepEqual(record.keywords, [9672, 10292]);
  assert.equal(record.certification, "18+");
  assert.equal(record.certificationRegion, "AE");
  const noLocal = buildRecord({ cbxId: 1, type: "movie", link: { tmdbId: 5, details: { ...details, release_dates: { results: [{ iso_3166_1: "GB", release_dates: [{ certification: "15" }] }] } }, kind: "movie" }, omdb: { Rated: "R" } });
  assert.equal(noLocal.certification, "R", "OMDb (US) before TMDB's UK rating");
  const meta = applyEnrichment({ id: "cbx_1", type: "movie", name: "x" }, record);
  assert.match(meta.description, /طابع العمل: مبني على قصة حقيقية/);
  assert.match(meta.description, /تنبيهات المحتوى: مشاهد دموية/);
  assert.match(meta.description, /التصنيف العمري: 18\+ — \+18: للكبار فقط/);
  assert.deepEqual(meta.app_extras.themes, ["مبني على قصة حقيقية"]);
  assert.equal(meta.app_extras.ageGuide.region, "AE");
});

test("quick line on top: age and themes, once; stored pages get the age explanation", () => {
  const stored = {
    type: "movie",
    description: "القصة\n\n— معلومات إضافية —\nالتصنيف العمري: PG-13\nبلد الإنتاج: x",
    app_extras: { certification: "PG-13", themes: ["سفر عبر الزمن", "انتقام"], warnings: ["مشاهد دموية"] },
  };
  const out = presentMeta(stored);
  assert.match(out.description, /^\u2060\+13 · سفر عبر الزمن · انتقام · تنبيه: مشاهد دموية\n\nالقصة/);
  assert.match(out.description, /التصنيف العمري: PG-13 — \+13: غير مناسب لمن هم دون 13 سنة/);
  assert.equal(out.app_extras.ageGuide.age, 13);
  assert.equal(stored.description.startsWith("القصة"), true, "the stored page is not changed");
  const again = presentMeta(out);
  assert.equal(again.description.match(/\u2060/g).length, 1, "added once");
  const plain = applyAgeAndThemes({ type: "movie", description: "قصة", app_extras: { certification: "G" } });
  assert.equal(plain.description, "قصة", "the age alone is Nuvio's own badge: no quick line");
  assert.equal(plain.app_extras.familyFriendly, true);
});

const ep = (season, episode, rating, more = {}) => ({ id: `tt1:${season}:${episode}`, title: `E${season}.${episode}`, season, episode, rating, ...more });

test("best episodes: top 3 marked, season averages and the best season", () => {
  const videos = [
    ep(1, 1, 7.5), ep(1, 2, 8.0), ep(1, 3, 8.1),
    ep(2, 1, 8.8), ep(2, 2, 9.6, { title: "Ozymandias" }), ep(2, 3, 9.1),
    ep(2, 4, 10, { votes: 1 }), // one vote: left out
    ep(3, 1, 9.9, { upcoming: true }), // not out: left out
    ep(0, 1, 9.8), // special: left out
  ];
  const h = episodeHighlights(videos);
  assert.deepEqual(h.best.map((b) => `${b.season}:${b.episode}`), ["2:2", "2:3", "2:1"]);
  assert.deepEqual(h.seasons, [{ season: 1, average: 7.9, rated: 3 }, { season: 2, average: 9.2, rated: 3 }]);
  const meta = { type: "series", description: "قصة\n\n— معلومات إضافية —\nعدد المواسم: 2\nبلد الإنتاج: x", videos };
  const out = applyEpisodeHighlights({ ...meta });
  assert.equal(out.videos.find((v) => v.id === "tt1:2:2").title, `Ozymandias ${BEST_MARK}`);
  assert.equal(out.videos.find((v) => v.id === "tt1:1:1").title, "E1.1");
  assert.match(out.description, /أفضل الحلقات تقييماً:\n• الموسم 2 الحلقة 2: Ozymandias — 9\.6\/10\n.*\n.*\nمتوسط تقييم المواسم: الموسم 1: 7\.9 · الموسم 2: 9\.2\nأفضل موسم: الموسم 2 \(9\.2\/10\)\nبلد الإنتاج/);
  assert.equal(applyEpisodeHighlights(out).videos.filter((v) => String(v.title).includes(BEST_MARK)).length, 3, "marked once");
});

test("best episodes: not enough ratings, or all equal, says nothing", () => {
  assert.equal(episodeHighlights([ep(1, 1, 8), ep(1, 2, 9)]), null);
  assert.equal(episodeHighlights(Array.from({ length: 8 }, (_, i) => ep(1, i + 1, 8))), null);
  const out = presentMeta({ type: "series", description: "قصة", videos: [ep(1, 1, 8)] });
  assert.equal(out.description, "قصة");
  assert.equal(out.app_extras, undefined);
});

test("awards in Arabic: Oscars, Emmys, totals; the quick line names the award", async () => {
  const { awardsArabic } = await import("../src/highlights.js");
  assert.deepEqual(awardsArabic("Won 2 Oscars. 164 wins & 165 nominations total"), { text: "فاز بجائزتي أوسكار. 164 جائزة و165 ترشيحاً في المجموع", badge: "فاز بجائزتي أوسكار" });
  assert.equal(awardsArabic("Nominated for 1 Oscar. 10 wins & 20 nominations total").badge, "رُشّح لجائزة أوسكار واحدة");
  assert.equal(awardsArabic("Won 16 Primetime Emmys. 152 wins & 263 nominations total").badge, "فاز بـ 16 جائزة إيمي");
  assert.equal(awardsArabic("Won 7 Oscars").text, "فاز بـ 7 جوائز أوسكار");
  assert.deepEqual(awardsArabic("3 wins & 2 nominations"), { text: "3 جوائز وترشيحان في المجموع", badge: null });
  assert.equal(awardsArabic("N/A"), null);
  const stored = {
    type: "movie",
    awards: "Won 2 Oscars. 164 wins & 165 nominations total",
    description: "قصة\n\n— معلومات إضافية —\nتقييم Rotten Tomatoes: 94%\nتقييم Metacritic: 85/100\nالجوائز والترشيحات: Won 2 Oscars. 164 wins & 165 nominations total",
    app_extras: { certification: "PG-13" },
  };
  const out = presentMeta(stored);
  assert.match(out.description, /^\u2060فاز بجائزتي أوسكار · Rotten Tomatoes 94% · Metacritic 85\n\nقصة/);
  assert.match(out.description, /الجوائز والترشيحات: فاز بجائزتي أوسكار\. 164 جائزة و165 ترشيحاً في المجموع$/);
  assert.equal(out.awards, "فاز بجائزتي أوسكار. 164 جائزة و165 ترشيحاً في المجموع");
  assert.equal(presentMeta(out).description, out.description, "applied once");
});

test("finales: last episode of a counted season, last episode of an ended series", async () => {
  const { applyFinales, SEASON_FINALE, SERIES_FINALE } = await import("../src/highlights.js");
  const v = (s, e) => ({ id: `t:${s}:${e}`, title: `E${e}`, season: s, episode: e });
  const meta = {
    type: "series",
    status: "منتهي",
    videos: [v(1, 1), v(1, 2), v(1, 3), v(2, 1), v(2, 2), v(3, 1), v(3, 2), v(3, 3)],
    app_extras: { seasonsInfo: [{ season: 1, episodes: 3, available: 3 }, { season: 2, episodes: 3, available: 2 }, { season: 3, episodes: 2, available: 3 }] },
  };
  const out = applyFinales({ ...meta });
  const t = Object.fromEntries(out.videos.map((x) => [`${x.season}:${x.episode}`, x.title]));
  assert.equal(t["1:3"], `E3 ${SEASON_FINALE}`);
  assert.equal(t["2:2"], "E2", "season 2 finale not on CinemaBox yet");
  assert.equal(t["3:2"], "E2", "CinemaBox numbers season 3 past TMDB's count: no mark");
  const ended = applyFinales({ type: "series", status: "منتهي", videos: [v(1, 1), v(1, 2), v(2, 1), v(2, 2)], app_extras: { seasonsInfo: [{ season: 1, episodes: 2 }, { season: 2, episodes: 2 }] } });
  assert.deepEqual(ended.videos.map((x) => x.title), ["E1", `E2 ${SEASON_FINALE}`, "E1", `E2 ${SERIES_FINALE}`]);
  const running = applyFinales({ type: "series", status: "مستمر", videos: [v(1, 1), v(1, 2)], app_extras: { seasonsInfo: [{ season: 1, episodes: 2 }], nextSeason: { season: 2 } } });
  assert.equal(running.videos[1].title, `E2 ${SEASON_FINALE}`);
  assert.equal(applyFinales(ended).videos.filter((x) => x.title.includes("[")).length, 2, "marked once");
});

// 3.25.0
import { postCredits, postCreditsText, boxOffice, boxOfficeText, applyBoxOffice, applyLongEpisodes, LONG_MARK, externalLinks, applyExternalLinks, applyAgeAndThemes as quick, POST_CREDITS_TAG } from "../src/highlights.js";

test("post-credits scenes from TMDB keywords", () => {
  assert.equal(postCredits([1, 2]), null);
  assert.deepEqual(postCredits([179430]), { during: false, after: true });
  assert.equal(postCreditsText({ during: true, after: true }), "نعم — مشهد أثناء التترات وآخر بعد نهايتها");
  assert.equal(postCreditsText({ during: true, after: false }), "نعم — مشهد أثناء التترات");
  const meta = quick({ type: "movie", description: "قصة", app_extras: { postCredits: { during: false, after: true } } });
  assert.ok(meta.description.split("\n")[0].includes(POST_CREDITS_TAG));
});

test("box office verdict", () => {
  assert.equal(boxOffice(500000, 9e6), null);
  assert.equal(boxOffice(1e8, 0), null);
  assert.equal(boxOffice(185e6, 1008480529).verdict, "نجاح ساحق");
  assert.equal(boxOffice(1e8, 3e8).verdict, "نجاح تجاري");
  assert.equal(boxOffice(1e8, 1.5e8).verdict, "دون نقطة التعادل التقديرية");
  assert.equal(boxOffice(1e8, 4e7).verdict, "خسارة في شباك التذاكر");
  assert.equal(boxOfficeText(boxOffice(1e8, 3e8)), "حصيلة شباك التذاكر: نجاح تجاري — الإيرادات 3 أضعاف الميزانية (التعادل نحو 2.5 ضعف)");
  const description = "قصة\n\n— معلومات إضافية —\nالميزانية: $185,000,000\nالإيرادات العالمية (الإجمالي): $1,008,480,529\nالربح التقديري: $823,480,529 (تقدير)\nتقييم IMDb: 9.1/10";
  const m = applyBoxOffice({ type: "movie", description, app_extras: {} });
  const rows = m.description.split("\n");
  assert.equal(rows[rows.findIndex((l) => l.startsWith("الربح التقديري:")) + 1], "حصيلة شباك التذاكر: نجاح ساحق — الإيرادات 5.5 ضعف الميزانية (التعادل نحو 2.5 ضعف)");
  assert.equal(m.app_extras.boxOffice.ratio, 5.5);
  const none = applyBoxOffice({ type: "movie", description: "الميزانية: غير متاح\nالإيرادات العالمية (الإجمالي): غير متاح", app_extras: {} });
  assert.ok(!none.description.includes("حصيلة"));
});

test("long episodes marked against the usual runtime", () => {
  const videos = Array.from({ length: 8 }, (_, i) => ({ id: `tt1:1:${i + 1}`, season: 1, episode: i + 1, title: `حلقة ${i + 1}`, runtime: i === 7 ? 90 : 45 }));
  videos.push({ id: "tt1:0:1", season: 0, episode: 1, title: "خاصة", runtime: 120 });
  const m = applyLongEpisodes({ type: "series", videos, app_extras: {} });
  assert.equal(m.app_extras.longEpisodes, 1);
  assert.equal(m.app_extras.usualRuntime, 45);
  assert.ok(m.videos[7].title.endsWith(LONG_MARK));
  assert.ok(!m.videos[8].title.includes(LONG_MARK));
  assert.ok(!m.videos[0].title.includes(LONG_MARK));
  const few = applyLongEpisodes({ type: "series", videos: videos.slice(5), app_extras: {} });
  assert.equal(few.app_extras.longEpisodes, undefined);
});

test("pages of the title on IMDb, Letterboxd and Trakt", () => {
  assert.deepEqual(externalLinks({ type: "movie", id: "cbx_1" }), []);
  const movie = externalLinks({ type: "movie", id: "cbx_1", imdb_id: "tt0468569" }).map((l) => l.url);
  assert.deepEqual(movie, [
    "https://www.imdb.com/title/tt0468569/",
    "https://www.imdb.com/title/tt0468569/parentalguide",
    "https://letterboxd.com/imdb/tt0468569/",
    "https://trakt.tv/search/imdb/tt0468569?id_type=movie",
  ]);
  const series = applyExternalLinks({ type: "series", id: "tt0903747", links: [{ name: "x", category: "السلسلة", url: "u" }] });
  assert.equal(series.links.length, 4);
  assert.ok(!series.links.some((l) => l.url.includes("letterboxd")));
  assert.equal(applyExternalLinks(series).links.length, 4);
});

import { pageRatings, combinedScore, criticsVsAudience, titleBadges, anniversary, limitedSeries, applyScores, seasonTrend, applySeasonTrend } from "../src/highlights.js";

const block = "قصة\n\n— معلومات إضافية —\nتقييم IMDb: 9.1/10 (3,258,325 صوت)\nتقييم TMDB: 8.5/10 (37,597 صوت)\nتقييم Rotten Tomatoes: 94%\nتقييم Metacritic: 85/100\nالتصنيف العمري: PG-13";

test("combined score and critics against the audience", () => {
  const r = pageRatings(block);
  assert.deepEqual(r, { imdb: 9.1, imdbVotes: 3258325, tmdb: 8.5, tmdbVotes: 37597, rt: 94, mc: 85 });
  assert.deepEqual(combinedScore(r), { score: 89, sources: 4 });
  assert.equal(combinedScore({ imdb: 7, imdbVotes: 10, tmdb: 9, tmdbVotes: 3, rt: null, mc: null }), null);
  assert.equal(criticsVsAudience(r).text, "النقاد والجمهور متفقون");
  assert.equal(criticsVsAudience({ imdb: 6, rt: null, mc: 85 }).text, "النقاد أحبّوه أكثر من الجمهور");
  assert.equal(criticsVsAudience({ imdb: 8, rt: 40, mc: null }).text, "الجمهور أحبّه أكثر من النقاد");
  assert.equal(criticsVsAudience({ imdb: 8, rt: null, mc: null }), null);
});

test("badges, anniversary and limited series", () => {
  const now = Date.UTC(2026, 11, 11);
  assert.deepEqual(titleBadges({ imdb: 8.6, imdbVotes: 2e6 }, "1994-09-23", now), ["من الكلاسيكيات"]);
  assert.deepEqual(titleBadges({ imdb: 7.8, imdbVotes: 9000 }, "2019-01-01", now), ["جوهرة مخفية"]);
  assert.deepEqual(titleBadges({ imdb: 9.1, imdbVotes: 3e6 }, "2008-07-16", now), ["من الأعلى تقييماً عالمياً"]);
  assert.deepEqual(titleBadges({ imdb: 6, imdbVotes: 500 }, "2008-07-16", now), []);
  assert.deepEqual(anniversary("2008-12-14T00:00:00.000Z", now), { years: 18, date: "2008-12-14", today: false });
  assert.equal(anniversary("2008-12-11", now).today, true);
  assert.equal(anniversary("2008-07-16", now), null);
  assert.equal(anniversary("2026-12-11", now), null);
  assert.deepEqual(limitedSeries({ type: "series", status: "منتهي", app_extras: { seasonsInfo: [{ season: 1, episodes: 6 }] } }), { episodes: 6 });
  assert.equal(limitedSeries({ type: "series", status: "مستمر", app_extras: { seasonsInfo: [{ season: 1, episodes: 6 }] } }), null);
  assert.equal(limitedSeries({ type: "series", status: "منتهي", app_extras: { seasonsInfo: [{ season: 1, episodes: 6 }, { season: 2, episodes: 6 }] } }), null);
});

test("scores lines after the ratings and badges in the quick line", () => {
  const meta = applyScores({ type: "movie", released: "2008-07-16", description: block, app_extras: {} }, Date.UTC(2026, 6, 14));
  const rows = meta.description.split("\n");
  const at = rows.indexOf("تقييم Metacritic: 85/100");
  assert.equal(rows[at + 1], "التقييم المجمّع: 89/100 (متوسط 4 مصادر تقييم)");
  assert.equal(rows[at + 2], "رأي النقاد مقابل الجمهور: النقاد والجمهور متفقون");
  assert.equal(rows[at + 3], "أوسمة العمل: من الأعلى تقييماً عالمياً");
  assert.equal(rows[at + 4], "ذكرى الإصدار: هذا الأسبوع يكمل 18 عاماً على صدوره (2008-07-16)");
  assert.deepEqual(meta.app_extras.quickTags, ["من الأعلى تقييماً عالمياً", "الذكرى 18 لصدوره"]);
  const once = applyScores(meta);
  assert.equal(once.description.split("التقييم المجمّع").length, 2);
});

test("season trend", () => {
  const s = (...a) => a.map((average, i) => ({ season: i + 1, average }));
  assert.equal(seasonTrend(s(8.4, 8.4)), null);
  assert.equal(seasonTrend(s(8.4, 8.4, 8.9)), "يتحسن مع المواسم (من 8.4 إلى 8.9)");
  assert.equal(seasonTrend(s(9, 8.5, 7.9)), "يتراجع في المواسم الأخيرة (من 9 إلى 7.9)");
  assert.equal(seasonTrend(s(8, 8.9, 8.1)), "يبلغ ذروته في الموسم 2 (8.9)");
  assert.equal(seasonTrend(s(8, 8.1, 8.2)), "مستوى ثابت في كل المواسم");
  const meta = applySeasonTrend({ type: "series", description: "أفضل موسم: الموسم 3 (8.9/10)\nبلد الإنتاج: x", app_extras: { seasonRatings: s(8.4, 8.4, 8.9) } });
  assert.equal(meta.description.split("\n")[1], "مسار المسلسل: يتحسن مع المواسم (من 8.4 إلى 8.9)");
});
