import { test } from "node:test";
import assert from "node:assert/strict";
import { ADDON_VERSION, CARD_FORMAT, DATA_VERSION, edgeCacheKey, metaVersion } from "../src/config.js";

test("catalog cache follows addon releases without invalidating title details", () => {
  assert.equal(ADDON_VERSION, "3.47.27");
  const catalog = new URL(edgeCacheKey("https://library.test/catalog/movie/cbx-latest-movies.json").url);
  assert.equal(catalog.searchParams.get("__cbx_v"), `catalog${ADDON_VERSION}`);
  const movie = new URL(edgeCacheKey("https://library.test/meta/movie/cbx_123.json").url);
  assert.equal(movie.searchParams.get("__cbx_v"), metaVersion("movie"));
  const cards = new URL(edgeCacheKey("https://library.test/_cbx/cards/123,456.json").url);
  assert.equal(cards.searchParams.get("__cbx_v"), `card${CARD_FORMAT}`);
  assert.equal(DATA_VERSION, "3.31.0");
});