import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../src/cinemabox.js";

const breaker = {
  allow: () => true,
  success: () => {},
  failure: () => {},
};

test("identical concurrent detail reads share one upstream request", async () => {
  let calls = 0;
  const client = createClient({
    bases: ["https://api.example.test"],
    breaker,
    fetchImpl: async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 15));
      return new Response(JSON.stringify({ post_info: { id: 42, title: "Example" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  const [a, b, c] = await Promise.all([
    client.details(42),
    client.details(42),
    client.details(42),
  ]);

  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);
});

test("different request headers do not share an in-flight response", async () => {
  let calls = 0;
  const client = createClient({
    bases: ["https://api.example.test"],
    breaker,
    fetchImpl: async (_url, init) => {
      calls++;
      return new Response(JSON.stringify({ language: init.headers["Accept-Language"] }), { status: 200 });
    },
  });

  const [ar, uncached] = await Promise.all([
    client.get("shows/shows/dynamic/42", { "Accept-Language": "ar" }),
    client.get("shows/shows/dynamic/42", { "Accept-Language": "qaa, ar;q=0.9" }),
  ]);

  assert.equal(calls, 2);
  assert.notEqual(ar.language, uncached.language);
});
