// Season ledger (3.34.0): seasons verified once are kept for good in D1,
// CinemaBox's own list read in Iraq is exact, and empty series pages are
// never kept as finished pages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";
import { createSeasonLedger } from "../src/seasonledger.js";
import { discoverSeasons, knownSeasons, reportSeasons, seasonsKey } from "../src/seasons.js";
import { memoryStore } from "../src/store.js";
import { freshFor, META_STORE } from "../src/metastore.js";
import { hasPlayable } from "../src/addon.js";
import { iraqiList, seasonCards } from "../scripts/iraq-season-sync.mjs";

if (!hasSqlite) throw new Error("D1 tests require Node.js 22.13+ with node:sqlite enabled");

// CinemaBox outside Iraq: /shows/dynamic/{show}?season_id={id} answers with
// that season only when it belongs to the show; any other id falls back to
// the current (first) season. No season list is ever returned.
function fakeClient(shows, budget = 44) {
  let used = 0;
  const calls = [];
  const owner = new Map();
  for (const [show, seasons] of Object.entries(shows)) for (const s of seasons) owner.set(s.id, { show: Number(show), ...s });
  return {
    calls,
    remaining: () => Math.max(0, budget - used),
    async detailsSeason(showId, seasonId) {
      used++;
      calls.push(seasonId);
      const own = owner.get(Number(seasonId));
      const first = shows[showId][0];
      const s = own && own.show === Number(showId) ? own : first;
      return { post_info: { id: Number(showId), current_season_id: s.id, season_number: s.number, image: "" }, sections: [] };
    },
  };
}
const details = (showId, current, number = 1) => ({ post_info: { id: showId, current_season_id: current, season_number: number }, sections: [] });

// القبيحة (cbx_40446): season 2 was uploaded months after season 1, its id
// 1292 ids away. Probing around season 1 cannot reach it.
const UGLY = { 40446: [{ id: 23578, number: 1 }, { id: 24870, number: 2 }] };

test("far season: probing alone misses it, the Iraqi list adds it for good", async () => {
  const db = fakeD1();
  const ledger = createSeasonLedger(db);
  const store = memoryStore();

  const probed = await discoverSeasons(fakeClient(UGLY, 1000), store, 40446, details(40446, 23578), { ledger });
  assert.deepEqual(probed.seasons.map((s) => s.number), [1]);
  assert.equal(probed.confirmed, false, "a probed list is never presented as complete");

  // The plugin / iraq-season-sync reads CinemaBox's list in Iraq.
  const client = fakeClient(UGLY);
  const result = await reportSeasons(client, store, 40446, [23578, 24870], { ledger });
  assert.equal(result.added, 1);
  assert.equal(result.pending, 0);
  assert.equal(result.complete, true);

  // Every later build lists both seasons without one probe request.
  const later = fakeClient(UGLY);
  const found = await discoverSeasons(later, store, 40446, details(40446, 23578), { ledger });
  assert.deepEqual(found.seasons.map((s) => [s.id, s.number]), [[23578, 1], [24870, 2]]);
  assert.equal(found.source, "iraq");
  assert.equal(found.confirmed, true);
  assert.equal(later.calls.length, 0);

  // Nothing expires: the ledger has no TTL, unlike the 30-day KV keys.
  const row = await ledger.get(40446);
  assert.equal(row.seasons.length, 2);
  assert.ok(row.iraqAt > 0);
  const known = await knownSeasons(store, 40446, ledger);
  assert.deepEqual(known, { ids: [23578, 24870], reported: true });
});

test("report: a season id of another series is rejected and never stored", async () => {
  const db = fakeD1();
  const ledger = createSeasonLedger(db);
  const shows = { ...UGLY, 999: [{ id: 30000, number: 1 }] };
  const result = await reportSeasons(fakeClient(shows), memoryStore(), 40446, [23578, 30000], { ledger });
  assert.equal(result.added, 1);
  assert.equal(result.rejected, 1);
  const row = await ledger.get(40446);
  assert.deepEqual(row.seasons.map((s) => s.id), [23578]);
  assert.equal(result.complete, false);
  assert.equal(row.iraqAt, null, "a report with a foreign id never confirms the list");
});

test("report: ids left for lack of budget stay pending and the list is not confirmed yet", async () => {
  const ledger = createSeasonLedger(fakeD1());
  const many = { 7: Array.from({ length: 60 }, (_, i) => ({ id: 1000 + i * 50, number: i + 1 })) };
  const ids = many[7].map((s) => s.id);
  const first = await reportSeasons(fakeClient(many), memoryStore(), 7, ids, { ledger });
  assert.ok(first.pending > 0);
  assert.equal((await ledger.get(7)).iraqAt, null);
  const second = await reportSeasons(fakeClient(many), memoryStore(), 7, ids, { ledger });
  assert.equal(second.pending, 0);
  assert.equal((await ledger.get(7)).seasons.length, 60);
  assert.ok((await ledger.get(7)).iraqAt > 0);
});

