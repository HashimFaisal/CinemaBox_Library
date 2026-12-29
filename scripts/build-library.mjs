#!/usr/bin/env node
// Static library (3.48.0): the way large addons (Cinemeta, AIOMetadata's
// cold store, Stremio's static addon example) serve many users for free.
//
// The builder snapshots the live production addon, preserving its verified
// IMDb/TMDB ids, then publishes the static JSON files to Bunny. It builds:
//   public/catalog/{type}/{id}.json and .../skip=N.json
//       every page of every section, uploaded to Bunny Storage and served by its CDN;
// This workflow snapshots catalogue pages only. Title-detail/meta requests,
// dynamic filters, search, and configured rows remain on the live addon.
// Only complete default catalogue pages are published to Bunny.
//
// Usage (Node 22+):
//   node scripts/build-library.mjs
//   CBX_CONCURRENCY=8
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CACHE, INDEX, PAGE_SIZE } from "../src/config.js";
import { snapshotWaitMs } from "./lib/snapshot-window.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const CONCURRENCY = Math.max(1, Number(process.env.CBX_CONCURRENCY || 8));
const MAX_PAGES = Number(process.env.CBX_MAX_PAGES || 600);
const TRIES = 4;
const ORIGIN = (process.env.CBX_ORIGIN || "https://cinemabox-library.vercel.app").replace(/\/+$/, "");
const UA = "cinemabox-library-static-build";

// The addon serves every page from one six-hour index epoch. Starting near an
// epoch boundary can mix old and new pages, producing duplicates or short TTLs.
// Wait for the next epoch before taking a snapshot when the current one is near
// expiry; then every page belongs to the same stable index generation.
const epochWaitMs = snapshotWaitMs(Date.now(), INDEX.epoch);
if (epochWaitMs > 0) {
  console.log(`Waiting ${Math.ceil(epochWaitMs / 1000)}s for the next stable catalogue epoch.`);
  await new Promise((resolve) => setTimeout(resolve, epochWaitMs));
}

// ---- live production source --------------------------------------------------
async function get(pathname) {
  const res = await fetch(`${ORIGIN}${pathname}`, {
    headers: { Accept: "application/json", "User-Agent": UA, "Cache-Control": "no-cache, no-store", Pragma: "no-cache" },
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
  const p = skip ? `/catalog/${c.type}/${encodeURIComponent(c.id)}/skip=${skip}.json` : `/catalog/${c.type}/${encodeURIComponent(c.id)}.json`;
  let got = null;
  let lastReason = "no response";
  for (let i = 0; i < TRIES; i++) {
    try {
      // A unique nonce bypasses the Vercel edge copy of a partial page; the live flag also prevents Bunny redirects.
      got = await get(`${p}?__cbx_live=1&__cbx_nonce=${Date.now()}-${i}`);
      const metas = Array.isArray(got.body?.metas) ? got.body.metas : null;
      // Complete (or only waiting for IMDb links): the page the addon would cache.
      if (got.status === 200 && metas && got.refresh >= CACHE.catalogLinking) return { metas, complete: true };
      lastReason = `HTTP ${got.status}; metas=${metas?.length ?? "invalid"}; refresh=${got.refresh}s; cache=${got.ttl}s`;
    } catch (error) {
      lastReason = `request error: ${error?.message || error}`;
    }
    if (i + 1 < TRIES) {
      // Partial addon pages advertise when they should be retried. Retrying
      // every few seconds only repeats the same incomplete index/card result.
      const backoffSeconds = [2, 4, 8, 12][i] || 12;
      const advertisedSeconds = Math.max(Number(got?.refresh) || 0, Number(got?.ttl) || 0);
      const waitSeconds = Math.max(backoffSeconds, Math.min(300, advertisedSeconds));
      await new Promise((resolve) => setTimeout(resolve, (waitSeconds + 2) * 1000));
    }
  }
  const metas = Array.isArray(got?.body?.metas) ? got.body.metas : null;
  return { metas, complete: false, reason: lastReason };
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
    const { metas, complete, reason } = await pageOf(c, skip);
    if (!complete) report.partial.push(`${c.id}@${skip}: ${reason || "incomplete response"}`);
    if (!metas) {
      if (skip === 0) report.partial.push(`${c.id}: no first page`);
      break;
    }
    // A page cut short (CinemaBox slow) would make the app ask for a skip
    // that has no file: the section ends at the last complete page instead.
    const freshMetas = metas.filter((m) => m?.id && !shown.has(m.id));
    if (freshMetas.length !== metas.length) {
      console.warn(`${c.id}@${skip}: removed ${metas.length - freshMetas.length} repeated/invalid cards`);
    }
    const file = skip
      ? path.join(tmpCatalog, c.type, c.id, `skip=${skip}.json`)
      : path.join(tmpCatalog, c.type, `${c.id}.json`);
    writeJson(file, { metas: freshMetas, cacheMaxAge: 300 });
    report.pages++;
    for (const m of freshMetas) {
      shown.add(m.id);
      if (m.type === "movie" || m.type === "series") seen.set(`${m.type}/${m.id}`, m.type);
    }
    // A short de-duplicated page is the end of the usable source list. Save it
    // (including an empty page) so clients stop cleanly instead of seeing repeats.
    if (freshMetas.length < PAGE_SIZE || !complete) break;
    skip += freshMetas.length;
  }
  if (paged(c) && skip >= MAX_PAGES * PAGE_SIZE) report.partial.push(`${c.id}: reached MAX_PAGES=${MAX_PAGES}`);
  report.sections++;
}

const t0 = Date.now();
await pool(STATIC_CATALOGS, buildSection, Math.min(4, CONCURRENCY));
// Never replace a known-good static catalog set with partial upstream data.
if (report.partial.length || report.sections !== STATIC_CATALOGS.length || report.pages === 0) {
  fs.rmSync(tmpCatalog, { recursive: true, force: true });
  console.error("Incomplete catalogue diagnostics (nothing was published):");
  for (const item of report.partial) console.error(` - ${item}`);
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
