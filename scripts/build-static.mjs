#!/usr/bin/env node
// Static home rows: the free way large addons (Cinemeta, Stremio's static
// addon example) handle many users.
//
// Cloudflare serves static Pages files for free and without a daily limit;
// only requests that reach the Worker count toward the 100,000/day quota.
// The home screen is the busiest part of the addon: every app start asks
// for the first page of each home row. This script saves those pages (and
// the default manifest) as plain files in public/ and excludes exactly those
// paths from the Worker in public/_routes.json. The first scroll page (skip=50)
// is also served directly when the route budget allows; deeper pages, Discover
// filters, search, meta and configured cfg_ addresses retain their Worker fallback.
//
// A row is only made static when the live response is complete (not a
// partial build). Any row that fails stays dynamic, so a failed run only
// loses the saving, never a feature.
//
// Usage: CBX_BASE=https://cinemabox-library.pages.dev node scripts/build-static.mjs
//   CBX_IMDB=1   the deployed addon has TMDB enabled (people search catalogs)
//   CBX_DRY=1    print the plan without writing files
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest } from "../src/addon.js";
import { CACHE, HOME_CATALOGS } from "../src/config.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const ROUTES = path.join(PUBLIC, "_routes.json");
const BASE = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/+$/, "");
const DRY = process.env.CBX_DRY === "1";
const IMDB = process.env.CBX_IMDB === "1";
const ROUTE_LIMIT = 100; // Cloudflare: include + exclude rules combined.
const MIN_METAS = 10;

// Paths this script manages; removed first so a stale file never lingers.
const MARK = "/catalog/";
const MANIFEST = "/manifest.json";
// Next pages of each row (3.47.8), saved only after a fresh first page, so
// pages of a row come from one moment. Most are served by the Worker from
// ASSETS (src/worker.js staticPage); skip=50 can be a direct Pages asset.
const NEXT_SKIPS = [50, 100, 150];
const STATIC_DIR = "st";

async function nextPages(c, first) {
  const pages = [];
  let shown = new Set(first.map((m) => m.id));
  let expected = first.length;
  for (const skip of NEXT_SKIPS) {
    if (expected < 50 || skip !== 50 * (pages.length + 1)) break;
    const got = await fetchRow(c.type, c.id, 2, skip);
    if (!got.metas) break;
    // A page that repeats an earlier title (the row moved while pages were
    // built) stays dynamic, with every page after it.
    if (got.metas.some((m) => shown.has(m.id))) break;
    pages.push({ skip, metas: got.metas });
    for (const m of got.metas) shown.add(m.id);
    expected = got.metas.length;
  }
  return pages;
}

async function fetchRow(type, id, tries = 4, skip = 0) {
  // "skip=0" is the same first page, but on a path that is never static, so
  // the Worker answers with the current page (never the previous static copy).
  // Next pages (skip=50...): the static-build User-Agent makes the Worker
  // build them instead of answering the prebuilt copy.
  const url = `${BASE}/catalog/${type}/${encodeURIComponent(id)}/skip=${skip}.json`;
  let last = "";
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "cinemabox-library-static-build" },
        signal: AbortSignal.timeout(45000),
      });
      const refresh = Number(res.headers.get("x-cbx-refresh-ttl") || 0);
      const body = res.ok ? await res.json() : null;
      const metas = Array.isArray(body?.metas) ? body.metas : [];
      if (res.ok && metas.length >= (skip ? 1 : MIN_METAS) && refresh >= CACHE.catalogLinking
        && metas.every((m) => m && typeof m.id === "string" && (m.type === "movie" || m.type === "series") && typeof m.name === "string")) {
        return { metas };
      }
      last = `status ${res.status}, ${metas.length} metas, refresh ${refresh}`;
    } catch (err) {
      last = err.message;
    }
    // A partial build finishes in the background; ask again shortly.
    if (i + 1 < tries) await new Promise((r) => setTimeout(r, 8000 * (i + 1)));
  }
  if (skip) return { error: last };
  // 3.21.3: CinemaBox slow at deploy time. Keep the row static with its
  // current static copy (complete when written) instead of a 13 s live row.
  const previous = await previousRow(type, id);
  if (previous) return { metas: previous, kept: true };
  return { error: last };
}

const validMetas = (metas) => Array.isArray(metas) && metas.length >= MIN_METAS
  && metas.every((m) => m && typeof m.id === "string" && (m.type === "movie" || m.type === "series") && typeof m.name === "string");

