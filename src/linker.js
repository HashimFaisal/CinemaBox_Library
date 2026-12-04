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
// Composite titles (titleParts): CinemaBox writes most Turkish (and some
// other) works as "Original-Arabic" (Çiçekçi Kız-بائعة الزهور), "Original
// Arabic" (Gelin العروس) or "English - Original" (Mr Dread - Dehset Bey), and
// dubbed copies as "Arabic مدبلج". The parts are searched separately, and a
// candidate must match:
//   - the full title, or
//   - the Latin part of an "Original-Arabic" title (the Arabic part alone is
//     often a generic translation, so it is never enough), or
//   - both parts of an "English - Original" title.
// The suffix «مدبلج» / «مترجم» is removed before matching; the copy is then
// told apart from the original by the identity registry (registry.js rank).
//
// Person identity is never decided by name alone across titles: a CinemaBox
// cast name is matched only against the credits of the same verified title,
// and from then on the TMDB person id is the person's stable id.

import { ENRICH } from "./config.js";

// Version of the matching rules, stored with every link. Titles left
// unlinked by an older version are checked again by the backfill.
export const LINKER_VERSION = 5;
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
    // Turkish dotless i (NFKD keeps it): "Kız" and "Kiz" are the same title.
    .replace(/ı/g, "i")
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

const LATIN = /\p{Script=Latin}/u;
const hasArabic = (v) => ARABIC.test(v);
const hasLatin = (v) => LATIN.test(v);
// "مدبلج" / "مترجم" (dubbed / subtitled) at the end, with or without brackets.
const COPY_SUFFIX = /[\s\-–—(\[]*(?:مدبلج|مدبلجه|مدبلجة|مترجم|مترجمه|مترجمة|dubbed|arabic dub(?:bed)?)[\s)\]]*$/iu;

