// Pure helper for validating the shape of a candidate in the "tonight" pool.
// The old snapshot builder depended on an external identity database and has
// been retired; runtime catalog requests now fetch CinemaBox data directly.
import { ratingAge, warningTags } from "../src/highlights.js";
import { allowedTitle, genreKeys } from "../src/tonight.js";

const TMDB_IMG = "https://image.tmdb.org/t/p/w500";

// Enrichment record + candidate -> pool item | null.
export function poolItem(rec, cand) {
  if (!rec || rec.none || !cand?.rating) return null;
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
  if (!item.n || !allowedTitle(item)) return null;
  return item;
}
