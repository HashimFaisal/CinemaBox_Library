// Shared TMDB discovery helpers used by tests and optional offline data builders.
// This module has no Cloudflare or D1 client.

import { weekWindow } from "../src/providers.js";
const PAGES = Number(process.env.CBX_PROVIDER_PAGES || 25);

export async function serviceHits(tmdb, kind, ids, region, map, pages = PAGES) {
  const hits = [];
  for (let page = 1; page <= pages; page++) {
    const body = await tmdb.get(`discover/${kind}`, {
      with_watch_providers: ids.join("|"), watch_region: region,
      with_watch_monetization_types: "flatrate", sort_by: "popularity.desc",
      include_adult: "false", page,
    }).catch(() => null);
    const results = Array.isArray(body?.results) ? body.results : [];
    for (const r of results) {
      const cbx = map.get(Number(r.id));
      if (cbx) hits.push({ t: kind === "movie" ? "m" : "s", cbx, pop: Number(r.popularity) || 0, date: String(r.release_date || r.first_air_date || "") });
    }
    if (!results.length || page >= Number(body?.total_pages || 0)) break;
  }
  return hits;
}

export async function weekHits(tmdb, map, now = new Date(), pages = PAGES, window = weekWindow) {
  const { from, to } = window(now);
  const hits = [];
  for (let page = 1; page <= pages; page++) {
    const body = await tmdb.get("discover/tv", { "air_date.gte": from, "air_date.lte": to, sort_by: "popularity.desc", include_adult: "false", page }).catch(() => null);
    const results = Array.isArray(body?.results) ? body.results : [];
    for (const r of results) {
      const cbx = map.get(Number(r.id));
      if (cbx) hits.push({ t: "s", cbx, pop: Number(r.popularity) || 0 });
    }
    if (!results.length || page >= Number(body?.total_pages || 0)) break;
  }
  return hits;
}