// Parts of a CinemaBox title (see the header). Returns
//   { full, base, latin, arabic, pair }
//   full    the title as written
//   base    the title without the dubbed / subtitled suffix
//   latin   original (Latin-script) part of an "Original-Arabic" title, or null
//   arabic  Arabic part of such a title, or null
//   pair    [english, original] of an "English - Original" title, or null
export function titleParts(title) {
  const full = String(title || "").trim();
  const base = full.replace(COPY_SUFFIX, "").trim() || full;
  let latin = null;
  let arabic = null;
  let pair = null;
  // Latin then Arabic (or the reverse), with or without a separator between.
  let m = /^([^\u0600-\u06FF]*\p{Script=Latin}[^\u0600-\u06FF]*?)[\s\-–—|/:]*([\u0600-\u06FF][^\p{Script=Latin}]*)$/u.exec(base);
  if (m) [latin, arabic] = [m[1], m[2]];
  else if ((m = /^([^\p{Script=Latin}]*[\u0600-\u06FF][^\p{Script=Latin}]*?)[\s\-–—|/:]+(\p{Script=Latin}[^\u0600-\u06FF]*)$/u.exec(base))) [arabic, latin] = [m[1], m[2]];
  if (latin) latin = latin.replace(/[\s\-–—|/:]+$/u, "").trim() || null;
  if (arabic) arabic = arabic.replace(/^[\s\-–—|/:]+/u, "").trim() || null;
  if (!latin || !arabic || normalizeName(latin).length < 2 || normalizeName(arabic).length < 2) [latin, arabic] = [null, null];
  // Two Latin parts: only with a spaced separator ("Mr Dread - Dehset Bey"),
  // so hyphenated titles (Spider-Man, Dead-End Job) are never split.
  if (!latin && !hasArabic(base)) {
    const pieces = base.split(/\s+[-–—|]\s+/u);
    if (pieces.length === 2 && pieces.every((p) => hasLatin(p) && normalizeName(p).length >= 2)) pair = pieces.map((p) => p.trim());
  }
  return { full, base, latin, arabic, pair };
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
// Searches for the parts of a title and the rule a candidate must pass
// (see the header): [{ q, lang }], (names: Set) -> matched part or null.
// "alice in borderlands" -> "alice in borderland" (words of 4+ letters).
const singular = (name) => name.split(" ").map((w) => (w.length >= 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)).join(" ");

export function titlePlan(title) {
  const parts = titleParts(title);
  const set = (v) => new Set(v ? titleVariants(v) : []);
  const whole = new Set([...set(parts.full), ...set(parts.base)]);
  const latin = set(parts.latin);
  const pair = parts.pair ? parts.pair.map(set) : null;
  const searches = [];
  const add = (q, lang) => {
    if (q && !searches.some((s) => s.q === q && s.lang === lang)) searches.push({ q, lang });
  };
  // English and Arabic searches of the title: CinemaBox uses the English
  // title for foreign works and the Arabic title for Arabic works.
  add(parts.base, "en-US");
  add(parts.base, "ar");
  if (parts.latin) add(parts.latin, "en-US");
  if (parts.arabic) add(parts.arabic, "ar");
  if (pair) for (const p of parts.pair) add(p, "en-US");
  const hit = (names, wanted) => [...wanted].some((n) => names.has(n));
  // A long Latin title one plural "s" apart ("Alice in Borderlands" vs
  // "Alice in Borderland"): accepted by linkTitle only with the same year.
  const plural = new Set([...whole].filter((n) => /^[a-z0-9 ]{12,}$/.test(n)).map(singular));
  const match = (names) => {
    if (hit(names, whole)) return "title";
    if (latin.size && hit(names, latin)) return "original";
    if (pair && pair.every((p) => hit(names, p))) return "pair";
    if (plural.size && [...names].some((n) => /^[a-z0-9 ]{12,}$/.test(n) && plural.has(singular(n)))) return "plural";
    return null;
  };
  return { parts, searches: searches.slice(0, 5), match, empty: !whole.size };
}

export async function linkTitle(tmdb, facts) {
  const kind = facts.type === "movie" ? "movie" : "tv";
  const plan = titlePlan(facts.title);
  if (plan.empty) return { none: true, reason: "no_title" };

  const searches = await Promise.all(plan.searches.map(({ q, lang }) => tmdb.search(kind, q, lang)));
  const byId = new Map();
  for (const result of searches) {
    for (const r of Array.isArray(result?.results) ? result.results : []) {
      if (!Number.isInteger(r?.id)) continue;
      const entry = byId.get(r.id) || { id: r.id, names: new Set(), date: r.release_date || r.first_air_date || "", popularity: Number(r.popularity) || 0 };
      for (const t of [r.title, r.name, r.original_title, r.original_name]) for (const v of titleVariants(t)) entry.names.add(v);
      byId.set(r.id, entry);
    }
  }
  const titled = [...byId.values()].map((c) => ({ ...c, matched: plan.match(c.names) })).filter((c) => c.matched);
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
    if (c.matched === "plural") {
      if (c.yearDiff === 0 && castOk) { ok = true; method = "title+year"; }
    } else if (kind === "movie") {
      const runtimeGap = facts.runtime && details.runtime ? Math.abs(facts.runtime - details.runtime) : 0;
      // A longer cut (extended / director's edition: Avatar 178 vs 162 min)
      // is the same film: up to 12% of the longer runtime, at least 15 min.
      const longest = Math.max(facts.runtime || 0, details.runtime || 0);
      const runtimeOk = runtimeGap <= Math.max(15, Math.round(longest * 0.12)) || overlap >= 2;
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
      // No cast from CinemaBox (many series): its date is often the first
      // episode it added, a year after the premiere (Peaky Blinders 2014 vs
      // 2013). The very title within one year is accepted; two such
      // candidates stay ambiguous (below).
      else if (!facts.cast.length && c.matched === "title" && c.yearDiff === 1) { ok = true; method = "title+year±1"; }
      // Dated by a later season (Prison Break: CinemaBox 2008, the premiere
      // 2005): with no cast, the very title is accepted when the year falls in
      // the run of a show with more than one season. The year shown then
      // comes from TMDB (2005 - 2017). Two such shows stay ambiguous (below).
      else if (!facts.cast.length && c.matched === "title" && inRun && facts.year > first && Number(details.number_of_seasons) >= 2) { ok = true; method = "title+later-season"; }
    }
    if (ok) accepted.push({ tmdbId: c.id, details, method: c.matched === "title" ? method : `${c.matched}-${method}`, overlap, yearDiff: c.yearDiff, matched: c.matched });
  });

  if (!accepted.length) return { none: true, reason: latin ? "cast_or_year_mismatch" : "year_mismatch" };
  // The very title wins over a plural "s" apart.
  if (accepted.some((a) => a.matched !== "plural")) accepted.splice(0, accepted.length, ...accepted.filter((a) => a.matched !== "plural"));
  accepted.sort((a, b) => b.overlap - a.overlap);
  if (accepted.length > 1 && accepted[0].overlap === accepted[1].overlap) return { none: true, reason: "ambiguous" };
  const best = accepted[0];
  return {
    tmdbId: best.tmdbId,
    kind,
    details: best.details,
    method: best.method,
    evidence: { castOverlap: best.overlap, yearDiff: best.yearDiff, cbxCast: facts.cast.length, candidates: titled.length, matched: best.matched, linker: LINKER_VERSION },
  };
}

