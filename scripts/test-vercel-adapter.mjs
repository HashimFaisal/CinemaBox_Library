import assert from "node:assert/strict";
import handler from "../api/[...path].js";

const headers = new Map();
let body = "";
const res = {
  statusCode: 0,
  setHeader(name, value) { headers.set(name.toLowerCase(), value); },
  end(value = "") { body = Buffer.isBuffer(value) ? value.toString("utf8") : String(value); },
};

await handler(
  { method: "GET", url: "/api/health", headers: { host: "localhost:3000" } },
  res,
);

assert.equal(res.statusCode, 200, "health endpoint returns HTTP 200");
assert.match(headers.get("content-type") || "", /application\/json/i);
const parsed = JSON.parse(body);
assert.equal(parsed.ok, true);
assert.equal(typeof parsed.version, "string");
console.log("Vercel adapter smoke test passed:", parsed.version);
