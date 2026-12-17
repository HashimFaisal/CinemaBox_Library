// Builds the official Nuvio catalog sections as static CinemaBox-backed lists.
// TMDB supplies discovery/ranking/filter metadata; the identity registry maps
// TMDB IDs to CinemaBox IDs. Unmatched TMDB titles are never inserted.
// Output: public/pv/nuvio/{catalog-id}.json, refreshed once a day.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTmdb, tmdbCredentials } from "../src/tmdb.js";
import { DEFAULT_NUVIO_REGION, NUVIO_CATALOGS, NUVIO_LANGUAGES, NUVIO_REGIONS } from "../src/nuvio-catalogs.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "pv", "nuvio");
const TMP = path.join(ROOT, "public", "pv", ".nuvio-new");
const DB_NAME = "cinemabox-library-ids";
const REGION = DEFAULT_NUVIO_REGION;
const MAX_PAGES = Number(process.env.CBX_NUVIO_PAGES || 50);
const FILTER_PAGES = Number(process.env.CBX_NUVIO_FILTER_PAGES || 5);
const YEAR_PAGES = Number(process.env.CBX_NUVIO_YEAR_PAGES || 5);

export async function cf(pathname, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}${pathname}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) throw new Error(`Cloudflare ${pathname}: HTTP ${res.status} ${JSON.stringify(body?.errors || "")}`);
  return body.result;
}

// { movie: Map(TMDB movie ID -> CinemaBox ID), tv: Map(TMDB TV ID -> CinemaBox ID) }
export async function registryMaps() {
  const dbs = await cf(`/d1/database?name=${DB_NAME}`);
  const db = (dbs || []).find((d) => d.name === DB_NAME);
  if (!db) throw new Error("D1 identity registry not found");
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

const dateOnly = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * 86400e3);
const kindOf = (type) => type === "movie" ? "movie" : "tv";

function asHit(result, kind, map) {
  const tmdbId = Number(result?.id);
  const cbx = map.get(tmdbId);
  if (!Number.isInteger(cbx) || cbx <= 0) return null;
  const date = String(result.release_date || result.first_air_date || "");
  const releaseDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "";
  return {
    t: kind === "movie" ? "m" : "s",
    cbx,
    pop: Number(result.popularity) || 0,
    genres: [...new Set((Array.isArray(result.genre_ids) ? result.genre_ids : []).map(Number).filter(Number.isInteger))],
    year: /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : 0,
    releaseDate,
    language: typeof result.original_language === "string" ? result.original_language : "",
    backdrop: typeof result.backdrop_path === "string" && result.backdrop_path.startsWith("/") ? result.backdrop_path : "",
  };
}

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
  // All shelves use one consistent newest-release-first order. Preserve the
  // upstream order only when two titles share a release date (or both lack one).
  const score = (item) => {
    if (item.releaseDate) {
      const parsed = Date.parse(`${item.releaseDate}T00:00:00Z`);
      if (Number.isFinite(parsed)) return parsed;
    }
    return item.year ? Date.UTC(item.year, 0, 0) : 0;
  };
  return ordered
    .map((item, index) => ({ item, index, score: score(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ item }) => [item.t, item.cbx, item.genres, item.year, item.language, item.backdrop || ""]);
}

async function pages(tmdb, map, kind, endpoint, params = {}, limit = MAX_PAGES) {
  const hits = [];
  for (let page = 1; page <= limit; page++) {
    const body = await tmdb.get(endpoint, { ...params, page });
    const results = Array.isArray(body?.results) ? body.results : [];
    for (const result of results) {
      const hit = asHit(result, kind, map);
      if (hit) hits.push(hit);
    }
    const total = Number(body?.total_pages) || 0;
    if (!results.length || (total && page >= total)) break;
  }
  return hits;
}

async function keywordId(tmdb, query) {
  const body = await tmdb.get("search/keyword", { query, page: 1 });
  const rows = Array.isArray(body?.results) ? body.results : [];
  const exact = rows.find((x) => String(x.name || "").toLowerCase() === query.toLowerCase());
  return Number(exact?.id || rows[0]?.id) || null;
}

async function providerId(tmdb, kind, names, region = REGION) {
  const body = await tmdb.get(`watch/providers/${kind}`, { watch_region: region });
  const wanted = new Set(names.map((x) => x.toLowerCase()));
  const hit = (body?.results || []).find((p) => wanted.has(String(p.provider_name || "").toLowerCase()));
  return Number(hit?.provider_id) || null;
}

