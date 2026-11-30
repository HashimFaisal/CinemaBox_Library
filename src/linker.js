// Verified link between a CinemaBox title (cbx_{id}) and TMDB / IMDb.
//
// CinemaBox has no external ids, so a link is only made when the evidence is
// unambiguous; otherwise the title stays unlinked (no guessing):
//   1. Exact title: the CinemaBox title equals (after normalization) the TMDB
//      title in English or Arabic, or the original title.
//   2. Same type (movie / series).
//   3. Year: movies need the same release year (one year apart only with two or
//      more shared cast members). Series need the same first-air year, or a
//      CinemaBox year inside the show's run with shared cast.
//   4. Cast: when CinemaBox lists cast in Latin script, at least one name must
//      appear in the TMDB credits of the candidate.
//   5. Runtime (movies): more than 15 minutes apart rejects the candidate unless
//      two or more cast members match.
//   6. Exactly one candidate may pass; ties are rejected as ambiguous.
//
// Person identity is never decided by name alone across titles: a CinemaBox
// cast name is matched only against the credits of the same verified title,
// and from then on the TMDB person id is the person's stable id.

import { ENRICH } from "./config.js";
import { parseReleaseDate } from "./mappers.js";

const ARABIC = /[\u0600-\u06FF]/;

export function normalizeName(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u064B-\u065F\u0670\u0640\u200e\u200f]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function titleVariants(value) {
  const base = normalizeName(value);
  if (!base) return [];
  const out = new Set([base]);
  out.add(base.replace(/^(the|a|an) /, ""));
  out.add(base.replace(/^ال/, ""));
  return [...out].filter(Boolean);
}

const yearOf = (date) => {
  const m = /^(\d{4})-/.exec(String(date || ""));
  return m ? Number(m[1]) : null;
};

export function isLatinCast(names) {
  return names.length > 0 && names.every((n) => /[A-Za-z]/.test(n) && !ARABIC.test(n));
}

function castOverlap(cbxNames, tmdbNames) {
  const tmdb = new Set(tmdbNames.map(normalizeName).filter(Boolean));
  let n = 0;
  for (const name of new Set(cbxNames.map(normalizeName))) if (name && tmdb.has(name)) n++;
  return n;
}

function creditNames(details, kind) {
  const list = kind === "tv" ? details?.aggregate_credits?.cast : details?.credits?.cast;
  // Credits are requested in Arabic: `name` may be transliterated, while
  // `original_name` keeps the name as credited (usually Latin script).
  return (Array.isArray(list) ? list : []).flatMap((c) => [c?.name, c?.original_name]).filter(Boolean);
}

// What CinemaBox says about the title (input of the matcher).
export function cbxFacts(details, type, castNames = []) {
  const info = details?.post_info || {};
  const released = parseReleaseDate(info.release_date);
  const seconds = Number(info.length);
  return {
    id: Number(info.id),
    type,
    title: typeof info.title === "string" ? info.title.trim() : "",
    year: released ? released.getUTCFullYear() : null,
    runtime: type === "movie" && Number.isFinite(seconds) && seconds >= 60 ? Math.round(seconds / 60) : null,
    cast: castNames.filter(Boolean),
  };
}

// Returns { tmdbId, kind, details, method, evidence } or { none: true, reason }.
// `details` is the TMDB record (Arabic, with credits) of the linked title.
export async function linkTitle(tmdb, facts) {
  const kind = facts.type === "movie" ? "movie" : "tv";
  const wanted = new Set(titleVariants(facts.title));
  if (!wanted.size) return { none: true, reason: "no_title" };

  // English and Arabic searches: CinemaBox uses the English title for foreign
  // works and the Arabic title for Arabic works.
  const searches = await Promise.all(["en-US", "ar"].map((lang) => tmdb.search(kind, facts.title, lang)));
  const byId = new Map();
  for (const result of searches) {
    for (const r of Array.isArray(result?.results) ? result.results : []) {
      if (!Number.isInteger(r?.id)) continue;
      const entry = byId.get(r.id) || { id: r.id, names: new Set(), date: r.release_date || r.first_air_date || "", popularity: Number(r.popularity) || 0 };
      for (const t of [r.title, r.name, r.original_title, r.original_name]) for (const v of titleVariants(t)) entry.names.add(v);
      byId.set(r.id, entry);
    }
  }
  const titled = [...byId.values()].filter((c) => [...c.names].some((n) => wanted.has(n)));
  if (!titled.length) return { none: true, reason: "no_title_match" };

  const scored = titled
    .map((c) => ({ ...c, year: yearOf(c.date), yearDiff: facts.year && yearOf(c.date) ? Math.abs(yearOf(c.date) - facts.year) : null }))
    .filter((c) => kind === "tv" || c.yearDiff === null || c.yearDiff <= 1)
    .sort((a, b) => (a.yearDiff ?? 99) - (b.yearDiff ?? 99) || b.popularity - a.popularity)
    .slice(0, ENRICH.maxCandidates);
  if (!scored.length) return { none: true, reason: "year_mismatch" };

  const latin = isLatinCast(facts.cast);
  const detailed = await Promise.all(scored.map((c) => (kind === "movie" ? tmdb.movie(c.id) : tmdb.tv(c.id)).catch(() => null)));
  const accepted = [];
  scored.forEach((c, i) => {
    const details = detailed[i];
    if (!details) return;
    const overlap = facts.cast.length ? castOverlap(facts.cast, creditNames(details, kind)) : 0;
    const strong = overlap >= 2 || (overlap >= 1 && facts.cast.length <= 2);
    const castOk = !latin || overlap >= 1;
    let ok = false;
    let method = "";
    if (kind === "movie") {
      const runtimeGap = facts.runtime && details.runtime ? Math.abs(facts.runtime - details.runtime) : 0;
      const runtimeOk = runtimeGap <= 15 || overlap >= 2;
      if (c.yearDiff === 0 && castOk && runtimeOk) { ok = true; method = "title+year"; }
      else if (c.yearDiff === 1 && strong && runtimeOk) { ok = true; method = "title+year±1+cast"; }
      else if (c.yearDiff === null && strong && runtimeOk) { ok = true; method = "title+cast"; }
    } else {
      const first = yearOf(details.first_air_date);
      const last = yearOf(details.last_air_date) || first;
      const inRun = facts.year && first && facts.year >= first && facts.year <= (details.in_production ? 9999 : last);
      if (c.yearDiff === 0 && castOk) { ok = true; method = "title+year"; }
      else if (inRun && strong) { ok = true; method = "title+run+cast"; }
      else if (!facts.year && strong) { ok = true; method = "title+cast"; }
    }
    if (ok) accepted.push({ tmdbId: c.id, details, method, overlap, yearDiff: c.yearDiff });
  });

  if (!accepted.length) return { none: true, reason: latin ? "cast_or_year_mismatch" : "year_mismatch" };
  accepted.sort((a, b) => b.overlap - a.overlap);
  if (accepted.length > 1 && accepted[0].overlap === accepted[1].overlap) return { none: true, reason: "ambiguous" };
  const best = accepted[0];
  return {
    tmdbId: best.tmdbId,
    kind,
    details: best.details,
    method: best.method,
    evidence: { castOverlap: best.overlap, yearDiff: best.yearDiff, cbxCast: facts.cast.length, candidates: titled.length },
  };
}
