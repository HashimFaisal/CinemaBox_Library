#!/usr/bin/env node
// Static library (3.48.0): the way large addons (Cinemeta, AIOMetadata's
// cold store, Stremio's static addon example) serve many users for free.
//
// The addon runs here, inside GitHub Actions, against a copy of the
// production D1 database (scripts/d1-snapshot.mjs). It builds:
//   public/catalog/{type}/{id}.json and .../skip=N.json
//       every page of every section, served by Cloudflare Pages as plain
//       files (free, unlimited, never counted in the Workers 100,000/day);
//   <meta dir>/meta/{type}/{id}.json
//       the title page of every title in the library, published on GitHub
//       Pages (free; Cloudflare Pages Free stops at 20,000 files and the
//       library has ~41,000 titles). /meta/* on Cloudflare redirects there
//       (public/_redirects), without the Worker.
// Only requests that cannot be prepared stay on the Worker: search, genre
// filters, "similar", personal rows (My List, TMDB lists), configured cfg_
// addresses and the internal /_cbx and /api endpoints (public/_routes.json).
//
// Nothing here sends a request to the deployed addon: CinemaBox and TMDB are
// read directly, like the Worker does.
//
// Usage (Node 22+):
//   node --experimental-sqlite scripts/build-library.mjs
//   CBX_DB=.cache/d1.sqlite        D1 copy (scripts/d1-snapshot.mjs)
//   CBX_META_OUT=.cache/meta-site  where the GitHub Pages site is written
//   CBX_META=0                     sections only (hourly runs)
//   CBX_META_BUDGET_MB=900         size cap of the meta site (GitHub: 1 GB)
//   CBX_META_LIMIT=N               at most N titles (tests, previews)
//   CBX_META_BASE=https://...      where /meta/* redirects to
//   CBX_INLINE_META=1              write the meta files into public/ instead
//                                  (preview deployments, with CBX_META_LIMIT)
//   CBX_CONCURRENCY=8
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest, createAddon } from "../src/addon.js";
import { CACHE, PAGE_SIZE } from "../src/config.js";
import { memoryStore } from "../src/store.js";
import { openLocalD1 } from "./lib/local-d1.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const DB_FILE = path.resolve(process.env.CBX_DB || path.join(ROOT, ".cache", "d1.sqlite"));
const META_ON = process.env.CBX_META !== "0";
const INLINE_META = process.env.CBX_INLINE_META === "1";
const META_OUT = INLINE_META ? PUBLIC : path.resolve(process.env.CBX_META_OUT || path.join(ROOT, ".cache", "meta-site"));
const META_BASE = (process.env.CBX_META_BASE || "https://hashimfaisal.github.io/CinemaBox_Library").replace(/\/+$/, "");
const META_BUDGET = Number(process.env.CBX_META_BUDGET_MB || 900) * 1024 * 1024;
const META_LIMIT = Number(process.env.CBX_META_LIMIT || 0) || Infinity;
const CONCURRENCY = Math.max(1, Number(process.env.CBX_CONCURRENCY || 8));
const MAX_PAGES = Number(process.env.CBX_MAX_PAGES || 600);
const TRIES = 4;
const ORIGIN = "https://cinemabox-library.pages.dev";
const UA = "cinemabox-library-static-build";

// ---- the addon, in process ------------------------------------------------

const pending = new Set();
const ctx = {
  waitUntil(p) {
    const q = Promise.resolve(p).catch(() => {}).finally(() => pending.delete(q));
    pending.add(q);
  },
  passThroughOnException() {},
};
async function settle(maxMs = 30000) {
  const end = Date.now() + maxMs;
  while (pending.size && Date.now() < end) {
    await Promise.race([Promise.all([...pending]), new Promise((r) => setTimeout(r, Math.max(1, end - Date.now())))]);
  }
}

