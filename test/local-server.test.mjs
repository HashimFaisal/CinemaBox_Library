import { test } from "node:test";
import assert from "node:assert/strict";
import { createLocalServer } from "../src/local-server.js";

test("local Node adapter serves the addon manifest without Cloudflare bindings", async (t) => {
  const app = createLocalServer({ port: 0, fetchImpl: async () => {
    throw new Error("manifest must not call the upstream API");
  } });
  const address = await app.listen();
  t.after(() => app.close());
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/manifest.json`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const manifest = await response.json();
  assert.equal(manifest.id, "tv.hashimfaisal.cinemabox.library");
  assert.ok(Array.isArray(manifest.catalogs) && manifest.catalogs.length > 0);
});

test("local Node adapter supports OPTIONS and rejects unsupported methods", async (t) => {
  const app = createLocalServer({ port: 0 });
  const address = await app.listen();
  t.after(() => app.close());
  const root = `http://127.0.0.1:${address.port}`;
  const options = await fetch(`${root}/manifest.json`, { method: "OPTIONS" });
  assert.equal(options.status, 204);
  const post = await fetch(`${root}/manifest.json`, { method: "POST" });
  assert.equal(post.status, 405);
});
