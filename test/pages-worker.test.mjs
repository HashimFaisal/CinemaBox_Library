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
