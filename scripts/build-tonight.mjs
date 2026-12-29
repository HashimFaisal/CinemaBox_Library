// Builds public/pv/tonight.json (3.29.0, src/tonight.js): the pool of
// "ماذا أشاهد الليلة؟". The library's best-rated titles on IMDb (public/imr/,
// weighted as scripts/build-toprated.mjs, with fewer votes so more titles
// fit), each with what picking needs from its enrichment record: Arabic name,
// genres, length, episodes, age rating, content warnings, poster.
//
// D1 queries through the Cloudflare API (no Worker request): the IMDb claims,
// then the records in batches. Runs after "Top rated rows" in deploy.yml.
import { ratingAge, warningTags } from "../src/highlights.js";
import { allowedTitle, genreKeys } from "../src/tonight.js";
import { ratingsReader, weighted } from "./build-toprated.mjs";

export const POOL_MIN_VOTES = { movie: 5000, series: 3000 };
export const POOL_MAX = { movie: 2500, series: 1200 };
const TMDB_IMG = "https://image.tmdb.org/t/p/w500";

// claims + ratings -> best titles of each type [{ type, cbx, score, rating }]
export function poolCandidates(claims, ratingFor) {
  const out = [];
  for (const type of ["movie", "series"]) {
    const m = POOL_MIN_VOTES[type];
    const best = new Map();
    for (const c of claims) {
      if (c.type !== type) continue;
      const r = ratingFor(c.ext);
      const cbx = Number(c.cbx);
      if (!r || r.votes < m || !(cbx > 0)) continue;
      const score = weighted(r.value, r.votes, m);
      if (!best.has(cbx) || best.get(cbx).score < score) best.set(cbx, { type, cbx, score, rating: r });
    }
    out.push(...[...best.values()].sort((a, b) => b.score - a.score || a.cbx - b.cbx).slice(0, POOL_MAX[type]));
  }
  return out;
}

// enrichment record + candidate -> pool item (tonight.js) | null
export function poolItem(rec, cand) {
  if (!rec || rec.none) return null;
  const g = genreKeys(rec.genres);
  const r = Number(rec.runtime) || 0;
  if (!g.length || !r) return null;
  const poster = typeof rec.poster === "string" ? rec.poster : null;
  const item = {
    t: cand.type === "series" ? "s" : "m",
    c: cand.cbx,
    n: rec.titles?.ar || rec.titles?.en || null,
    en: rec.titles?.en && rec.titles.en !== rec.titles?.ar ? rec.titles.en : undefined,
    y: rec.year || undefined,
    g,
    l: rec.originalLanguageCode ? String(rec.originalLanguageCode).toLowerCase() : undefined,
    r,
    e: cand.type === "series" ? Number(rec.numberOfEpisodes) || undefined : undefined,
    a: ratingAge(rec.certification),
    w: warningTags(rec.keywords).length ? 1 : 0,
    i: cand.rating.value,
    v: cand.rating.votes,
    q: Math.round(cand.score * 100) / 100,
    p: poster && poster.startsWith(TMDB_IMG) ? poster.slice(TMDB_IMG.length) : poster || undefined,
  };
  // Foreign titles only (tonight.js allowedTitle): the pool stays small.
  if (!item.n || !allowedTitle(item)) return null;
  return item;
}

