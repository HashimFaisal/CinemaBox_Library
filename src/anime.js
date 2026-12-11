// Anime ids (3.15.0): MyAnimeList, AniList, Kitsu and AniDB ids of an anime,
// from the public Fribb/anime-lists mapping (as AIOMetadata's id mapper).
// scripts/build-anime.mjs writes static shards, read through ASSETS:
//
//   /an/{n}.json  { "tv:1429": [mal, anilist, kitsu, anidb], "movie:129": [...] }  n = tmdb % AN_SHARDS
//
// A title page then links to its MyAnimeList / AniList pages and carries the
// ids in app_extras.animeIds for apps and plugins that use them.

export const AN_SHARDS = 16;
export const anShard = (tmdb) => Number(tmdb) % AN_SHARDS;
export const anKey = (type, tmdb) => `${type === "movie" ? "movie" : "tv"}:${Number(tmdb)}`;

// One Fribb entry -> [key, ids] | null (season 1 / the whole show only).
export function animeEntry(e) {
  const t = e?.themoviedb_id;
  const tv = Number(t?.tv);
  const movie = Number(t?.movie);
  const key = tv > 0 ? `tv:${tv}` : movie > 0 ? `movie:${movie}` : null;
  if (!key) return null;
  const season = Number(e?.season?.tmdb);
  if (tv > 0 && Number.isFinite(season) && season > 1) return null;
  const ids = [e.mal_id, e.anilist_id, e.kitsu_id, e.anidb_id].map((v) => (Number(v) > 0 ? Number(v) : 0));
  return ids.some(Boolean) ? [key, ids] : null;
}

export function animeLinks(ids) {
  if (!Array.isArray(ids)) return null;
  const [mal, anilist, kitsu, anidb] = ids;
  const out = {};
  if (mal) out.mal = mal;
  if (anilist) out.anilist = anilist;
  if (kitsu) out.kitsu = kitsu;
  if (anidb) out.anidb = anidb;
  return Object.keys(out).length ? out : null;
}

let assets = null;
const cache = new Map();
const TTL_MS = 6 * 60 * 60 * 1000;

export function useAnimeAssets(binding) {
  if (binding && typeof binding.fetch === "function") assets = binding;
}
export function clearAnimeCache() {
  cache.clear();
}

export async function animeIds(type, tmdb, { now = Date.now() } = {}) {
  if (!assets || !(Number(tmdb) > 0)) return null;
  const n = anShard(tmdb);
  let hit = cache.get(n);
  if (!hit || now - hit.at >= TTL_MS) {
    hit = { at: now, data: assets.fetch(new Request(`https://assets.local/an/${n}.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null) };
    cache.set(n, hit);
  }
  const table = await hit.data;
  return animeLinks(table?.[anKey(type, tmdb)]);
}

// Adds the ids and the MyAnimeList / AniList links to a meta.
export function applyAnimeIds(meta, ids) {
  if (!meta || !ids) return meta;
  meta.app_extras = { ...(meta.app_extras || {}), animeIds: ids };
  const links = Array.isArray(meta.links) ? meta.links : [];
  if (ids.mal) links.push({ name: "MyAnimeList", category: "Anime", url: `https://myanimelist.net/anime/${ids.mal}` });
  if (ids.anilist) links.push({ name: "AniList", category: "Anime", url: `https://anilist.co/anime/${ids.anilist}` });
  meta.links = links;
  return meta;
}

// Filler episodes (3.20.0): which episodes of an anime are filler, mixed
// canon/filler or a recap, from the weekly animefillerlist.com dataset keyed by
// MyAnimeList id (the same source AIOMetadata reads). scripts/build-anime.mjs
// writes /an/fillers.json { "<mal>": { n: episodes, f: [...], m: [...], r: [...] } }
// with episode numbers counted from the first episode of the whole show.
export const FILLER_MARKS = { f: "فلر", m: "مختلط", r: "ملخص" };

// One dataset show -> compact entry | null (nothing to mark).
export function fillerEntry(show) {
  const nums = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  const out = { n: Number(show?.episodes) || 0 };
  const f = nums(show?.filler);
  const m = nums(show?.mixed);
  const r = nums(show?.recap);
  if (f.length) out.f = f;
  if (m.length) out.m = m;
  if (r.length) out.r = r;
  return f.length || m.length || r.length ? out : null;
}

let fillerHit = null;
export function clearFillerCache() {
  fillerHit = null;
}

export async function animeFillers(mal, { now = Date.now() } = {}) {
  if (!assets || !(Number(mal) > 0)) return null;
  if (!fillerHit || now - fillerHit.at >= TTL_MS) {
    fillerHit = { at: now, data: assets.fetch(new Request("https://assets.local/an/fillers.json")).then((r) => (r.ok ? r.json() : null)).catch(() => null) };
  }
  const table = await fillerHit.data;
  return table?.[String(Number(mal))] || null;
}

// The count only lines up when nothing is missing: seasons 1, 2, 3... and in
// each season episodes 1, 2, 3... (or numbering that goes on from the season
// before, as some shows are filed).
export function countable(regular) {
  if (!regular.length || Number(regular[0].season) !== 1 || Number(regular[0].episode) !== 1) return false;
  for (let i = 1; i < regular.length; i++) {
    const a = regular[i - 1];
    const b = regular[i];
    if (b.season === a.season) {
      if (b.episode !== a.episode + 1) return false;
    } else if (b.season !== a.season + 1 || (b.episode !== 1 && b.episode !== a.episode + 1)) return false;
  }
  return true;
}

// Episodes numbered from the start of the show, gaps allowed: the first is 1
// and numbers only go up across seasons (a later season never restarts at 1).
export function absoluteNumbering(regular) {
  if (!regular.length || Number(regular[0].episode) !== 1) return false;
  for (let i = 1; i < regular.length; i++) if (!(regular[i].episode > regular[i - 1].episode)) return false;
  return true;
}

// Marks the episode titles of a series. The dataset counts episodes from the
// start of the show, so the regular episodes (specials left out) are counted in
// season order; when CinemaBox has more episodes than the dataset knows the
// count may not line up past that point, so those are left unmarked.
export function applyFillers(meta, entry) {
  if (!meta || !entry || !Array.isArray(meta.videos)) return 0;
  const kind = new Map();
  for (const k of ["m", "f", "r"]) for (const n of entry[k] || []) kind.set(n, k);
  const regular = meta.videos.filter((v) => Number(v.season) > 0 && Number(v.episode) > 0).sort((a, b) => a.season - b.season || a.episode - b.episode);
  // 3.21.4: one missing episode (Naruto 215 on CinemaBox) cancelled every
  // mark. When episodes are numbered from the start of the show (numbers only
  // go up, never restart in a later season) the number itself is the count.
  let position;
  if (countable(regular)) position = (v, i) => i + 1;
  else if (absoluteNumbering(regular)) position = (v) => Number(v.episode);
  else return 0;
  const limit = entry.n > 0 ? entry.n : Infinity;
  let marked = 0;
  const counts = { f: 0, m: 0, r: 0 };
  regular.forEach((v, i) => {
    const at = position(v, i);
    const k = at <= limit ? kind.get(at) : null;
    if (!k) return;
    v.title = `${v.title || ""} [${FILLER_MARKS[k]}]`.trim();
    v.fillerType = k === "f" ? "filler" : k === "m" ? "mixed" : "recap";
    counts[k]++;
    marked++;
  });
  if (marked) meta.app_extras = { ...(meta.app_extras || {}), fillers: { filler: counts.f, mixed: counts.m, recap: counts.r } };
  return marked;
}
