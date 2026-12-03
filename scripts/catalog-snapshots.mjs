// Publish the default first page of each home row as a Pages static asset.
// These snapshots are generated off-request, so opening the home screen does
// not invoke a Pages Function for the rows that have a current snapshot.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateCatalogResponse, validateManifest } from "./nuvio-schema.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(ROOT, "public");
const BASE = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/+$/, "");
const ADMIN_TOKEN = process.env.CBX_ADMIN_TOKEN || "";

export function catalogSnapshotPath(row) {
  const type = String(row?.type || "");
  const rawId = String(row?.id || "").replace(/^cbx-/, "");
  if (!["movie", "series"].includes(type) || !/^[a-z0-9-]+$/.test(rawId)) {
    throw new Error(`Invalid home catalog row: ${JSON.stringify(row)}`);
  }
  return `/catalog/${type}/cbx-home-${rawId}.json`;
}

export function withSnapshotRoutes(current, snapshotPaths) {
  const include = Array.isArray(current?.include) && current.include.length ? current.include : ["/*"];
  const exclude = [...new Set([...(Array.isArray(current?.exclude) ? current.exclude : []), ...snapshotPaths])].sort();
  if (include.length + exclude.length > 100) {
    throw new Error(`Pages _routes.json allows at most 100 rules; got ${include.length + exclude.length}`);
  }
  return { version: 1, include, exclude };
}

async function getJson(path, { admin = false } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { Accept: "application/json", ...(admin ? { "X-CBX-Admin": ADMIN_TOKEN } : {}) },
    signal: AbortSignal.timeout(30000),
  });
  const contentType = response.headers.get("content-type") || "";
  if (!response.ok || !contentType.toLowerCase().includes("application/json")) {
    const sample = (await response.text()).slice(0, 180).replace(/\s+/g, " ");
    throw new Error(`${path}: HTTP ${response.status}, content-type=${contentType}, body=${sample}`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`${path}: invalid JSON response`);
  }
}

async function main() {
  if (!ADMIN_TOKEN) throw new Error("CBX_ADMIN_TOKEN is required to refresh snapshots");
  const manifest = await getJson("/manifest.json");
  const manifestErrors = validateManifest(manifest);
  if (manifestErrors.length) throw new Error(`Invalid manifest: ${manifestErrors.join("; ")}`);

  const home = await getJson("/_cbx/homerows.json");
  if (!Array.isArray(home?.rows) || !home.rows.length) throw new Error("No home rows returned");

  const rows = home.rows;
  const paths = [];
  const snapshots = [];
  const seen = new Set();

  // Fetch and validate everything before writing any file. If the live service
  // is rate-limited or returns HTML, the previous static snapshot set remains.
  for (const row of rows) {
    const path = catalogSnapshotPath(row);
    if (seen.has(path)) throw new Error(`Duplicate home row path: ${path}`);
    seen.add(path);
    const snapshotId = path.split("/").at(-1).replace(/\.json$/, "");
    const originalId = `cbx-${String(row.id).replace(/^cbx-/, "")}`;
    const catalog = manifest.catalogs.find((item) => item.type === row.type && item.id === snapshotId);
    if (!catalog) throw new Error(`Static home row missing from manifest: ${snapshotId}`);

    // Refresh through the original dynamic catalog ID; only the public home
    // alias is static and excluded from Pages Functions.
    const refreshPath = `/_cbx/snapshot/${row.type}/${originalId}.json`;
    const body = await getJson(refreshPath, { admin: true });
    if (body.complete !== true) throw new Error(`${path}: resolver returned an incomplete catalog page`);
    const snapshot = { metas: body.metas };
    const problems = validateCatalogResponse(snapshot, row.type);
    if (problems.length) throw new Error(`${path}: ${problems.join("; ")}`);
    if (!Array.isArray(snapshot.metas) || snapshot.metas.length === 0) throw new Error(`${path}: empty home row`);
    if (snapshot.metas.length > 50) throw new Error(`${path}: expected at most 50 items, got ${snapshot.metas.length}`);
    paths.push(path);
    snapshots.push({ path, body: snapshot });
  }

  for (const { path, body } of snapshots) {
    const destination = join(PUBLIC, path.slice(1));
    await mkdir(dirname(destination), { recursive: true });
    const temporary = `${destination}.tmp`;
    await writeFile(temporary, `${JSON.stringify(body)}\n`, "utf8");
    await rename(temporary, destination);
  }

  const routesPath = join(PUBLIC, "_routes.json");
  const currentRoutes = JSON.parse(await readFile(routesPath, "utf8"));
  const nextRoutes = withSnapshotRoutes(currentRoutes, paths);
  await writeFile(routesPath, `${JSON.stringify(nextRoutes, null, 2)}\n`, "utf8");

  const total = snapshots.reduce((sum, item) => sum + item.body.metas.length, 0);
  console.log(`Published ${snapshots.length} static home rows / ${total} cards from ${BASE}`);
  console.log(`Pages Function exclusions: ${paths.length} exact catalog paths`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
