// Pure ranking/deduplication helper for Nuvio-compatible catalog candidates.
// Static snapshot generation and external identity-database reads were removed;
// catalogs are now resolved from CinemaBox API data at request time.

export function rankNuvioHits(hits) {
  const best = new Map();
  const ordered = [];
  for (const hit of hits) {
    if (!hit || !hit.cbx || !["m", "s"].includes(hit.t)) continue;
    const key = `${hit.t}${hit.cbx}`;
    const old = best.get(key);
    if (!old) {
      const item = { ...hit, genres: [...new Set(hit.genres || [])] };
      best.set(key, item);
      ordered.push(item);
      continue;
    }
    old.genres = [...new Set([...old.genres, ...(hit.genres || [])])];
    if (!old.year && hit.year) old.year = hit.year;
    if (!old.releaseDate && hit.releaseDate) old.releaseDate = hit.releaseDate;
    if (!old.language && hit.language) old.language = hit.language;
    if (!old.backdrop && hit.backdrop) old.backdrop = hit.backdrop;
  }
  return ordered.map((item) => [item.t, item.cbx, item.genres, item.year, item.language, item.backdrop || ""]);
}
