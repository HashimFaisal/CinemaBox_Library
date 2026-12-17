import test from "node:test";
import assert from "node:assert/strict";
import { smartSearchPage } from "../src/smartsearch.js";

test("Nuvio catalog search can page beyond the global search result cap", async () => {
  const requested = [];
  const client = {
    search: async ({ page, pageSize }) => {
      requested.push(page);
      return {
        results: Array.from({ length: 50 }, (_, i) => ({
          id: (page - 1) * 50 + i + 1,
          type: "MOVIE",
          title: `Unrelated title ${(page - 1) * 50 + i + 1}`,
          year: 2020,
        })),
        pagination: { total_pages: 6, page, page_size: pageSize },
      };
    },
  };

  const result = await smartSearchPage({
    store: null,
    skip: 0,
    pageSize: 400,
    maxResults: 400,
    cbxPageLimit: 6,
    client,
    type: "movie",
    query: "no matching title",
  });

  assert.equal(result.length, 300);
  assert.deepEqual(requested.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
});