// ---- OMDb (second enrichment source) -----------------------------------------
//
// Used when TMDB has no verified match (and to find the IMDb id of a TMDB
// link without one). OMDb holds IMDb titles in Latin script, so only the Latin
// searches of the title plan are sent. A candidate must pass the same rules as
// a TMDB candidate (title, type, year, cast, runtime; exactly one may pass).
// OMDb lists only the top-billed actors, so the cast rule compares those.

const omdbYear = (y) => {
  const m = /^(\d{4})(?:\s*[–-]\s*(\d{4})?)?/.exec(String(y || ""));
  return m ? { first: Number(m[1]), last: m[2] ? Number(m[2]) : /[–-]/.test(String(y)) ? 9999 : Number(m[1]) } : { first: null, last: null };
};
const omdbActors = (record) =>
  String(record?.Actors || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && !/^N\/A$/i.test(s));
const omdbMinutes = (record) => {
  const m = /(\d+)\s*min/i.exec(String(record?.Runtime || ""));
  return m ? Number(m[1]) : null;
};

// Returns { imdbId, record, method, evidence } or { none: true, reason }.
// `record` is the full OMDb record of the linked title.
export async function linkOmdb(omdb, facts) {
  if (!omdb) return { none: true, reason: "omdb_disabled" };
  const kind = facts.type === "movie" ? "movie" : "series";
  const plan = titlePlan(facts.title);
  if (plan.empty) return { none: true, reason: "no_title" };
  const queries = [...new Set(plan.searches.filter((s) => s.lang === "en-US" && hasLatin(s.q)).map((s) => s.q))].slice(0, 3);
  if (!queries.length) return { none: true, reason: "omdb_no_latin_title" };

  const byId = new Map();
  const collect = (list) => {
    for (const r of Array.isArray(list) ? list : []) {
      if (!/^tt\d+$/.test(String(r?.imdbID || "")) || (r.Type && r.Type !== kind)) continue;
      const entry = byId.get(r.imdbID) || { id: r.imdbID, names: new Set(), years: omdbYear(r.Year) };
      for (const v of titleVariants(r.Title)) entry.names.add(v);
      byId.set(r.imdbID, entry);
    }
  };
  // The year narrows common titles; without a hit the search runs without it
  // (one year apart is accepted with shared cast, and series run for years).
  for (const q of queries) {
    if (facts.year) collect(await omdb.search(q, kind, facts.year));
    if (![...byId.values()].some((c) => plan.match(c.names))) collect(await omdb.search(q, kind));
  }
  const titled = [...byId.values()].map((c) => ({ ...c, matched: plan.match(c.names) })).filter((c) => c.matched);
  if (!titled.length) return { none: true, reason: "omdb_no_title_match" };

  const scored = titled
    .map((c) => ({ ...c, yearDiff: facts.year && c.years.first ? Math.abs(c.years.first - facts.year) : null }))
    .filter((c) => kind === "series" || c.yearDiff === null || c.yearDiff <= 1)
    .sort((a, b) => (a.yearDiff ?? 99) - (b.yearDiff ?? 99))
    .slice(0, ENRICH.maxCandidates);
  if (!scored.length) return { none: true, reason: "omdb_year_mismatch" };

  const latin = isLatinCast(facts.cast);
  const records = await Promise.all(scored.map((c) => omdb.byImdb(c.id)));
  const accepted = [];
  scored.forEach((c, i) => {
    const record = records[i];
    if (!record) return;
    const overlap = facts.cast.length ? castOverlap(facts.cast, omdbActors(record)) : 0;
    const strong = overlap >= 2 || (overlap >= 1 && facts.cast.length <= 2);
    const castOk = !latin || overlap >= 1;
    let method = "";
    if (kind === "movie") {
      const runtime = omdbMinutes(record);
      const runtimeOk = !facts.runtime || !runtime || Math.abs(facts.runtime - runtime) <= 15 || overlap >= 2;
      if (c.yearDiff === 0 && castOk && runtimeOk) method = "title+year";
      else if (c.yearDiff === 1 && strong && runtimeOk) method = "title+year±1+cast";
      else if (c.yearDiff === null && strong && runtimeOk) method = "title+cast";
    } else {
      const { first, last } = omdbYear(record.Year);
      const inRun = facts.year && first && facts.year >= first && facts.year <= last;
      if (c.yearDiff === 0 && castOk) method = "title+year";
      else if (inRun && strong) method = "title+run+cast";
      else if (!facts.year && strong) method = "title+cast";
    }
    if (c.matched === "plural" && !(c.yearDiff === 0 && castOk)) method = "";
    if (method) accepted.push({ imdbId: c.id, record, method: `omdb:${c.matched === "title" ? method : `${c.matched}-${method}`}`, overlap, yearDiff: c.yearDiff, matched: c.matched });
  });
  if (!accepted.length) return { none: true, reason: latin ? "omdb_cast_or_year_mismatch" : "omdb_year_mismatch" };
  if (accepted.some((a) => a.matched !== "plural")) accepted.splice(0, accepted.length, ...accepted.filter((a) => a.matched !== "plural"));
  accepted.sort((a, b) => b.overlap - a.overlap);
  if (accepted.length > 1 && accepted[0].overlap === accepted[1].overlap) return { none: true, reason: "omdb_ambiguous" };
  const best = accepted[0];
  return {
    imdbId: best.imdbId,
    record: best.record,
    method: best.method,
    evidence: { castOverlap: best.overlap, yearDiff: best.yearDiff, cbxCast: facts.cast.length, candidates: titled.length, matched: best.matched, linker: LINKER_VERSION, source: "omdb" },
  };
}

// An OMDb record and a TMDB title are the same work: same type, same first
// year and one of the TMDB titles equals the OMDb title (IMDb id missing on
// TMDB, found on OMDb).
export function sameWork(omdbRecord, tmdbDetails, kind) {
  if (!omdbRecord || !tmdbDetails) return false;
  if ((kind === "movie" ? "movie" : "series") !== omdbRecord.Type) return false;
  const year = omdbYear(omdbRecord.Year).first;
  const tmdbYear = yearOf(tmdbDetails.release_date || tmdbDetails.first_air_date);
  if (!year || !tmdbYear || year !== tmdbYear) return false;
  const names = new Set();
  for (const t of [tmdbDetails.title, tmdbDetails.name, tmdbDetails.original_title, tmdbDetails.original_name]) for (const v of titleVariants(t)) names.add(v);
  for (const tr of tmdbDetails?.translations?.translations || []) if (tr?.iso_639_1 === "en") for (const v of titleVariants(tr.data?.title || tr.data?.name)) names.add(v);
  return titleVariants(omdbRecord.Title).some((v) => names.has(v));
}
