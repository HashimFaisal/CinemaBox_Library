import test from "node:test";
import assert from "node:assert/strict";
import { buildManifest } from "../src/addon.js";
import { configSegment, normalizeConfig, parseConfigSegment } from "../src/userconfig.js";
import { rowGenreLabels, ROW_ALL_EN } from "../src/config.js";
import { catalogNameEn, EN_DESCRIPTION } from "../src/i18n.js";
import { choiceOfLabel, reasonOfEn, TONIGHT_OPTIONS_EN, MOODS, TIMES, COMPANY, tonightAnswer } from "../src/tonight.js";

test("i18n: ln config round-trip", () => {
  const seg = configSegment(normalizeConfig({ ln: "en" }));
  assert.equal(seg, "cfg_eyJsbiI6ImVuIn0");
  assert.equal(parseConfigSegment(seg).lang, "en");
  assert.equal(normalizeConfig({}).lang, "ar");
});

test("i18n: English manifest names and genres", () => {
  const ar = buildManifest("https://x.test", { imdb: true });
  const en = buildManifest("https://x.test", { imdb: true, config: normalizeConfig({ ln: "en" }) });
  assert.equal(en.description, EN_DESCRIPTION);
  assert.equal(en.catalogs.length, ar.catalogs.length);
  const named = en.catalogs.filter((c) => catalogNameEn(c));
  assert.ok(named.length > 10);
  for (const c of named) assert.ok(!/[\u0600-\u06FF]/.test(c.name), c.name);
  const genres = en.catalogs.flatMap((c) => (c.extra || []).filter((e) => e.name === "genre").flatMap((e) => e.options));
  assert.ok(genres.includes(ROW_ALL_EN) || genres.length > 0);
  assert.ok(rowGenreLabels("movie", "en").includes("Action"));
  assert.ok(!rowGenreLabels("movie", "ar").includes("Action"));
});

test("i18n: tonight English options parse back", () => {
  assert.ok(TONIGHT_OPTIONS_EN.length > 0);
  for (const l of TONIGHT_OPTIONS_EN) assert.ok(choiceOfLabel(l), l);
});

test("i18n: tonight English reason and app links", () => {
  const it = { t: "m", c: 5, n: "عمل", en: "Work", l: "en", g: ["comedy"], r: 110, a: 13, i: 7.8, v: 100000, q: 7.6 };
  const choice = { mood: MOODS[0], time: TIMES.find((t) => t.id === "2h"), company: COMPANY[0] };
  const r = reasonOfEn(it, choice, { genres: ["comedy"] });
  assert.ok(typeof r === "string" && r.length > 10 && !/[\u0600-\u06FF]/.test(r), r);
  const ans = tonightAnswer([it], { mood: "any", time: "2h", with: "alone" });
  assert.ok(ans.pick);
  assert.equal(ans.pick.app, "nuvio://detail/movie/cbx_5");
  assert.ok(ans.pick.reasonEn && !/[\u0600-\u06FF]/.test(ans.pick.reasonEn));
  assert.deepEqual(ans.pick.genresEn, ["Comedy"]);
});
