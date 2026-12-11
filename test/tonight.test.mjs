import test from "node:test";
import assert from "node:assert/strict";
import {
  allowedTitle, choiceLabel, choiceOfLabel, COMPANY, dayKey, duration, genreKeys, MOODS, parseChoice,
  pickTonight, rankTitles, reasonOf, scoreTitle, TIMES, TONIGHT_OPTIONS, tonightAnswer,
} from "../src/tonight.js";
import { poolItem } from "../scripts/build-tonight.mjs";
import { buildManifest } from "../src/addon.js";
import { HOME_CATALOGS } from "../src/config.js";

const T = (o) => ({ t: "m", c: 1, n: "عمل", l: "en", g: [], r: 110, a: 13, w: 0, i: 7.5, v: 100000, q: 7.4, ...o });
const POOL = [
  T({ c: 1, n: "كوميديا", g: ["comedy"], r: 110, i: 7.8 }),
  T({ c: 2, n: "رعب", g: ["horror", "thriller"], r: 95, a: 18, w: 1 }),
  T({ c: 3, n: "أكشن", g: ["action", "adventure"], r: 150 }),
  T({ c: 4, n: "عائلي", g: ["family", "comedy", "adventure"], r: 100, a: 7 }),
  T({ c: 5, t: "s", n: "مسلسل", g: ["comedy"], r: 25, e: 60 }),
  T({ c: 6, t: "s", n: "قصير", g: ["thriller", "mystery"], r: 45, e: 4 }),
  T({ c: 7, n: "عربي", g: ["comedy"], l: "ar", i: 9, q: 9 }),
  T({ c: 8, n: "كوري", g: ["comedy"], l: "ko", i: 9, q: 9 }),
  T({ c: 9, n: "أنيميشن", g: ["animation", "comedy", "family"], a: 0, i: 9, q: 9 }),
  T({ c: 10, n: "هندي", g: ["action"], l: "hi", r: 160, i: 9, q: 9 }),
  T({ c: 11, n: "تركي", t: "s", g: ["drama", "romance"], l: "tr", r: 50 }),
];
const C = (mood, time, company) => ({ mood: MOODS.find((m) => m.id === mood), time: TIMES.find((t) => t.id === time), company: COMPANY.find((c) => c.id === company) });

test("tonight: genres of TMDB (Arabic and English) to keys", () => {
  assert.deepEqual(genreKeys(["كوميديا", "دراما"]), ["comedy", "drama"]);
  assert.deepEqual(genreKeys(["Action & Adventure", "Sci-Fi & Fantasy"]).sort(), ["action", "adventure", "fantasy", "scifi"]);
  assert.deepEqual(genreKeys(["خيال علمي"]), ["scifi"]);
  assert.deepEqual(genreKeys(["رسوم متحركة", "أطفال"]), ["animation", "kids"]);
});

test("tonight: Arabic durations", () => {
  assert.equal(duration(110), "ساعة و50 دقيقة");
  assert.equal(duration(120), "ساعتان");
  assert.equal(duration(45), "45 دقيقة");
  assert.equal(duration(125), "ساعتان و5 دقائق");
  assert.equal(duration(185), "3 ساعات و5 دقائق");
  assert.equal(duration(181), "3 ساعات ودقيقة واحدة");
});

test("tonight: foreign titles only (no Arabic, Asian, Turkish, Indian, anime or animation)", () => {
  for (const c of [7, 8, 9, 10, 11]) assert.equal(allowedTitle(POOL.find((x) => x.c === c)), false, String(c));
  assert.equal(allowedTitle(T({ l: undefined })), false);
  assert.equal(allowedTitle(T({ l: "fr" })), true);
  for (const mood of MOODS) for (const time of TIMES) for (const company of COMPANY) {
    for (const r of rankTitles(POOL, { mood, time, company })) assert.ok(![7, 8, 9, 10, 11].includes(r.it.c));
  }
});

test("tonight: laugh, 2 hours -> the 1h50 comedy, with the reason", () => {
  const top = rankTitles(POOL.filter((x) => x.c !== 4), C("happy", "2h", "alone"));
  assert.equal(top[0].it.c, 1);
  const reason = reasonOf(top[0].it, C("happy", "2h", "alone"), top[0].fit);
  assert.match(reason, /^لأن عندك ساعتين وتريد أن تضحك، هذا فيلم كوميدي مدته ساعة و50 دقيقة\./);
  assert.match(reason, /7\.8 على IMDb/);
});

