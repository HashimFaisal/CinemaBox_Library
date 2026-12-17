// User settings (optional), carried in the addon URL:
//   https://cinemabox-library.pages.dev/cfg_<base64url JSON>/manifest.json
// The settings page (public/setup.html) builds that URL. Without settings the
// addon is exactly the default one. Only the manifest depends on them
// (which rows show on the home screen, their order, row search, the genre
// filter of the rows); ids stay the same. A hidden row (3.32.0) is gone from
// the whole library: home, Discover and search, and a content row (origin,
// genre, service, collection) takes its titles out of every other row too
// (config.js hiddenSources, catalogs.js hiddenTitles).
//
//   o   order of the home rows (row ids without "cbx-"); rows not listed
//       follow in their default order (new rows appear on their own)
//   h   rows turned off: hidden everywhere (see above)
//   rs  0 = search screen uses the search catalogs only (no row search)
//   gf  0 = no genre filter inside the home rows
//   tl  custom TMDB lists as home rows: [[listId, name], ...] (tmdblists.js)
//   ln  "en" = row names in English in the app (i18n.js); default Arabic
//   my  "قائمتي": the website watchlist as a home row, "m123-s456" (mylist.js)

import { HOME_CATALOGS } from "./config.js";\nimport { DEFAULT_NUVIO_REGION, NUVIO_REGIONS } from "./nuvio-catalogs.js";
import { normalizeLists } from "./tmdblists.js";
import { myListToken, normalizeMyList } from "./mylist.js";

const SHORT = (id) => String(id).replace(/^cbx-/, "");
const known = new Set(HOME_CATALOGS.map((c) => SHORT(c.id)));
export const CONFIG_PREFIX = "cfg_";
export const DEFAULT_CONFIG = Object.freeze({ order: null, hidden: [], rowSearch: true, genreFilter: true, lists: [], lang: "ar", myList: [], region: DEFAULT_NUVIO_REGION });

function b64urlDecode(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function b64urlEncode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const ids = (list) => [...new Set((Array.isArray(list) ? list : []).map(SHORT).filter((id) => known.has(id)))];

const regionCodes = new Set(NUVIO_REGIONS.map(([, code]) => code));
const normalizeRegion = (value) => {
  const code = String(value || DEFAULT_NUVIO_REGION).trim().toUpperCase();
  return regionCodes.has(code) ? code : DEFAULT_NUVIO_REGION;
};

export function normalizeConfig(raw = {}) {
  const order = ids(raw.o);
  return {
    order: order.length ? order : null,
    hidden: ids(raw.h),
    rowSearch: raw.rs !== 0,
    genreFilter: raw.gf !== 0,
    lists: normalizeLists(raw.tl),
    lang: raw.ln === "en" ? "en" : "ar",
    myList: normalizeMyList(raw.my),\n    region: normalizeRegion(raw.rg),
  };
}

// "cfg_..." segment -> settings, or null when it is not a valid one.
export function parseConfigSegment(segment) {
  if (typeof segment !== "string" || !segment.startsWith(CONFIG_PREFIX)) return null;
  const body = segment.slice(CONFIG_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{1,4000}$/.test(body)) return null;
  try {
    const raw = JSON.parse(b64urlDecode(body));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? normalizeConfig(raw) : null;
  } catch {
    return null;
  }
}

export function configSegment(config) {
  const c = { ...DEFAULT_CONFIG, ...config };
  const raw = {};
  if (c.order?.length) raw.o = ids(c.order);
  if (c.hidden?.length) raw.h = ids(c.hidden);
  if (c.rowSearch === false) raw.rs = 0;
  if (c.genreFilter === false) raw.gf = 0;
  const lists = normalizeLists((c.lists || []).map((l) => [l.id, l.name]));
  if (lists.length) raw.tl = lists.map((l) => [l.id, l.name]);
  if (c.lang === "en") raw.ln = "en";
  const my = myListToken(normalizeMyList((c.myList || []).map((x) => (typeof x === "string" ? x : `${x?.type === "movie" ? "m" : "s"}${x?.id}`))));
  if (my) raw.my = my;\n  if (normalizeRegion(c.region) !== DEFAULT_NUVIO_REGION) raw.rg = normalizeRegion(c.region);
  return `${CONFIG_PREFIX}${b64urlEncode(JSON.stringify(raw))}`;
}

// Home rows in the user's order: [{ def, hidden }].
export function homeRows(config = DEFAULT_CONFIG) {
  const byId = new Map(HOME_CATALOGS.map((c) => [SHORT(c.id), c]));
  const order = [...(config.order || []), ...HOME_CATALOGS.map((c) => SHORT(c.id))];
  const seen = new Set();
  const hidden = new Set(config.hidden || []);
  const out = [];
  for (const id of order) {
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    out.push({ def: byId.get(id), hidden: hidden.has(id) });
  }
  return out;
}
