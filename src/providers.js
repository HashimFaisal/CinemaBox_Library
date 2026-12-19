// Streaming-service rows (3.14.0): "on Netflix", "on Shahid", ... with only
// the titles CinemaBox has. scripts/build-providers.mjs asks TMDB once a day
// which titles each service offers in the Gulf (watch providers, JustWatch
// data), keeps those the registry links to a CinemaBox title, and writes
//
//   /pv/{key}.json   { built, regions, items: [["m"|"s", cbx], ...] }  most popular first
//
// as static files, read here through the Pages ASSETS binding: no TMDB call
// and no D1 query at request time.

import { PAGE_SIZE } from "./config.js";
import { filterNuvioItems } from "./nuvio-catalogs.js";

export const PROVIDER_REGIONS = ["SA", "AE"];
// Region read when a service has no title in PROVIDER_REGIONS (3.45.1:
// Disney+ had an empty row; its catalogue is close to the US one).
export const PROVIDER_FALLBACK_REGION = "US";
// "Episodes this week" row, built by the same script.
export const WEEK_KEY = "week";
export const WEEK_DAYS = 7;

// { from, to } YYYY-MM-DD: the last WEEK_DAYS days up to today (UTC).
export function weekWindow(now = new Date()) {
  const day = (d) => new Date(d).toISOString().slice(0, 10);
  return { from: day(now.getTime() - (WEEK_DAYS - 1) * 86400e3), to: day(now) };
}

// "Coming this week" row (3.17.0): series with an episode airing in the next
// WEEK_DAYS days, from tomorrow (UTC). Same script, same static file shape.
export const SOON_KEY = "soon";
export function soonWindow(now = new Date()) {
  const day = (d) => new Date(d).toISOString().slice(0, 10);
  return { from: day(now.getTime() + 86400e3), to: day(now.getTime() + WEEK_DAYS * 86400e3) };
}
export const PROVIDER_MAX = 400;

// names: TMDB provider_name values seen for the service (matched case-insensitively).
export const PROVIDERS = [
  { key: "netflix", names: ["Netflix"] },
  { key: "shahid", names: ["Shahid VIP", "Shahid"] },
  { key: "osn", names: ["OSN+", "OSN Plus", "OSNplus"] },
  { key: "disney", names: ["Disney Plus", "Disney+", "Disney+ Hotstar"], ids: [337] },
  { key: "prime", names: ["Amazon Prime Video", "Prime Video"] },
  { key: "apple", names: ["Apple TV Plus", "Apple TV+", "Apple TV"] },
  { key: "starz", names: ["STARZPLAY", "Starzplay", "STARZ PLAY", "Lionsgate Play"] },
];

const norm = (s) => String(s || "").trim().toLowerCase();

// TMDB /watch/providers results -> { key: [provider ids] }
export function providerIds(results) {
  const out = {};
  for (const p of PROVIDERS) {
    const names = new Set(p.names.map(norm));
    const ids = (Array.isArray(results) ? results : []).filter((r) => names.has(norm(r?.provider_name))).map((r) => Number(r.provider_id)).filter((n) => n > 0);
    // Known TMDB provider ids (Disney Plus = 337) count even when the region's
    // provider list names the service differently or leaves it out.
    for (const id of p.ids || []) ids.push(id);
    if (ids.length) out[p.key] = [...new Set(ids)];
  }
  return out;
}

// hits: [{ t: "m"|"s", cbx, pop, date? }] -> items, most popular first, no repeats.
// newest: the max most popular titles are kept, then shown newest release
// date first (3.45.1: streaming rows; undated titles last, by popularity).
export function rankItems(hits, max = PROVIDER_MAX, { newest = false } = {}) {
  const best = new Map();
  for (const h of hits) {
    const k = `${h.t}${h.cbx}`;
    const pop = Number(h.pop) || 0;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(h.date || "")) ? String(h.date) : "";
    const old = best.get(k);
    if (!old || old.pop < pop) best.set(k, { t: h.t, cbx: Number(h.cbx), pop, date: date || old?.date || "" });
    else if (!old.date && date) old.date = date;
  }
  let kept = [...best.values()].sort((a, b) => b.pop - a.pop || a.cbx - b.cbx).slice(0, max);
  if (newest) kept = kept.map((h, i) => ({ ...h, i })).sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : a.i - b.i));
  return kept.map((h) => [h.t, h.cbx]);
}

let assets = null;
const cache = new Map();
const TTL_MS = 60 * 60 * 1000;

export function useProviderAssets(binding) {
  if (binding && typeof binding.fetch === "function") assets = binding;
}

export function clearProviderCache() {
  cache.clear();
}

function load(key) {
  if (!assets) return Promise.resolve(null);
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.data;
  const data = assets
    // "ws/movie-action": a file of another static folder (world sections,
    // worldsections.js); a plain key is a file of /pv.
    .fetch(new Request(`https://assets.local/${String(key).includes("/") ? key : `pv/${key}`}.json`))
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  cache.set(key, { at: now, data });
  return data;
}

// Any daily file of public/pv (tonight.js reads its pool).
export const loadAsset = (key) => load(key);

// One page of a provider row: raw CinemaBox items [{ id, type }].
export async function providerSlice(def, skip = 0) {
  const data = await load(def.key);
  const all = Array.isArray(data?.items) ? filterNuvioItems(data.items, def.filter || {}) : [];
  // A title listed twice in a daily file (two TMDB results of the same
  // CinemaBox title) counts once before the page is cut (3.47.1): the page
  // stays full and the next page does not start with a title already shown.
  const seen = new Set();
  const items = all.filter((x) => {
    const id = Number(x?.[1]);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const raw = items.slice(skip, skip + PAGE_SIZE).map(([t, id, , , , backdrop]) => ({
    id: Number(id),
    type: t === "s" ? "SERIES" : "MOVIE",
    ...(typeof backdrop === "string" && backdrop.startsWith("/")
      ? { style: { background_image: `https://image.tmdb.org/t/p/w1280${backdrop}` } }
      : {}),
  }));
  // No file yet (first deploy of a row, or a failed daily build): a short
  // cache, so the row fills as soon as the next deploy brings the file.
  if (!Array.isArray(data?.items)) raw.provisional = true;
  return raw;
}
