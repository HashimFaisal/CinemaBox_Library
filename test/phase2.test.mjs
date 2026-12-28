// Identity registry, Phase 2: composite titles (Turkish "Original-Arabic"),
// copy rank (original > Arabic-only title > dubbed copy), registry.needsLink,
// the backfill step and the admin options of /_cbx/enrich.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claimXref, copyRank } from "../src/ids.js";
import { LINKER_VERSION, normalizeName, titleParts, titlePlan } from "../src/linker.js";
import { lookupList } from "../src/catindex.js";
import { memoryStore } from "../src/store.js";

test("titleParts: CinemaBox title formats seen in the live catalogs", () => {
  const p = (t) => {
    const r = titleParts(t);
    return { base: r.base, latin: r.latin, arabic: r.arabic, pair: r.pair };
  };
  assert.deepEqual(p("Çiçekçi Kız-بائعة الزهور"), { base: "Çiçekçi Kız-بائعة الزهور", latin: "Çiçekçi Kız", arabic: "بائعة الزهور", pair: null });
  assert.equal(p("Sevdam Karadeniz- حبي البحر الاسود").latin, "Sevdam Karadeniz");
  assert.equal(p("Ömür Usta - المعلمة اومور").latin, "Ömür Usta");
  assert.equal(p("Gelin العروس").latin, "Gelin", "no separator");
  assert.equal(p("Two Worlds One Wish - عالمان: أمنية واحدة").latin, "Two Worlds One Wish");
  assert.equal(p("عشقي البحر الاسود مدبلج").base, "عشقي البحر الاسود", "dubbed suffix removed");
  assert.equal(p("Frozen (مدبلج)").base, "Frozen");
  assert.deepEqual(p("Mr Dread - Dehset Bey").pair, ["Mr Dread", "Dehset Bey"]);
  // Never split:
  for (const t of ["Spider-Man", "X-Men: Apex", "Dead-End Job", "Thirty-Six Stratagems: Slay", "Avengers: Endgame", "الكلاب السبعة", "باب الحارة 9", "D.I.S.C.O.", "الانكسار-اذا خسر الملك مدبلج"]) {
    const r = p(t);
    assert.equal(r.latin, null, t);
    assert.equal(r.pair, null, t);
  }
});

test("titlePlan: a composite title needs its original part, never the Arabic part alone", () => {
  const plan = titlePlan("Gelin العروس");
  assert.deepEqual(plan.searches.map((s) => `${s.lang}:${s.q}`), ["en-US:Gelin العروس", "ar:Gelin العروس", "en-US:Gelin", "ar:العروس"]);
  assert.equal(plan.match(new Set(["gelin"])), "original");
  assert.equal(plan.match(new Set(["العروس"])), null, "generic Arabic translation alone is not enough");
  const pair = titlePlan("Mr Dread - Dehset Bey");
  assert.equal(pair.match(new Set(["mr dread", "dehset bey"])), "pair");
  assert.equal(pair.match(new Set(["mr dread"])), null, "one part of a pair is not enough");
  assert.equal(normalizeName("Çiçekçi Kız"), normalizeName("Cicekci Kiz"), "Turkish dotless i");
});

test("copy rank: original 0, Arabic-only title of a foreign work 1, dubbed 2", () => {
  assert.equal(copyRank("Çiçekçi Kız-بائعة الزهور", "tr"), 0);
  assert.equal(copyRank("بائعة الزهور", "tr"), 1);
  assert.equal(copyRank("بائعة الزهور", null), 0, "language unknown: as before");
  assert.equal(copyRank("الكلاب السبعة", "ar"), 0, "Arabic work under its Arabic title");
  assert.equal(copyRank("بائعة الزهور مدبلج", "tr"), 2);
});

test("store backend: the original takes an id from an Arabic-only copy, which takes it from a dubbed copy", async () => {
  const store = memoryStore();
  const key = "xref:imdb:tt48685065";
  assert.equal(await claimXref(store, key, { cbx: 3, type: "series", dubbed: true }), true, "3.0.0 dubbed owner");
  assert.equal(await claimXref(store, key, { cbx: 2, type: "series", dubbed: 1 }), true, "Arabic-only beats dubbed");
  assert.equal(await claimXref(store, key, { cbx: 3, type: "series", dubbed: 2 }), false);
  assert.equal(await claimXref(store, key, { cbx: 1, type: "series" }), true, "original beats Arabic-only");
  assert.equal(await claimXref(store, key, { cbx: 2, type: "series", dubbed: 1 }), false);
});

