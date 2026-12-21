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
