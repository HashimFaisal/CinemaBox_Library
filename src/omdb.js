// OMDb client (https://www.omdbapi.com), the second enrichment source. OMDb
// republishes IMDb data under its own license (free key: 1000 requests/day).
// Enabled with the OMDB_API_KEY environment variable.
//
// OMDb is used in two ways (enrich.js):
//   1. With the IMDb id of a TMDB link: IMDb rating and vote count, Rotten
//      Tomatoes / Metacritic, domestic (US & Canada) box office, awards, age
//      rating, and every field TMDB leaves empty.
//   2. On its own, when TMDB has no verified match: the title is searched on
//      OMDb (linker.js linkOmdb, same verification rules as TMDB) and the IMDb
//      record becomes the enrichment of the title.
//
// A client is created per invocation and counts its requests (budget), like
// the TMDB client. Every method returns null on failure (never throws).

import { ENRICH } from "./config.js";
import * as sharedBreaker from "./breaker.js";

export const OMDB_BASE = "https://www.omdbapi.com/";

export function createOmdb({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = ENRICH.omdbTimeoutMs, budget = ENRICH.omdbBudget, breaker = sharedBreaker } = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key) return null;
  let used = 0;
  // Requests that got no answer (quota, HTTP error, timeout, budget): the
  // record built from them is not "checked" and OMDb is asked again later.
  let failed = 0;

  async function get(params) {
    if (used >= budget || !breaker.allow("omdb")) {
      failed++;
      return null;
    }
    used++;
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") query.set(k, String(v));
    query.set("apikey", key);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${OMDB_BASE}?${query}`, { headers: { Accept: "application/json" }, signal: controller.signal });
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) breaker.failure("omdb");
        failed++;
        return null;
      }
      breaker.success("omdb");
      const data = await res.json();
      if (data && data.Response === "True") return data;
      // "Movie not found!" / "Series or season not found!" is an answer; a
      // quota or key message is not.
      if (!/not found/i.test(String(data?.Error || ""))) failed++;
      return null;
    } catch {
      breaker.failure("omdb");
      failed++;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    used: () => used,
    failed: () => failed,
    remaining: () => Math.max(0, budget - used),
    // Full record of an IMDb id (full plot).
    byImdb: (imdbId) => get({ i: imdbId, plot: "full" }),
    // Search results: [{ Title, Year, imdbID, Type }] (null when none).
    search: async (q, type, year = null) => {
      const data = await get({ s: q, type: type === "movie" ? "movie" : "series", y: year || null });
      return Array.isArray(data?.Search) ? data.Search : null;
    },
    // Episodes of one season of a series: { Episodes: [{ Title, Released, Episode, imdbRating, imdbID }] }.
    season: (imdbId, season) => get({ i: imdbId, Season: season }),
  };
}

const na = (v) => typeof v !== "string" || !v.trim() || /^N\/A$/i.test(v.trim());
const text = (v) => (na(v) ? null : v.trim());

// "$858,373,000" -> 858373000 ; "N/A" -> null
export function parseMoney(value) {
  if (typeof value !== "string") return null;
  const digits = value.replace(/[^0-9]/g, "");
  if (!digits || !/\d/.test(value) || /N\/A/i.test(value)) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// "1,234,567" -> 1234567
export function parseCount(value) {
  if (typeof value !== "string" || /N\/A/i.test(value)) return null;
  const n = Number(value.replace(/[^0-9]/g, ""));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function parseRating(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= 10 ? n : null;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

// "26 Apr 2019" -> "2019-04-26" ; "2019-04-26" kept ; "N/A" -> null
export function parseOmdbDate(value) {
  if (na(value)) return null;
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m = /^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})$/.exec(v);
  if (!m || !MONTHS[m[2].toLowerCase()]) return null;
  return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

// "2019" -> { first: 2019, last: 2019 } ; "2008–2013" -> { 2008, 2013 } ; "2019–" -> { 2019, null }
export function parseYears(value) {
  const m = /^(\d{4})(?:\s*[–-]\s*(\d{4})?)?/.exec(String(value || "").trim());
  if (!m) return { first: null, last: null, open: false };
  const ranged = /[–-]/.test(String(value));
  return { first: Number(m[1]), last: m[2] ? Number(m[2]) : ranged ? null : Number(m[1]), open: ranged && !m[2] };
}

// "181 min" -> 181
export function parseMinutes(value) {
  const m = /(\d+)\s*min/i.exec(String(value || ""));
  const n = m ? Number(m[1]) : null;
  return n && n > 0 ? n : null;
}

// "Christopher Markus (screenplay by), Stephen McFeely" -> names (roles dropped, deduplicated)
export function splitPeople(value) {
  if (na(value)) return [];
  const out = [];
  for (const part of value.split(",")) {
    const name = part.replace(/\([^)]*\)/g, "").trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

const splitList = (value) => (na(value) ? [] : [...new Set(value.split(",").map((s) => s.trim()).filter(Boolean))]);

// Language names OMDb writes -> ISO 639-1 (copy rank of the identity
// registry needs the language of the work).
const LANGUAGE_CODES = {
  arabic: "ar", english: "en", turkish: "tr", hindi: "hi", korean: "ko", japanese: "ja", spanish: "es", french: "fr",
  german: "de", italian: "it", persian: "fa", urdu: "ur", tamil: "ta", telugu: "te", malayalam: "ml", mandarin: "zh",
  chinese: "zh", cantonese: "zh", russian: "ru", portuguese: "pt", thai: "th", indonesian: "id", kurdish: "ku",
};
export const languageCode = (name) => LANGUAGE_CODES[String(name || "").trim().toLowerCase()] || null;

// Normalized fields of an OMDb record. Values missing on OMDb stay null.
export function omdbFacts(record) {
  if (!record) return null;
  const years = parseYears(record.Year);
  const ratings = Array.isArray(record.Ratings) ? record.Ratings : [];
  const rt = ratings.find((r) => r?.Source === "Rotten Tomatoes");
  const mc = text(record.Metascore);
  const languages = splitList(record.Language);
  return {
    imdbId: /^tt\d+$/.test(String(record.imdbID || "")) ? record.imdbID : null,
    type: record.Type === "series" ? "series" : record.Type === "movie" ? "movie" : null,
    title: text(record.Title),
    year: years.first,
    yearEnd: years.last,
    yearOpen: years.open,
    released: parseOmdbDate(record.Released),
    runtime: parseMinutes(record.Runtime),
    genres: splitList(record.Genre),
    directors: splitPeople(record.Director),
    writers: splitPeople(record.Writer),
    actors: splitPeople(record.Actors),
    plot: text(record.Plot),
    languages,
    languageCode: languageCode(languages[0]),
    countries: splitList(record.Country),
    awards: text(record.Awards),
    certification: text(record.Rated) && !/^(not rated|unrated)$/i.test(record.Rated.trim()) ? record.Rated.trim() : null,
    poster: typeof record.Poster === "string" && /^https:\/\//.test(record.Poster) ? record.Poster : null,
    imdbRating: parseRating(record.imdbRating),
    imdbVotes: parseCount(record.imdbVotes),
    domestic: parseMoney(record.BoxOffice),
    rottenTomatoes: rt && /^\d+%$/.test(String(rt.Value)) ? rt.Value : null,
    metacritic: mc && /^\d+$/.test(mc) ? Number(mc) : null,
    production: text(record.Production),
    totalSeasons: Number.isInteger(Number(record.totalSeasons)) && Number(record.totalSeasons) > 0 ? Number(record.totalSeasons) : null,
  };
}
