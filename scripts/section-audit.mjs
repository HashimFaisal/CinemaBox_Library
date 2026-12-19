#!/usr/bin/env node
// Section audit: every home row of the live addon read to its end and checked
// against CinemaBox itself.
//   duplicates   same title twice in a row (same id, or same name + year)
//   order        newest release first (rows that promise it)
//   placement    a category row holds only titles of its category; a world
//                section only titles whose genres put them there
//   missing      titles of the category CinemaBox lists that the row lacks
//   overlap      a title on two origin / world sections (each has one home)
// Card ids that are IMDb ids are mapped back with the published ID map
// (idmap branch). Usage:
//   IDMAP=/tmp/idmap node scripts/section-audit.mjs > /tmp/sections.json
import fs from "node:fs";
import path from "node:path";
import { HOME_CATALOGS } from "../src/config.js";
import { readList } from "./build-world.mjs";
import { WORLD_CATEGORY, WORLD_SECTIONS, assignWorld, worldGenres } from "../src/worldsections.js";

const BASE = (process.env.ADDON_URL || "https://cinemabox-library.pages.dev").replace(/\/+$/, "");
const IDMAP = process.env.IDMAP || "/tmp/idmap";
const MAX_PAGES = Number(process.env.MAX_PAGES || 120);
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;

const imdb = new Map();
for (const f of fs.readdirSync(path.join(IDMAP, "imdb"))) {
  for (const [tt, v] of Object.entries(JSON.parse(fs.readFileSync(path.join(IDMAP, "imdb", f), "utf8")))) imdb.set(`${v[1]}:${tt}`, v[0]);
}
const cbxOf = (m) => {
  const c = /^cbx_(\d+)$/.exec(m.id);
  if (c) return Number(c[1]);
  return imdb.get(`${m.type}:${m.id}`) ?? m.id;
};
const year = (m) => Number(/^(\d{4})/.exec(String(m.releaseInfo || ""))?.[1] || 0);
const norm = (s) => String(s || "").replace(/\(\d{4}\)/g, "").replace(/\s+/g, " ").trim().toLowerCase();

async function get(p, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(BASE + p, { signal: AbortSignal.timeout(45000) });
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
  }
  return null;
}

async function readRow(c) {
  const out = [];
  let partial = 0;
  for (let n = 0; n < MAX_PAGES; n++) {
    const body = await get(`/catalog/${c.type}/${c.id}${n ? `/skip=${out.length}` : ""}.json`);
    const metas = body?.metas || [];
    if (!body) { partial++; break; }
    out.push(...metas);
    // A partial page ends at its first missing card (3.47.7): read on until
    // an empty page.
    if (!metas.length) break;
  }
  return { metas: out, failed: partial > 0 };
}

const truthCache = new Map();
async function categoryTruth(type, cat) {
  const k = `${type}:${cat}`;
  if (!truthCache.has(k)) truthCache.set(k, readList(type, cat));
  return truthCache.get(k);
}
const worldCache = new Map();
async function worldTruth(type) {
  if (!worldCache.has(type)) worldCache.set(type, (async () => {
    const order = await readList(type, WORLD_CATEGORY[type]);
    const genreIds = {};
    for (const g of worldGenres(type)) genreIds[g] = new Set(await readList(type, WORLD_CATEGORY[type], g));
    return { order, sections: assignWorld(type, order, genreIds) };
  })());
  return worldCache.get(type);
}

function orderInversions(metas) {
  let inv = 0;
  const examples = [];
  for (let i = 1; i < metas.length; i++) {
    const a = year(metas[i - 1]), b = year(metas[i]);
    if (a && b && b > a) { inv++; if (examples.length < 4) examples.push(`${i}: ${metas[i - 1].name} ${a} -> ${metas[i].name} ${b}`); }
  }
  return { inv, examples };
}

async function auditRow(c) {
  const { metas, failed } = await readRow(c);
  const ids = metas.map(cbxOf);
  const seen = new Map();
  const dupIds = [];
  ids.forEach((id, i) => { if (seen.has(id)) dupIds.push(`${metas[i].name} (${metas[i].id}) at ${seen.get(id)} & ${i}`); else seen.set(id, i); });
  const nameSeen = new Map();
  const dupNames = [];
  metas.forEach((m, i) => {
    const k = `${norm(m.name)}|${year(m)}`;
    if (nameSeen.has(k) && nameSeen.get(k).id !== m.id) dupNames.push(`${m.name} ${year(m)}: ${nameSeen.get(k).id} & ${m.id}`);
    else nameSeen.set(k, m);
  });
  const res = { id: c.id, type: c.type, name: c.name, count: metas.length, failed, dupIds: dupIds.slice(0, 10), dupIdCount: dupIds.length, dupNames: dupNames.slice(0, 10), dupNameCount: dupNames.length, unmapped: ids.filter((x) => typeof x !== "number").length };
  // Rows that promise newest release first.
  const byYear = c.kind === "list" && !c.params?.sort || c.world;
  if (byYear) Object.assign(res, { order: orderInversions(metas) });
  let truth = null;
  if (c.world) {
    const key = c.id.replace(`cbx-world-${c.type}-`, "");
    // Fresh sections built locally (scripts/build-world.mjs, the same rules
    // with the details of new titles) as the reference.
    const file = path.join(process.env.WS_DIR || "public/ws", `${c.type}-${key}.json`);
    truth = JSON.parse(fs.readFileSync(file, "utf8")).items.map(([, id]) => Number(id));
  } else if (c.kind === "list" && c.params?.categoryId) {
    truth = await categoryTruth(c.type, c.params.categoryId);
  }
  if (truth) {
    const tset = new Set(truth);
    const lset = new Set(ids.filter((x) => typeof x === "number"));
    const missing = truth.filter((id) => !lset.has(id));
    const extra = ids.filter((id) => typeof id === "number" && !tset.has(id));
    Object.assign(res, { truthCount: truth.length, missingCount: missing.length, missing: missing.slice(0, 10), extraCount: extra.length, extra: extra.slice(0, 10) });
  }
  res.ids = ids;
  return res;
}

async function main() {
  const rows = HOME_CATALOGS.filter((c) => c.kind !== "tonight" && (!ONLY || ONLY.has(c.id)));
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < rows.length) {
      const c = rows[next++];
      const r = await auditRow(c).catch((e) => ({ id: c.id, error: e.message }));
      results.push(r);
      console.error(`${r.id}: ${r.count} titles${r.truthCount != null ? ` / CinemaBox ${r.truthCount}, missing ${r.missingCount}, extra ${r.extraCount}` : ""}, dup ${r.dupIdCount}/${r.dupNameCount}${r.order ? `, order inversions ${r.order.inv}` : ""}${r.failed ? ", READ FAILED" : ""}${r.error ? ` ERROR ${r.error}` : ""}`);
    }
  }));
  // Origin / world sections: one home per title.
  const homes = new Map();
  const overlap = [];
  for (const r of results) {
    const c = HOME_CATALOGS.find((x) => x.id === r.id);
    if (!(c?.world || c?.params?.categoryId) || c.id.endsWith("-horror") && false) continue;
    for (const id of r.ids || []) {
      if (typeof id !== "number") continue;
      const k = `${r.type}:${id}`;
      if (homes.has(k) && homes.get(k) !== r.id) overlap.push(`${k}: ${homes.get(k)} & ${r.id}`);
      else homes.set(k, r.id);
    }
  }
  for (const r of results) delete r.ids;
  process.stdout.write(JSON.stringify({ results, overlapCount: overlap.length, overlap: overlap.slice(0, 40) }, null, 1));
}

main();
