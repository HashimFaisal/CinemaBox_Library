// Card store (3.38.0): catalog cards are kept in D1 for good, so a page never
// waits for CinemaBox for a title read before (any data center), and an old
// card is answered at once and read again after the answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";
import { createCardStore } from "../src/cardstore.js";
import { loadCards } from "../src/cards.js";
import { createAddon, buildManifest } from "../src/addon.js";
import { CARD_STORE, PAGE_SIZE } from "../src/config.js";
import { memoryStore } from "../src/store.js";

if (!hasSqlite) throw new Error("D1 tests require Node.js 22.13+ with node:sqlite enabled");

const details = JSON.parse(readFileSync(new URL("./fixtures/details_movie_43365.json", import.meta.url), "utf8"));

function upstream() {
  const calls = [];
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    calls.push(path);
    if (path === "shows/shows/dynamic/43365") return Response.json(details);
    return new Response("{}", { status: 503 });
  };
  return { calls, fetchImpl };
}

test("card store: saved cards are read back, old ones are marked not fresh", async () => {
  const db = fakeD1();
  const cards = createCardStore(db);
  assert.equal(createCardStore(null), null);
  assert.equal(await cards.putMany({ 1: { title: "A", year: 2020 }, 2: { gone: true } }), 2);
  const got = await cards.getMany([1, 2, 3]);
  assert.deepEqual(got.get(1).card, { title: "A", year: 2020 });
  assert.equal(got.get(1).fresh, true);
  assert.equal(got.get(2).card.gone, true);
  assert.equal(got.has(3), false);
  const old = Math.floor(Date.now() / 1000) - CARD_STORE.freshS - 10;
  await db.prepare("UPDATE card_store SET fetched_at = ?1 WHERE cbx = 1").bind(old).run();
  assert.equal((await cards.getMany([1])).get(1).fresh, false, "old card: answered, refreshed after");
  // More ids than one statement can bind.
  const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [1000 + i, { title: `T${i}` }]));
  await cards.putMany(many);
  assert.equal((await cards.getMany(Object.keys(many))).size, 250);
});

test("card batch: a title read once is answered from D1 without CinemaBox", async () => {
  const d1 = fakeD1();
  const up = upstream();
  const addon = createAddon({ fetchImpl: up.fetchImpl, store: memoryStore(), d1, selfFetch: async () => new Response("x", { status: 500 }) });
  const first = await (await addon.handle(new Request("https://x.dev/_cbx/cards/43365.json"))).json();
  assert.equal(first.complete, true);
  assert.ok(first.cards["43365"].title);
  assert.equal(up.calls.filter((c) => c === "shows/shows/dynamic/43365").length, 1);
  assert.ok((await createCardStore(d1).getMany([43365])).get(43365), "kept in D1");
  // Another data center (new addon instance, empty edge store).
  const other = createAddon({ fetchImpl: up.fetchImpl, store: memoryStore(), d1, selfFetch: async () => new Response("x", { status: 500 }) });
  const second = await (await other.handle(new Request("https://x.dev/_cbx/cards/43365.json"))).json();
  assert.deepEqual(second.cards["43365"], first.cards["43365"]);
  assert.equal(up.calls.filter((c) => c === "shows/shows/dynamic/43365").length, 1, "no second CinemaBox read");
});

test("card batch: a title CinemaBox cannot answer now keeps its stored card", async () => {
  const d1 = fakeD1();
  await createCardStore(d1).putMany({ 777: { type: "movie", title: "Stored" } });
  await d1.prepare("UPDATE card_store SET fetched_at = 1 WHERE cbx = 777").run();
  const up = upstream();
  const addon = createAddon({ fetchImpl: up.fetchImpl, store: memoryStore(), d1, selfFetch: async () => new Response("x", { status: 500 }) });
  const res = await addon.handle(new Request("https://x.dev/_cbx/cards/777.json"));
  const body = await res.json();
  assert.equal(body.complete, true);
  assert.equal(body.cards["777"].title, "Stored");
  assert.match(res.headers.get("cache-control"), /s-maxage=3600/, "old card: short edge copy");
});

test("page cards: stored cards skip the batches; only unknown titles are read", async () => {
  const d1 = fakeD1();
  const cardStore = createCardStore(d1);
  await cardStore.putMany({ 1: { title: "One" }, 2: { title: "Two" } });
  const asked = [];
  const fanout = async (path) => { asked.push(path); return Response.json({ cards: { 3: { title: "Three" } }, complete: true }); };
  const got = await loadCards(null, [{ id: 1 }, { id: 2 }, { id: 3 }], { fanout, cardStore });
  assert.equal(got.complete, true);
  assert.deepEqual([...got.cards.keys()].sort(), [1, 2, 3]);
  assert.deepEqual(asked, ["/_cbx/cards/3.json"]);
  asked.length = 0;
  const all = await loadCards(null, [{ id: 1 }, { id: 2 }], { fanout, cardStore });
  assert.equal(all.complete, true);
  assert.deepEqual(asked, [], "every card stored: no batch at all");
});

test("manifest: every paged catalog declares its page size", () => {
  const m = buildManifest("https://x.dev", { imdb: true });
  const paged = m.catalogs.filter((c) => c.extra?.some((e) => e.name === "skip"));
  assert.ok(paged.length > 10);
  const liveBridge = (id) => id.startsWith("cbx-on-") || id.startsWith("cbx-world-") || id.startsWith("trending-") || id.startsWith("popular-") || id.startsWith("critically-acclaimed-") || id.startsWith("new-and-") || id.startsWith("international-") || id.startsWith("independent-and-") || id.startsWith("limited-series") || id === "documentaries" || id === "documentary-series" || id === "family-movies" || id === "family-series" || id === "cbx-browse-streaming" || id === "cbx-browse-movies-world" || id === "cbx-browse-series-world";
  const worldPage = (id) => id.startsWith("cbx-world-") || id === "cbx-browse-movies-world" || id === "cbx-browse-series-world";
  for (const c of paged) assert.equal(c.pageSize, worldPage(c.id) ? 50 : liveBridge(c.id) ? 20 : PAGE_SIZE, c.id);
});

test("shared store card cache persists cards and refreshes stale entries", async () => {
  const store = memoryStore();
  const cards = createCardStore(store);
  assert.equal(await cards.putMany({ 701: { title: "Shared card", year: 2024 }, 702: { gone: true } }), 2);
  const got = await createCardStore(store).getMany([701, 702, 703]);
  assert.deepEqual(got.get(701).card, { title: "Shared card", year: 2024 });
  assert.equal(got.get(701).fresh, true);
  assert.equal(got.get(702).card.gone, true);
  assert.equal(got.has(703), false);
  await store.put("card:v1:701", { card: { title: "Shared card", year: 2024 }, at: Math.floor(Date.now() / 1000) - CARD_STORE.freshS - 10 });
  assert.equal((await cards.getMany([701])).get(701).fresh, false);
});
