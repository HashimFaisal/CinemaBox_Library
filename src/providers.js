// Streaming-service rows (3.14.0): "on Netflix", "on Shahid", ... with only
// the titles CinemaBox has. scripts/build-providers.mjs asks TMDB once a day
// which titles each service offers in the Gulf (watch providers, JustWatch
// data), keeps those the registry links to a CinemaBox title, and writes
//
//   /pv/{key}.json   { built, regions, items: [["m"|"s", cbx], ...] }  most popular first
//
// as static files, read here through the Pages ASSETS binding: no TMDB call
// and no D1 query at request time.

import { PAGE_SIZE, discoverOptions } from "./config.js";
import { NUVIO_CATALOGS, filterNuvioItems } from "./nuvio-catalogs.js";
import { bridgeTmdbHits } from "./smartsearch.js";

export const PROVIDER_REGIONS = ["SA", "AE"];
// Region read when a service has no title in PROVIDER_REGIONS (3.45.1:
// Disney+ had an empty row; its catalogue is close to the US one).
export const PROVIDER_FALLBACK_REGION = "US";
// "Episodes this week" row, built by the same script.
export const WEEK_KEY = "week";
export const WEEK_DAYS = 7;

// { from, to } YYYY-MM-DD: the last WEEK_DAYS days up to today (UTC).
export function weekWindow(now = new Date()) {
  const day = (d) => new Date(d).toISOString().slice(0, 10);
  return { from: day(now.getTime() - (WEEK_DAYS - 1) * 86400e3), to: day(now) };
}

// "Coming this week" row (3.17.0): series with an episode airing in the next
// WEEK_DAYS days, from tomorrow (UTC). Same script, same static file shape.
export const SOON_KEY = "soon";
export function soonWindow(now = new Date()) {
  const day = (d) => new Date(d).toISOString().slice(0, 10);
  return { from: day(now.getTime() + 86400e3), to: day(now.getTime() + WEEK_DAYS * 86400e3) };
}
export const PROVIDER_MAX = 400;

// names: TMDB provider_name values seen for the service (matched case-insensitively).
export const PROVIDERS = [
  { key: "netflix", names: ["Netflix"] },
  { key: "shahid", names: ["Shahid VIP", "Shahid"] },
  { key: "osn", names: ["OSN+", "OSN Plus", "OSNplus"] },
  { key: "disney", names: ["Disney Plus", "Disney+", "Disney+ Hotstar"], ids: [337] },
  { key: "prime", names: ["Amazon Prime Video", "Prime Video"] },
  { key: "apple", names: ["Apple TV Plus", "Apple TV+", "Apple TV"] },
  { key: "starz", names: ["STARZPLAY", "Starzplay", "STARZ PLAY", "Lionsgate Play"] },
];

const norm = (s) => String(s || "").trim().toLowerCase();

// TMDB /watch/providers results -> { key: [provider ids] }
export function providerIds(results) {
  const out = {};
  for (const p of PROVIDERS) {
    const names = new Set(p.names.map(norm));
    const ids = (Array.isArray(results) ? results : []).filter((r) => names.has(norm(r?.provider_name))).map((r) => Number(r.provider_id)).filter((n) => n > 0);
    // Known TMDB provider ids (Disney Plus = 337) count even when the region's
    // provider list names the service differently or leaves it out.
    for (const id of p.ids || []) ids.push(id);
    if (ids.length) out[p.key] = [...new Set(ids)];
  }
  return out;
}

// hits: [{ t: "m"|"s", cbx, pop, date? }] -> items, most popular first, no repeats.
// newest: the max most popular titles are kept, then shown newest release
// date first (3.45.1: streaming rows; undated titles last, by popularity).
export function rankItems(hits, max = PROVIDER_MAX, { newest = false } = {}) {
  const best = new Map();
  for (const h of hits) {
    const k = `${h.t}${h.cbx}`;
    const pop = Number(h.pop) || 0;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(h.date || "")) ? String(h.date) : "";
    const old = best.get(k);
    if (!old || old.pop < pop) best.set(k, { t: h.t, cbx: Number(h.cbx), pop, date: date || old?.date || "" });
    else if (!old.date && date) old.date = date;
  }
  let kept = [...best.values()].sort((a, b) => b.pop - a.pop || a.cbx - b.cbx).slice(0, max);
  if (newest) kept = kept.map((h, i) => ({ ...h, i })).sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : a.i - b.i));
  return kept.map((h) => [h.t, h.cbx]);
}

