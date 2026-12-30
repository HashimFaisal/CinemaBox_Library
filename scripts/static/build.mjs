#!/usr/bin/env node
// Static CinemaBox Library: every answer of the addon saved as a plain file
// and served by GitHub Pages (free, no daily request limit, global CDN).
// The same approach as Cinemeta and Stremio's official static addon example:
// app users never reach a server, so the number of users does not matter.
//
// Steps (each limited by STATIC_MINUTES in total):
//   1. link titles to IMDb/TMDB (identity registry, SQLite file kept between runs)
//   2. manifest + every catalog, every genre option, every page
//   3. title pages (meta) of every title seen in the catalogs
//   4. lookup files for the playback plugin (/_cbx/xref/...)
//
// Env: SITE_URL (public base, no trailing slash), SITE_DIR (output, default site),
//      DB_FILE (default .static-cache/library.sqlite), TMDB_API_KEY,
//      STATIC_MINUTES (default 300), MAX_PAGES (per catalog option, default 60),
//      CONCURRENCY (default 6), BACKFILL_MINUTES (default 60)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { startAddon } from "./runtime.mjs";
import { runBackfill } from "../backfill-scheduler.mjs";
import { buildIdMap, IDMAP_VERSION, SHARDS } from "../export-idmap.mjs";
import { CACHE } from "../../src/config.js";

const SITE_URL = (process.env.SITE_URL || "https://hashimfaisal.github.io/CinemaBox_Library").replace(/\/+$/, "");
const SITE_DIR = path.resolve(process.env.SITE_DIR || "site");
const DB_FILE = path.resolve(process.env.DB_FILE || ".static-cache/library.sqlite");
const START = Date.now();
const DEADLINE = START + (Number(process.env.STATIC_MINUTES) || 300) * 60e3;
const MAX_PAGES = Number(process.env.MAX_PAGES) || 60;
const CONCURRENCY = Number(process.env.CONCURRENCY) || 6;
const BACKFILL_MINUTES = Number(process.env.BACKFILL_MINUTES ?? 60);
const PAGE = 50;
// Pages per genre option (the plain rows keep MAX_PAGES), and a size budget:
// GitHub Pages sites should stay under 1 GB.
const GENRE_PAGES = Number(process.env.GENRE_PAGES) || 6;
const BUDGET = (Number(process.env.SITE_BUDGET_MB) || 900) * 1048576;
// The static addon serves both CinemaBox IDs and verified universal IMDb/TMDB
// IDs. Each title is stored once under the ID exposed by its catalog, while
// cinemaboxId remains available to the playback plugin. Remove only files that
// are not valid public metadata IDs before measuring the site.
function pruneUnclaimedMetaFiles() {
  for (const type of ["movie", "series"]) {
    const dir = path.join(SITE_DIR, "meta", type);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!/^(?:cbx_\d+|tt\d+|tmdb:\d+)\.json$/.test(name)) {
        const file = path.join(dir, name);
        if (fs.statSync(file).isFile()) fs.unlinkSync(file);
      }
    }
  }
}
pruneUnclaimedMetaFiles();

let siteBytes = 0;
(function measure(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) measure(f); else siteBytes += fs.statSync(f).size;
  }
})(SITE_DIR);
const overBudget = () => siteBytes > BUDGET;
const META_TTL_DAYS = { movie: 10, series: 2 };
const ADMIN = crypto.randomBytes(16).toString("hex");
const STATE_FILE = path.join(path.dirname(DB_FILE), "static-state.json");
// Catalogs that need query-time computation (free text search, per-title similar lists).
const DYNAMIC_CATALOGS = new Set(["cbx-search", "cbx-similar"]);

const log = (...a) => console.log(`[${((Date.now() - START) / 60e3).toFixed(1)}m]`, ...a);
const timeLeft = () => DEADLINE - Date.now();
// Time kept back for the later steps: 30/15 minutes, less on short runs.
const TOTAL = DEADLINE - START;
const CAT_RESERVE = Math.min(30 * 60e3, TOTAL * 0.25);
const META_RESERVE = Math.min(15 * 60e3, TOTAL * 0.1);

const addon = await startAddon({
  dbFile: DB_FILE,
  env: {
    TMDB_API_KEY: process.env.TMDB_API_KEY || "1c29a5198ee1854bd5eb45dbe8d17d92",
    ...(process.env.TMDB_ACCESS_TOKEN ? { TMDB_ACCESS_TOKEN: process.env.TMDB_ACCESS_TOKEN } : {}),
    ...(process.env.OMDB_API_KEY ? { OMDB_API_KEY: process.env.OMDB_API_KEY } : {}),
    CBX_ADMIN_TOKEN: ADMIN,
  },
});
const LOCAL = addon.base;
const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : { metas: {} };
const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state));

