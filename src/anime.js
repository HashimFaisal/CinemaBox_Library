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
