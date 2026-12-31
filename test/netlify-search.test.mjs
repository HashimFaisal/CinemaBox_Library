import test from "node:test";
import assert from "node:assert/strict";
import { isSearchRequest, withSearchCatalog } from "../netlify/edge-functions/addon.js";

test("the public manifest exposes the unified required search catalog", () => {
  const result = withSearchCatalog({
    resources: ["catalog", { name: "meta", types: ["movie", "series"] }],
    catalogs: [{ type: "movie", id: "cbx-trending", extra: [] }],
  });
  const search = result.catalogs.find((catalog) => catalog.id === "cbx-search");
  assert.deepEqual(search, {
    type: "movie",
    id: "cbx-search",
    name: "نتائج البحث",
    extra: [
      { name: "search", isRequired: true },
      { name: "skip", isRequired: false },
    ],
  });
  assert.ok(result.resources.includes("catalog"));
});

test("manifest search catalog insertion is idempotent", () => {
  const once = withSearchCatalog({ catalogs: [] });
  const twice = withSearchCatalog(once);
  assert.equal(twice.catalogs.filter((catalog) => catalog.id === "cbx-search").length, 1);
});

test("only the unified search route is handled dynamically", () => {
  assert.equal(isSearchRequest("https://library.example/catalog/movie/cbx-search/search=silo.json"), true);
  assert.equal(isSearchRequest("https://library.example/catalog/movie/cbx-search/search=the%20office/skip=50.json"), false);
  assert.equal(isSearchRequest("https://library.example/catalog/movie/cbx-trending/skip=50.json"), false);
});