let assets = null;
const cache = new Map();
const TTL_MS = 60 * 60 * 1000;

export function useProviderAssets(binding) {
  if (binding && typeof binding.fetch === "function") assets = binding;
}

export function clearProviderCache() {
  cache.clear();
}

function load(key) {
  if (!assets) return Promise.resolve(null);
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.data;
  const data = assets
    // "ws/movie-action": a file of another static folder (world sections,
    // worldsections.js); a plain key is a file of /pv.
    .fetch(new Request(`https://assets.local/${String(key).includes("/") ? key : `pv/${key}`}.json`))
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  cache.set(key, { at: now, data });
  return data;
}

// Any daily file of public/pv (tonight.js reads its pool).
export const loadAsset = (key) => load(key);

// One page of a provider row: raw CinemaBox items [{ id, type }].
const NUVIO_GENRE_LABELS = new Map(
  [...NUVIO_MOVIE_GENRES, ...NUVIO_SERIES_GENRES].map(([label, id]) => [Number(id), label]),
);

const NUVIO_GENRE_LABELS = new Map(
  [...NUVIO_MOVIE_GENRES, ...NUVIO_SERIES_GENRES].map(([label, id]) => [Number(id), label]),
);

export async function providerSlice(def, skip = 0, { allowTmdbOnly = false } = {}) {
  const data = await load(def.key);
  const listed = Array.isArray(data?.items) ? filterNuvioItems(data.items, def.filter || {}) : [];
  const all = def.type ? listed.filter((item) => item[0] === (def.type === "series" ? "s" : "m")) : listed;
  const seen = new Set();
  const items = all.filter((item) => {
    const id = item?.[1];
    const key = typeof id === "string" && /^tmdb:\d+$/.test(id) ? id : Number(id);
    if (typeof id === "string" && /^tmdb:\d+$/.test(id) && !allowTmdbOnly) return false;
    if (!Number.isFinite(key) && typeof key !== "string") return false;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const raw = items.slice(skip, skip + PAGE_SIZE).flatMap(([t, id, genreIds, year, , backdrop, poster, title, overview, rating]) => {
    const tmdbOnly = typeof id === "string" && /^tmdb:\d+$/.test(id);
    const style = {};
    if (typeof backdrop === "string" && backdrop.startsWith("/")) style.background_image = `https://image.tmdb.org/t/p/w1280${backdrop}`;
    if (tmdbOnly && typeof poster === "string" && poster.startsWith("/")) style.image = `https://image.tmdb.org/t/p/w500${poster}`;
    const item = { id: tmdbOnly ? id : Number(id), type: t === "s" ? "SERIES" : "MOVIE", ...(Object.keys(style).length ? { style } : {}) };
    if (tmdbOnly) {
      if (title) item.title = title;
      if (year) item.year = Number(year);
      const genres = [...new Set((Array.isArray(genreIds) ? genreIds : []).map(Number).map((genreId) => NUVIO_GENRE_LABELS.get(genreId)).filter(Boolean))];
      if (genres.length) item.genres = genres;
      if (overview) item.description = overview;
      if (Number(rating) > 0) item.rating = String(rating);
    }
    return [item];
  });
  if (!Array.isArray(data?.items)) raw.provisional = true;
  return raw;
}

// Live direct-API shelves (3.48.0): no daily JSON files and no identity
// database. TMDB supplies ranking/provider membership; each candidate is
// admitted only after an exact title + near-year match in CinemaBox search.
export const DIRECT_CATALOG_PAGE_SIZE = 20;
const providerLookupCache = new Map();
const NUVIO_KIND = (type) => type === "movie" ? "movie" : "tv";
const dateYear = (v) => Number(String(v || "").slice(0, 4)) || 0;

async function liveProviderIds(tmdb, key, kind, preferredRegion) {
  const regions = [...new Set(["SA", "AE", preferredRegion, "IQ", "US"].filter(Boolean))];
  for (const region of regions) {
    const cacheKey = `${region}:${kind}`;
    let pending = providerLookupCache.get(cacheKey);
    if (!pending) {
      pending = tmdb.get(`watch/providers/${kind}`, { watch_region: region })
        .then((body) => providerIds(body?.results))
        .catch(() => null);
      providerLookupCache.set(cacheKey, pending);
    }
    const found = await pending;
    if (!found) providerLookupCache.delete(cacheKey);
    const ids = found?.[key];
    if (ids?.length) return { ids, region };
  }
  return null;
}

function liveRaw(match, hit, type) {
  if (!match) return null;
  const raw = { ...match, type: type === "movie" ? "MOVIE" : "SERIES" };
  const title = hit?.title || hit?.name || hit?.original_title || hit?.original_name;
  if (!raw.title && title) raw.title = title;
  if (!raw.year) raw.year = dateYear(hit?.release_date || hit?.first_air_date);
  if (!raw.image && hit?.poster_path) raw.image = `https://image.tmdb.org/t/p/w342${hit.poster_path}`;
  if (hit?.backdrop_path && !raw.style?.background_image) {
    raw.style = { ...(raw.style || {}), background_image: `https://image.tmdb.org/t/p/w1280${hit.backdrop_path}` };
  }
  return raw;
}

export async function directProviderSlice({ client, tmdb, key, type = null, skip = 0, region = "IQ" }) {
  if (!client || !tmdb || !PROVIDERS.some((p) => p.key === key)) {
    const empty = [];
    empty.provisional = true;
    return empty;
  }
  // Each typed catalog gets a full 20-title page. The legacy untyped
  // caller keeps the old mixed 10-movie + 10-series behavior.
  const at = Math.max(0, Number(skip) || 0);
  const typed = type === "movie" || type === "series";
  const kinds = typed ? [type === "series" ? "tv" : "movie"] : ["movie", "tv"];
  const pageSize = typed ? DIRECT_CATALOG_PAGE_SIZE : 10;
  const page = typed
    ? Math.floor(at / DIRECT_CATALOG_PAGE_SIZE) + 1
    : Math.floor(at / (DIRECT_CATALOG_PAGE_SIZE * 2)) + 1;
  const offset = typed ? at % DIRECT_CATALOG_PAGE_SIZE : (at % (DIRECT_CATALOG_PAGE_SIZE * 2)) / 2;
  const sources = await Promise.all(kinds.map((kind) => liveProviderIds(tmdb, key, kind, region)));
  const batches = await Promise.all(kinds.map(async (kind, i) => {
    const source = sources[i];
    if (!source) return { kind, hits: [], failed: true };
    const body = await tmdb.get(`discover/${kind}`, {
      with_watch_providers: source.ids.join("|"),
      watch_region: source.region,
      with_watch_monetization_types: "flatrate",
      sort_by: "popularity.desc",
      include_adult: "false",
      page,
    }).catch(() => null);
    if (!body || !Array.isArray(body.results)) return { kind, hits: [], failed: true };
    return { kind, hits: body.results.slice(offset, offset + pageSize), failed: false };
  }));
  const mapped = await Promise.all(batches.map(async ({ kind, hits }) => ({
    kind,
    hits,
    matches: await bridgeTmdbHits(client, kind === "movie" ? "movie" : "series", hits, pageSize),
  })));
  const combined = [];
  for (const batch of mapped) {
    for (const hit of batch.hits) {
      const match = batch.matches.get(Number(hit.id));
      if (!match) continue;
      const type = batch.kind === "movie" ? "movie" : "series";
      combined.push({
        raw: liveRaw(match, hit, type),
        date: String(hit.release_date || hit.first_air_date || ""),
        popularity: Number(hit.popularity) || 0,
      });
    }
  }
  combined.sort((a, b) => b.date.localeCompare(a.date) || b.popularity - a.popularity);
  const out = combined.slice(0, DIRECT_CATALOG_PAGE_SIZE).map((x) => x.raw);
  if (batches.some((x) => x.failed)) out.provisional = true;
  return out;
}

function nuvioRequest(id, type, now, page, filter = {}) {
  const kind = NUVIO_KIND(type);
  const recent = new Date(now.getTime() - 240 * 86400e3).toISOString().slice(0, 10);
  const seriesRecent = new Date(now.getTime() - 180 * 86400e3).toISOString().slice(0, 10);
  const movieFuture = new Date(now.getTime() + 90 * 86400e3).toISOString().slice(0, 10);
  const future = new Date(now.getTime() + 365 * 86400e3).toISOString().slice(0, 10);
  const params = { page, include_adult: "false" };
  let endpoint = `discover/${kind}`;
  switch (id) {
    case "trending-movies":
    case "trending-series":
      endpoint = `trending/${kind}/week`;
      delete params.include_adult;
      break;
    case "popular-movies":
    case "popular-series":
      params.sort_by = "popularity.desc";
      break;
    case "critically-acclaimed-movies":
    case "critically-acclaimed-series":
      Object.assign(params, { sort_by: "vote_average.desc", "vote_average.gte": 7, "vote_count.gte": 250 });
      break;
    case "new-and-upcoming-movies":
      Object.assign(params, { "primary_release_date.gte": recent, "primary_release_date.lte": movieFuture, sort_by: "popularity.desc" });
      break;
    case "new-and-returning-series":
      Object.assign(params, { "first_air_date.gte": seriesRecent, "first_air_date.lte": future, with_status: "0|1|2", sort_by: "first_air_date.desc" });
      break;
    case "international-cinema":
    case "international-series":
      Object.assign(params, { without_original_language: "en", sort_by: "popularity.desc" });
      break;
    case "limited-series":
      Object.assign(params, { with_type: 2, sort_by: "popularity.desc" });
      break;
    case "documentaries":
    case "documentary-series":
      Object.assign(params, { with_genres: 99, sort_by: "popularity.desc" });
      break;
    case "family-movies":
    case "family-series":
      Object.assign(params, { with_genres: 10751, sort_by: "popularity.desc" });
      break;
    case "independent-and-festival-picks":
      Object.assign(params, { sort_by: "popularity.desc" });
      break;
    default:
      return null;
  }
  if (filter.genreId && !params.with_genres) {
    params.with_genres = Number(filter.genreId);
    if (id === "trending-movies" || id === "trending-series") {
      endpoint = `discover/${kind}`;
      params.sort_by = "popularity.desc";
      params.include_adult = "false";
    }
  }
  if (filter.language) params.with_original_language = filter.language;
  if (filter.year) {
    params[kind === "movie" ? "primary_release_year" : "first_air_date_year"] = Number(filter.year);
  }
  return { endpoint, params };
}

export async function directNuvioSlice({ client, tmdb, id, type, genre = null, skip = 0, now = new Date() }) {
  if (!client || !tmdb || !NUVIO_CATALOGS.some((c) => c.id === id)) {
    const empty = [];
    empty.provisional = true;
    return empty;
  }
  const def = NUVIO_CATALOGS.find((c) => c.id === id);
  const option = genre ? discoverOptions(id).find((o) => o.label === genre) : null;
  if (genre && !option) return [];
  const filter = option?.filter || {};
  const page = Math.floor(Math.max(0, Number(skip) || 0) / DIRECT_CATALOG_PAGE_SIZE) + 1;
  const request = nuvioRequest(id, type, now, page, filter);
  if (!request) return [];
  if (id === "independent-and-festival-picks") {
    const keywords = await Promise.all(["independent film", "film festival", "Sundance"].map(async (query) => {
      const found = await tmdb.get("search/keyword", { query, page: 1 }).catch(() => null);
      const rows = Array.isArray(found?.results) ? found.results : [];
      const exact = rows.find((x) => String(x.name || "").toLowerCase() === query.toLowerCase());
      return Number(exact?.id || rows[0]?.id) || null;
    }));
    const ids = [...new Set(keywords.filter(Boolean))];
    if (!ids.length) return [];
    request.params.with_keywords = ids.join("|");
  }
  const body = await tmdb.get(request.endpoint, request.params).catch(() => null);
  if (!body || !Array.isArray(body.results)) {
    const empty = [];
    empty.provisional = true;
    return empty;
  }
  let hits = body.results;
  if (filter.genreId) hits = hits.filter((h) => Array.isArray(h.genre_ids) && h.genre_ids.includes(Number(filter.genreId)));
  if (filter.language) hits = hits.filter((h) => String(h.original_language || "") === String(filter.language));
  if (filter.year) hits = hits.filter((h) => dateYear(h.release_date || h.first_air_date) === Number(filter.year));
  const matches = await bridgeTmdbHits(client, type, hits, DIRECT_CATALOG_PAGE_SIZE);
  const out = hits.map((hit) => liveRaw(matches.get(Number(hit.id)), hit, type)).filter(Boolean).slice(0, DIRECT_CATALOG_PAGE_SIZE);
  // A successful TMDB response with no CinemaBox-linked titles is a valid empty shelf.
  return out;
}
