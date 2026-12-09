import test from "node:test";
import assert from "node:assert/strict";
import { cinemetaRating, parseCinemetaRating } from "../src/imdbrating.js";
import { memoryStore } from "../src/store.js";

const ok = (body) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });

test("Cinemeta IMDb rating is parsed, kept and reused", async () => {
  assert.equal(parseCinemetaRating({ meta: { imdbRating: "7.44" } }), "7.4");
  assert.equal(parseCinemetaRating({ meta: { imdbRating: "" } }), null);
  const urls = [];
  const store = memoryStore();
  const fetchImpl = (url) => { urls.push(url); return ok({ meta: { imdbRating: "4.6" } }); };
  assert.equal(await cinemetaRating(fetchImpl, store, "movie", "tt13165898"), "4.6");
  assert.equal(await cinemetaRating(fetchImpl, store, "movie", "tt13165898"), "4.6");
  assert.deepEqual(urls, ["https://v3-cinemeta.strem.io/meta/movie/tt13165898.json"]);
});

test("misses are kept as empty, failures are unknown, bad ids are skipped", async () => {
  const store = memoryStore();
  assert.equal(await cinemetaRating(() => ok({ meta: {} }), store, "series", "tt1234567"), "");
  assert.equal(await cinemetaRating(() => Promise.reject(new Error("net")), memoryStore(), "series", "tt7654321"), null);
  assert.equal(await cinemetaRating(() => ok({}), store, "movie", "cbx_1"), null);
});
