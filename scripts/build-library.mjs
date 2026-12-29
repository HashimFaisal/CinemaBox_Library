#!/usr/bin/env node
// Static library (3.48.0): the way large addons (Cinemeta, AIOMetadata's
// cold store, Stremio's static addon example) serve many users for free.
//
// The builder snapshots the live production addon, preserving its verified
// IMDb/TMDB ids, then publishes the static JSON files to Bunny. It builds:
//   public/catalog/{type}/{id}.json and .../skip=N.json
//       every page of every section, uploaded to Bunny Storage and served by its CDN;
//   <meta dir>/meta/{type}/{id}.json
//       the title page of every title in the library, published on GitHub
//       Pages (free; Cloudflare Pages Free stops at 20,000 files and the
//       library has ~41,000 titles). /meta/* on Cloudflare redirects there
//       (public/_redirects), without the Worker.
// Only the complete, default catalog pages are snapshotted; dynamic filters
// and configured rows remain on the live addon.
//
// Usage (Node 22+):
//   node scripts/build-library.mjs
//   CBX_CONCURRENCY=8
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CACHE, PAGE_SIZE } from "../src/config.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const CONCURRENCY = Math.max(1, Number(process.env.CBX_CONCURRENCY || 8));
const MAX_PAGES = Number(process.env.CBX_MAX_PAGES || 600);
const TRIES = 4;
const ORIGIN = (process.env.CBX_ORIGIN || "https://cinemabox-library.vercel.app").replace(/\/+$/, "");
const UA = "cinemabox-library-static-build";

// ---- live production source --------------------------------------------------
async function get(pathname) {
  const res = await fetch(`${ORIGIN}${pathname}`, {
    headers: { Accept: "application/json", "User-Agent": UA },
    signal: AbortSignal.timeout(45000),
  });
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

const manifestResult = await get("/manifest.json");
if (manifestResult.status !== 200 || !Array.isArray(manifestResult.body?.catalogs) || !manifestResult.body.catalogs.length) {
  throw new Error("Live production manifest is unavailable or empty; refusing to publish.");
}
const manifest = manifestResult.body;
// Only what can be prepared: no required extra (search, similar, Discover
// genre), no personal rows.
const STATIC_CATALOGS = manifest.catalogs.filter((c) =>
  !(c.extra || []).some((e) => e.isRequired) && !/^cbx-(my|tl)-/.test(c.id));
const paged = (c) => (c.extra || []).some((e) => e.name === "skip");

async function pageOf(c, skip) {
  const p = (skip ? `/catalog/${c.type}/${encodeURIComponent(c.id)}/skip=${skip}.json` : `/catalog/${c.type}/${encodeURIComponent(c.id)}.json`) + "?__cbx_live=1";
  let got = null;
  for (let i = 0; i < TRIES; i++) {
    got = await get(p);
    const metas = Array.isArray(got.body?.metas) ? got.body.metas : null;
    // Complete (or only waiting for IMDb links): the page the Worker would cache.
    if (got.status === 200 && metas && got.refresh >= CACHE.catalogLinking) return { metas, complete: true };
    await new Promise((resolve) => setTimeout(resolve, 1000 * (i + 1)));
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
// Never replace a known-good static catalog set with partial upstream data.
if (report.partial.length || report.sections !== STATIC_CATALOGS.length || report.pages === 0) {
  fs.rmSync(tmpCatalog, { recursive: true, force: true });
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

process.exit(0);