// Pages ASSETS binding: files of public/ (search data, ratings, providers...).
const ASSETS = {
  async fetch(input) {
    const url = new URL(typeof input === "string" ? input : input.url, ORIGIN);
    const file = path.join(PUBLIC, decodeURIComponent(url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return new Response("not found", { status: 404 });
    const type = file.endsWith(".json") ? "application/json" : "application/octet-stream";
    return new Response(fs.readFileSync(file), { status: 200, headers: { "Content-Type": type } });
  },
};

const d1 = await openLocalD1(DB_FILE);
const env = {
  CBX_IDS: d1,
  ASSETS,
  TMDB_API_KEY: process.env.TMDB_API_KEY || undefined,
  TMDB_ACCESS_TOKEN: process.env.TMDB_ACCESS_TOKEN || undefined,
  OMDB_API_KEY: process.env.OMDB_API_KEY || undefined,
};
let addon = null;
// Internal fan-out (/_cbx/...) stays in this process.
const selfFetch = (req) => addon.handle(req instanceof Request ? req : new Request(req), env, ctx);
addon = createAddon({ selfFetch, store: memoryStore(), d1 });

async function get(pathname) {
  const res = await addon.handle(new Request(`${ORIGIN}${pathname}`, { headers: { Accept: "application/json", "User-Agent": UA } }), env, ctx);
  const body = res.ok ? await res.json().catch(() => null) : null;
  const cc = res.headers.get("Cache-Control") || "";
  const ttl = Number(/s-maxage=(\d+)/.exec(cc)?.[1] || /max-age=(\d+)/.exec(cc)?.[1] || 0);
  const refresh = Number(res.headers.get("x-cbx-refresh-ttl") || ttl);
  return { status: res.status, body, ttl, refresh };
}

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(value);
  fs.writeFileSync(file, text);
  return Buffer.byteLength(text);
};

async function pool(items, fn, n = CONCURRENCY) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  }));
}

// ---- sections ---------------------------------------------------------------

const imdb = Boolean(env.TMDB_API_KEY || env.TMDB_ACCESS_TOKEN);
const manifest = buildManifest(ORIGIN, { imdb });
// Only what can be prepared: no required extra (search, similar, Discover
// genre), no personal rows.
const STATIC_CATALOGS = manifest.catalogs.filter((c) =>
  !(c.extra || []).some((e) => e.isRequired) && !/^cbx-(my|tl)-/.test(c.id));
const paged = (c) => (c.extra || []).some((e) => e.name === "skip");

async function pageOf(c, skip) {
  const p = skip ? `/catalog/${c.type}/${encodeURIComponent(c.id)}/skip=${skip}.json` : `/catalog/${c.type}/${encodeURIComponent(c.id)}.json`;
  let got = null;
  for (let i = 0; i < TRIES; i++) {
    got = await get(p);
    const metas = Array.isArray(got.body?.metas) ? got.body.metas : null;
    // Complete (or only waiting for IMDb links): the page the Worker would cache.
    if (got.status === 200 && metas && got.refresh >= CACHE.catalogLinking) return { metas, complete: true };
    await settle(15000);
  }
  const metas = Array.isArray(got?.body?.metas) ? got.body.metas : null;
  return { metas, complete: false };
}

const catalogDir = path.join(PUBLIC, "catalog");
const seen = new Map(); // "type/id" -> type
const report = { sections: 0, pages: 0, partial: [], files: 0 };
const tmpCatalog = path.join(PUBLIC, ".catalog-new");
fs.rmSync(tmpCatalog, { recursive: true, force: true });

async function buildSection(c) {
  const shown = new Set();
  let skip = 0;
  for (let n = 0; n < (paged(c) ? MAX_PAGES : 1); n++) {
    const { metas, complete } = await pageOf(c, skip);
    if (!complete) report.partial.push(`${c.id}@${skip}: incomplete response`);
    if (!metas) {
      if (skip === 0) report.partial.push(`${c.id}: no first page`);
      break;
    }
    // A page cut short (CinemaBox slow) would make the app ask for a skip
    // that has no file: the section ends at the last complete page instead.
    if (!complete && metas.length < PAGE_SIZE && metas.length) report.partial.push(`${c.id}@${skip}: ${metas.length}`);
    if (metas.some((m) => shown.has(m.id))) {
      report.partial.push(`${c.id}@${skip}: repeated title`);
      break;
    }
    const file = skip
      ? path.join(tmpCatalog, c.type, c.id, `skip=${skip}.json`)
      : path.join(tmpCatalog, c.type, `${c.id}.json`);
    writeJson(file, { metas, cacheMaxAge: 300 });
    report.pages++;
    for (const m of metas) {
      shown.add(m.id);
      if (m?.id && (m.type === "movie" || m.type === "series")) seen.set(`${m.type}/${m.id}`, m.type);
    }
    if (metas.length < PAGE_SIZE || !complete) break;
    skip += metas.length;
  }
  if (paged(c) && skip >= MAX_PAGES * PAGE_SIZE) report.partial.push(`${c.id}: reached MAX_PAGES=${MAX_PAGES}`);
  report.sections++;
}

