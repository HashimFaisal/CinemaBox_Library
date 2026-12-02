// Global copy of the catalog indexes in D1 (3.6.0): a data center without the
// index reads it from D1 instead of rebuilding the whole list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAddon } from "../src/addon.js";
import { memoryStore } from "../src/store.js";
import { fakeD1, hasSqlite } from "./d1-fake.mjs";

function upstream(list) {
  const calls = { search: 0, details: 0 };
  const fetchImpl = async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("x", { status: 404 });
    let body;
    if (path.startsWith("search?")) {
      calls.search++;
      const p = new URLSearchParams(path.slice(7));
      const l = p.get("category_id") === "34" && p.get("type") === "SERIES" ? list : [];
      const size = Number(p.get("page_size"));
      const page = Number(p.get("page_number"));
      body = { pagination: { current_page: page, total_pages: Math.ceil(l.length / size) }, results: l.slice((page - 1) * size, page * size) };
    } else {
      calls.details++;
      const m = /^shows\/shows\/dynamic\/(\d+)$/.exec(path);
      const it = m && list.find((x) => x.id === Number(m[1]));
      if (!it) return new Response(JSON.stringify({ message: "show not exist" }), { status: 400 });
      body = { post_info: { id: it.id, type: "SERIES", title: it.title, release_date: String(Date.UTC(it.year, 5, 1)) }, sections: [] };
    }
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { fetchImpl, calls };
}

const dataCenter = (up, d1) => {
  let addon;
  addon = createAddon({ fetchImpl: up.fetchImpl, store: memoryStore(), d1, selfFetch: (req) => addon.handle(req) });
  return addon;
};

test("a second data center serves the row from the D1 copy without rebuilding it", { skip: !hasSqlite && "node:sqlite (Node 22+) required" }, async () => {
  const list = Array.from({ length: 120 }, (_, i) => ({ id: 100 + i, type: "SERIES", title: `S${i}`, year: 2025 - Math.floor(i / 40) }));
  const up = upstream(list);
  const d1 = fakeD1();
  const first = dataCenter(up, d1);
  const a = await (await first.handle(new Request("https://x.dev/catalog/series/cbx-series-arabic.json"))).json();
  assert.equal(a.metas.length, 50);
  const rows = d1.rows("SELECT k FROM catalog_index ORDER BY k").map((r) => r.k);
  assert.ok(rows.some((k) => k.endsWith(":series:c34:head")), "header stored in D1");
  assert.ok(rows.some((k) => k.endsWith(":series:c34:seg:0")), "segment stored in D1");

  const searchesBefore = up.calls.search;
  const second = dataCenter(up, d1);
  const b = await (await second.handle(new Request("https://x.dev/catalog/series/cbx-series-arabic.json"))).json();
  assert.deepEqual(b.metas.map((m) => m.id), a.metas.map((m) => m.id));
  assert.equal(up.calls.search, searchesBefore, "no list page read again: the index came from D1");
});

test("publish=1 copies an edge build to D1 once; ixlist lists every index", { skip: !hasSqlite && "node:sqlite (Node 22+) required" }, async () => {
  const list = Array.from({ length: 60 }, (_, i) => ({ id: 500 + i, type: "SERIES", title: `S${i}`, year: 2024 }));
  const up = upstream(list);
  const addon = dataCenter(up, fakeD1());
  const lists = await (await addon.handle(new Request("https://x.dev/_cbx/ixlist.json"))).json();
  assert.ok(lists.global);
  assert.ok(lists.lists.some((l) => l.type === "series" && l.key === "c34"));
  const one = await (await addon.handle(new Request("https://x.dev/_cbx/index/series/c34.json?publish=1"))).json();
  assert.equal(one.head.count, 60);
  assert.equal(one.published, true);
  const again = await (await addon.handle(new Request("https://x.dev/_cbx/index/series/c34.json?publish=1"))).json();
  assert.equal(again.published, true, "already in D1");
});

test("without D1 nothing changes", async () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ id: 900 + i, type: "SERIES", title: `S${i}`, year: 2024 }));
  const addon = dataCenter(upstream(list), null);
  const body = await (await addon.handle(new Request("https://x.dev/catalog/series/cbx-series-arabic.json"))).json();
  assert.equal(body.metas.length, 10);
  const lists = await (await addon.handle(new Request("https://x.dev/_cbx/ixlist.json"))).json();
  assert.equal(lists.global, false);
});
