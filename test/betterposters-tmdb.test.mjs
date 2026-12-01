import test from "node:test";
import assert from "node:assert/strict";
import { applyImdbPoster } from "../src/mappers.js";

function upstreamPoster(meta) {
  return new URL(meta.poster).searchParams.get("url");
}

test("prefers a verified IMDb poster when both identifiers exist", () => {
  const meta = { type: "series", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, "tt16358384", 343849);
  assert.equal(
    upstreamPoster(meta),
    "https://btttr.cc/poster-qa/imdb/poster-default/tt16358384.jpg?rs=IM",
  );
});

test("uses the native BetterPosters TMDB route for series without IMDb IDs", () => {
  const meta = { type: "series", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, null, 343849);
  assert.equal(
    upstreamPoster(meta),
    "https://btttr.cc/poster-qa/tmdb/poster-default/series-343849.jpg?rs=IM",
  );
  assert.equal(meta.posterShape, "poster");
  assert.match(meta.poster, /default=https%3A%2F%2Fimages\.example%2Foriginal\.jpg/);
});

test("uses the native BetterPosters TMDB route for movies without IMDb IDs", () => {
  const meta = { type: "movie", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, null, "550");
  assert.equal(
    upstreamPoster(meta),
    "https://btttr.cc/poster-qa/tmdb/poster-default/movie-550.jpg?rs=IM",
  );
});

test("keeps the original poster when neither verified identifier is available", () => {
  const meta = { type: "series", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, null, null);
  assert.equal(meta.poster, "https://images.example/original.jpg");
});