test("tonight: time, company and mood rules", () => {
  // A 2h30 film never for 2 hours; fine for 3.
  assert.equal(scoreTitle(POOL[2], C("action", "2h", "alone")), null);
  assert.ok(scoreTitle(POOL[2], C("action", "3h", "alone")));
  // Family: no horror / warnings / +13; the family comedy is first.
  assert.equal(scoreTitle(POOL[1], C("bored", "2h", "family")), null);
  assert.equal(scoreTitle(POOL[0], C("happy", "2h", "family")), null);
  const fam = rankTitles(POOL, C("happy", "2h", "family"));
  assert.equal(fam[0].it.c, 4);
  assert.match(reasonOf(fam[0].it, C("happy", "2h", "family"), fam[0].fit), /مع العائلة، .*ومناسب للعائلة \(\+7\)/);
  // Sad: nothing dark.
  assert.equal(scoreTitle(POOL[1], C("sad", "2h", "alone")), null);
  // 1 hour: series episodes; a short series is watched whole.
  const hour = rankTitles(POOL, C("bored", "1h", "alone"));
  assert.ok(hour.every((r) => r.it.t === "s"));
  const eps = rankTitles(POOL, C("happy", "1h", "alone"));
  assert.match(reasonOf(eps[0].it, C("happy", "1h", "alone"), eps[0].fit), /مدة حلقته 25 دقيقة، ويكفي وقتك لمشاهدة حلقتين الليلة/);
  const whole = rankTitles(POOL, C("bored", "3h", "alone")).find((r) => r.it.c === 6);
  assert.match(reasonOf(whole.it, C("bored", "3h", "alone"), whole.fit), /تشاهده كاملاً الليلة \(4 حلقات، 3 ساعات\)/);
});

test("tonight: one pick per day, n gives another one", () => {
  const items = Array.from({ length: 30 }, (_, i) => T({ c: 100 + i, g: ["comedy"], r: 100 + (i % 15), q: 7 + i / 100 }));
  const now = new Date("2026-12-11T18:00:00Z");
  const a = pickTonight(items, C("happy", "2h", "alone"), { now });
  assert.equal(pickTonight(items, C("happy", "2h", "alone"), { now }).item.c, a.item.c);
  assert.notEqual(pickTonight(items, C("happy", "2h", "alone"), { now, n: 1 }).item.c, a.item.c);
  assert.equal(dayKey(new Date("2026-12-11T21:30:00Z")), "2026-12-12");
  assert.equal(pickTonight([], C("happy", "2h", "alone")), null);
});

test("tonight: catalog options and API answer", () => {
  assert.equal(TONIGHT_OPTIONS.length, 36);
  assert.equal(choiceLabel(C("happy", "2h", "family")), "أريد أن أضحك · ساعتان · مع العائلة");
  assert.equal(choiceOfLabel("أريد أن أضحك · ساعتان · مع العائلة").company.id, "family");
  assert.equal(choiceOfLabel("الكل"), null);
  assert.equal(parseChoice({}).time.id, "2h");
  const ans = tonightAnswer(POOL, { mood: "happy", time: "2h", with: "alone" });
  assert.equal(ans.pick.page, `/title.html?type=${ans.pick.type}&id=${ans.pick.id}`);
  assert.match(ans.pick.id, /^cbx_\d+$/);
  assert.ok(ans.pick.reason.startsWith("لأن عندك ساعتين"));
});

test("tonight: first home row, then Netflix and Shahid", () => {
  assert.deepEqual(HOME_CATALOGS.slice(0, 3).map((c) => c.id), ["cbx-tonight", "cbx-on-netflix", "cbx-on-shahid"]);
  const m = buildManifest("https://x.test", { imdb: true });
  assert.deepEqual(m.catalogs.slice(0, 3).map((c) => c.id), ["cbx-tonight", "cbx-on-netflix", "cbx-on-shahid"]);
  const t = m.catalogs[0];
  assert.equal(t.name, "ماذا أشاهد الليلة؟");
  assert.deepEqual(t.extra.map((e) => e.name), ["genre", "skip"]);
  assert.equal(t.extra[0].isRequired, false);
  assert.equal(t.extra[0].options.length, 36);
});

test("tonight: pool item from an enrichment record", () => {
  const rec = { titles: { ar: "فيلم", en: "Film" }, genres: ["كوميديا"], runtime: 101, certification: "PG-13", keywords: [], originalLanguageCode: "en", year: 2020, poster: "https://image.tmdb.org/t/p/w500/a.jpg" };
  const it = poolItem(rec, { type: "movie", cbx: 9, score: 7.3, rating: { value: 7.5, votes: 9000 } });
  assert.deepEqual([it.t, it.c, it.l, it.r, it.a, it.p, it.g[0]], ["m", 9, "en", 101, 13, "/a.jpg", "comedy"]);
  assert.equal(poolItem({ ...rec, originalLanguageCode: "ar" }, { type: "movie", cbx: 9, score: 7, rating: { value: 7, votes: 9000 } }), null);
  assert.equal(poolItem({ ...rec, genres: ["رسوم متحركة", "كوميديا"] }, { type: "movie", cbx: 9, score: 7, rating: { value: 7, votes: 9000 } }), null);
});
