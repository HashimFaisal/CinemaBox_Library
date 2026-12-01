import test from "node:test";
import assert from "node:assert/strict";
import { renderPosterImage } from "../src/poster-image.js";

test("embeds the poster, top rating, production company name and logo into one SVG image", async () => {
  const tmdb = {
    movie: async (id, language) => {
      assert.equal(id, 550);
      assert.equal(language, "en-US");
      return {
        poster_path: "/poster.jpg",
        vote_average: 7.8,
        vote_count: 12345,
        production_companies: [
          { id: 1, name: "Example Pictures", logo_path: "/company.png" },
        ],
      };
    },
  };
  const fetchImpl = async (url) => {
    assert.match(url, /^https:\/\/image\.tmdb\.org\/t\/p\//);
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "content-type": "image/jpeg" },
    });
  };

  const response = await renderPosterImage({
    tmdb, type: "movie", scheme: "tmdb", id: "550", fetchImpl,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /image\/svg\+xml/);
  const svg = await response.text();
  assert.match(svg, /7\.8/);
  assert.match(svg, /Example Pictures/);
  assert.match(svg, /PRODUCTION COMPANY/);
  assert.equal((svg.match(/data:image\/jpeg;base64,/g) || []).length, 4, "poster and logo are embedded for SVG renderer compatibility");
});

test("resolves a verified IMDb ID before requesting the title metadata", async () => {
  let detailId = null;
  const tmdb = {
    findImdb: async (id, language) => {
      assert.equal(id, "tt0137523");
      assert.equal(language, "en-US");
      return { movie_results: [{ id: 550 }] };
    },
    movie: async (id) => {
      detailId = id;
      return { poster_path: "/poster.jpg", vote_average: 7.8, production_companies: [] };
    },
  };
  const response = await renderPosterImage({
    tmdb,
    type: "movie",
    scheme: "imdb",
    id: "tt0137523",
    fetchImpl: async () => new Response(new Uint8Array([1]), {
      status: 200,
      headers: { "content-type": "image/jpeg" },
    }),
  });
  assert.equal(detailId, 550);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /7\.8/);
});

test("rejects unverified or malformed identifiers", async () => {
  const response = await renderPosterImage({
    tmdb: {}, type: "movie", scheme: "tmdb", id: "../../550",
  });
  assert.equal(response, null);
});
