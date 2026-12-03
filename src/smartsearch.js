// Smart search of the search catalogs (cbx-search-*, cbx-people-*).
//
// CinemaBox's own search matches the title as written in CinemaBox only:
// "spiderman" finds nothing (the title is "Spider-Man"), an actor's name finds
// unrelated titles that merely look alike, and an Arabic query does not reach
// a foreign title stored under its English name. TMDB understands all of
// these (alternative titles, translations, people). Its results are turned
// back into CinemaBox titles, so only titles that CinemaBox can play are ever
// listed and every id stays the library's own:
//
//   1. TMDB title found in the identity registry (verified link) -> its title.
//   2. Otherwise its English / original title is looked up in CinemaBox
//      search and kept only on an exact title match (year within one year).
//   3. A person (actor, director): their works found in the registry.
//   4. An IMDb id (tt...) or tmdb:N: the title that owns it.
//
// CinemaBox's own results stay: exact title matches first, then the TMDB
// results, then the other CinemaBox results that contain the query. The
// loose look-alikes ("Mank" for "Tom Hanks") are only kept when nothing else
// is found, so a search never answers with less than before.
//
// Without TMDB (no key) the search is CinemaBox's alone, as before.

import { SMART_SEARCH } from "./config.js";
import { normalizeName, titleVariants } from "./linker.js";
import { addonType, upstreamType } from "./mappers.js";
import { storeParts } from "./store.js";
import { tmdbImage } from "./tmdb.js";

const resultsOf = (data) => (Array.isArray(data?.results) ? data.results : []);
const ofType = (type) => (raw) => addonType(raw?.type) === type;
const compact = (v) => normalizeName(v).replace(/\s+/g, "");
const yearOf = (d) => Number(String(d || "").slice(0, 4)) || null;

export const IMDB_ID = /^tt\d{7,9}$/i;
const TMDB_ID = /^tmdb:(\d+)$/i;

export function sameTitle(a, b) {
  const wanted = new Set(titleVariants(a));
  return titleVariants(b).some((v) => wanted.has(v));
}

// Does a CinemaBox title contain the query? Words of the query (two letters
// or more), or the whole query without spaces ("spiderman" in "Spider Man 3").
export function containsQuery(title, query) {
  const t = normalizeName(title);
  const q = normalizeName(query);
  if (!t || !q) return false;
  if (compact(t).includes(compact(q))) return true;
  const words = new Set(t.split(" "));
  const qWords = q.split(" ").filter((w) => w.length >= 2);
  return qWords.length > 0 && qWords.every((w) => words.has(w) || words.has(w.replace(/^ال/, "")));
}

export const exactTitle = (title, query) => sameTitle(title, query) || compact(title) === compact(query);

// Could the query be a person's name? Two to four words, letters only.
export function looksLikeName(query) {
  const q = String(query || "").trim();
  if (!q || /[\d:()[\]?!$#@&]/.test(q)) return false;
  const words = q.split(/\s+/).filter(Boolean);
  return words.length >= 2 && words.length <= 4;
}

const itemKey = (raw) => Number(raw?.id);

// TMDB never holds a search up: past SMART_SEARCH.tmdbWaitMs (or on a TMDB
// error) the answer is CinemaBox's alone, and is not kept, so the next search
// tries TMDB again.
const LATE = Symbol("late");
function deadline(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((resolve) => (timer = setTimeout(() => resolve(LATE), ms)))]).finally(() => clearTimeout(timer));
}

// One raw item (CinemaBox search shape) for a title found through TMDB: the
// cards (cards.js) complete it; the TMDB title and poster show meanwhile.
function rawFromTmdb(cbx, type, hit) {
  const raw = { id: cbx, type: upstreamType(type) };
  const title = hit?.title || hit?.name || hit?.original_title || hit?.original_name;
  if (title) raw.title = title;
  const year = yearOf(hit?.release_date || hit?.first_air_date);
  if (year) raw.year = year;
  const poster = tmdbImage(hit?.poster_path, "w342");
  if (poster) raw.image = poster;
  return raw;
}

async function resolveHits(registry, type, hits) {
  if (!registry || !hits.length) return hits.map(() => null);
  const refs = await registry.resolveMany(hits.map((h) => ({ scheme: "tmdb", ext: String(h.id), type }))).catch(() => hits.map(() => null));
  return refs.map((r) => (r?.cbx && r.type === type ? r.cbx : null));
}

