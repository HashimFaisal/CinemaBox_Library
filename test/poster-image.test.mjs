import test from "node:test";
import assert from "node:assert/strict";
import { renderPosterImage, svgPoster } from "../src/poster-image.js";

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGOUs4liYGBgYmBgYGBgAAAIXgC4cKsbrQAAAABJRU5ErkJggg==", "base64"));

test("renders a PNG poster with rating and production-company overlay", async () => {
  const tmdb = {
    movie: async (id, language) => {
      assert.equal(id, 550);
      assert.equal(language, "en-US");
      return {
        poster_path: "/poster.png",
        vote_average: 7.8,
        vote_count: 12345,
        production_companies: [{ id: 1, name: "Example Pictures", logo_path: "/company.png" }],
      };
    },
  };
  const fetchImpl = async () => new Response(PNG, {
    status: 200, headers: { "content-type": "image/png" },
  });
  const response = await renderPosterImage({ tmdb, type: "movie", scheme: "tmdb", id: "550", fetchImpl });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /image\/png/);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
});

test("poster composition places rating and company name/logo over the poster", () => {
  const svg = svgPoster({
    poster: "data:image/png;base64,AA==",
    logo: "data:image/png;base64,AA==",
    company: "Example Pictures",
    rating: 7.8,
    votes: 12345,
  });
  assert.match(svg, /7\.8/);
  assert.match(svg, /Example Pictures/);
  assert.match(svg, /PRODUCTION COMPANY/);
  assert.match(svg, /<image href="data:image\/png;base64/);
});

test("resolves a verified IMDb ID before requesting the title metadata", async () => {
  let detailId = null;
  const tmdb = {
    findImdb: async (id, language) => {
      assert.equal(id, "tt0137523");
      assert.equal(language, "en-US");
      return { movie_results: [{ id: 550 }] };
    },
    movie: async (id) => { detailId = id; return { poster_path: "/poster.png", vote_average: 7.8 }; },
  };
  const response = await renderPosterImage({
    tmdb, type: "movie", scheme: "imdb", id: "tt0137523",
    fetchImpl: async () => new Response(PNG, { status: 200, headers: { "content-type": "image/png" } }),
  });
  assert.equal(detailId, 550);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /image\/png/);
});

test("rejects unverified or malformed identifiers", async () => {
  const response = await renderPosterImage({ tmdb: {}, type: "movie", scheme: "tmdb", id: "../../550" });
  assert.equal(response, null);
});
