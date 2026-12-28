// Production smoke test. A successful upload is not enough: verify that
// Vercel routes requests to the addon Node.js function and returns JSON.
import { assertExpectedVersion } from "./smoke-version.mjs";
const base = (process.env.CBX_BASE || process.env.ADDON_URL || "http://localhost:3000").replace(/\/$/, "");
const attempts = Number(process.env.CBX_SMOKE_ATTEMPTS) || 12;
const delayMs = Number(process.env.CBX_SMOKE_DELAY_MS) || 5000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestJson(path) {
  const url = `${base}${path}`;
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
    cache: "no-store",
  });
  const contentType = response.headers.get("content-type") || "";
  const body = await response.text();

  if (!response.ok) {
    throw new Error(`${path}: HTTP ${response.status}; content-type=${contentType}; body=${body.slice(0, 180)}`);
  }
  if (!/\bapplication\/(?:[a-z.+-]*\+)?json\b/i.test(contentType)) {
    throw new Error(`${path}: expected JSON Content-Type, got "${contentType}"; body starts: ${body.slice(0, 100)}`);
  }

  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${path}: response advertised JSON but was invalid; body starts: ${body.slice(0, 140)}`);
  }
}

let lastError;
for (let attempt = 1; attempt <= attempts; attempt++) {
  try {
    console.log(`Smoke test attempt ${attempt}/${attempts}: ${base}`);

    const manifest = await requestJson("/manifest.json");
    if (manifest.id !== "tv.hashimfaisal.cinemabox.library") {
      throw new Error(`/manifest.json: unexpected addon id "${manifest.id || "(missing)"}"`);
    }
    if (!manifest.version || !Array.isArray(manifest.resources) || !Array.isArray(manifest.catalogs) || !manifest.catalogs.length) {
      throw new Error("/manifest.json: required manifest fields are missing");
    }
    assertExpectedVersion(manifest, process.env.CBX_EXPECT_VERSION);

    const indexList = await requestJson("/_cbx/ixlist.json");
    if (!Array.isArray(indexList.lists) || !indexList.version) {
      throw new Error("/_cbx/ixlist.json: invalid index-list response");
    }

    // Exercise a real catalog route using an id advertised by the manifest.
    const first = manifest.catalogs[0];
    const catalog = await requestJson(`/catalog/${encodeURIComponent(first.type)}/${encodeURIComponent(first.id)}.json`);
    if (!Array.isArray(catalog.metas)) {
      throw new Error(`/catalog/${first.type}/${first.id}.json: response has no metas array`);
    }

    console.log(`PASS: manifest v${manifest.version}; ${manifest.catalogs.length} catalogs; ${indexList.lists.length} indexed lists; sample catalog returned ${catalog.metas.length} metas.`);
    process.exit(0);
  } catch (error) {
    lastError = error;
    console.error(`Attempt ${attempt} failed: ${error.message}`);
    if (attempt < attempts) await sleep(delayMs);
  }
}

console.error(`PRODUCTION SMOKE TEST FAILED: ${lastError?.message || "unknown error"}`);
process.exit(1);