// TMDB hits without a registry link: their English / original title in
// CinemaBox search, exact title match only (and year within one year).
async function bridgeHits(client, type, hits, searchCache) {
  const bridged = await Promise.all(hits.slice(0, SMART_SEARCH.bridge).map(async (hit) => {
    const titles = [...new Set([hit.original_title, hit.original_name, hit.title, hit.name, hit._en].filter(Boolean))].slice(0, 2);
    const year = yearOf(hit.release_date || hit.first_air_date);
    for (const title of titles) {
      // Store the in-flight promise as well as its result: different TMDB hits
      // can share an original title, and should make only one CinemaBox call.
      let pending = searchCache.get(title);
      if (!pending) {
        pending = client.search({ q: title, type: upstreamType(type), page: 1, pageSize: 20 })
          .then(resultsOf).catch(() => []);
        searchCache.set(title, pending);
      }
      const results = await pending;
      const match = results.filter(ofType(type)).find((r) => {
        if (!titles.some((x) => sameTitle(x, r.title))) return false;
        const y = Number(r.year);
        return !year || !(y > 1900) || Math.abs(y - year) <= 1;
      });
      if (match) return [hit.id, match];
    }
    return null;
  }));
  return new Map(bridged.filter(Boolean));
}

async function personWorks(tmdb, registry, type, query) {
  if (!tmdb || !registry || !looksLikeName(query)) return [];
  // TMDB gives the person's name in the asked language ("ar" -> "توم هانكس"):
  // a Latin query is matched in English, an Arabic one in Arabic, and the
  // original name counts too.
  const arabic = /[\u0600-\u06FF]/.test(query);
  const found = resultsOf(await tmdb.get("search/person", { query, language: arabic ? "ar" : "en-US", include_adult: "false", page: 1 }));
  const qn = compact(query);
  const names = (p) => [p?.name, p?.original_name, ...(Array.isArray(p?.also_known_as) ? p.also_known_as : [])].filter(Boolean).map(compact);
  const person = found.find((p) => names(p).includes(qn)) || (arabic && Number(found[0]?.popularity) >= SMART_SEARCH.arabicPersonPopularity ? found[0] : null);
  if (!person?.id) return [];
  const credits = await tmdb.get(`person/${person.id}/${type === "movie" ? "movie" : "tv"}_credits`, { language: "ar" }).catch(() => null);
  const crewJobs = new Set(["Director", "Creator", "Screenplay", "Writer"]);
  const works = new Map();
  for (const w of [...(credits?.cast || []), ...(credits?.crew || []).filter((c) => crewJobs.has(c.job))]) {
    if (!w?.id) continue;
    const had = works.get(w.id);
    if (!had) works.set(w.id, w);
    else if ((Number(w.episode_count) || 0) > (Number(had.episode_count) || 0)) works.set(w.id, { ...had, episode_count: w.episode_count });
  }
  // Series: the person's own shows first (most episodes; a guest role in a
  // popular show comes after), then popularity. Movies: popularity.
  const episodes = (w) => (type === "series" ? Number(w.episode_count) || 0 : 0);
  const list = [...works.values()]
    .sort((a, b) => episodes(b) - episodes(a) || (Number(b.popularity) || 0) - (Number(a.popularity) || 0))
    .slice(0, SMART_SEARCH.personWorks);
  const ids = await resolveHits(registry, type, list);
  return list.map((w, i) => (ids[i] ? rawFromTmdb(ids[i], type, w) : null)).filter(Boolean);
}

async function idLookup(tmdb, registry, type, query) {
  const q = query.trim();
  if (!registry) return null;
  if (IMDB_ID.test(q)) {
    const ref = await registry.resolve("imdb", q.toLowerCase(), type).catch(() => null);
    if (ref?.cbx) return [{ id: ref.cbx, type: upstreamType(type) }];
    if (!tmdb) return [];
    const found = await tmdb.findImdb(q.toLowerCase(), "ar").catch(() => null);
    const hit = (type === "movie" ? found?.movie_results : found?.tv_results)?.[0];
    if (!hit) return [];
    const [cbx] = await resolveHits(registry, type, [hit]);
    return cbx ? [rawFromTmdb(cbx, type, hit)] : [];
  }
  const m = TMDB_ID.exec(q);
  if (m) {
    const ref = await registry.resolve("tmdb", m[1], type).catch(() => null);
    return ref?.cbx ? [{ id: ref.cbx, type: upstreamType(type) }] : [];
  }
  return null;
}

async function cinemaboxResults(client, type, q) {
  const first = await client.search({ q, type: upstreamType(type), page: 1, pageSize: 50 });
  const firstResults = resultsOf(first);
  const out = firstResults.filter(ofType(type));
  if (!firstResults.length || SMART_SEARCH.cbxPages < 2) return out;
  const total = Number(first?.pagination?.total_pages);
  if (Number.isFinite(total)) {
    const lastPage = Math.min(SMART_SEARCH.cbxPages, Math.max(1, total));
    const rest = await Promise.all(Array.from({ length: lastPage - 1 }, (_, i) =>
      client.search({ q, type: upstreamType(type), page: i + 2, pageSize: 50 })
        .then(resultsOf).catch(() => []),
    ));
    for (const results of rest) out.push(...results.filter(ofType(type)));
    return out;
  }
  // Older API responses without pagination metadata retain stop-on-empty.
  for (let page = 2; page <= SMART_SEARCH.cbxPages; page++) {
    const data = await client.search({ q, type: upstreamType(type), page, pageSize: 50 }).catch(() => null);
    const results = resultsOf(data);
    if (!results.length) break;
    out.push(...results.filter(ofType(type)));
  }
  return out;
}

