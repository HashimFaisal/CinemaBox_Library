// Pure ranking helpers retained for tests and catalog scoring.
// The old public snapshot builder required a persistent external identity DB
// and is intentionally not part of the direct CinemaBox API architecture.
import { PROVIDER_MAX } from "../src/providers.js";

export const TOP_KEYS = { movie: "top-movies", series: "top-series" };
export const TOP_MIN_VOTES = { movie: 25000, series: 10000 };
export const TOP_MEAN = 6.9;
export const TOP_MAX = 200;

export const weighted = (R, v, m, C = TOP_MEAN) => (v / (v + m)) * R + (m / (v + m)) * C;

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
