import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../public/_worker.js";

test("Pages Advanced Worker sends site assets to ASSETS and addon endpoints to the addon worker", async () => {
  const assetPaths = [];
  const env = {
    ASSETS: {
      async fetch(request) {
        assetPaths.push(new URL(request.url).pathname);
        return new Response("static asset", { headers: { "content-type": "text/plain" } });
      },
    },
  };
  const ctx = { waitUntil() {} };

  const page = await worker.fetch(new Request("https://library.test/index.html"), env, ctx);
  assert.equal(await page.text(), "static asset");
  assert.deepEqual(assetPaths, ["/index.html"]);

  const manifest = await worker.fetch(new Request("https://library.test/manifest.json"), env, ctx);
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get("content-type") || "", /json/i);
  const body = await manifest.json();
  assert.equal(body.id, "tv.hashimfaisal.cinemabox.library");
  assert.deepEqual(assetPaths, ["/index.html"], "manifest must be handled by the addon worker, not ASSETS");
});

test("static home rows: the committed _routes.json leaves room for every home row", async () => {
  const fs = await import("node:fs");
  const { HOME_CATALOGS } = await import("../src/config.js");
  const routes = JSON.parse(fs.readFileSync(new URL("../public/_routes.json", import.meta.url), "utf8"));
  // Generated entries are only written in CI (scripts/build-static.mjs).
  assert.equal(routes.exclude.some((p) => p === "/manifest.json" || p.startsWith("/catalog/")), false);
  // Cloudflare allows 100 include + exclude rules. Compact extension
  // rules keep website files static while reserving one rule per home row
  // for its first page and the generated manifest.
  for (const pattern of ["/*.html", "/*.css", "/*.js", "/*.png"]) {
    assert.ok(routes.exclude.includes(pattern), `missing static asset rule: ${pattern}`);
  }
  assert.equal(routes.exclude.includes("/*.json"), false, "JSON API routes must remain dynamic");
  assert.ok(routes.include.length + routes.exclude.length + 1 + HOME_CATALOGS.length <= 100);
  const headers = fs.readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  assert.match(headers, /\/catalog\/\*\n\s+Access-Control-Allow-Origin: \*/);
  assert.match(headers, /\/manifest\.json\n\s+Access-Control-Allow-Origin: \*/);
});


test("device HTTP cache receives an ETag and unchanged JSON validates with 304", async () => {
  let body = JSON.stringify({ meta: { id: "tt1", type: "movie", name: "first" } });
  let reads = 0;
  const env = { ASSETS: { fetch: async () => {
    reads++;
    return new Response(body, { headers: { "Content-Type": "application/json" } });
  } } };
  const url = "https://library.test/meta/movie/tt1.json";

  const first = await worker.fetch(new Request(url), env, { waitUntil() {} });
  assert.equal(first.status, 200);
  const etag = first.headers.get("ETag");
  assert.ok(etag, "cacheable JSON responses expose a validator");
  assert.equal(await first.text(), body);

  const unchanged = await worker.fetch(new Request(url, { headers: { "If-None-Match": etag } }), env, { waitUntil() {} });
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), "");
  assert.equal(unchanged.headers.get("ETag"), etag);

  body = JSON.stringify({ meta: { id: "tt1", type: "movie", name: "updated" } });
  const changed = await worker.fetch(new Request(url, { headers: { "If-None-Match": etag } }), env, { waitUntil() {} });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("ETag"), etag);
  assert.equal(await changed.text(), body);
  assert.equal(reads, 3);
});

test("device validators do not change no-store or non-JSON responses", async () => {
  const { withDeviceValidator } = await import("../src/worker.js");
  const noStore = new Response("private", { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  const text = new Response("plain", { headers: { "Content-Type": "text/plain", "Cache-Control": "public, max-age=60" } });
  assert.equal(await withDeviceValidator(new Request("https://x.test/a"), noStore), noStore);
  assert.equal(await withDeviceValidator(new Request("https://x.test/a"), text), text);
});
