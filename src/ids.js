// Content ids.
//
// A title is published under a universal id when its TMDB/IMDb link is
// verified (enrichment), so that every other source installed in Nuvio
// (subtitles such as OpenSubtitles, other stream plugins, Trakt, TMDB pages)
// understands it:
//   tt1234567       verified IMDb link
//   tmdb:12345      verified TMDB link without IMDb id
//   cbx_123         no verified link (CinemaBox only)
// Episodes: {metaId}:{season}:{episode}. cbx_ ids stay valid forever (saved
// items, continue watching), and the meta of a universal id is the CinemaBox
// title it was resolved to.
//
// One external id belongs to one CinemaBox title only. CinemaBox often lists
// the same work twice (original and Arabic-dubbed copy); the copy keeps its
// cbx_ id so both stay reachable. The original wins over a dubbed copy.
//
// Which ids a title owns is kept by the identity registry (registry.js: D1,
// or the store keys below when D1 is not bound):
//   idlink:{type}:{cbxId} -> { imdb?, tmdb? } ids owned by the title ({} = none)

import { ENRICH, ID_PREFIX } from "./config.js";

export const linkKey = (type, cbxId) => `idlink:${type}:${cbxId}`;
export const tmdbKind = (type) => (type === "movie" ? "movie" : "tv");

// "cbx_1" / "tt1" / "tmdb:1" (episode suffix ignored) -> { kind, value } or null.
export function parseAnyId(id) {
  const value = String(id || "");
  let m = /^cbx_(\d+)(?::\d+:\d+)?$/.exec(value);
  if (m) return { kind: "cbx", value: Number(m[1]) };
  m = /^(tt\d{5,})(?::\d+:\d+)?$/.exec(value);
  if (m) return { kind: "imdb", value: m[1] };
  m = /^tmdb:(\d+)(?::\d+:\d+)?$/.exec(value);
  if (m) return { kind: "tmdb", value: Number(m[1]) };
  return null;
}

export function canonicalId(cbxId, link = null) {
  if (link?.imdb && /^tt\d+$/.test(link.imdb)) return link.imdb;
  if (Number.isInteger(link?.tmdb) && link.tmdb > 0) return `tmdb:${link.tmdb}`;
  return `${ID_PREFIX}${cbxId}`;
}

export const isDubbed = (title) => /مدبلج|dubbed/i.test(String(title || ""));

// Copy rank of a CinemaBox title of a work; lower wins the external ids:
//   0 original title, 1 Arabic-only title of a non-Arabic work, 2 dubbed copy.
// originalLanguage: ISO 639-1 code of the work (TMDB), null when unknown
// (then the title is treated as original, as before Phase 2).
export const COPY_RANK = { original: 0, arabicOnly: 1, dubbed: 2 };
export function copyRank(title, originalLanguage = null) {
  const t = String(title || "");
  if (isDubbed(t)) return COPY_RANK.dubbed;
  const lang = typeof originalLanguage === "string" ? originalLanguage.toLowerCase() : "";
  if (lang && lang !== "ar" && /[\u0600-\u06FF]/.test(t) && !/\p{Script=Latin}/u.test(t)) return COPY_RANK.arabicOnly;
  return COPY_RANK.original;
}
// Rank of a stored owner (3.0.0 / Phase 1 wrote dubbed: true).
export const rankOf = (v) => (v === true ? COPY_RANK.dubbed : Number.isInteger(Number(v)) && Number(v) > 0 ? Math.min(Number(v), 2) : 0);

// Claims an external id (xref key) for a title. The current owner is kept
// unless it is the same title, or a copy of higher rank than this title.
// Returns true when this title owns the id afterwards.
export async function claimXref(store, key, xref) {
  const cur = await store.get(key);
  if (cur?.cbx && cur.type === xref.type && cur.cbx !== xref.cbx && !(rankOf(cur.dubbed) > rankOf(xref.dubbed))) return false;
  await store.put(key, xref, ENRICH.ttl.xref);
  return true;
}
