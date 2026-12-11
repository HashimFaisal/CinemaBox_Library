// "قائمتي" (src/mylist.js) and the release calendar (src/calendar.js), 3.31.0.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon, buildManifest } from "../src/addon.js";
import { memoryStore } from "../src/store.js";
import { configSegment, normalizeConfig, parseConfigSegment } from "../src/userconfig.js";
import { MY_MAX, myCatalogId, normalizeMyList, parseMyCatalogId } from "../src/mylist.js";
import { calendarDays, calendarEntry } from "../src/calendar.js";
import { findCatalog } from "../src/catalogs.js";

test("my list: tokens, limits and catalog ids", () => {
  assert.deepEqual(normalizeMyList("m12-s34-m12-x9-s0"), [{ type: "movie", id: 12 }, { type: "series", id: 34 }]);
  assert.equal(normalizeMyList(Array.from({ length: 150 }, (_, i) => `m${i + 1}`)).length, MY_MAX);
  const id = myCatalogId([{ type: "movie", id: 5 }, { type: "series", id: 7 }]);
  assert.equal(id, "cbx-my-m5-s7");
  assert.deepEqual(parseMyCatalogId(id), [{ type: "movie", id: 5 }, { type: "series", id: 7 }]);
  assert.equal(parseMyCatalogId("cbx-my-"), null);
  assert.equal(parseMyCatalogId("cbx-trending"), null);
  assert.equal(findCatalog("movie", id).kind, "mylist");
  assert.equal(findCatalog("series", id), null);
});

test("my list: config round trip and manifest row after tonight", () => {
  const cfg = normalizeConfig({ my: "m5-s7" });
  assert.deepEqual(cfg.myList, [{ type: "movie", id: 5 }, { type: "series", id: 7 }]);
  assert.deepEqual(parseConfigSegment(configSegment(cfg)).myList, cfg.myList);
  assert.equal(configSegment(normalizeConfig({})), "cfg_e30");
  const m = buildManifest("https://x.test", { config: cfg });
  assert.equal(m.catalogs[0].id, "cbx-tonight");
  assert.equal(m.catalogs[1].id, "cbx-my-m5-s7");
  assert.equal(m.catalogs[1].name, "قائمتي");
  const en = buildManifest("https://x.test", { config: normalizeConfig({ my: "m5", ln: "en" }) });
  assert.equal(en.catalogs[1].name, "My List");
  assert.ok(!buildManifest("https://x.test").catalogs.some((c) => c.id.startsWith("cbx-my-")));
});

test("my list: catalog answers the saved titles in order", async () => {
  const details = { 5: { type: "MOVIE", title: "Five" }, 7: { type: "SERIES", title: "Seven" } };
  const fetchImpl = async (url) => {
    const m = /shows\/shows\/dynamic\/(\d+)$/.exec(String(url));
    const d = m && details[m[1]];
    if (!d) return new Response(JSON.stringify({ message: "show not exist" }), { status: 400 });
    return new Response(JSON.stringify({ post_info: { id: Number(m[1]), type: d.type, title: d.title, release_date: "0" }, sections: [] }), { status: 200 });
  };
  let addon;
  addon = createAddon({ fetchImpl, store: memoryStore(), selfFetch: (req) => addon.handle(req) });
  const res = await addon.handle(new Request("https://x.dev/catalog/movie/cbx-my-s7-m5.json"));
  assert.equal(res.status, 200);
  const { metas } = await res.json();
  assert.deepEqual(metas.map((x) => [x.id, x.type]), [["cbx_7", "series"], ["cbx_5", "movie"]]);
});

test("calendar: next episode, last aired, window and grouping", () => {
  const now = Date.UTC(2026, 11, 11, 12);
  const meta = { id: "cbx_1", name: "مسلسل", poster: "p.jpg" };
  const next = calendarEntry(meta, { nextEpisode: { season: 2, episode: 1, airDate: "2026-12-14", name: "الحلقة 1" }, titles: { en: "Show" }, networks: ["Netflix"] }, now);
  assert.equal(next.date, "2026-12-14");
  assert.equal(next.upcoming, true);
  assert.equal(next.premiere, true);
  assert.equal(next.network, "Netflix");
  assert.equal(next.name, "مسلسل");
  assert.equal(next.en, "Show");
  const last = calendarEntry({ id: "cbx_2", name: "ب" }, { lastAirDate: "2026-12-08", status: "Ended", episodes: { 3: [{ e: 9, airDate: "2026-12-01" }, { e: 10, airDate: "2026-12-08", name: "النهاية" }] } }, now);
  assert.deepEqual([last.season, last.episode, last.episodeName, last.upcoming, last.finale], [3, 10, "النهاية", false, true]);
  assert.equal(calendarEntry(meta, { nextEpisode: { airDate: "2027-03-01" }, lastAirDate: "2026-10-01" }, now), null);
  assert.equal(calendarEntry(meta, null, now), null);
  const out = calendarDays([last, next, null, { ...next }], now);
  assert.equal(out.today, "2026-12-11");
  assert.deepEqual(out.days.map((d) => [d.date, d.items.length]), [["2026-12-08", 1], ["2026-12-14", 1]]);
});
