import test from "node:test";
import assert from "node:assert/strict";
import { applyImdbPoster } from "../src/mappers.js";
import { IMDB_POSTER_TEMPLATE } from "../src/config.js";
const posterUrl = (id) => `${IMDB_POSTER_TEMPLATE.replace("{imdb_id}", id)}?t=${Math.floor(Date.now() / 86400000)}`;

test("prefers the verified IMDb poster", () => {
  const meta = { type: "series", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, "tt16358384");
  assert.equal(meta.poster, posterUrl("tt16358384"));
});

test("titles without an IMDb id keep the library poster (no id guessed from TMDB)", () => {
  for (const type of ["series", "movie"]) {
    const meta = { type, poster: "https://images.example/original.jpg" };
    applyImdbPoster(meta, null);
    assert.equal(meta.poster, "https://images.example/original.jpg", type);
  }
});
