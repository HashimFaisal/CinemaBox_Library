import { test } from "node:test";
import assert from "node:assert/strict";
import { applyImdbPoster } from "../src/mappers.js";
import { IMDB_POSTER_TEMPLATE } from "../src/config.js";
const posterUrl = (id) => `${IMDB_POSTER_TEMPLATE.replace("{imdb_id}", id)}?t=${Math.floor(Date.now() / 86400000)}`;

const ORIGINAL = "https://image.tmdb.org/t/p/w500/original-poster.jpg";

test("verified IMDb id selects the BTTTR poster, published directly (no image proxy)", () => {
  const meta = { poster: ORIGINAL, posterShape: "poster" };
  applyImdbPoster(meta, "tt1234567");
  assert.equal(meta.poster, posterUrl("tt1234567"));
  assert.ok(!meta.poster.includes("wsrv.nl"), "wsrv.nl blocks btttr.cc: never proxied");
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
  const meta = {};
  applyImdbPoster(meta, "tt7654321");
  assert.equal(meta.poster, posterUrl("tt7654321"));
});
