// "Similar titles" (3.13.0): TMDB recommendations of a title, kept only when
// CinemaBox has them, so every card opens and plays. Served as a catalog with
// a required `similar` extra (the AIOStreams / Stremio protocol AIOMetadata
// follows): apps never show it as a home row, they ask it for one title:
//
//   /catalog/{type}/cbx-similar/similar={id}.json   id: tt..., tmdb:N, cbx_N
//
// Cost: at most 2 TMDB calls and 2 in-memory identity lookups, cached per runtime for a day.

import { parseContentId, upstreamType } from "./mappers.js";

export const SIMILAR_ID = "cbx-similar";
export const SIMILAR_CATALOGS = [
  { id: SIMILAR_ID, type: "movie", name: "أفلام مشابهة" },
  { id: SIMILAR_ID, type: "series", name: "مسلسلات مشابهة" },
];
export const SIMILAR_MAX = 30;

// "tt0111161" | "tmdb:278" | "cbx_123" -> { imdb } | { tmdb } | { cbx } | null
export function parseSimilarId(value) {
  const v = String(value || "").trim();
  if (/^tt\d{5,10}$/.test(v)) return { imdb: v };
  const t = /^tmdb:(\d+)$/.exec(v);
  if (t) return { tmdb: Number(t[1]) };
  const cbx = parseContentId(v);
  return cbx ? { cbx } : null;
}

async function sourceIds(registry, type, ref) {
  if (ref.tmdb) return { tmdb: ref.tmdb, cbx: null };
  let cbx = ref.cbx || null;
  if (!cbx && ref.imdb && registry?.resolve) cbx = (await registry.resolve("imdb", ref.imdb, type).catch(() => null))?.cbx || null;
  if (!cbx) return { tmdb: null, cbx: null };
  let tmdb = registry?.tmdbOf ? await registry.tmdbOf(type, cbx) : null;
  if (!tmdb && registry?.owned) tmdb = Number((await registry.owned(type, cbx).catch(() => null))?.tmdb) || null;
  return { tmdb, cbx };
}

// TMDB ids, recommendations first, then "similar" when there are few.
export async function tmdbNeighbours(tmdb, type, id) {
  const kind = type === "movie" ? "movie" : "tv";
  const page = (path) => tmdb.get(`${kind}/${id}/${path}`, { language: "ar", page: 1 }).catch(() => null);
  const recs = await page("recommendations");
  const ids = [];
  const add = (body) => {
    for (const r of Array.isArray(body?.results) ? body.results : []) {
      const n = Number(r?.id);
      if (Number.isInteger(n) && n > 0 && n !== Number(id) && !ids.includes(n)) ids.push(n);
    }
  };
  add(recs);
  if (ids.length < 12) add(await page("similar"));
  return { ids, ok: recs !== null };
}

// -> { raw: [{ id, type }], complete } (raw CinemaBox items, best first).
export async function similarItems({ registry, tmdb, type, similar, max = SIMILAR_MAX }) {
  const ref = parseSimilarId(similar);
  if (!ref || !tmdb || !registry?.resolveMany) return { raw: [], complete: true };
  const src = await sourceIds(registry, type, ref);
  if (!src.tmdb) return { raw: [], complete: true };
  const { ids, ok } = await tmdbNeighbours(tmdb, type, src.tmdb);
  if (!ids.length) return { raw: [], complete: ok };
  const found = await registry.resolveMany(ids.map((ext) => ({ scheme: "tmdb", ext, type }))).catch(() => null);
  if (!found) return { raw: [], complete: false };
  const seen = new Set(src.cbx ? [src.cbx] : []);
  const raw = [];
  for (const hit of found) {
    if (!hit?.cbx || hit.type !== type || seen.has(hit.cbx)) continue;
    seen.add(hit.cbx);
    raw.push({ id: hit.cbx, type: upstreamType(type) });
    if (raw.length >= max) break;
  }
  return { raw, complete: ok };
}
