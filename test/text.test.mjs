import { test } from "node:test";
import assert from "node:assert/strict";
import { ltr, isLtrText } from "../src/text.js";
import { applyEnrichment } from "../src/enrich-meta.js";

const LRE = "\u202A";
const PDF = "\u202C";

test("English text is marked left-to-right line by line, Arabic text unchanged", () => {
  assert.equal(ltr("A man (Tom) returns home."), `${LRE}A man (Tom) returns home.${PDF}`);
  assert.equal(ltr("First line.\n\nSecond line."), `${LRE}First line.${PDF}\n\n${LRE}Second line.${PDF}`);
  assert.equal(ltr("رجل يعود إلى بيته."), "رجل يعود إلى بيته.");
  assert.equal(ltr("فيلم Batman الجديد"), "فيلم Batman الجديد", "mixed text keeps its direction");
  assert.equal(ltr("2024"), "2024", "no letters: unchanged");
  assert.equal(ltr(""), "");
  assert.equal(ltr(null), null);
  const once = ltr("Hello.");
  assert.equal(ltr(once), once, "never wrapped twice");
  assert.equal(isLtrText("Hello"), true);
  assert.equal(isLtrText("مرحبا Hello"), false);
});

test("English overview from the enrichment shows left-to-right; Arabic info block unchanged", () => {
  const meta = { id: "cbx_1", type: "movie", name: "x", description: "" };
  const record = {
    type: "movie",
    titles: { ar: "الفيلم", en: "The Movie: Part 1" },
    overview: "A pilot (Brad Pitt) returns.",
    overviewLang: "en",
    tagline: "Speed. Faster.",
    ids: { tmdb: 1 },
  };
  const m = applyEnrichment(meta, record);
  const [story, block] = m.description.split("\n\n");
  assert.equal(story, `${LRE}A pilot (Brad Pitt) returns.${PDF}`);
  assert.match(block, /^— معلومات إضافية —/);
  assert.ok(m.description.includes(`الاسم بالإنجليزية: ${LRE}The Movie: Part 1${PDF}`));
  assert.ok(m.description.includes(`الشعار: ${LRE}Speed. Faster.${PDF}`));
  assert.equal(m.name, "الفيلم", "names are never marked");
});

test("Arabic overview is sent unchanged", () => {
  const m = applyEnrichment({ id: "cbx_2", type: "movie", name: "x" }, { type: "movie", titles: { ar: "ف" }, overview: "قصة الفيلم.", ids: { tmdb: 2 } });
  assert.ok(m.description.startsWith("قصة الفيلم."));
});
