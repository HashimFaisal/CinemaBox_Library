// A partial page ends at the first card that did not load (3.47.6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadedPrefix } from "../src/catalogs.js";

const raw = [1, 2, 3, 4, 5].map((id) => ({ id, type: "MOVIE" }));
const card = (id) => [id, { title: `t${id}`, type: "movie" }];

test("the page stops at the first card that did not load", () => {
  const cards = new Map([card(1), card(2), card(4), card(5)]);
  assert.deepEqual(loadedPrefix(raw, cards).map((r) => r.id), [1, 2]);
});

test("gone titles are skipped, not a stop; a full page stays whole", () => {
  const cards = new Map([card(1), [2, { gone: true }], card(3), card(4), card(5)]);
  assert.deepEqual(loadedPrefix(raw, cards).map((r) => r.id), [1, 2, 3, 4, 5]);
});

test("a missing first card keeps the page (no empty page)", () => {
  const cards = new Map([card(2), card(3)]);
  assert.equal(loadedPrefix(raw, cards).length, 5);
});

test("titles that carry their own name need no card", () => {
  const named = [{ id: 1, type: "MOVIE", title: "a" }, { id: 2, type: "MOVIE", title: "b" }];
  assert.equal(loadedPrefix(named, new Map()).length, 2);
});
