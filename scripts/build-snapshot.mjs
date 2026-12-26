#!/usr/bin/env node
// Build a shared, immutable-ish snapshot directly from CinemaBox API.
// No Worker, D1, R2, KV, deployed addon, or private backend is involved.
// The snapshot contains the API home payload (all home shelves + first-page
// cards). Extra pages and title details remain lazy/on-demand in the consumer.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { buildSnapshotCatalogs } from "../src/snapshot-catalogs.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.resolve(process.env.CBX_SNAPSHOT_OUT || path.join(ROOT, "public", "snapshot"));
const BASES = (process.env.CBX_API_BASES || "https://pucinema.albox.co/api/v4,https://cinema.albox.co/api/v4")
  .split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
const TIMEOUT_MS = Number(process.env.CBX_SNAPSHOT_TIMEOUT_MS || 15000);
const MAX_ATTEMPTS = Number(process.env.CBX_SNAPSHOT_ATTEMPTS || 2);

const stable = (v) => {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]));
  return v;
};
const json = (v) => JSON.stringify(stable(v));
const digest = (v) => crypto.createHash("sha256").update(json(v)).digest("hex");

export async function fetchJson(pathname, { fetchImpl = fetch, bases = BASES, timeoutMs = TIMEOUT_MS, attempts = MAX_ATTEMPTS } = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    for (const base of bases) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(`${base}/${pathname.replace(/^\/+/, "")}`, {
          headers: { Accept: "application/json", "Accept-Language": "ar", "User-Agent": "CinemaBox-Library-Snapshot/1.0" },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} from ${base}`);
        const data = await res.json();
        if (!data || typeof data !== "object") throw new Error("CinemaBox returned a non-object JSON response");
        return data;
      } catch (error) {
        lastError = error;
      } finally {
        clearTimeout(timer);
      }
    }
  }
  throw new Error(`CinemaBox API request failed for ${pathname}: ${lastError?.message || "unknown error"}`);
}

function validHome(home) {
  if (!home || !Array.isArray(home.sections) || home.sections.length === 0) return false;
  const ids = new Set();
  return home.sections.every((section) => {
    const id = Number(section?.id);
    if (!Number.isInteger(id) || id <= 0 || !String(section?.title || "").trim() ||
        !Array.isArray(section.data) || ids.has(id)) return false;
    ids.add(id);
    return true;
  });
}

function sectionSnapshot(section) {
  return {
    id: Number(section.id),
    title: section.title,
    section_type: section.section_type || "normalPoster",
    data: Array.isArray(section.data) ? section.data : [],
    ...(section.linker ? { linker: section.linker } : {}),
    ...(section.style ? { style: section.style } : {}),
  };
}

function changedRecords(beforeList, afterList, keyOf) {
  const before = new Map((beforeList || []).map((entry) => [String(keyOf(entry)), entry]));
  const after = new Map((afterList || []).map((entry) => [String(keyOf(entry)), entry]));
  const upsert = [];
  const removed = [];
  for (const [id, entry] of after) {
    if (!before.has(id) || digest(before.get(id)) !== digest(entry)) upsert.push(entry);
  }
  for (const id of before.keys()) if (!after.has(id)) removed.push(id);
  return { upsert, removed };
}

export function createDelta(previous, current) {
  const sections = changedRecords(previous?.sections, current?.sections, (s) => s.id);
  const catalogs = changedRecords(previous?.catalogs, current?.catalogs, (c) => c.id);
  return {
    schema: 1,
    from: previous?.version || null,
    to: current.version,
    generatedAt: current.generatedAt,
    upsert: sections.upsert,
    removed: sections.removed.map(Number),
    catalogUpsert: catalogs.upsert,
    catalogRemoved: catalogs.removed,
  };
}

function writeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`);
  fs.renameSync(tmp, file);
}

export async function buildSnapshot({ fetchImpl = fetch, previous = null, now = new Date(), outDir = OUT, bases = BASES } = {}) {
  const home = await fetchJson("home", { fetchImpl, bases });
  if (!validHome(home)) throw new Error("CinemaBox home response is incomplete; previous snapshot will be preserved");

  const generatedAt = now.toISOString();
  const sections = home.sections.map(sectionSnapshot);
  const core = { schema: 1, generatedAt, source: "CinemaBox API", sections };
  // Include the catalog adapter schema in the version so mapper changes cannot
  // leave a device on an old normalized catalog while raw sections are unchanged.
  const version = digest({ schema: 1, catalogSchema: 1, sections }).slice(0, 20);
  const base = { ...core, version };
  const catalogSnapshot = buildSnapshotCatalogs(base);
  const current = { ...base, catalogs: catalogSnapshot.catalogs };
  const delta = createDelta(previous, current);

  // Build in a staging directory and only replace current after all validation.
  const stage = `${outDir}.staging-${process.pid}`;
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(path.join(stage, "sections"), { recursive: true });
  fs.mkdirSync(path.join(stage, "catalogs"), { recursive: true });
  writeAtomic(path.join(stage, "current.json"), current);
  writeAtomic(path.join(stage, "delta.json"), delta);
  writeAtomic(path.join(stage, "catalogs.json"), {
    schema: 1, version, generatedAt, source: "CinemaBox API",
    catalogCount: catalogSnapshot.catalogCount,
    catalogs: catalogSnapshot.catalogs.map(({ metas, ...catalog }) => catalog),
  });
  for (const catalog of catalogSnapshot.catalogs) {
    writeAtomic(path.join(stage, "catalogs", `${catalog.id}.json`), {
      schema: 1, version, generatedAt, id: catalog.id, type: catalog.type,
      name: catalog.name, sectionId: catalog.sectionId, metas: catalog.metas,
    });
  }
  const sectionIndex = [];
  for (const section of sections) {
    const file = `sections/${section.id}.json`;
    writeAtomic(path.join(stage, file), { schema: 1, version, generatedAt, ...section });
    sectionIndex.push({ id: section.id, title: section.title, file, count: section.data.length, hash: digest(section) });
  }
  writeAtomic(path.join(stage, "manifest.json"), {
    schema: 1, version, previousVersion: previous?.version || null, generatedAt,
    source: "CinemaBox API", sectionCount: sections.length,
    catalogCount: catalogSnapshot.catalogCount,
    files: { current: "current.json", delta: "delta.json", catalogs: "catalogs.json" },
    catalogs: catalogSnapshot.catalogs.map(({ metas, ...catalog }) => catalog),
    sections: sectionIndex,
  });
  const backup = `${outDir}.previous-${process.pid}`;
  fs.rmSync(backup, { recursive: true, force: true });
  if (fs.existsSync(outDir)) fs.renameSync(outDir, backup);
  try {
    fs.renameSync(stage, outDir);
    fs.rmSync(backup, { recursive: true, force: true });
  } catch (error) {
    if (fs.existsSync(backup) && !fs.existsSync(outDir)) fs.renameSync(backup, outDir);
    throw error;
  }
  return { version, previousVersion: previous?.version || null, sectionCount: sections.length,
    itemCount: sections.reduce((n, s) => n + s.data.length, 0),
    changedSections: delta.upsert.length, removedSections: delta.removed.length, catalogCount: catalogSnapshot.catalogCount, outDir };
}

async function main() {
  let previous = null;
  const previousFile = process.env.CBX_PREVIOUS_SNAPSHOT;
  if (previousFile && fs.existsSync(previousFile)) {
    try { previous = JSON.parse(fs.readFileSync(previousFile, "utf8")); } catch { throw new Error("Previous snapshot is invalid JSON; refusing to overwrite it"); }
  }
  const report = await buildSnapshot({ previous });
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
