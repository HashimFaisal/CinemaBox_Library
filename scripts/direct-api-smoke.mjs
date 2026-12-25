// Read-only live smoke test for the experimental direct CinemaBox API mode.
// Runs the add-on locally on the GitHub runner; it does not deploy or write to Cloudflare.
import { createAddon } from "../src/addon.js";
import { validateCatalogResponse, validateManifest, validateMetaResponse } from "./nuvio-schema.mjs";

let addon;
addon = createAddon({ selfFetch: (request) => addon.handle(request) });

async function call(path) {
  const response = await addon.handle(new Request(`https://direct-api-smoke.local${path}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  }));
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { throw new Error(`${path}: invalid JSON (HTTP ${response.status})`); }
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}: ${text.slice(0, 180)}`);
  return body;
}

const manifest = await call("/manifest.json");
const manifestProblems = validateManifest(manifest);
if (manifestProblems.length) throw new Error(`manifest invalid: ${manifestProblems.join("; ")}`);

let latestMovieId = null;
for (const [type, id] of [["movie", "cbx-latest-movies"], ["series", "cbx-latest-series"]]) {
  const body = await call(`/catalog/${type}/${id}.json?cbx_mode=direct`);
  const problems = validateCatalogResponse(body, type);
  if (problems.length) throw new Error(`${id}: ${problems.join("; ")}`);
  if (!body.metas.length) throw new Error(`${id}: CinemaBox returned no titles`);
  if (type === "movie") latestMovieId = body.metas[0]?.id;
  console.log(`PASS ${id}: ${body.metas.length} metas; first=${body.metas[0].id}`);
}

const search = await call("/catalog/movie/cbx-search.json?search=batman&cbx_mode=direct");
const searchProblems = validateCatalogResponse(search, "movie");
if (searchProblems.length) throw new Error(`direct search: ${searchProblems.join("; ")}`);
console.log(`PASS direct search: ${search.metas.length} metas`);

if (!/^cbx_\d+$/.test(latestMovieId || "")) throw new Error("latest movie did not provide a CinemaBox id");
const meta = await call(`/meta/movie/${latestMovieId}.json?cbx_mode=direct`);
const metaProblems = validateMetaResponse(meta, "movie", latestMovieId);
if (metaProblems.length) throw new Error(`direct meta: ${metaProblems.join("; ")}`);
console.log(`PASS direct meta ${latestMovieId}: CinemaBox details returned`);