// TMDB title search in Arabic; the English titles of the same hits are read
// from a second (English) search only when the query is not Latin, so an
// Arabic query can still reach a title CinemaBox keeps in English.
async function tmdbTitles(tmdb, type, q) {
  if (!tmdb) return [];
  const kind = type === "movie" ? "movie" : "tv";
  const latin = /\p{Script=Latin}/u.test(q) && !/[\u0600-\u06FF]/.test(q);
  const [ar, en] = await Promise.all([
    tmdb.search(kind, q, "ar").then(resultsOf),
    latin ? Promise.resolve(null) : tmdb.search(kind, q, "en-US").then(resultsOf).catch(() => []),
  ]);
  const enTitle = new Map((en || []).map((h) => [h.id, h.title || h.name]));
  const hits = ar.length ? ar : en || [];
  return hits
    .filter((h) => h?.id)
    .slice(0, SMART_SEARCH.tmdbHits)
    .map((h) => ({ ...h, _en: enTitle.get(h.id) || null }));
}

// Full ordered result list of a query (raw CinemaBox items), bounded by
// SMART_SEARCH.max. people: works of a person only (people catalogs).
export async function smartSearch({ client, tmdb = null, registry = null, type, query, people = false }) {
  const q = String(query || "").trim();
  if (!q) return [];
  const wait = SMART_SEARCH.tmdbWaitMs;
  let partial = false;
  const late = (v, fallback) => {
    if (v !== LATE) return v;
    partial = true;
    return fallback;
  };
  const done = (list) => {
    if (partial) list.partial = true;
    return list;
  };
  const ids = late(await deadline(idLookup(tmdb, registry, type, q).catch(() => null), wait), []);
  if (ids) return done(ids);
  if (people) return done(late(await deadline(personWorks(tmdb, registry, type, q).catch(() => LATE), wait), []));

  // TMDB title results and their registry links, within the wait.
  const tmdbSide = (async () => {
    const hits = await tmdbTitles(tmdb, type, q);
    const mapped = await resolveHits(registry, type, hits);
    return { hits, mapped };
  })().catch(() => LATE);
  const [cbx, side, works] = await Promise.all([
    cinemaboxResults(client, type, q),
    tmdb ? deadline(tmdbSide, wait) : { hits: [], mapped: [] },
    tmdb ? deadline(personWorks(tmdb, registry, type, q).catch(() => LATE), Math.min(wait, SMART_SEARCH.personWaitMs || wait)) : [],
  ]);
  const { hits, mapped } = late(side, { hits: [], mapped: [] });
  const personList = late(works, []);

  const searchCache = new Map();
  const unmapped = hits.filter((h, i) => !mapped[i]);
  const bridged = unmapped.length ? await bridgeHits(client, type, unmapped, searchCache) : new Map();
  const fromTmdb = [];
  hits.forEach((h, i) => {
    if (mapped[i]) fromTmdb.push(rawFromTmdb(mapped[i], type, h));
    else if (bridged.has(h.id)) fromTmdb.push(bridged.get(h.id));
  });

  const exact = cbx.filter((r) => exactTitle(r.title, q));
  const related = cbx.filter((r) => !exactTitle(r.title, q) && containsQuery(r.title, q));
  const loose = cbx.filter((r) => !exactTitle(r.title, q) && !containsQuery(r.title, q));
  const ordered = [...exact, ...fromTmdb, ...personList, ...related];
  // Nothing better than the look-alikes: CinemaBox's answer as before.
  if (!fromTmdb.length && !personList.length) ordered.push(...loose);

  const seen = new Set();
  const out = [];
  for (const raw of ordered) {
    const k = itemKey(raw);
    if (!Number.isInteger(k) || k <= 0 || seen.has(k)) continue;
    seen.add(k);
    out.push(raw);
    if (out.length >= SMART_SEARCH.max) break;
  }
  return done(out);
}

// The full list is kept briefly at the edge, so the next pages (skip) and
// the same query from other users read it instead of searching again.
export async function smartSearchPage({ store, skip = 0, pageSize, ...args }) {
  const parts = store ? storeParts(store) : {};
  const edge = parts.edge && parts.edge !== parts.kv ? parts.edge : null;
  const key = `ss3:${args.people ? "p" : "t"}:${args.type}:${normalizeName(args.query)}`;
  let list = edge ? await edge.get(key).catch(() => null) : null;
  if (!Array.isArray(list)) {
    list = await smartSearch(args);
    // An empty answer is not kept: it may come from a passing TMDB / D1 issue.
    if (edge && !list.partial && list.length) await edge.put(key, list, SMART_SEARCH.ttl).catch(() => null);
  }
  const page = list.slice(skip, skip + pageSize);
  // Answered without TMDB (too slow), or nothing found: cached briefly
  // (catalogs.js provisional).
  if (list.partial || !list.length) page.provisional = true;
  return page;
}
