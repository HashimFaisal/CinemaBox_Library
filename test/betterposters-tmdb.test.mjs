import test from "node:test";
import assert from "node:assert/strict";
import { applyImdbPoster } from "../src/mappers.js";

test("uses the generated poster route for a verified TMDB movie", () => {
  const meta = { type: "movie", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, "tt0137523", 550, "https://cinemabox-library.pages.dev");
  assert.equal(meta.poster, "https://cinemabox-library.pages.dev/poster/movie/tmdb/550.svg?fallback=https%3A%2F%2Fimages.example%2Foriginal.jpg");
  assert.equal(meta.posterShape, "poster");
});

test("uses the generated poster route for a verified TMDB series", () => {
  const meta = { type: "series", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, null, "343849", "https://cinemabox-library.pages.dev");
  assert.equal(meta.poster, "https://cinemabox-library.pages.dev/poster/series/tmdb/343849.svg?fallback=https%3A%2F%2Fimages.example%2Foriginal.jpg");
});

test("uses IMDb lookup route when only a verified IMDb id is available", () => {
  const meta = { type: "series", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, "tt16358384", null, "https://cinemabox-library.pages.dev");
  assert.equal(meta.poster, "https://cinemabox-library.pages.dev/poster/series/imdb/tt16358384.svg?fallback=https%3A%2F%2Fimages.example%2Foriginal.jpg");
});

test("keeps the original poster when neither verified identifier is available", () => {
  const meta = { type: "series", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, null, null, "https://cinemabox-library.pages.dev");
  assert.equal(meta.poster, "https://images.example/original.jpg");
});

test("retains BetterPosters compatibility when no addon origin is supplied", () => {
  const meta = { type: "movie", poster: "https://images.example/original.jpg" };
  applyImdbPoster(meta, "tt0137523");
  assert.equal(new URL(meta.poster).searchParams.get("url"), "https://btttr.cc/poster-qa/imdb/poster-default/tt0137523.jpg?rs=IM");
});
