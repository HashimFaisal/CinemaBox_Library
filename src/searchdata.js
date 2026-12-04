// Library data built outside the Worker (scripts/build-search-data.mjs) and
// deployed as static files, read here through the Pages ASSETS binding (no
// Worker request, no KV / D1 read):
//
//   /sd/{type}/{k}.json  sound-alike search: [[skeleton, id, title, year, image], ...]
//                        of every CinemaBox title whose skeleton starts with k
//   /sd/spans/{n}.json   { id: [first, last, ongoing] } years of linked series
//                        (n = id % SPAN_SHARDS), shown under the series name
//   /sd/names/{type}/{n}.json  [[name, id, title, year, image, alias], ...]
//                        Arabic TMDB titles of linked series ("لعبة الحبّار"
//                        for "Squid Game"), n = nameShard(normalized name)
//   /sd/years.json       { movie: { id: year }, series: { id: year } }
//                        TMDB release year of linked titles CinemaBox lists
//                        without a date (catindex.js buildIndex)
//
// The skeleton of a title is its consonants in coarse sound classes, the
// same for Latin and Arabic letters, with doubled letters collapsed:
//   "Interstellar" = "انترستيلر" = "NTRSTLR"
//   "Breaking Bad" = "بريكنج باد" = "BRKNJBD"
//   "Oppenheimer" = "opennheimer" = "اوبنهايمر" = "BNMR"
// so a transliteration or a vowel / doubled-letter typo finds the title.

import { normalizeName } from "./linker.js";

const KEY_LEN = 2;
export const MIN_SKELETON = 4;
const TTL_MS = 60 * 60 * 1000;
const MAX_CACHED = 64;

const LATIN_PAIRS = [["ph", "f"], ["th", "t"], ["sh", "s"], ["ch", "s"], ["kh", "k"], ["gh", "g"], ["ck", "k"], ["qu", "k"]];
const LATIN = { b: "B", p: "B", f: "F", v: "F", t: "T", d: "D", j: "J", g: "J", k: "K", c: "K", q: "K", x: "KS", s: "S", z: "S", l: "L", m: "M", n: "N", r: "R" };
const ARABIC = {
  "ب": "B", "پ": "B", "ت": "T", "ث": "T", "ج": "J", "چ": "S", "خ": "K", "د": "D", "ذ": "T", "ر": "R", "ز": "S",
  "س": "S", "ش": "S", "ص": "S", "ض": "D", "ط": "T", "ظ": "S", "غ": "J", "ف": "F", "ڤ": "F", "ق": "K", "ك": "K",
  "ک": "K", "گ": "J", "ل": "L", "م": "M", "ن": "N",
};
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

// "The Dark Knight" -> "DRKNT"; "الفيل الأزرق" -> "FLSRK" (articles dropped).
export function skeleton(text) {
  let s = String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  s = s.replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)));
  s = s.replace(/^\s*the\s+/, "");
  s = s.replace(/(^|[^\u0600-\u06FF])ال(?=[\u0600-\u06FF]{2})/g, "$1");
  s = s.replace(/تش/g, "ش");
  for (const [a, b] of LATIN_PAIRS) s = s.split(a).join(b);
  let out = "";
  for (const ch of s) {
    const c = LATIN[ch] || ARABIC[ch] || (ch >= "0" && ch <= "9" ? ch : "");
    out += c;
  }
  return out.replace(/(.)\1+/g, "$1");
}

let assets = null;
const cache = new Map();

// The Pages ASSETS binding of this invocation (addon.js); tests pass a fake.
export function useAssets(binding) {
  if (binding && typeof binding.fetch === "function") assets = binding;
}

function load(path) {
  if (!assets) return Promise.resolve(null);
  const now = Date.now();
  const hit = cache.get(path);
  if (hit && now - hit.at < TTL_MS) return hit.data;
  // The promise is cached so a page of cards reading one shard fetches it once.
  const data = assets.fetch(new Request(`https://assets.local${path}`))
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
  cache.set(path, { at: now, data });
  return data;
}