// The addon writes its own address into some answers: publish the real one.
const publish = (text) => text.split(LOCAL).join(SITE_URL);

function write(rel, body) {
  const file = path.join(SITE_DIR, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const old = fs.existsSync(file) ? fs.statSync(file).size : 0;
  fs.writeFileSync(file, text);
  siteBytes += Buffer.byteLength(text) - old;
}

async function getJson(p, { tries = 3, timeout = 90000, headers = {} } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(LOCAL + p, { headers: { Accept: "application/json", "User-Agent": "cinemabox-library-static-build", ...headers }, signal: AbortSignal.timeout(timeout) });
      const text = await res.text();
      if (res.status === 404) return { status: 404 };
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { status: 200, body: JSON.parse(text), text, refresh: Number(res.headers.get("x-cbx-refresh-ttl") || 0) };
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 3000 * (i + 1))); }
  }
  return { status: 0, error: String(last?.message || last) };
}

async function pool(items, fn, n = CONCURRENCY) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length && timeLeft() > 0) { const item = items[i++]; await fn(item); }
  }));
}

// ---------- 1. identity links (tt ids: subtitles, Trakt, other addons) ----------
if (BACKFILL_MINUTES > 0) {
  log("linking titles to IMDb/TMDB");
  const step = async (type, mode, limit) => {
    const qs = new URLSearchParams({ type, mode, scan: "200", max: String(limit) });
    const r = await getJson(`/_cbx/registry/backfill.json?${qs}`, { headers: { "X-CBX-Admin": ADMIN }, timeout: 600000, tries: 2 });
    return r.status === 200 ? r.body : null;
  };
  const total = await runBackfill({
    modes: ["recent", "home", "popular", "full"], budget: 4000,
    deadline: Math.min(DEADLINE - CAT_RESERVE - 5 * 60e3, Date.now() + BACKFILL_MINUTES * 60e3), step, log: (m) => log(m),
  }).catch((e) => ({ error: e.message }));
  log("links:", JSON.stringify(total));
  await addon.drain();
}

// ---------- 2. manifest and catalogs ----------
const man = await getJson("/manifest.json");
if (man.status !== 200) { console.error("manifest failed", man.error); process.exit(1); }
const manifest = man.body;
manifest.catalogs = manifest.catalogs
  .filter((c) => !DYNAMIC_CATALOGS.has(c.id) && !(c.extra || []).some((e) => e.isRequired && (e.name === "search" || e.name === "similar")))
  .map((c) => ({ ...c, extra: (c.extra || []).filter((e) => e.name !== "search"), extraSupported: undefined, extraRequired: undefined }));
manifest.description = `${manifest.description || ""}`.trim();
if (manifest.behaviorHints) { manifest.behaviorHints.configurable = false; manifest.behaviorHints.configurationRequired = false; }
delete manifest.config;
// No settings page on the static site (rows are ordered/hidden in Nuvio itself).
manifest.behaviorHints = { ...(manifest.behaviorHints || {}), configurable: false, configurationRequired: false };
// Publish metadata for the exact IDs exposed by our catalogs. Verified IMDb
// and TMDB IDs are backed by prebuilt files, not delegated to a separate
// metadata addon (which may not be installed in Nuvio).
const OWN_PREFIXES = ["cbx_", "tt", "tmdb:"];
manifest.idPrefixes = OWN_PREFIXES;
manifest.resources = (manifest.resources || []).map((r) => (typeof r === "object" && r.name === "meta" ? { ...r, idPrefixes: OWN_PREFIXES } : r));
write("manifest.json", publish(JSON.stringify(manifest)));
log(`manifest: ${manifest.catalogs.length} catalogs`);

const ids = new Map(); // "type/id" -> {type, id}
const tasks = [];
for (const c of manifest.catalogs) {
  const g = (c.extra || []).find((e) => e.name === "genre");
  const options = g?.options || [];
  if (!g?.isRequired) tasks.push({ c, genre: null });
  for (const o of options) if (!String(o).includes("/")) tasks.push({ c, genre: String(o) });
}
// Oldest-built options first, so runs cut short by the time limit still cover everything over a few days.
state.catalogs = state.catalogs || {};
const tkey = (t) => `${t.c.type}/${t.c.id}/${t.genre ?? ""}`;
tasks.sort((a, b) => (state.catalogs[tkey(a)] || 0) - (state.catalogs[tkey(b)] || 0));
log(`catalog options: ${tasks.length}`);

