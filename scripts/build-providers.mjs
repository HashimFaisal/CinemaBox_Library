// Small pure helper retained for unit tests of provider ranking.
// Static provider snapshots and external database lookups are not part of the
// direct CinemaBox API deployment.

import { weekWindow } from "../src/providers.js";

export const DB_NAME = null;

export async function cf() {
  throw new Error("External database snapshot builds are disabled in direct API mode.");
}

// All TMDB pages of one service, one type, one region. Only already verified
// TMDB-to-CinemaBox mappings are emitted.
export async function serviceHits(tmdb, kind, ids, region, map, pages = 25) {
  const hits = [];
  for (let page = 1; page <= pages; page++) {
    const body = await tmdb.get(`discover/${kind}`, {
      with_watch_providers: ids.join("|"),
      watch_region: region,
      with_watch_monetization_types: "flatrate",
      sort_by: "popularity.desc",
      include_adult: "false",
      page,
    }).catch(() => null);
    const results = Array.isArray(body?.results) ? body.results : [];
    for (const item of results) {
      const cbx = map.get(Number(item.id));
      if (cbx) hits.push({
        t: kind === "movie" ? "m" : "s",
        cbx,
        pop: Number(item.popularity) || 0,
        date: String(item.release_date || item.first_air_date || ""),
      });
    }
    if (!results.length || page >= Number(body?.total_pages || 0)) break;
  }
  return hits;
}

export async function weekHits(tmdb, map, now = new Date(), pages = 25, window = weekWindow) {
  const { from, to } = window(now);
  const hits = [];
  for (let page = 1; page <= pages; page++) {
    const body = await tmdb.get("discover/tv", {
      "air_date.gte": from,
      "air_date.lte": to,
      sort_by: "popularity.desc",
      include_adult: "false",
      page,
    }).catch(() => null);
    const results = Array.isArray(body?.results) ? body.results : [];
    for (const item of results) {
      const cbx = map.get(Number(item.id));
      if (cbx) hits.push({ t: "s", cbx, pop: Number(item.popularity) || 0 });
    }
    if (!results.length || page >= Number(body?.total_pages || 0)) break;
  }
  return hits;
}
