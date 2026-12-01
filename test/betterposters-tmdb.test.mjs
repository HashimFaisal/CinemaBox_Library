import test from "node:test";
import assert from "node:assert/strict";
import { applyImdbPoster } from "../src/mappers.js";

test("prefers the verified IMDb poster", () => {
  const meta = { type: "series", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, "tt16358384");
  assert.equal(meta.poster, "https://btttr.cc/poster-q/imdb/poster-default/tt16358384.jpg");
});

test("titles without an IMDb id keep the library poster (no id guessed from TMDB)", () => {
  for (const type of ["series", "movie"]) {
    const meta = { type, poster: "https://images.example/original.jpg" };
    applyImdbPoster(meta, null);
    assert.equal(meta.poster, "https://images.example/original.jpg", type);
  }
});
