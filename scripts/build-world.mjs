// Builds public/ws/ (src/worldsections.js): the foreign movies and series,
// every title on exactly one section. Reads from CinemaBox, once a day in
// deploy.yml:
//   - the whole category (newest release first), which gives the order;
//   - the category's list of every genre a section uses (membership).
// CinemaBox reports at most 100 pages, so every list is read until a short
// or empty page.
//
// Env: CBX_WORLD_MAX_PAGES (default 400 pages of 100 per list)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { API_BASES, UPSTREAM_HEADERS } from "../src/config.js";
import { upstreamType } from "../src/mappers.js";
import { WORLD_CATEGORY, WORLD_SECTIONS, assignWorld, worldGenres } from "../src/worldsections.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "ws");
const TMP = path.join(ROOT, "public", ".ws-new");
const PAGE = 100;
const MAX_PAGES = Number(process.env.CBX_WORLD_MAX_PAGES || 400);
const PARALLEL = 6;

async function get(query, tries = 4) {
  let last = "";
  for (let i = 0; i < tries; i++) {
    for (const base of API_BASES) {
      try {
        const res = await fetch(`${base}/search?${new URLSearchParams(query)}`, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(20000) });
        if (res.ok) return await res.json();
        last = `HTTP ${res.status}`;
      } catch (e) {
        last = e.message;
      }
    }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw new Error(`CinemaBox search ${JSON.stringify(query)}: ${last}`);
}

// Every id of one list, in CinemaBox's order. Pages are read in waves; the
// list ends at the first page shorter than PAGE.
export async function readList(type, categoryId, genre = null) {
  const ids = [];
  for (let first = 1; first <= MAX_PAGES; first += PARALLEL) {
    const pages = [];
    for (let p = first; p < first + PARALLEL && p <= MAX_PAGES; p++) pages.push(p);
    const bodies = await Promise.all(pages.map((p) => get({
      page_size: PAGE, page_number: p, type: upstreamType(type), category_id: categoryId,
      ...(genre ? { genre } : {}), sort: "release_date",
    })));
    let end = false;
    for (const body of bodies) {
      if (end) break;
      const results = Array.isArray(body?.results) ? body.results : [];
      for (const r of results) if (String(r?.type).toUpperCase() === upstreamType(type)) ids.push(Number(r.id));
      if (results.length < PAGE) end = true;
    }
    if (end) return ids;
  }
  console.warn(`${type} c${categoryId}${genre ? ` ${genre}` : ""}: stopped at ${MAX_PAGES} pages`);
  return ids;
}

async function main() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  const built = new Date().toISOString();
  const info = { built, sections: {} };
  for (const type of ["movie", "series"]) {
    const cat = WORLD_CATEGORY[type];
    const order = await readList(type, cat);
    console.log(`${type}: ${order.length} titles in category ${cat}`);
    if (order.length < 100) throw new Error(`${type}: category ${cat} answered only ${order.length} titles`);
    const genreIds = {};
    for (const g of worldGenres(type)) {
      genreIds[g] = new Set(await readList(type, cat, g));
      console.log(`  ${g}: ${genreIds[g].size}`);
    }
    const sections = assignWorld(type, order, genreIds);
    const t = type === "series" ? "s" : "m";
    for (const s of WORLD_SECTIONS[type]) {
      const ids = sections[s.key];
      fs.writeFileSync(path.join(TMP, `${type}-${s.key}.json`), JSON.stringify({ built, items: ids.map((id) => [t, id]) }));
      info.sections[`${type}-${s.key}`] = ids.length;
      console.log(`  -> ${s.name}: ${ids.length}`);
    }
  }
  fs.writeFileSync(path.join(TMP, "info.json"), JSON.stringify(info));
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.renameSync(TMP, OUT);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    // Never fails the deploy: the sections stay as the previous day's copy.
    console.warn(`world sections skipped: ${e.message}`);
    fs.rmSync(TMP, { recursive: true, force: true });
  });
}