async function previousRow(type, id) {
  try {
    const res = await fetch(`${BASE}/catalog/${type}/${encodeURIComponent(id)}.json`, {
      headers: { Accept: "application/json", "User-Agent": "cinemabox-library-static-build" },
      signal: AbortSignal.timeout(20000),
    });
    // Only a static file (no Worker headers): never a partial Worker page.
    if (!res.ok || res.headers.get("x-cbx-refresh-ttl") || res.headers.get("x-cbx-built")) return null;
    const body = await res.json();
    return validMetas(body?.metas) ? body.metas : null;
  } catch {
    return null;
  }
}

function writeFile(rel, body) {
  const file = path.join(PUBLIC, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

async function main() {
  const routes = JSON.parse(fs.readFileSync(ROUTES, "utf8"));
  const baseExclude = routes.exclude.filter((p) => p !== MANIFEST && !p.startsWith(MARK));
  fs.rmSync(path.join(PUBLIC, "catalog"), { recursive: true, force: true });
  fs.rmSync(path.join(PUBLIC, "manifest.json"), { force: true });
  fs.rmSync(path.join(PUBLIC, STATIC_DIR), { recursive: true, force: true });

  const exclude = [...baseExclude];
  // Manifest from this checkout's code, so it always matches the deployed
  // version (never an older copy from the live site).
  const manifest = buildManifest(BASE, { imdb: IMDB });
  if (!DRY) writeFile("manifest.json", JSON.stringify(manifest));
  exclude.push(MANIFEST);

  // "ماذا أشاهد الليلة؟" stays dynamic: its pick changes every day (tonight.js).
  const rows = HOME_CATALOGS.filter((c) => c.kind !== "tonight" && manifest.catalogs.some((m) => m.type === c.type && m.id === c.id));
  const results = await Promise.all(rows.map(async (c) => {
    const row = await fetchRow(c.type, c.id);
    const pages = row.metas && !row.kept ? await nextPages(c, row.metas).catch(() => []) : [];
    return { c, pages, ...row };
  }));
  let nextOk = 0;
  let ok = 0;
  const staticRows = new Set();
  for (const { c, metas, error, kept } of results) {
    const rel = `catalog/${c.type}/${c.id}.json`;
    if (!metas) {
      console.log(`SKIP ${rel}: ${error} (stays dynamic)`);
      continue;
    }
    if (exclude.length + routes.include.length >= ROUTE_LIMIT) {
      console.log(`SKIP ${rel}: _routes.json rule limit reached (stays dynamic)`);
      continue;
    }
    if (!DRY) writeFile(rel, JSON.stringify({ metas }));
    exclude.push(`/${rel}`);
    ok++;
    staticRows.add(`${c.type}/${c.id}`);
    for (const p of results.find((r) => r.c === c).pages) {
      // Keep the next pages under /st first. After every first page has had
      // its route slot, the second pass promotes skip=50 pages into direct
      // Pages assets using only the remaining route budget.
      if (!DRY) writeFile(`${STATIC_DIR}/catalog/${c.type}/${c.id}/skip=${p.skip}.json`, JSON.stringify({ metas: p.metas }));
      nextOk++;
    }
    console.log(`${kept ? "KEPT" : "OK  "} ${rel}: ${metas.length} metas${kept ? " (previous static copy, CinemaBox slow)" : ""}`);
  }

  // Never spend next-page route slots before all available first-page rows
  // are excluded. This preserves the home-screen savings for every row.
  let directNext = 0;
  for (const { c, pages } of results) {
    if (!staticRows.has(`${c.type}/${c.id}`)) continue;
    const firstNext = pages.find((p) => p.skip === 50);
    if (!firstNext || exclude.length + routes.include.length >= ROUTE_LIMIT) continue;
    const rel = `catalog/${c.type}/${c.id}/skip=50.json`;
    if (!DRY) {
      writeFile(rel, JSON.stringify({ metas: firstNext.metas }));
      fs.rmSync(path.join(PUBLIC, `${STATIC_DIR}/catalog/${c.type}/${c.id}/skip=50.json`), { force: true });
    }
    exclude.push(`/${rel}`);
    directNext++;
  }
  console.log(`First scroll pages served directly: ${directNext}`);

  routes.exclude = exclude;
  if (!DRY) fs.writeFileSync(ROUTES, `${JSON.stringify(routes, null, 2)}\n`);
  console.log(`Prebuilt next pages: ${nextOk}`);
  console.log(`Static home rows: ${ok}/${rows.length} (+ manifest); _routes.json rules: ${routes.include.length + exclude.length}/${ROUTE_LIMIT}`);
}

main().catch((err) => {
  // Never block a deploy: without static files every path stays dynamic.
  console.error(`build-static failed: ${err.message}`);
  process.exitCode = 0;
});