const t0 = Date.now();
await pool(STATIC_CATALOGS, buildSection, Math.min(4, CONCURRENCY));
await settle();
// Never replace a known-good static catalog set with partial upstream data.
if (report.partial.length || report.sections !== STATIC_CATALOGS.length || report.pages === 0) {
  fs.rmSync(tmpCatalog, { recursive: true, force: true });
  d1.close();
  throw new Error(`Static catalog build incomplete (${report.sections}/${STATIC_CATALOGS.length} sections, ${report.pages} pages, ${report.partial.length} warnings); previous catalog files were preserved.`);
}
// Swap with rollback: a failed rename must not delete the last good catalog.
const oldCatalog = path.join(PUBLIC, ".catalog-old");
fs.rmSync(oldCatalog, { recursive: true, force: true });
if (fs.existsSync(catalogDir)) fs.renameSync(catalogDir, oldCatalog);
try {
  fs.renameSync(tmpCatalog, catalogDir);
  fs.rmSync(oldCatalog, { recursive: true, force: true });
} catch (e) {
  if (fs.existsSync(oldCatalog) && !fs.existsSync(catalogDir)) fs.renameSync(oldCatalog, catalogDir);
  throw e;
}
writeJson(path.join(PUBLIC, "manifest.json"), manifest);
console.log(`Sections: ${report.sections}/${STATIC_CATALOGS.length}, ${report.pages} pages, ${seen.size} titles, ${Math.round((Date.now() - t0) / 1000)} s`);
if (report.partial.length) console.log(`  cut short: ${report.partial.slice(0, 30).join("; ")}${report.partial.length > 30 ? " ..." : ""}`);

// ---- title pages ---------------------------------------------------------------

