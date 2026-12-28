import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const vercelConfig = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
assert.ok(Array.isArray(vercelConfig.rewrites), "Vercel uses modern rewrites");
assert.equal(vercelConfig.routes, undefined, "deprecated routes configuration is absent");
assert.deepEqual(vercelConfig.rewrites[0], { source: "/:path*", destination: "/api/index?__path=:path*" });
import handler from "../api/index.js";

async function invoke(url) {
  const headers = new Map();
  let body = "";
  const res = {
    statusCode: 0,
    setHeader(name, value) { headers.set(name.toLowerCase(), value); },
    end(value = "") { body = Buffer.isBuffer(value) ? value.toString("utf8") : String(value); },
  };
  await handler({ method: "GET", url, headers: { host: "localhost:3000" } }, res);
  return { status: res.statusCode, headers, body };
}

const health = await invoke("/api/index?__path=health");
assert.equal(health.status, 200, "health endpoint returns HTTP 200");
assert.match(health.headers.get("content-type") || "", /application\/json/i);
assert.equal(JSON.parse(health.body).ok, true);

const manifest = await invoke("/api/index?__path=manifest.json");
assert.equal(manifest.status, 200, "manifest endpoint returns HTTP 200");
assert.equal(JSON.parse(manifest.body).id, "tv.hashimfaisal.cinemabox.library");
assert.match(
  manifest.headers.get("vercel-cdn-cache-control") || "",
  /s-maxage=\d+, stale-while-revalidate=\d+, stale-if-error=\d+/,
  "public manifest is configured for Vercel CDN stale-while-revalidate",
);
console.log("Vercel adapter smoke tests passed: health + manifest + CDN cache policy");
