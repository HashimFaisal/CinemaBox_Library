// Every page of the website: its inline scripts parse (a stray quote in a
// text once broke the settings page).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

test("site pages: inline scripts parse", () => {
  for (const f of readdirSync(new URL("../public/", import.meta.url)).filter((n) => n.endsWith(".html"))) {
    const html = readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
    for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
      assert.doesNotThrow(() => new Function(m[1]), `${f}`);
    }
  }
});