if (META_ON) {
  const t1 = Date.now();
  // Every title of the library, under the id the app knows it by: the ids
  // of the sections first, then every CinemaBox title of the registry
  // (search results, library entries) under its public id and cbx_ alias.
  const ids = new Map([...seen.keys()].map((k) => [k, 1]));
  try {
    for (const r of d1.db.prepare("SELECT type, cbx, status, imdb, tmdb FROM titles").all()) {
      const pub = r.status === "linked" && r.imdb ? r.imdb : r.status === "linked" && r.tmdb ? `tmdb:${r.tmdb}` : `cbx_${r.cbx}`;
      if (!ids.has(`${r.type}/${pub}`)) ids.set(`${r.type}/${pub}`, 2);
      if (!ids.has(`${r.type}/cbx_${r.cbx}`)) ids.set(`${r.type}/cbx_${r.cbx}`, 3);
    }
  } catch (e) {
    console.warn(`registry ids skipped: ${e.message}`);
  }
  for (const row of d1.db.prepare("SELECT type, public_id FROM meta_store").all()) {
    if (!ids.has(`${row.type}/${row.public_id}`)) ids.set(`${row.type}/${row.public_id}`, 2);
  }
  // Sections first, aliases last: the size budget drops aliases first.
  const list = [...ids.entries()].sort((a, b) => a[1] - b[1]).map(([k]) => k).slice(0, META_LIMIT);

  const metaRoot = path.join(META_OUT, "meta");
  const stampFile = path.join(META_OUT, "meta-index.json");
  let stamps = {};
  try {
    stamps = JSON.parse(fs.readFileSync(stampFile, "utf8"));
  } catch {}
  const now = Date.now();
  let built = 0, kept = 0, missing = 0, bytes = 0, over = 0;
  const keep = new Set();
  await pool(list, async (key) => {
    const slash = key.indexOf("/");
    const type = key.slice(0, slash);
    const id = key.slice(slash + 1);
    const name = `${encodeURIComponent(id)}.json`;
    const file = path.join(metaRoot, type, name);
    const st = stamps[key];
    if (st && st.until > now && fs.existsSync(file)) {
      if (bytes + st.bytes > META_BUDGET) { over++; return; }
      bytes += st.bytes;
      keep.add(key);
      kept++;
      return;
    }
    const got = await get(`/meta/${type}/${encodeURIComponent(id)}.json`);
    const meta = got.body?.meta;
    if (got.status !== 200 || !meta || typeof meta.name !== "string" || !meta.name) {
      missing++;
      // Keep an older good page when an upstream title lookup temporarily fails.
      if (fs.existsSync(file) || fs.existsSync(path.join(metaRoot, type, `${id}.json`))) keep.add(key);
      return;
    }
    const text = JSON.stringify(got.body);
    const size = Buffer.byteLength(text);
    if (bytes + size > META_BUDGET) { over++; return; }
    writeJson(file, got.body);
    // ids with ":" (tmdb:N): also the decoded file name, whichever the host looks up.
    if (name !== `${id}.json`) writeJson(path.join(metaRoot, type, `${id}.json`), got.body);
    bytes += size;
    // Rebuilt when the Worker's own copy would expire (at least 6 hours,
    // an incomplete page again on the next run).
    const ttl = got.ttl >= CACHE.meta ? Math.max(6 * 3600, got.ttl) : 0;
    stamps[key] = { until: now + ttl * 1000, bytes: size };
    keep.add(key);
    built++;
    if ((built + kept) % 2000 === 0) console.log(`  title pages: ${built} built, ${kept} kept of ${list.length}`);
  });
  await settle();
  // Titles no longer in the library: their files go.
  for (const key of Object.keys(stamps)) {
    if (keep.has(key)) continue;
    const slash = key.indexOf("/");
    const type = key.slice(0, slash);
    const id = key.slice(slash + 1);
    fs.rmSync(path.join(metaRoot, type, `${encodeURIComponent(id)}.json`), { force: true });
    fs.rmSync(path.join(metaRoot, type, `${id}.json`), { force: true });
    delete stamps[key];
  }
  if (!INLINE_META) {
    writeJson(stampFile, stamps);
    fs.writeFileSync(path.join(META_OUT, ".nojekyll"), "");
    fs.writeFileSync(path.join(META_OUT, "index.html"), `<!doctype html><meta charset="utf-8"><title>CinemaBox Library</title><a href="${ORIGIN}/">CinemaBox Library</a>\n`);
  }
  console.log(`Title pages: ${built} built, ${kept} kept, ${missing} not found, ${over} over budget, ${(bytes / 1048576).toFixed(1)} MB, ${Math.round((Date.now() - t1) / 1000)} s`);
}

// ---- routing -------------------------------------------------------------------

// Only what cannot be prepared reaches the Worker. Everything else is a
// static file (or the /meta redirect), free and unlimited.
const routes = {
  version: 1,
  include: [
    "/_cbx/*",
    "/api/*",
    "/configure",
    "/health",
    "/cfg_*",
    "/catalog/*search=*",
    "/catalog/*genre=*",
    "/catalog/*similar=*",
    "/catalog/*/cbx-my-*",
    "/catalog/*/cbx-tl-*",
  ],
  exclude: [],
};
fs.writeFileSync(path.join(PUBLIC, "_routes.json"), `${JSON.stringify(routes, null, 2)}\n`);
const redirects = INLINE_META
  ? "# Title pages are files of this deployment (preview build).\n"
  : `# Title pages: GitHub Pages copy of the library (scripts/build-library.mjs).\n/meta/* ${META_BASE}/meta/:splat 302\n`;
fs.writeFileSync(path.join(PUBLIC, "_redirects"), redirects);
console.log(`Routes: ${routes.include.length} Worker rules; /meta -> ${INLINE_META ? "inline files" : META_BASE}`);
d1.close();
process.exit(0);