async function buildOne(tmdb, maps, id, now, region = REGION) {
  const def = NUVIO_CATALOGS.find((x) => x.id === id);
  const kind = kindOf(def.type);
  const map = maps[kind];
  const today = dateOnly(now);
  const recent = dateOnly(addDays(now, -120));
  const yearStart = `${now.getUTCFullYear()}-01-01`;
  const future = dateOnly(addDays(now, 365));
  const oldDate = dateOnly(addDays(now, -180));
  let hits = [];

  switch (id) {
    case "christmas-is-here-movies":
    case "christmas-is-here-series": {
      const kw = await keywordId(tmdb, "Christmas");
      if (kw) hits = await pages(tmdb, map, kind, `discover/${kind}`, { with_keywords: kw, sort_by: "popularity.desc", include_adult: "false" }, 5);
      break;
    }
    case "trending-movies":
    case "trending-series":
      hits = await pages(tmdb, map, kind, `trending/${kind}/week`, {}, MAX_PAGES);
      break;
    case "popular-movies":
    case "popular-series":
      hits = await pages(tmdb, map, kind, `discover/${kind}`, { sort_by: "popularity.desc", include_adult: "false" }, MAX_PAGES);
      break;
    case "airing-today-series":
      hits = await pages(tmdb, map, "tv", "tv/airing_today", {}, MAX_PAGES);
      break;
    case "critically-acclaimed-movies":
    case "critically-acclaimed-series":
      hits = await pages(tmdb, map, kind, `discover/${kind}`, {
        sort_by: "vote_average.desc", "vote_average.gte": 7, "vote_count.gte": 250, include_adult: "false",
      }, MAX_PAGES);
      break;
    case "new-and-upcoming-movies":
      hits = await pages(tmdb, map, "movie", "discover/movie", {
        "primary_release_date.gte": yearStart, "primary_release_date.lte": future, sort_by: "primary_release_date.desc", include_adult: "false",
      }, MAX_PAGES);
      break;
    case "new-and-returning-series":
      hits = [
        ...await pages(tmdb, map, "tv", "discover/tv", {
          "first_air_date.gte": oldDate, "first_air_date.lte": future, with_status: "0|1|2", sort_by: "first_air_date.desc",
        }, MAX_PAGES),
        ...await pages(tmdb, map, "tv", "discover/tv", {
          "air_date.gte": recent, "air_date.lte": future, with_status: "0|1|2", sort_by: "popularity.desc",
        }, MAX_PAGES),
      ];
      break;
    case "movies-by-year":
    case "series-by-year": {
      const field = kind === "movie" ? "primary_release_year" : "first_air_date_year";
      const current = now.getUTCFullYear();
      for (let year = current; year >= 1990; year--) {
        hits.push(...await pages(tmdb, map, kind, `discover/${kind}`, { [field]: year, sort_by: "popularity.desc", include_adult: "false" }, YEAR_PAGES));
      }
      break;
    }
    case "movies-by-language":
    case "series-by-language":
      for (const [, language] of NUVIO_LANGUAGES) {
        hits.push(...await pages(tmdb, map, kind, `discover/${kind}`, {
          with_original_language: language, sort_by: "popularity.desc", include_adult: "false",
        }, FILTER_PAGES));
      }
      break;
    case "netflix-movies":
    case "netflix-series":
    case "disney-plus-movies":
    case "disney-plus-series":
    case "prime-video-movies":
    case "prime-video-series": {
      const service = id.startsWith("netflix") ? ["Netflix"] : id.startsWith("disney") ? ["Disney Plus", "Disney+"] : ["Amazon Prime Video", "Prime Video"];
      const provider = await providerId(tmdb, kind, service, region);
      if (provider) hits = await pages(tmdb, map, kind, `discover/${kind}`, {
        with_watch_providers: provider, watch_region: region, with_watch_monetization_types: "flatrate",
        sort_by: "popularity.desc", include_adult: "false",
      }, MAX_PAGES);
      break;
    }
    case "international-cinema":
    case "international-series":
      hits = await pages(tmdb, map, kind, `discover/${kind}`, {
        without_original_language: "en", sort_by: "popularity.desc", include_adult: "false",
      }, MAX_PAGES);
      break;
    case "independent-and-festival-picks": {
      const ids = await Promise.all(["independent film", "film festival", "Sundance"].map((q) => keywordId(tmdb, q)));
      const valid = [...new Set(ids.filter(Boolean))];
      if (valid.length) hits = await pages(tmdb, map, "movie", "discover/movie", {
        with_keywords: valid.join("|"), sort_by: "popularity.desc", include_adult: "false",
      }, MAX_PAGES);
      break;
    }
    case "limited-series":
      hits = await pages(tmdb, map, "tv", "discover/tv", {
        with_type: 2, sort_by: "popularity.desc", include_adult: "false",
      }, MAX_PAGES);
      break;
    case "documentaries":
    case "documentary-series":
      hits = await pages(tmdb, map, kind, `discover/${kind}`, {
        with_genres: 99, sort_by: "popularity.desc", include_adult: "false",
      }, MAX_PAGES);
      break;
    case "family-movies":
    case "family-series":
      hits = await pages(tmdb, map, kind, `discover/${kind}`, {
        with_genres: 10751, sort_by: "popularity.desc", include_adult: "false",
      }, MAX_PAGES);
      break;
    default:
      throw new Error(`Unknown Nuvio catalog: ${id}`);
  }
  // Ordinary shelves start with released titles; future releases stay in the
  // dedicated upcoming / returning shelves.
  if (!["new-and-upcoming-movies", "new-and-returning-series"].includes(id)) {
    const today = dateOnly(now);
    hits = hits.filter((hit) => !hit.releaseDate || hit.releaseDate <= today);
  }
  return rankNuvioHits(hits);
}

