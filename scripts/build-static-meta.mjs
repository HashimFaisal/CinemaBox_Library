#!/usr/bin/env node
// Prebuilt movie pages (3.47.8): the details (/meta/movie/<id>.json) of every
// movie on the static home rows, saved once a day as plain files in
// public/sm/ and answered by the Worker from ASSETS (src/worker.js
// staticMeta): a movie of the home screen opens at once, without CinemaBox,
// TMDB or D1. Series stay dynamic (new episodes every day). Only a complete
// answer (full meta cache time) is saved; anything else stays dynamic.
//
// Run after scripts/build-static.mjs (it reads the rows it wrote).
// Usage: CBX_BASE=https://cinemabox-library.pages.dev node scripts/build-static-meta.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CACHE } from "../src/config.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const OUT = path.join(PUBLIC, "sm", "meta", "movie");
const BASE = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/+$/, "");
const CONCURRENCY = Number(process.env.CBX_META_CONCURRENCY || 6);
const LIMIT = Number(process.env.CBX_META_LIMIT || 3000);
const ID = /^(cbx_\d+|tt\d+)$/;

function rowFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? rowFiles(p) : p.endsWith(".json") ? [p] : [];
  });
}

function movieIds() {
  const ids = new Set();
  for (const file of [...rowFiles(path.join(PUBLIC, "catalog")), ...rowFiles(path.join(PUBLIC, "st"))]) {
    try {
      for (const m of JSON.parse(fs.readFileSync(file, "utf8")).metas || []) {
        if (m?.type === "movie" && ID.test(String(m.id))) ids.add(String(m.id));
      }
    } catch {}
  }
  return [...ids].slice(0, LIMIT);
}

async function fetchMeta(id) {
  const res = await fetch(`${BASE}/meta/movie/${encodeURIComponent(id)}.json`, {
    headers: { Accept: "application/json", "User-Agent": "cinemabox-library-static-build" },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) return null;
  const ttl = Number(/s-maxage=(\d+)/.exec(res.headers.get("Cache-Control") || "")?.[1] || 0);
  if (ttl < CACHE.meta) return null;
  const body = await res.json();
  const meta = body?.meta;
  if (!meta || meta.type !== "movie" || typeof meta.name !== "string" || !meta.name) return null;
  return body;
}

async function main() {
  const ids = movieIds();
  fs.mkdirSync(OUT, { recursive: true });
  const keep = new Set(ids.map((id) => `${id}.json`));
  // Movies no longer on the home rows: their files go.
  for (const name of fs.readdirSync(OUT)) if (!keep.has(name)) fs.rmSync(path.join(OUT, name), { force: true });
  let ok = 0, kept = 0, skipped = 0, next = 0;
  const day = 86400 * 1000;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < ids.length) {
      const id = ids[next++];
      const file = path.join(OUT, `${id}.json`);
      // Saved today already (restored cache): kept.
      if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < day) { kept++; continue; }
      try {
        const body = await fetchMeta(id);
        if (body) { fs.writeFileSync(file, JSON.stringify(body)); ok++; }
        else { fs.rmSync(file, { force: true }); skipped++; }
      } catch { skipped++; }
    }
  }));
  console.log(`Prebuilt movie pages: ${ok} new, ${kept} kept, ${skipped} dynamic (of ${ids.length})`);
}

main().catch((err) => {
  // Never block a deploy: without these files every movie page stays dynamic.
  console.error(`build-static-meta failed: ${err.message}`);
  process.exitCode = 0;
});
