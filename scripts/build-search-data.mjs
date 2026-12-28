#!/usr/bin/env node
// Library data for the Worker, deployed as static files (src/searchdata.js):
//
//   public/sd/{type}/{k}.json  sound-alike search shards (every CinemaBox title)
//   public/sd/spans/{n}.json   years every linked series ran (TMDB)
//   public/sd/names/series/{n}.json  Arabic TMDB titles of linked series
//   public/sd/years.json       TMDB release year of linked titles CinemaBox
//                              lists without a date
//
// Runs in GitHub Actions (deploy.yml), once a day (actions/cache keeps the
// day's copy for the hourly deploys). Reads CinemaBox directly (no Worker
// request); the links of undated titles come from the addon in batches of 25.
// Output is written to a temporary folder and swapped in only when complete,
// so a failed run keeps the previous data.
//
// Env: CBX_BASE (addon URL), TMDB_API_KEY or TMDB_ACCESS_TOKEN (years; optional)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "../src/cinemabox.js";
import { createTmdb, tmdbCredentials } from "../src/tmdb.js";
import { listYear } from "../src/catindex.js";
import { LINK_BATCH } from "../src/config.js";
import { skeleton, MIN_SKELETON, SPAN_SHARDS, NAME_SHARDS, nameShard } from "../src/searchdata.js";
import { normalizeName } from "../src/linker.js";
import { ONGOING_STATUS } from "../src/text.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "sd");
const TMP = path.join(ROOT, "public", ".sd-new");
const BASE = (process.env.CBX_BASE || process.env.ADDON_URL || "http://localhost:3000").replace(/\/+$/, "");
const PAGE_SIZE = 100;
const CONCURRENCY = 6;
const MAX_PAGES = 1000;

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

async function retry(fn, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw last;
}

// Every title of a type, in CinemaBox's release-date order. CinemaBox keeps
// answering past the announced page count, so pages are read until empty.
async function allTitles(client, type) {
  const upstream = type === "movie" ? "MOVIE" : "SERIES";
  const items = new Map();
  for (let start = 1; start <= MAX_PAGES; start += CONCURRENCY * 2) {
    const pages = Array.from({ length: CONCURRENCY * 2 }, (_, i) => start + i);
    const got = await mapLimit(pages, CONCURRENCY, (page) =>
      retry(() => client.search({ type: upstream, sort: "release_date", page, pageSize: PAGE_SIZE })));
    let empty = false;
    for (const data of got) {
      const results = Array.isArray(data?.results) ? data.results : [];
      if (!results.length) empty = true;
      for (const r of results) {
        const id = Number(r?.id);
        if (Number.isInteger(id) && id > 0 && String(r?.type).toUpperCase() === upstream && typeof r.title === "string") items.set(id, r);
      }
    }
    if (empty) break;
  }
  return [...items.values()];
}

export function shards(items) {
  const out = new Map();
  for (const r of items) {
    const skel = skeleton(r.title);
    if (skel.length < MIN_SKELETON) continue;
    const k = skel.slice(0, 2);
    if (!out.has(k)) out.set(k, []);
    const row = [skel, Number(r.id), r.title, listYear(r.year) || 0];
    const image = r?.style?.image || r?.image;
    if (typeof image === "string" && image.startsWith("https://")) row.push(image);
    out.get(k).push(row);
  }
  return out;
}

// aliases: { id: [name, ...] } the Arabic and English TMDB titles of linked
// series ("لعبة الحبّار" for "Squid Game", "Money Heist" for "La Casa de
// Papel"), CinemaBox lists under another name: NAME_SHARDS parts of
// [[normalized name, id, title, year, image, name], ...] (src/searchdata.js aliasHits).
export function nameShards(items, aliases = {}) {
  const parts = Array.from({ length: NAME_SHARDS }, () => []);
  for (const r of items) {
    const names = [].concat(aliases[r.id] || []);
    const seen = new Set([normalizeName(r.title)]);
    const image = r?.style?.image || r?.image;
    const img = typeof image === "string" && image.startsWith("https://") ? image : 0;
    for (const alias of names) {
      const norm = normalizeName(alias);
      if (norm.length < 3 || seen.has(norm)) continue;
      seen.add(norm);
      parts[nameShard(norm)].push([norm, Number(r.id), r.title, listYear(r.year) || 0, img, alias]);
    }
  }
  return parts;
}

// Verified TMDB ids (CinemaBox id -> TMDB id) of the given titles.
async function tmdbLinks(type, ids) {
  const prefix = type === "movie" ? "m" : "s";
  const batches = [];
  for (let i = 0; i < ids.length; i += LINK_BATCH) batches.push(ids.slice(i, i + LINK_BATCH));
  const tmdbIds = new Map();
  await mapLimit(batches, 3, async (batch) => {
    try {
      const res = await retry(async () => {
        const r = await fetch(`${BASE}/_cbx/links/${batch.map((id) => prefix + id).join(",")}.json`, {
          headers: { Accept: "application/json", "User-Agent": "cinemabox-library-search-data" },
          signal: AbortSignal.timeout(30000),
        });
        if (!r.ok) throw new Error(`links ${r.status}`);
        return r.json();
      }, 2);
      for (const [k, link] of Object.entries(res?.links || {})) {
        const id = Number(k.split(":")[1]);
        if (Number(link?.tmdb) > 0) tmdbIds.set(id, Number(link.tmdb));
      }
    } catch {
      // that batch stays without TMDB data
    }
  });
  return tmdbIds;
}