async function main() {
  const credentials = tmdbCredentials(process.env);
  if (!credentials) throw new Error("TMDB_API_KEY or TMDB_ACCESS_TOKEN is required");
  const tmdb = createTmdb({ credentials, budget: 5000, timeoutMs: 15000 });
  const maps = await registryMaps();
  console.log(`Verified registry links: ${maps.movie.size} movies, ${maps.tv.size} series`);
  const now = new Date();
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  // Keep previously generated assets that are no longer in the official
  // manifest. They are harmless when unreferenced, and retaining them avoids
  // deleting user-facing data during a catalog-definition refresh.
  if (fs.existsSync(OUT)) {
    for (const name of fs.readdirSync(OUT)) {
      fs.cpSync(path.join(OUT, name), path.join(TMP, name), { recursive: true, force: true });
    }
  }
  const info = { built: now.toISOString(), defaultRegion: REGION, regions: NUVIO_REGIONS.map(([, code]) => code), catalogs: {}, regionalCatalogs: {} };
  const regionalIds = new Set(NUVIO_CATALOGS.filter((def) => def.regionScoped).map((def) => def.id));

  for (const def of NUVIO_CATALOGS.filter((item) => !item.regionScoped)) {
    const items = await buildOne(tmdb, maps, def.id, now, REGION);
    fs.writeFileSync(path.join(TMP, `${def.id}.json`), JSON.stringify({ built: info.built, id: def.id, type: def.type, items }));
    info.catalogs[def.id] = items.length;
    console.log(`${def.id}: ${items.length} CinemaBox titles`);
  }
  for (const [, region] of NUVIO_REGIONS) {
    const dir = path.join(TMP, "regions", region);
    fs.mkdirSync(dir, { recursive: true });
    info.regionalCatalogs[region] = {};
    for (const def of NUVIO_CATALOGS.filter((item) => regionalIds.has(item.id))) {
      const items = await buildOne(tmdb, maps, def.id, now, region);
      fs.writeFileSync(path.join(dir, `${def.id}.json`), JSON.stringify({ built: info.built, id: def.id, type: def.type, region, items }));
      info.regionalCatalogs[region][def.id] = items.length;
      console.log(`${region}/${def.id}: ${items.length} CinemaBox titles`);
    }
  }
  fs.writeFileSync(path.join(TMP, "info.json"), JSON.stringify(info));
  if (Object.values(info.catalogs).every((n) => n === 0) && Object.values(info.regionalCatalogs).every((region) => Object.values(region).every((n) => n === 0))) throw new Error("All Nuvio catalogs are empty; keeping previous files");

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const OLD = `${OUT}.old`;
  fs.rmSync(OLD, { recursive: true, force: true });
  if (fs.existsSync(OUT)) fs.renameSync(OUT, OLD);
  try {
    fs.renameSync(TMP, OUT);
    fs.rmSync(OLD, { recursive: true, force: true });
  } catch (err) {
    if (!fs.existsSync(OUT) && fs.existsSync(OLD)) fs.renameSync(OLD, OUT);
    throw err;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.warn(`Nuvio catalog build skipped: ${err.message}`);
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exitCode = 1;
  });
}