// One substitution / insertion / deletion at most (a near typo).
function nearPrefix(have, want) {
  if (have.startsWith(want)) return true;
  if (want.length < 5) return false;
  const a = have.slice(0, want.length + 1);
  let i = 0;
  while (i < want.length && a[i] === want[i]) i++;
  const rest = want.slice(i + 1);
  return a.slice(i + 1).startsWith(rest) || a.slice(i).startsWith(rest) || a.slice(i + 2).startsWith(rest);
}

// Raw CinemaBox items whose title sounds like the query: same skeleton first,
// then titles starting with it, then one-letter typos. [] when the data is
// missing or the query is too short to compare.
export async function soundAlike(type, query, { max = 40 } = {}) {
  const want = skeleton(query);
  if (want.length < MIN_SKELETON) return [];
  const shard = await load(`/sd/${type}/${encodeURIComponent(want.slice(0, KEY_LEN))}.json`);
  if (!Array.isArray(shard)) return [];
  const ranked = [];
  for (const row of shard) {
    if (!Array.isArray(row) || typeof row[0] !== "string") continue;
    const have = row[0];
    const rank = have === want ? 0 : have.startsWith(want) ? 1 : nearPrefix(have, want) ? 2 : -1;
    if (rank >= 0) ranked.push([rank, row]);
  }
  ranked.sort((a, b) => a[0] - b[0] || (Number(b[1][3]) || 0) - (Number(a[1][3]) || 0));
  return ranked.slice(0, max).map(([, [, id, title, year, image]]) => {
    const raw = { id, type: type === "movie" ? "MOVIE" : "SERIES", title };
    if (year) raw.year = year;
    if (image) raw.style = { image };
    return raw;
  });
}

export const NAME_SHARDS = 16;

// Shard of a normalized name, by its first two letters (prefix search).
export function nameShard(norm) {
  const head = String(norm || "").slice(0, 2);
  let h = 0;
  for (const c of head) h = (h * 31 + c.codePointAt(0)) % 9973;
  return h % NAME_SHARDS;
}

// Titles whose Arabic TMDB name is the query, or starts with it (a whole
// word), with the name in _names for the unified ranking.
export async function aliasHits(type, query, { max = 10 } = {}) {
  const want = normalizeName(query);
  if (want.length < 3) return [];
  const shard = await load(`/sd/names/${type}/${nameShard(want)}.json`);
  if (!Array.isArray(shard)) return [];
  const ranked = [];
  for (const row of shard) {
    if (!Array.isArray(row) || typeof row[0] !== "string") continue;
    const rank = row[0] === want ? 0 : row[0].startsWith(`${want} `) ? 1 : -1;
    if (rank >= 0) ranked.push([rank, row]);
  }
  ranked.sort((a, b) => a[0] - b[0] || (Number(b[1][3]) || 0) - (Number(a[1][3]) || 0));
  return ranked.slice(0, max).map(([, [, id, title, year, image, alias]]) => {
    const raw = { id, type: type === "movie" ? "MOVIE" : "SERIES", title, _names: [alias] };
    if (year) raw.year = year;
    if (image) raw.style = { image };
    return raw;
  });
}

// { id: year } of a type, or null without the data.
export async function filledYears(type) {
  const data = await load("/sd/years.json");
  const map = data && typeof data === "object" ? data[type] : null;
  return map && typeof map === "object" ? map : null;
}

export const SPAN_SHARDS = 16;

// [first, last, ongoing] of a CinemaBox series, or null without the data.
export async function seriesSpan(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  const data = await load(`/sd/spans/${n % SPAN_SHARDS}.json`);
  const span = data && typeof data === "object" ? data[n] : null;
  return Array.isArray(span) && Number(span[0]) > 1900 ? span : null;
}

export function resetSearchData() {
  assets = null;
  cache.clear();
}
