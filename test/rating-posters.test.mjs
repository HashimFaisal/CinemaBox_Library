import { test } from "node:test";
import assert from "node:assert/strict";
import { applyImdbPoster } from "../src/mappers.js";

const ORIGINAL = "https://image.tmdb.org/t/p/w500/original-poster.jpg";

test("verified IMDb id selects BTTTR and preserves the existing poster as fallback", () => {
  const meta = { type: "movie", poster: ORIGINAL, posterShape: "poster" };
  applyImdbPoster(meta, "tt1234567");

  const result = new URL(meta.poster);
  assert.equal(result.origin, "https://wsrv.nl");
  const btttr = new URL(result.searchParams.get("url"));
  assert.equal(btttr.origin, "https://btttr.cc");
  assert.equal(btttr.pathname, "/poster-qa/imdb/poster-default/tt1234567.jpg");
  assert.equal(btttr.searchParams.get("rs"), "IM");
  assert.equal(result.searchParams.get("default"), ORIGINAL);
  assert.equal(meta.posterShape, "poster");
});

test("missing or malformed IMDb ids leave the existing poster unchanged", () => {
  for (const id of [null, "", "tmdb:12345", "tt1234", "not-an-imdb-id"]) {
    const meta = { poster: ORIGINAL };
    applyImdbPoster(meta, id);
    assert.equal(meta.poster, ORIGINAL, String(id));
  }
});

test("a verified IMDb id can provide a BTTTR poster when no original poster exists", () => {
  const meta = { type: "movie" };
  applyImdbPoster(meta, "tt7654321");
  const result = new URL(meta.poster);
  const btttrUrl = "https://btttr.cc/poster-qa/imdb/poster-default/tt7654321.jpg?rs=IM";
  assert.equal(result.searchParams.get("url"), btttrUrl);
  assert.equal(result.searchParams.get("default"), btttrUrl);
});