// Nuvio asks for the next page with skip = number of titles it already shows,
// and some clients ask for the first page as skip=0, so the first page is
// published under both names.
const pagePath = (c, genre, skip, explicitZero = false) => {
  const extra = [genre != null ? `genre=${genre}` : null, skip > 0 || explicitZero ? `skip=${skip}` : null].filter(Boolean).join("&");
  return `catalog/${c.type}/${c.id}${extra ? `/${extra}` : ""}.json`;
};
const urlPath = (c, genre, skip) => {
  const extra = [genre != null ? `genre=${encodeURIComponent(genre)}` : null, `skip=${skip}`].join("&").replace(/^&/, "");
  return `/catalog/${c.type}/${encodeURIComponent(c.id)}/${extra}.json`;
};

let pages = 0, failed = 0;
await pool(tasks, async (task) => {
  const { c, genre } = task;
  if (timeLeft() < CAT_RESERVE) return;
  const shown = new Set();
  let published = 0, more = false, p = 0;
  const maxPages = genre != null ? GENRE_PAGES : MAX_PAGES;
  for (p = 0; p < maxPages && timeLeft() > CAT_RESERVE && !(p > 0 && overBudget()); p++) {
    const skip = p * PAGE;
    let r = await getJson(urlPath(c, genre, skip));
    // A row still being completed in the background answers a partial page: wait and ask again.
    for (let k = 0; r.status === 200 && r.refresh && r.refresh < CACHE.catalogLinking && k < 3; k++) {
      await addon.drain(20000); await new Promise((s) => setTimeout(s, 2000));
      r = await getJson(urlPath(c, genre, skip));
    }
    if (r.status !== 200) { if (r.status !== 404) failed++; more = false; break; }
    const metas = (r.body.metas || []).filter((m) => m && !shown.has(m.id));
    for (const m of metas) { shown.add(m.id); ids.set(`${m.type}/${m.id}`, { type: m.type, id: m.id }); }
    // File name = titles already published, which is the skip Nuvio sends
    // (duplicates removed above would otherwise shift it off the 50 grid).
    const text = publish(JSON.stringify({ ...r.body, metas }));
    write(pagePath(c, genre, published), text);
    if (published === 0) write(pagePath(c, genre, 0, true), text);
    published += metas.length;
    pages++;
    more = (r.body.metas || []).length >= PAGE;
    if (!more) break;
  }
  // A full last page at the page limit makes Nuvio ask for one more: answer an
  // empty page, not a 404 (runs cut short by time keep earlier builds' pages).
  if (more && p >= maxPages) write(pagePath(c, genre, published), JSON.stringify({ metas: [] }));
  if (timeLeft() > CAT_RESERVE) { state.catalogs[tkey(task)] = Date.now(); if (pages % 50 === 0) saveState(); }
});
saveState();
log(`catalog pages: ${pages} (failed ${failed}), titles: ${ids.size}`);
await addon.drain();

// ---------- 3. title pages ----------
// Resolve each catalog ID to its CinemaBox source record, then publish the
// finished meta under the exact catalog ID. This keeps the number of metadata
// files proportional to titles shown, while supporting cbx_, IMDb and TMDB IDs.
const claimRows = addon.db.prepare("SELECT scheme, ext, type, cbx FROM claims").all();
const claimById = new Map();
for (const row of claimRows) claimById.set(`${row.scheme}/${row.ext}/${row.type}`, Number(row.cbx));
const requiredMeta = new Map();
for (const item of ids.values()) {
  let cbx = 0;
  let match = /^cbx_(\d+)$/.exec(String(item.id));
  if (match) cbx = Number(match[1]);
  else if (/^tt\d+$/.test(String(item.id))) {
    cbx = claimById.get(`imdb/${item.id}/${item.type}`) || 0;
  } else if (/^tmdb:\d+$/.test(String(item.id))) {
    const scheme = item.type === "movie" ? "tmdb:movie" : "tmdb:tv";
    cbx = claimById.get(`${scheme}/${String(item.id).slice(5)}/${item.type}`) || 0;
  }
  if (cbx > 0) {
    const id = String(item.id);
    requiredMeta.set(`${item.type}/${id}`, { type: item.type, id, cbxId: `cbx_${cbx}` });
  }
}
const now = Date.now();
const metaList = [...requiredMeta.values()]
  .map((t) => ({ ...t, age: now - (state.metas[`${t.type}/${t.id}`] || 0) }))
  .filter((t) => t.age > META_TTL_DAYS[t.type === "series" ? "series" : "movie"] * 86400e3 || !fs.existsSync(path.join(SITE_DIR, `meta/${t.type}/${t.id}.json`)))
  .sort((a, b) => b.age - a.age);
