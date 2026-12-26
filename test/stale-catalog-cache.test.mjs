import { test } from "node:test";
import assert from "node:assert/strict";
import { cachedHandle, lastGoodKey } from "../src/worker.js";
import { edgeCacheKey } from "../src/config.js";

test("expired catalog serves its last complete page immediately and schedules a background rebuild", async () => {
  const request = new Request("https://library.test/catalog/invalid/cbx-test.json");
  const key = edgeCacheKey(request.url);
  const lastGood = new Response(JSON.stringify({
    metas: [{ id: "cbx_123", type: "movie", name: "Previously built title" }],
  }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=259200, s-maxage=259200",
      "X-CBX-Refresh-TTL": "1800",
    },
  });
  const entries = new Map([[lastGoodKey(key).url, lastGood]]);
  const cache = {
    async match(candidate) {
      const hit = entries.get(candidate.url);
      return hit ? hit.clone() : null;
    },
    async put(candidate, response) {
      entries.set(candidate.url, response.clone());
    },
  };
  const background = [];
  const ctx = { waitUntil(promise) { background.push(promise); } };

  const response = await cachedHandle(request, {}, ctx, cache);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-CBX-Last-Good"), "1");
  assert.deepEqual((await response.json()).metas.map((item) => item.id), ["cbx_123"]);
  assert.equal(background.length, 1, "one deduplicated background refresh is registered");

  // The invalid catalog route fails locally, so this also proves the refresh
  // task settles without needing the upstream CinemaBox API.
  await Promise.all(background);
});