test("seasons kept by 3.33 (KV / edge cache) are copied into the ledger", async () => {
  const ledger = createSeasonLedger(fakeD1());
  const store = memoryStore();
  await store.put(seasonsKey(40446), { seasons: [{ id: 23578, number: 1, poster: "" }, { id: 24870, number: 2, poster: "" }], reported: true }, 3600);
  const client = fakeClient(UGLY);
  const found = await discoverSeasons(client, store, 40446, details(40446, 23578), { ledger });
  assert.deepEqual(found.seasons.map((s) => s.number), [1, 2]);
  assert.equal(client.calls.length, 0);
  const row = await ledger.get(40446);
  assert.equal(row.seasons.length, 2);
  assert.ok(row.iraqAt > 0);
});

test("ledger: knownMany, wanted and status", async () => {
  const ledger = createSeasonLedger(fakeD1());
  await ledger.save(1, [{ id: 10, number: 1 }, { id: 11, number: 2 }], "iraq");
  await ledger.confirmIraq(1, 2);
  await ledger.save(2, [{ id: 20, number: 1 }], "probe");
  await ledger.opened(2);
  const many = await ledger.knownMany([1, 2, 3]);
  assert.deepEqual(many[1], { ids: [10, 11], reported: true });
  assert.deepEqual(many[2], { ids: [20], reported: false });
  assert.deepEqual(many[3], { ids: [], reported: false });
  assert.deepEqual(await ledger.wanted(), [2]);
  const status = await ledger.status();
  assert.equal(status.seriesConfirmedFromIraq, 1);
  assert.equal(status.seriesWaitingForIraq, 1);
  assert.equal(status.seasons.iraq.seasons, 2);
  // A stronger source is never replaced by a weaker one.
  await ledger.save(1, [{ id: 10, number: 1 }], "probe");
  assert.equal((await ledger.get(1)).seasons[0].source, "iraq");
});

test("a confirmed list whose current season is unknown is probed again", async () => {
  const ledger = createSeasonLedger(fakeD1());
  await ledger.save(5, [{ id: 500, number: 1 }], "iraq");
  await ledger.confirmIraq(5, 1);
  const shows = { 5: [{ id: 500, number: 1 }, { id: 505, number: 2 }] };
  const client = fakeClient(shows, 1000);
  const found = await discoverSeasons(client, memoryStore(), 5, details(5, 505, 2), { ledger });
  assert.ok(client.calls.length > 0);
  assert.deepEqual(found.seasons.map((s) => s.number), [1, 2]);
});

test("empty series pages: not playable, and an unconfirmed list is checked daily", () => {
  assert.equal(hasPlayable({ type: "series", videos: [] }), false);
  assert.equal(hasPlayable({ type: "series", videos: [{ season: 1, episode: 1, upcoming: true, available: false }] }), false);
  assert.equal(hasPlayable({ type: "series", videos: [{ season: 1, episode: 1 }] }), true);
  assert.equal(hasPlayable({ type: "movie" }), true);
  const meta = { type: "series", videos: [{ season: 1, episode: 1 }] };
  assert.equal(freshFor("series", meta, true, Date.now(), { seasonsConfirmed: false }, () => 0), META_STORE.unconfirmedSeasons);
  assert.equal(freshFor("series", meta, true, Date.now(), { seasonsConfirmed: true }, () => 0), META_STORE.ttl);
  assert.equal(freshFor("series", meta, false, Date.now(), null, () => 0), META_STORE.incomplete);
});

test("iraq-season-sync reads CinemaBox's season cards", () => {
  const d = {
    post_info: { current_season_id: 23578 },
    sections: [{ data: [{ card_type: "seasonPoster", id: 23578 }, { card_type: "seasonPoster", id: 24870 }, { card_type: "normalPoster", id: 5 }] }],
  };
  assert.deepEqual(seasonCards(d), [23578, 24870]);
  assert.deepEqual(iraqiList(d), [23578, 24870]);
  assert.deepEqual(iraqiList({ post_info: { current_season_id: 9 }, sections: [] }), [9]);
});

test("Redis-compatible store ledger keeps verified seasons across ledger instances", async () => {
  const store = memoryStore();
  const first = createSeasonLedger(store);
  await first.save(700, [{ id: 7001, number: 1 }, { id: 7002, number: 2 }], "probe");
  await first.save(700, [{ id: 7001, number: 1, poster: "poster", source: "iraq" }], "iraq");
  await first.confirmIraq(700, 2);
  await first.opened(700);

  const second = createSeasonLedger(store);
  const row = await second.get(700);
  assert.deepEqual(row.seasons.map((s) => [s.id, s.number, s.source]), [
    [7001, 1, "iraq"], [7002, 2, "probe"],
  ]);
  assert.ok(row.iraqAt > 0);
  assert.deepEqual(await second.knownMany([700]), { 700: { ids: [7001, 7002], reported: true } });
  assert.deepEqual(await second.wanted(), []);
});
