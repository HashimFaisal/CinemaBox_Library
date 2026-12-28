// Custom lists (3.18.0), as AIOMetadata's list catalogs: any public TMDB list
// (https://www.themoviedb.org/list/8704342) becomes a home row, kept to the
// titles CinemaBox has so every card opens and plays. The settings page puts
// the list ids and row names in the addon URL (userconfig.js "tl"); the
// catalog answer depends only on the list id, so a warm runtime can reuse
// its short-lived cached response:
//
//   /catalog/movie/cbx-tl-{listId}.json   (+ /skip=N.json)
//
// Cost: at most LIST_PAGES TMDB calls and 2 in-memory identity lookups per list,
// cached in the runtime for CACHE.tmdbList.

import { upstreamType } from "./mappers.js";

export const LIST_PREFIX = "cbx-tl-";
export const LIST_MAX_ROWS = 10;
export const LIST_PAGES = 5;
export const LIST_NAME_MAX = 40;

// "8704342" | "https://www.themoviedb.org/list/8704342-name" | ".../4/list/8704342" -> 8704342 | null
export function parseListInput(value) {
  const v = String(value || "").trim();
  const m = /^(\d{1,10})$/.exec(v) || /themoviedb\.org\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?(?:4\/)?list\/(\d{1,10})/.exec(v);
  const n = m ? Number(m[1]) : 0;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export const listCatalogId = (id) => `${LIST_PREFIX}${id}`;
export function parseListCatalogId(id) {
  const m = /^cbx-tl-(\d{1,10})$/.exec(String(id || ""));
  return m ? Number(m[1]) : null;
}

// userconfig "tl": [[id, name], ...] -> [{ id, name }] (unique ids, at most LIST_MAX_ROWS).
export function normalizeLists(raw) {
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(raw) ? raw : []) {
    const [rawId, rawName] = Array.isArray(entry) ? entry : [entry?.i ?? entry?.id, entry?.n ?? entry?.name];
    const id = parseListInput(rawId);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = String(rawName ?? "").replace(/\s+/g, " ").trim().slice(0, LIST_NAME_MAX) || `قائمة ${id}`;
    out.push({ id, name });
    if (out.length >= LIST_MAX_ROWS) break;
  }
  return out;
}

// TMDB list pages -> [{ ext, type }] in list order, and whether all pages answered.
export async function listEntries(tmdb, listId, pages = LIST_PAGES) {
  const entries = [];
  const seen = new Set();
  let complete = true;
  for (let page = 1; page <= pages; page++) {
    const body = await tmdb.get(`list/${listId}`, { language: "ar", page }).catch(() => undefined);
    if (body === undefined) {
      complete = false;
      break;
    }
    if (!body) break; // 404: no such (or private) list
    for (const r of Array.isArray(body.items) ? body.items : []) {
      const type = r?.media_type === "movie" ? "movie" : r?.media_type === "tv" ? "series" : null;
      const ext = Number(r?.id);
      if (!type || !Number.isInteger(ext) || ext <= 0 || seen.has(`${type}${ext}`)) continue;
      seen.add(`${type}${ext}`);
      entries.push({ ext, type });
    }
    const total = Number(body.total_pages) || 1;
    if (page >= total) break;
  }
  return { entries, complete };
}

// -> { raw: [{ id, type }], complete } (raw CinemaBox items, in list order).
export async function listItems({ registry, tmdb, listId }) {
  if (!tmdb || !registry?.resolveMany || !listId) return { raw: [], complete: true };
  const { entries, complete } = await listEntries(tmdb, listId);
  if (!entries.length) return { raw: [], complete };
  const found = await registry.resolveMany(entries.map((e) => ({ scheme: "tmdb", ext: e.ext, type: e.type }))).catch(() => null);
  if (!found) return { raw: [], complete: false };
  const raw = [];
  const seen = new Set();
  found.forEach((hit, i) => {
    if (!hit?.cbx || hit.type !== entries[i].type) return;
    const k = `${hit.type}${hit.cbx}`;
    if (seen.has(k)) return;
    seen.add(k);
    raw.push({ id: hit.cbx, type: upstreamType(hit.type) });
  });
  return { raw, complete };
}
