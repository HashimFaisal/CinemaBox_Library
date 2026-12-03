// Stable pages (3.6.0): every page asked during one hour comes from the same
// index build, so a rebuild never repeats or skips titles between pages.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createAddon } from "../src/addon.js";
import { epochLeft, epochStart, servedHead } from "../src/catindex.js";
import { memoryStore } from "../src/store.js";

const HOUR = 3600 * 1000;
const H0 = Date.UTC(2026, 11, 1, 10, 0, 0);

test("servedHead: build of the start of the hour; first builds stay put inside the hour", () => {
  const a = { built: H0 - 2 * HOUR, complete: true };
  const b = { built: H0 + 10 * 60e3, complete: true };
  const c = { built: H0 + 20 * 60e3, complete: true };
  assert.equal(servedHead([b, a], b, H0 + 30 * 60e3), a);
  assert.equal(servedHead([b, a], b, H0 + HOUR + 1), b);
  assert.equal(servedHead([c, b], c, H0 + 30 * 60e3), b);
  const partial = { built: H0 - HOUR, complete: false };
  assert.equal(servedHead([b, partial, a], b, H0 + 5 * 60e3), a);
  assert.equal(servedHead(null, b, H0 + 30 * 60e3), b);
});

test("epochLeft counts down to the end of the hour", () => {
  assert.equal(epochStart(H0 + 59 * 60e3), H0);
  assert.equal(epochLeft(H0 + 59 * 60e3), 60);
  assert.equal(epochLeft(H0), 3600);
});

function upstream(state) {
  return async (url) => {
    const path = String(url).replace(/^https:\/\/[^/]+\/api\/v4\//, "");
    if (!String(url).startsWith("https://pucinema.albox.co/")) return new Response("x", { status: 404 });
    let body;
    if (path.startsWith("search?")) {
      const p = new URLSearchParams(path.slice(7));
      const list = p.get("category_id") === "34" && p.get("type") === "SERIES" && !p.get("q") ? state.list : [];
      const size = Number(p.get("page_size"));
      const page = Number(p.get("page_number"));
      body = { pagination: { current_page: page, total_pages: Math.ceil(list.length / size) }, results: list.slice((page - 1) * size, page * size) };
    } else {
      const m = /^shows\/shows\/dynamic\/(\d+)$/.exec(path);
      const it = m && state.list.find((x) => x.id === Number(m[1]));
      if (!it) return new Response(JSON.stringify({ message: "show not exist" }), { status: 400 });
      body = { post_info: { id: it.id, type: "SERIES", title: it.title, release_date: String(Date.UTC(it.year, 5, 1)) }, sections: [] };
    }
    return new Response(JSON.stringify(body), { status: 200 });
  };
}

test("a rebuild during the hour does not shift the next page; the new build is served next hour", async () => {
  mock.timers.enable({ apis: ["Date"], now: H0 + 10 * 60e3 });
  try {
    const state = { list: [] };
    for (let i = 0; i < 150; i++) state.list.push({ id: 1000 + i, type: "SERIES", title: `S${i}`, year: 2025 - Math.floor(i / 50) });
    let addon;
    addon = createAddon({ fetchImpl: upstream(state), store: memoryStore(), selfFetch: (req) => addon.handle(req) });
    const page = async (skip) => {
      const res = await addon.handle(new Request(`https://x.dev/catalog/series/cbx-series-arabic/skip=${skip}.json`));
      return {
        ids: (await res.json()).metas.map((m) => m.id),
        cc: res.headers.get("Cache-Control"),
        refreshTtl: res.headers.get("X-CBX-Refresh-TTL"),
      };
    };
    const p1 = await page(0);
    assert.equal(p1.ids.length, 50);
    assert.match(p1.cc, /max-age=(\d+)/);
    assert.ok(Number(/s-maxage=(\d+)/.exec(p1.cc)[1]) <= 50 * 60, "cached until the end of the hour at most");
    assert.equal(p1.refreshTtl, "1800", "refresh-ahead keeps the real 30-minute catalog TTL");

    // 10 new titles at the top, and the index is rebuilt during the same hour.
    for (let i = 0; i < 10; i++) state.list.unshift({ id: 5000 + i, type: "SERIES", title: `N${i}`, year: 2026 });
    mock.timers.setTime(H0 + 20 * 60e3);
    const rebuilt = await addon.handle(new Request("https://x.dev/_cbx/index/series/c34.json?force=1"));
    assert.equal((await rebuilt.json()).head.count, 160);

    mock.timers.setTime(H0 + 25 * 60e3);
    const p2 = await page(50);
    const both = [...p1.ids, ...p2.ids];
    assert.equal(new Set(both).size, 100, "no title repeated between page 1 and page 2");
    assert.ok(!both.some((id) => id.startsWith("cbx_50")), "the new build is not served before the next hour");

    mock.timers.setTime(H0 + HOUR + 60e3);
    const next = await page(0);
    assert.ok(next.ids.slice(0, 10).every((id) => id.startsWith("cbx_50")), "new titles on top from the next hour");
  } finally {
    mock.timers.reset();
  }
});
