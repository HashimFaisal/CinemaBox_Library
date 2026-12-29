// Builds public/pv/top-movies.json and public/pv/top-series.json (3.19.0):
// the library's titles with the best official IMDb rating (public/imr/,
// scripts/build-ratings.mjs), ranked by a weighted rating so a title with a
// handful of votes never beats a well-known classic:
//
//   score = v / (v + m) * R + m / (v + m) * C     (the IMDb Top 250 formula)
//
// R rating, v votes, m TOP_MIN_VOTES of the type, C TOP_MEAN. Titles under m
// votes are left out. One D1 query (Cloudflare API), no Worker request.
// Runs after the ratings and streaming-rows steps in deploy.yml.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { IMR_SHARDS, ratingOf, ttNumber } from "../src/imdbdata.js";
import { PROVIDER_MAX } from "../src/providers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMR = path.join(ROOT, "public", "imr");
const OUT = path.join(ROOT, "public", "pv");

export const TOP_KEYS = { movie: "top-movies", series: "top-series" };
export const TOP_MIN_VOTES = { movie: 25000, series: 10000 };
export const TOP_MEAN = 6.9;
export const TOP_MAX = 200;

export const weighted = (R, v, m, C = TOP_MEAN) => (v / (v + m)) * R + (m / (v + m)) * C;

// claims [{ ext: "tt...", cbx, type }] + ratings lookup -> { movie: items, series: items }
export function topItems(claims, ratingFor, max = TOP_MAX) {
  const out = {};
  for (const type of ["movie", "series"]) {
    const m = TOP_MIN_VOTES[type];
    const best = new Map();
    for (const c of claims) {
      if (c.type !== type) continue;
      const r = ratingFor(c.ext);
      if (!r || r.votes < m) continue;
      const score = weighted(r.value, r.votes, m);
      const cbx = Number(c.cbx);
      if (!(cbx > 0)) continue;
      if (!best.has(cbx) || best.get(cbx).score < score) best.set(cbx, { cbx, score, votes: r.votes });
    }
    out[type] = [...best.values()]
      .sort((a, b) => b.score - a.score || b.votes - a.votes || a.cbx - b.cbx)
      .slice(0, Math.min(max, PROVIDER_MAX))
      .map((h) => [type === "movie" ? "m" : "s", h.cbx]);
  }
  return out;
}

export function ratingsReader(dir = IMR) {
  const shards = new Map();
  return (tt) => {
    const num = ttNumber(tt);
    if (num === null) return null;
    const n = num % IMR_SHARDS;
    if (!shards.has(n)) {
      let data = null;
      try { data = JSON.parse(fs.readFileSync(path.join(dir, `${n}.json`), "utf8")); } catch {}
      shards.set(n, data);
    }
    return ratingOf(shards.get(n)?.[String(num)]);
  };
}