log(`title pages to build: ${metaList.length} (CBX source records mapped from ${ids.size} catalog IDs)`);
const metaStats = { built: 0, notFound: 0, failed: 0, skippedBudget: 0 };
await pool(metaList, async (t) => {
  if (timeLeft() < META_RESERVE || overBudget()) { metaStats.skippedBudget++; return; }
  const r = await getJson(`/meta/${t.type}/${encodeURIComponent(t.cbxId)}.json`, { timeout: 120000, tries: 5 });
  if (r.status === 404) { metaStats.notFound++; return; }
  if (r.status !== 200 || !r.body?.meta) { metaStats.failed++; return; }
  const sourceId = t.cbxId;
  const targetId = t.id;
  const body = { ...r.body, meta: {
    ...r.body.meta,
    id: targetId,
    cinemaboxId: sourceId,
    ...(Array.isArray(r.body.meta.videos) ? {
      videos: r.body.meta.videos.map((video) => ({
        ...video,
        id: String(video.id || "").startsWith(`${sourceId}:`)
          ? `${targetId}${String(video.id).slice(sourceId.length)}`
          : video.id,
      })),
    } : {}),
  } };
  write(`meta/${t.type}/${targetId}.json`, publish(JSON.stringify(body)));
  state.metas[`${t.type}/${t.id}`] = Date.now();
  if (++metaStats.built % 250 === 0) { saveState(); log(`title pages: ${metaStats.built}`); }
}, Number(process.env.META_CONCURRENCY) || Math.min(CONCURRENCY, 8));
saveState();
log(`title pages built: ${metaStats.built}; not found: ${metaStats.notFound}; failed: ${metaStats.failed}; skipped by time/size budget: ${metaStats.skippedBudget}`);

// ---------- 4. lookups for the playback plugin ----------
let xrefs = 0;
try {
  const claims = addon.db.prepare("SELECT scheme, ext, type FROM claims").all();
  for (const cl of claims) {
    const rel = cl.scheme === "imdb" ? `_cbx/xref/imdb/${cl.ext}.json` : `_cbx/xref/tmdb/${cl.scheme === "tmdb:tv" ? "tv" : "movie"}/${cl.ext}.json`;
    const q = cl.scheme === "imdb" ? `?type=${cl.type}` : "";
    const r = await getJson(`/${rel}${q}`, { tries: 1, timeout: 20000 });
    if (r.status === 200) { write(rel, publish(r.text)); xrefs++; }
  }
} catch (e) { log("xref:", e.message); }
log(`lookups: ${xrefs}`);

// ID map for the playback plugin (same layout as scripts/export-idmap.mjs).
try {
  const rows = addon.db.prepare("SELECT scheme, ext, type, cbx, dubbed FROM claims").all();
  const { files, counts } = buildIdMap(rows);
  for (const [rel, data] of files) write(`idmap/${rel}`, Object.fromEntries(Object.keys(data).sort().map((k) => [k, data[k]])));
  write("idmap/manifest.json", { version: IDMAP_VERSION, built: new Date().toISOString(), shards: SHARDS, counts });
  log("idmap:", JSON.stringify(counts));
} catch (e) { log("idmap:", e.message); }

// ---------- site files ----------
write(".nojekyll", "");
write("404.json", { err: "not found" });
write("index.html", `<!doctype html><meta charset="utf-8"><title>CinemaBox Library</title><body style="font-family:sans-serif;max-width:640px;margin:40px auto;direction:rtl"><h1>CinemaBox Library</h1><p>رابط الإضافة في Nuvio:</p><pre style="direction:ltr">${SITE_URL}/manifest.json</pre><p>آخر تحديث: ${new Date().toISOString()}</p></body>`);
write("status.json", { sizeMB: Math.round(siteBytes / 1048576), built: new Date().toISOString(), catalogs: manifest.catalogs.length, pages, titles: ids.size, cbxMetaTargets: requiredMeta.size, metasBuilt: metaStats.built, metaNotFound: metaStats.notFound, metaFailed: metaStats.failed, metaSkippedBudget: metaStats.skippedBudget, lookups: xrefs, version: manifest.version });
await addon.close();
addon.db.close();
log("done");
process.exit(0);