const yearOf = (date) => listYear(String(date || "").slice(0, 4));

// [first, last, ongoing] of a TMDB series (shown as "2020 - 2026" /
// "2020 - مستمر" / "2020"), or null without a first air date.
export function spanOf(d) {
  const first = yearOf(d?.first_air_date);
  if (!first) return null;
  const last = yearOf(d?.last_air_date) || first;
  const ongoing = ONGOING_STATUS.has(d?.status) || (d?.in_production === true && d?.status !== "Ended" && d?.status !== "Canceled");
  return [first, Math.max(first, last), ongoing ? 1 : 0];
}

// TMDB data of a type: release year of the undated linked titles and, for
// series, the years every linked series ran.
async function tmdbData(type, items, tmdb) {
  const undated = new Set(items.filter((r) => !listYear(r.year)).map((r) => Number(r.id)));
  // Movies need only the undated ones; series need every linked one (spans).
  const wanted = type === "movie" ? [...undated] : items.map((r) => Number(r.id));
  const tmdbIds = await tmdbLinks(type, wanted);
  const years = {};
  const spans = {};
  const aliases = {};
  const kind = type === "movie" ? "movie" : "tv";
  await mapLimit([...tmdbIds], 8, async ([id, tmdbId]) => {
    // Series in Arabic: the Arabic title is a search alias (the years are the same).
    const d = await tmdb.get(`${kind}/${tmdbId}`, type === "series" ? { language: "ar", append_to_response: "translations" } : {}).catch(() => null);
    if (!d) return;
    const y = yearOf(d.release_date || d.first_air_date);
    if (y && undated.has(id)) years[id] = y;
    if (type === "series") {
      const span = spanOf(d);
      if (span) spans[id] = span;
      const names = [];
      if (typeof d.name === "string" && /[\u0600-\u06FF]/.test(d.name)) names.push(d.name.trim());
      const en = (d.translations?.translations || []).find((t) => t?.iso_639_1 === "en")?.data?.name;
      if (typeof en === "string" && en.trim()) names.push(en.trim());
      if (names.length) aliases[id] = names;
    }
  });
  return { undated: undated.size, linked: tmdbIds.size, years, spans, aliases };
}

async function main() {
  const client = createClient({ budget: 1e6, timeoutMs: 30000 });
  const credentials = tmdbCredentials(process.env);
  const tmdb = credentials ? createTmdb({ credentials, budget: 1e6, timeoutMs: 15000 }) : null;
  fs.rmSync(TMP, { recursive: true, force: true });
  const years = {};
  let files = 0;
  for (const type of ["movie", "series"]) {
    const items = await allTitles(client, type);
    if (items.length < (type === "movie" ? 10000 : 5000)) throw new Error(`${type}: only ${items.length} titles read`);
    const r = tmdb ? await tmdbData(type, items, tmdb) : null;
    const groups = shards(items);
    fs.mkdirSync(path.join(TMP, type), { recursive: true });
    for (const [k, rows] of groups) {
      fs.writeFileSync(path.join(TMP, type, `${k}.json`), JSON.stringify(rows));
      files++;
    }
    if (r) {
      years[type] = r.years;
      if (type === "series") {
        const parts = Array.from({ length: SPAN_SHARDS }, () => ({}));
        for (const [id, span] of Object.entries(r.spans)) parts[Number(id) % SPAN_SHARDS][id] = span;
        fs.mkdirSync(path.join(TMP, "spans"), { recursive: true });
        parts.forEach((part, n) => fs.writeFileSync(path.join(TMP, "spans", `${n}.json`), JSON.stringify(part)));
        files += SPAN_SHARDS;
        fs.mkdirSync(path.join(TMP, "names", type), { recursive: true });
        nameShards(items, r.aliases).forEach((part, n) => fs.writeFileSync(path.join(TMP, "names", type, `${n}.json`), JSON.stringify(part)));
        files += NAME_SHARDS;
      }
      console.log(`${type}: ${items.length} titles, ${groups.size} shards; undated ${r.undated}, linked ${r.linked}, years filled ${Object.keys(r.years).length}${type === "series" ? `, spans ${Object.keys(r.spans).length}, aliases ${Object.keys(r.aliases).length}` : ""}`);
    } else {
      years[type] = {};
      console.log(`${type}: ${items.length} titles, ${groups.size} shards; no TMDB key, years not filled`);
    }
  }
  fs.writeFileSync(path.join(TMP, "years.json"), JSON.stringify(years));
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.renameSync(TMP, OUT);
  console.log(`Search data: ${files + 1} files in public/sd`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err) => {
  fs.rmSync(TMP, { recursive: true, force: true });
  console.error(`build-search-data failed: ${err.message} (previous data kept)`);
  process.exitCode = 1;
});
