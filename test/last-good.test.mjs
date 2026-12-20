// Last good copy of a catalog page (3.21.3, src/worker.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cachedHandle, LAST_GOOD, lastGoodKey } from "../src/worker.js";
import { edgeCacheKey } from "../src/config.js";

function fakeCache() {
  const kept = new Map();
  return { kept, match: async (k) => kept.get(k.url)?.clone() ?? null, put: async (k, r) => void kept.set(k.url, r) };
}
const good = JSON.stringify({ metas: [{ id: "cbx_1", type: "movie", name: "a" }, { id: "cbx_2", type: "movie", name: "b" }] });

test("a failed build answers the last good copy, briefly cached", async () => {
  const cache = fakeCache();
  // An unknown catalog: the addon answers 404 at once (a failed build).
  const url = "https://cinemabox-library.pages.dev/catalog/movie/cbx_gone_row.json";
  cache.kept.set(lastGoodKey(edgeCacheKey(url)).url, new Response(good, { headers: { "Cache-Control": `public, max-age=${LAST_GOOD.ttl}` } }));
  const res = await cachedHandle(new Request(url), {}, { waitUntil() {} }, cache);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), good);
  assert.equal(res.headers.get("X-CBX-Last-Good"), "1");
  assert.match(res.headers.get("Cache-Control"), new RegExp(`max-age=${LAST_GOOD.answerTtl}`));
});

test("without a last good copy the build answer stays; searches never use one", async () => {
  const cache = fakeCache();
  const url = "https://cinemabox-library.pages.dev/catalog/movie/cbx_gone_row.json";
  const res = await cachedHandle(new Request(url), {}, { waitUntil() {} }, cache);
  assert.equal(res.status, 404);
  const search = "https://cinemabox-library.pages.dev/catalog/movie/cbx_gone_row/search=x.json";
  cache.kept.set(lastGoodKey(edgeCacheKey(search)).url, new Response(good));
  const s = await cachedHandle(new Request(search), {}, { waitUntil() {} }, cache);
  assert.notEqual(s.headers.get("X-CBX-Last-Good"), "1");
});

test("a last good copy counts as current only inside the hour it was built (3.47.6)", async () => {
  const { sameEpoch } = await import("../src/worker.js");
  const now = Date.UTC(2026, 11, 19, 7, 40);
  const at = (ms) => new Response("{}", { headers: { "X-CBX-Built": String(ms) } });
  assert.equal(sameEpoch(at(Date.UTC(2026, 11, 19, 7, 1)), now), true);
  assert.equal(sameEpoch(at(Date.UTC(2026, 11, 19, 6, 59)), now), false);
  assert.equal(sameEpoch(at(Date.UTC(2026, 11, 17, 7, 30)), now), false);
  assert.equal(sameEpoch(new Response("{}"), now), false);
});

test("a failed build still answers an old last good copy at once", async () => {
  const cache = fakeCache();
  const url = "https://cinemabox-library.pages.dev/catalog/movie/cbx_gone_row/skip=50.json";
  const old = String(Date.now() - 2 * 86400 * 1000);
  cache.kept.set(lastGoodKey(edgeCacheKey(url)).url, new Response(good, { headers: { "Cache-Control": `public, max-age=${LAST_GOOD.ttl}`, "X-CBX-Built": old } }));
  const t = Date.now();
  const res = await cachedHandle(new Request(url), {}, { waitUntil() {} }, cache);
  assert.equal(res.headers.get("X-CBX-Last-Good"), "1");
  assert.ok(Date.now() - t < LAST_GOOD.waitMs);
});

