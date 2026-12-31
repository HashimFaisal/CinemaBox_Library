import test from "node:test";
import assert from "node:assert/strict";
import { edgeCacheKey } from "../src/config.js";

test("search cache keys normalize case and whitespace but preserve pagination", () => {
  const a = new URL(edgeCacheKey("https://library.example/catalog/movie/cbx-search/search=  Silo   Season  2 .json").url);
  const b = new URL(edgeCacheKey("https://library.example/catalog/movie/cbx-search/search=silo%20season%202.json").url);
  assert.equal(a.pathname, b.pathname);
  assert.equal(a.searchParams.get("__cbx_search"), "silo season 2");
  assert.equal(b.searchParams.get("__cbx_search"), "silo season 2");

  const page1 = new URL(edgeCacheKey("https://library.example/catalog/movie/cbx-search/search=silo.json").url);
  const page2 = new URL(edgeCacheKey("https://library.example/catalog/movie/cbx-search/search=silo/skip=50.json").url);
  assert.notEqual(page1.pathname, page2.pathname);
});

test("query-string search cache keys normalize the query", () => {
  const a = new URL(edgeCacheKey("https://library.example/catalog/movie/cbx-search.json?search=SILO%20%20").url);
  const b = new URL(edgeCacheKey("https://library.example/catalog/movie/cbx-search.json?search=silo").url);
  assert.equal(a.searchParams.get("__cbx_search"), b.searchParams.get("__cbx_search"));
});
