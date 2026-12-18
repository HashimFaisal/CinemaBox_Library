// Builds public/pv/ (src/providers.js): titles each streaming service offers
// in the Gulf (TMDB watch providers), kept only when the identity registry
// links them to a CinemaBox title. Once a day in deploy.yml.
//
// Reads the registry claims straight from D1 (Cloudflare API, one query per
// type), so it costs no Worker request.
//
// Env: TMDB_API_KEY | TMDB_ACCESS_TOKEN, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTmdb, tmdbCredentials } from "../src/tmdb.js";
import { PROVIDERS, PROVIDER_FALLBACK_REGION, PROVIDER_MAX, PROVIDER_REGIONS, SOON_KEY, WEEK_DAYS, WEEK_KEY, providerIds, rankItems, soonWindow, weekWindow } from "../src/providers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "pv");
const TMP = path.join(ROOT, "public", ".pv-new");
const PAGES = Number(process.env.CBX_PROVIDER_PAGES || 25);
export const DB_NAME = "cinemabox-library-ids";

export async function cf(pathname, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}${pathname}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) throw new Error(`Cloudflare ${pathname}: HTTP ${res.status} ${JSON.stringify(body?.errors || "")}`);
  return body.result;
}

// { "movie": Map(tmdb -> cbx), "tv": Map(tmdb -> cbx) }
export async function registryMaps() {
  const dbs = await cf(`/d1/database?name=${DB_NAME}`);
  const db = (dbs || []).find((d) => d.name === DB_NAME);
  if (!db) throw new Error("D1 registry not found");
  const maps = {};
  for (const kind of ["movie", "tv"]) {
    const [result] = await cf(`/d1/database/${db.uuid}/query`, {
      method: "POST",
      body: JSON.stringify({ sql: "SELECT ext, cbx FROM claims WHERE scheme = ?", params: [`tmdb:${kind}`] }),
    });
    maps[kind] = new Map((result?.results || []).map((r) => [Number(r.ext), Number(r.cbx)]));
  }
  return maps;
}

// All TMDB pages of one service, one type, one region.
export async function serviceHits(tmdb, kind, ids, region, map, pages = PAGES) {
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
    for (const r of results) {
      const cbx = map.get(Number(r.id));
      if (cbx) hits.push({ t: kind === "movie" ? "m" : "s", cbx, pop: Number(r.popularity) || 0, date: String(r.release_date || r.first_air_date || "") });
    }
    if (!results.length || page >= Number(body?.total_pages || 0)) break;
  }
  return hits;
}

// Series with an episode aired inside the window (TMDB discover air_date).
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

async function main() {
  const tmdb = createTmdb({ credentials: tmdbCredentials(process.env), budget: 100000, timeoutMs: 15000 });
  if (!tmdb) throw new Error("no TMDB key");
  const maps = await registryMaps();
  console.log(`registry: ${maps.movie.size} movies, ${maps.tv.size} series with a TMDB id`);
  const ids = {};
  for (const region of PROVIDER_REGIONS) {
    for (const kind of ["movie", "tv"]) {
      const body = await tmdb.get(`watch/providers/${kind}`, { watch_region: region }).catch(() => null);
      ids[`${region}:${kind}`] = providerIds(body?.results);
    }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  const info = { built: new Date().toISOString(), regions: PROVIDER_REGIONS, rows: {} };
  for (const p of PROVIDERS) {
    const hits = [];
    for (const region of PROVIDER_REGIONS) {
      for (const kind of ["movie", "tv"]) {
        const list = ids[`${region}:${kind}`]?.[p.key];
        if (list?.length) hits.push(...(await serviceHits(tmdb, kind, list, region, maps[kind])));
      }
    }
    if (!hits.length) {
      // Nothing in the Gulf regions: read the service's US catalogue.
      for (const kind of ["movie", "tv"]) {
        const body = await tmdb.get(`watch/providers/${kind}`, { watch_region: PROVIDER_FALLBACK_REGION }).catch(() => null);
        const list = providerIds(body?.results)[p.key];
        if (list?.length) hits.push(...(await serviceHits(tmdb, kind, list, PROVIDER_FALLBACK_REGION, maps[kind])));
      }
      console.log(`${p.key}: no title in ${PROVIDER_REGIONS.join("/")}, ${hits.length} from ${PROVIDER_FALLBACK_REGION}`);
    }
    const items = rankItems(hits, PROVIDER_MAX, { newest: true });
    fs.writeFileSync(path.join(TMP, `${p.key}.json`), JSON.stringify({ built: info.built, regions: PROVIDER_REGIONS, items }));
    info.rows[p.key] = items.length;
    console.log(`${p.key}: ${items.length} CinemaBox titles`);
  }
  // "Episodes this week" (providers.js WEEK_KEY): series with an episode
  // aired in the last WEEK_DAYS days, most popular first.
  const week = rankItems(await weekHits(tmdb, maps.tv), PROVIDER_MAX);
  fs.writeFileSync(path.join(TMP, `${WEEK_KEY}.json`), JSON.stringify({ built: info.built, days: WEEK_DAYS, items: week }));
  info.rows[WEEK_KEY] = week.length;
  console.log(`${WEEK_KEY}: ${week.length} CinemaBox series`);
  // "Coming this week" (providers.js SOON_KEY): an episode in the next days.
  const soon = rankItems(await weekHits(tmdb, maps.tv, new Date(), PAGES, soonWindow), PROVIDER_MAX);
  fs.writeFileSync(path.join(TMP, `${SOON_KEY}.json`), JSON.stringify({ built: info.built, days: WEEK_DAYS, items: soon }));
  info.rows[SOON_KEY] = soon.length;
  console.log(`${SOON_KEY}: ${soon.length} CinemaBox series`);
  fs.writeFileSync(path.join(TMP, "info.json"), JSON.stringify(info));
  if (Object.values(info.rows).every((n) => n === 0)) throw new Error("no service matched any title");
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.renameSync(TMP, OUT);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    // Never fails the deploy: the rows stay as the previous day's copy, or empty.
    console.warn(`streaming rows skipped: ${e.message}`);
    fs.rmSync(TMP, { recursive: true, force: true });
  });
}