test("prebuilt next pages are answered from ASSETS (3.47.8)", async () => {
  const { staticPage } = await import("../src/worker.js");
  const body = JSON.stringify({ metas: [{ id: "cbx_1", type: "movie", name: "a" }] });
  const asked = [];
  const env = { ASSETS: { fetch: async (r) => (asked.push(new URL(r.url).pathname), new URL(r.url).pathname === "/st/catalog/movie/cbx-latest-movies/skip=50.json" ? new Response(body, { headers: { "Content-Type": "application/json" } }) : new Response("nf", { status: 404, headers: { "Content-Type": "text/html" } })) } };
  const B = "https://cinemabox-library.pages.dev";
  const hit = await staticPage(new Request(`${B}/catalog/movie/cbx-latest-movies/skip=50.json`), env);
  assert.equal(await hit.text(), body);
  assert.equal(hit.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(await staticPage(new Request(`${B}/catalog/movie/cbx-new-movies/skip=50.json`), env), null);
  assert.equal(await staticPage(new Request(`${B}/catalog/movie/cbx-latest-movies/skip=34.json`), env), null);
  assert.equal(await staticPage(new Request(`${B}/catalog/movie/cbx-latest-movies/genre=x&skip=50.json`), env), null);
  assert.equal(await staticPage(new Request(`${B}/catalog/movie/cbx-latest-movies/skip=50.json`, { headers: { "User-Agent": "cinemabox-library-static-build" } }), env), null);
  assert.equal(asked.length, 1 + 1);
});

test("prebuilt movie pages are answered from ASSETS; series and configured addresses stay dynamic", async () => {
  const { staticPage } = await import("../src/worker.js");
  const body = JSON.stringify({ meta: { id: "tt1", type: "movie", name: "a" } });
  const env = { ASSETS: { fetch: async (r) => new URL(r.url).pathname === "/sm/meta/movie/tt1.json" ? new Response(body, { headers: { "Content-Type": "application/json" } }) : new Response("nf", { status: 404 }) } };
  const B = "https://cinemabox-library.pages.dev";
  const hit = await staticPage(new Request(`${B}/meta/movie/tt1.json`), env);
  assert.equal(await hit.text(), body);
  assert.match(hit.headers.get("Cache-Control"), /max-age=3600/);
  assert.equal(await staticPage(new Request(`${B}/meta/movie/tt2.json`), env), null);
  assert.equal(await staticPage(new Request(`${B}/meta/series/tt1.json`), env), null);
  assert.equal(await staticPage(new Request(`${B}/cfg_abc/meta/movie/tt1.json`), env), null);
  assert.equal(await staticPage(new Request(`${B}/meta/movie/tt1.json?nc=1`), env), null);
});

test("the first live page after the prebuilt ones never repeats their titles (3.47.10)", async () => {
  const { afterStatic } = await import("../src/worker.js");
  const prev = JSON.stringify({ metas: [{ id: "cbx_1" }, { id: "cbx_2" }] });
  const env = { ASSETS: { fetch: async (r) => (new URL(r.url).pathname === "/st/catalog/movie/cbx-latest-movies/skip=150.json" ? new Response(prev, { headers: { "Content-Type": "application/json" } }) : new Response("nf", { status: 404, headers: { "Content-Type": "text/html" } })) } };
  const B = "https://cinemabox-library.pages.dev";
  const live = () => new Response(JSON.stringify({ metas: [{ id: "cbx_2" }, { id: "cbx_3" }] }), { headers: { "Content-Type": "application/json" } });
  const out = await afterStatic(new Request(`${B}/catalog/movie/cbx-latest-movies/skip=200.json`), env, live());
  assert.deepEqual((await out.json()).metas.map((m) => m.id), ["cbx_3"]);
  // Other pages, rows without prebuilt pages and the static build are untouched.
  for (const u of [`${B}/catalog/movie/cbx-latest-movies/skip=250.json`, `${B}/catalog/movie/cbx-new-movies/skip=200.json`]) {
    assert.equal((await (await afterStatic(new Request(u), env, live())).json()).metas.length, 2);
  }
  const build = new Request(`${B}/catalog/movie/cbx-latest-movies/skip=200.json`, { headers: { "User-Agent": "cinemabox-library-static-build" } });
  assert.equal((await (await afterStatic(build, env, live())).json()).metas.length, 2);
});
