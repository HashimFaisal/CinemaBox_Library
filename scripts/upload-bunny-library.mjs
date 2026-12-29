#!/usr/bin/env node
// Publish only changed static catalogue files to Bunny Storage.
// A small remote state file stores SHA-256 hashes between GitHub Actions runs.
// Data files are uploaded first; the state file is committed last, so a failed
// upload never marks an incomplete publication as current.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.cwd();
const PUBLIC = path.join(ROOT, "public");
const ZONE = process.env.BUNNY_STORAGE_ZONE || "cbxlibrarycdn";
const PASSWORD = process.env.BUNNY_STORAGE_PASSWORD;
const ENDPOINT = (process.env.BUNNY_STORAGE_ENDPOINT || "https://storage.bunnycdn.com").replace(/\/+$/, "");
const STATE_PATH = "_cbx-sync-state.json";
const CDN_BASE = (process.env.BUNNY_CDN_BASE || "https://cbxlibrarycdn.b-cdn.net").replace(/\/+$/, "");
if (!PASSWORD) throw new Error("BUNNY_STORAGE_PASSWORD is required.");

const catalog = path.join(PUBLIC, "catalog");
if (!fs.existsSync(catalog) || !fs.statSync(catalog).isDirectory()) throw new Error("public/catalog is missing; refusing an empty upload.");
const manifest = path.join(PUBLIC, "manifest.json");
if (!fs.existsSync(manifest) || !JSON.parse(fs.readFileSync(manifest, "utf8"))?.catalogs?.length) {
  throw new Error("public/manifest.json is invalid or empty.");
}

function files(dir, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(full, rel));
    else if (entry.isFile() && entry.name.endsWith(".json")) out.push({ full, rel });
  }
  return out;
}
const upload = [
  ...files(catalog).map((x) => ({ ...x, rel: `catalog/${x.rel}` })),
  { full: manifest, rel: "manifest.json" },
];
if (upload.length < 2) throw new Error("Static snapshot contains no catalog files.");

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
const current = Object.fromEntries(upload.map((item) => [
  item.rel,
  { sha256: sha256(fs.readFileSync(item.full)), bytes: fs.statSync(item.full).size },
]));
const storageUrl = (rel) => `${ENDPOINT}/${encodeURIComponent(ZONE)}/${rel.split("/").map(encodeURIComponent).join("/")}`;

async function request(url, options = {}) {
  return fetch(url, {
    ...options,
    headers: { AccessKey: PASSWORD, ...(options.headers || {}) },
    signal: AbortSignal.timeout(60000),
  });
}

let previous = {};
const stateResponse = await request(storageUrl(STATE_PATH));
if (stateResponse.ok) {
  const parsed = await stateResponse.json().catch(() => null);
  if (!parsed || parsed.schema !== 1 || !parsed.files || typeof parsed.files !== "object") {
    throw new Error("Bunny sync state is invalid; refusing to overwrite it.");
  }
  previous = parsed.files;
} else if (stateResponse.status !== 404) {
  throw new Error(`Could not read Bunny sync state (${stateResponse.status}); refusing a blind full publish.`);
}

const changed = upload.filter((item) => previous[item.rel]?.sha256 !== current[item.rel].sha256);
const removed = Object.keys(previous).filter((rel) => !(rel in current));
console.log(`Snapshot: ${upload.length} files; changed: ${changed.length}; unchanged: ${upload.length - changed.length}; removed: ${removed.length}`);

async function retry(label, operation) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const response = await operation();
      if (response.ok) return response;
      const message = await response.text().catch(() => "");
      if (response.status < 500 && response.status !== 429) {
        throw new Error(`${label} ${response.status}: ${message.slice(0, 300)}`);
      }
      if (attempt === 4) throw new Error(`${label} ${response.status}: ${message.slice(0, 300)}`);
    } catch (error) {
      if (attempt === 4) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
  }
}

let done = 0;
for (const item of changed) {
  const body = fs.readFileSync(item.full);
  await retry(`Bunny upload ${item.rel}`, () => request(storageUrl(item.rel), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body,
  }));
  done++;
  if (done % 100 === 0 || done === changed.length) console.log(`Uploaded changed files: ${done}/${changed.length}`);
}

// Remove stale paths only after every replacement has uploaded successfully.
for (const rel of removed) {
  await retry(`Bunny delete ${rel}`, () => request(storageUrl(rel), { method: "DELETE" }));
}

// Commit the new hash index last. If this fails, the next run safely retries.
const state = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  files: current,
};
await retry("Bunny sync-state upload", () => request(storageUrl(STATE_PATH), {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(state),
}));

console.log(`Bunny delta publish complete: ${changed.length} uploaded, ${upload.length - changed.length} unchanged, ${removed.length} removed; zone ${ZONE}; CDN ${CDN_BASE}`);
