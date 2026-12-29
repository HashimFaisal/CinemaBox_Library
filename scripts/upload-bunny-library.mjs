#!/usr/bin/env node
// Upload the validated static catalog snapshot to Bunny Storage.
// Only catalog JSON and its manifest are published; no app source or secrets.
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const PUBLIC = path.join(ROOT, "public");
const ZONE = process.env.BUNNY_STORAGE_ZONE || "cbxlibrarycdn";
const PASSWORD = process.env.BUNNY_STORAGE_PASSWORD;
const ENDPOINT = (process.env.BUNNY_STORAGE_ENDPOINT || "https://storage.bunnycdn.com").replace(/\\/+$/, "");
if (!PASSWORD) throw new Error("BUNNY_STORAGE_PASSWORD is required.");
const catalog = path.join(PUBLIC, "catalog");
if (!fs.existsSync(catalog) || !fs.statSync(catalog).isDirectory()) throw new Error("public/catalog is missing; refusing an empty upload.");
const manifest = path.join(PUBLIC, "manifest.json");
if (!fs.existsSync(manifest) || !JSON.parse(fs.readFileSync(manifest, "utf8"))?.catalogs?.length) throw new Error("public/manifest.json is invalid or empty.");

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
const upload = [...files(catalog).map((x) => ({ ...x, rel: `catalog/${x.rel}` })), { full: manifest, rel: "manifest.json" }];
if (upload.length < 2) throw new Error("Static snapshot contains no catalog files.");
let done = 0;
for (const item of upload) {
  const remote = item.rel.split("/").map(encodeURIComponent).join("/");
  const url = `${ENDPOINT}/${encodeURIComponent(ZONE)}/${remote}`;
  const body = fs.readFileSync(item.full);
  let response;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      response = await fetch(url, {
        method: "PUT",
        headers: { AccessKey: PASSWORD, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(60000),
      });
      if (response.ok) break;
      const message = await response.text().catch(() => "");
      if (response.status < 500 && response.status !== 429) throw new Error(`Bunny upload ${response.status}: ${message.slice(0, 300)}`);
      if (attempt === 4) throw new Error(`Bunny upload ${response.status}: ${message.slice(0, 300)}`);
    } catch (error) {
      if (attempt === 4) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
  }
  done++;
  if (done % 100 === 0 || done === upload.length) console.log(`Uploaded ${done}/${upload.length} files`);
}
console.log(`Bunny snapshot upload complete: ${done} files, zone ${ZONE}`);
