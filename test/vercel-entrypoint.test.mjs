import { test } from "node:test";
import assert from "node:assert/strict";
import handler from "../api/[[...path]].js";

test("Vercel catch-all restores the public addon path before routing", async () => {
  const headers = {};
  let body = "";
  const res = {
    statusCode: 0,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    end(value = "") { body = Buffer.isBuffer(value) ? value.toString("utf8") : String(value); },
  };
  await handler({
    method: "GET",
    url: "/api/manifest.json",
    headers: { host: "library.test" },
  }, res);
  assert.equal(res.statusCode, 200);
  assert.match(headers["content-type"] || "", /json/i);
  const manifest = JSON.parse(body);
  assert.equal(manifest.id, "tv.hashimfaisal.cinemabox.library");
});
