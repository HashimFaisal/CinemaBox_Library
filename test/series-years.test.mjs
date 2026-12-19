// Years a series ran, under its name on the card and the details page:
// "2020 - 2026" (ended), "2020 - مستمر" (still running), "2020" (one year).
import { test } from "node:test";
import assert from "node:assert/strict";
import { seriesYears, ONGOING_STATUS } from "../src/text.js";
import { resetSearchData, seriesSpan, useAssets, SPAN_SHARDS } from "../src/searchdata.js";
import { applyFilledYears, applySeriesYears } from "../src/catalogs.js";
import { spanOf } from "../scripts/build-search-data.mjs";
import { applyEnrichment } from "../src/enrich-meta.js";

function fakeAssets(files) {
  const calls = [];
  return {
    calls,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      calls.push(path);
      return path in files ? Response.json(files[path]) : new Response("not found", { status: 404 });
    },
  };
}

test("series years: ended, ongoing, one year", () => {
  assert.equal(seriesYears(2020, 2026, false), "2020 - 2026");
  assert.equal(seriesYears(2020, 2026, true), "2020 - مستمر");
  assert.equal(seriesYears(2020, 2020, false), "2020");
  assert.equal(seriesYears(2020, null, false), "2020");
  assert.equal(seriesYears(2020, 2018, false), "2020");
  assert.equal(seriesYears(null, 2020, false), null);
  assert.ok(ONGOING_STATUS.has("Returning Series") && !ONGOING_STATUS.has("Ended"));
});

test("series years: TMDB details to [first, last, ongoing]", () => {
  assert.deepEqual(spanOf({ first_air_date: "2008-01-20", last_air_date: "2013-09-29", status: "Ended" }), [2008, 2013, 0]);
  assert.deepEqual(spanOf({ first_air_date: "2020-05-01", last_air_date: "2026-03-01", status: "Returning Series" }), [2020, 2026, 1]);
  assert.deepEqual(spanOf({ first_air_date: "2019-02-01", last_air_date: "2019-04-01", status: "Canceled" }), [2019, 2019, 0]);
  assert.equal(spanOf({ status: "Planned" }), null);
});

test("series years: cards read the daily spans, movies and unknown series untouched", async () => {
  resetSearchData();
  const files = {};
  for (let n = 0; n < SPAN_SHARDS; n++) files[`/sd/spans/${n}.json`] = {};
  files[`/sd/spans/${101 % SPAN_SHARDS}.json`][101] = [2020, 2026, 0];
  files[`/sd/spans/${102 % SPAN_SHARDS}.json`][102] = [2020, 2026, 1];
  files[`/sd/spans/${103 % SPAN_SHARDS}.json`][103] = [2021, 2021, 0];
  const assets = fakeAssets(files);
  useAssets(assets);
  const metas = [
    { id: "cbx_101", type: "series", releaseInfo: "2020" },
    { id: "cbx_102", type: "series", releaseInfo: "2020" },
    { id: "cbx_103", type: "series", releaseInfo: "2021" },
    { id: "cbx_104", type: "series", releaseInfo: "2019" },
    { id: "cbx_101", type: "movie", releaseInfo: "2020" },
  ];
  await applySeriesYears(metas);
  assert.deepEqual(metas.map((m) => m.releaseInfo), ["2020 - 2026", "2020 - مستمر", "2021", "2019", "2020"]);
  assert.equal(await seriesSpan(101).then((s) => s[0]), 2020);
  // one fetch per shard, however many cards read it
  assert.equal(new Set(assets.calls).size, assets.calls.length);
  useAssets(null);
  resetSearchData();
});

test("series years: no data keeps the first year", async () => {
  resetSearchData();
  useAssets(null);
  const metas = [{ id: "cbx_101", type: "series", releaseInfo: "2020" }];
  await applySeriesYears(metas);
  assert.equal(metas[0].releaseInfo, "2020");
});

test("series years: details page from the TMDB record", () => {
  const base = { type: "series", released: "2020-05-01" };
  const page = (r) => applyEnrichment({ id: "tt1", type: "series", name: "x" }, { ...base, ...r }).releaseInfo;
  assert.equal(page({ lastAirDate: "2026-03-01", status: "Ended" }), "2020 - 2026");
  assert.equal(page({ lastAirDate: "2026-03-01", status: "Returning Series" }), "2020 - مستمر");
  assert.equal(page({ lastAirDate: "2026-03-01", status: "In Production" }), "2020 - مستمر");
  assert.equal(page({ lastAirDate: "2020-09-01", status: "Ended" }), "2020");
});

test("series by year: a card keeps the year it is listed under when its run does not include it (3.47.1)", async () => {
  resetSearchData();
  const files = {};
  for (let n = 0; n < SPAN_SHARDS; n++) files[`/sd/spans/${n}.json`] = {};
  files[`/sd/spans/${201 % SPAN_SHARDS}.json`][201] = [2019, 2019, 0];
  files[`/sd/spans/${202 % SPAN_SHARDS}.json`][202] = [2013, 2017, 0];
  files[`/sd/spans/${203 % SPAN_SHARDS}.json`][203] = [2021, 2023, 1];
  useAssets(fakeAssets(files));
  const metas = [
    { id: "cbx_201", type: "series", releaseInfo: "2018" },
    { id: "cbx_202", type: "series", releaseInfo: "2017" },
    { id: "cbx_203", type: "series", releaseInfo: "2024" },
  ];
  await applySeriesYears(metas, { year: 2018, now: new Date("2026-12-19") });
  assert.equal(metas[0].releaseInfo, "2018");
  const m2 = [{ id: "cbx_202", type: "series", releaseInfo: "2017" }, { id: "cbx_203", type: "series", releaseInfo: "2024" }];
  await applySeriesYears(m2, { year: 2017, now: new Date("2026-12-19") });
  assert.equal(m2[0].releaseInfo, "2013 - 2017");
  const m3 = [{ id: "cbx_203", type: "series", releaseInfo: "2024" }];
  await applySeriesYears(m3, { year: 2024, now: new Date("2026-12-19") });
  assert.equal(m3[0].releaseInfo, "2021 - مستمر", "an ongoing series still runs in 2024");
  resetSearchData();
});

test("cards without a CinemaBox year read the TMDB year of the deployed data (3.47.1)", async () => {
  resetSearchData();
  useAssets(fakeAssets({ "/sd/years.json": { movie: { 301: 2016 }, series: {} } }));
  const metas = [
    { id: "cbx_301", type: "movie" },
    { id: "cbx_302", type: "movie" },
    { id: "cbx_303", type: "movie", releaseInfo: "2020" },
  ];
  await applyFilledYears(metas);
  assert.deepEqual(metas.map((m) => m.releaseInfo), ["2016", undefined, "2020"]);
  resetSearchData();
});
