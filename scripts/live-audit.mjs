// Live end-to-end audit.
//   node scripts/live-audit.mjs                      -> runs the addon code locally against the real CinemaBox API
//   ADDON_URL=https://<vercel-deployment>.vercel.app node scripts/live-audit.mjs -> audits a deployed addon over HTTP
// Exits non-zero if any catalog / filter / meta is empty or violates the Nuvio schema.

import { createAddon } from "../src/addon.js";
import { validateCatalogResponse, validateManifest, validateMetaResponse } from "./nuvio-schema.mjs";

const BASE = (process.env.ADDON_URL || "").replace(/\/+$/, "");
// Locally, internal fanout endpoints (/_cbx/...) are served by the same addon.
const addon = BASE ? null : createAddon({ selfFetch: (req) => addon.handle(req) });
const failures = [];
const report = [];
const REQUEST_TIMEOUT_MS = Number(process.env.AUDIT_REQUEST_TIMEOUT_MS || 15_000);
const AUDIT_CONCURRENCY = Math.max(1, Number(process.env.AUDIT_CONCURRENCY || 4));

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

async function call(path) {
  const started = Date.now();
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const request = new Request(`${BASE || "https://local.test"}${path}`, { signal });
  try {
    const res = BASE ? await fetch(request) : await addon.handle(request);
    const ms = Date.now() - started;
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* keep null */ }
    return { status: res.status, body, ms, cors: res.headers.get("access-control-allow-origin") };
  } catch (error) {
    return { status: 0, body: { error: error.name === "TimeoutError" || error.name === "AbortError" ? "request timed out" : String(error) }, ms: Date.now() - started, cors: null };
  }
}

function check(label, ok, detail = "") {
  report.push(`${ok ? "OK  " : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(label);
}

const enc = encodeURIComponent;
const metaSamples = new Map();

const manifestRes = await call("/manifest.json");
check("manifest", manifestRes.status === 200 && manifestRes.cors === "*" && validateManifest(manifestRes.body).length === 0,
  validateManifest(manifestRes.body || {}).join(", "));
const manifest = manifestRes.body;

async function auditCatalog(catalog, extraSegment, label, { mustHaveItems = true } = {}) {
  const path = `/catalog/${catalog.type}/${catalog.id}${extraSegment ? `/${extraSegment}` : ""}.json`;
  const r = await call(path);
  const problems = r.status === 200 ? validateCatalogResponse(r.body, catalog.type) : [`HTTP ${r.status} ${JSON.stringify(r.body)}`];
  const count = r.body?.metas?.length || 0;
  if (mustHaveItems && count === 0) problems.push("no items");
  if (r.cors !== "*") problems.push("missing CORS");
  check(label, problems.length === 0, `${count} items, ${r.ms}ms${problems.length ? `; ${problems.slice(0, 5).join("; ")}` : ""}`);
  for (const m of (r.body?.metas || []).slice(0, 2)) metaSamples.set(m.id, m.type);
  return r.body?.metas || [];
}

await mapLimit(manifest.catalogs, AUDIT_CONCURRENCY, async (catalog) => {
  const extras = catalog.extra || [];
  const genre = extras.find((e) => e.name === "genre");
  const search = extras.find((e) => e.name === "search");
  const hasSkip = extras.some((e) => e.name === "skip");
  // "Similar titles" (title pages): needs the title it is asked for.
  if (extras.some((e) => e.name === "similar" && e.isRequired)) {
    const sample = catalog.type === "movie" ? "cbx_42050" : "cbx_21315";
    await auditCatalog(catalog, `similar=${sample}`, `${catalog.id} similar=${sample}`);
    return;
  }
  if (search) {
    await mapLimit(catalog.type === "movie" ? ["batman", "الكلاب"] : ["one piece", "حب"], 2,
      (q) => auditCatalog(catalog, `search=${enc(q)}`, `${catalog.id} search "${q}"`));
    await auditCatalog(catalog, `search=${enc("zzqxqzzxq")}`, `${catalog.id} search no-result`, { mustHaveItems: false });
    return;
  }
  if (genre) {
    // Year options: audit recent years plus a sample of older ones.
    const options = genre.options.filter((o) => {
      const m = /^(\d{4})$/.exec(o);
      return !m || Number(m[1]) >= 2015 || Number(m[1]) % 10 === 0;
    });
    await mapLimit(options, AUDIT_CONCURRENCY, async (option) => {
      const yearMatch = /^(\d{4})$/.exec(option);
      if (yearMatch) {
        const metas = await auditCatalog(catalog, `genre=${enc(option)}`, `${catalog.id} [${option}]`, { mustHaveItems: Number(yearMatch[1]) >= 1980 });
        // A series shows its run ("2015 - 2018", "2022 - مستمر"): a series that
        // ran in that year belongs to it.
        const y = Number(yearMatch[1]);
        const inYear = (info) => {
          const m = /^(\d{4})(?:\s*-\s*(\d{4}|\S+))?$/.exec(String(info || "").trim());
          if (!m) return false;
          const end = m[2] ? (/^\d{4}$/.test(m[2]) ? Number(m[2]) : new Date().getUTCFullYear()) : Number(m[1]);
          return Number(m[1]) <= y && y <= end;
        };
        const wrong = metas.filter((m) => !inYear(m.releaseInfo)).length;
        check(`${catalog.id} [${option}] only that year`, wrong === 0, `${wrong} other-year items`);
        return;
      }
      const first = await auditCatalog(catalog, `genre=${enc(option)}`, `${catalog.id} [${option}]`);
      if (hasSkip && first.length >= 50) {
        const next = await auditCatalog(catalog, `genre=${enc(option)}&skip=${first.length}`, `${catalog.id} [${option}] page 2`, { mustHaveItems: false });
        const overlap = next.filter((m) => first.some((f) => f.id === m.id)).length;
        check(`${catalog.id} [${option}] page 2 distinct`, overlap === 0, `${overlap} repeated`);
      }
    });
    return;
  }
  const first = await auditCatalog(catalog, "", `${catalog.id}`);
  // Home rows: Nuvio shows "View all" only when skip is declared; every card
  // needs a poster and a release year.
  check(`${catalog.id} declares skip (View all)`, hasSkip);
  // A card may lack a field only when CinemaBox has none for that title
  // (the meta of the title lacks it too).
  const lacking = async (field) => {
    const missing = first.filter((x) => !x[field]);
    const checked = await mapLimit(missing, AUDIT_CONCURRENCY, async (m) => {
      const meta = (await call(`/meta/${m.type}/${enc(m.id)}.json`)).body?.meta;
      return !meta || meta[field] ? m.id : null;
    });
    return checked.filter(Boolean);
  };
  const noPoster = await lacking("poster");
  const noYear = await lacking("releaseInfo");
  check(`${catalog.id} posters`, noPoster.length === 0, `${first.length - noPoster.length}/${first.length}${noPoster.length ? ` missing: ${noPoster.slice(0, 5).join(", ")}` : ""}`);
  check(`${catalog.id} release years`, noYear.length === 0, `${first.length - noYear.length}/${first.length}${noYear.length ? ` missing: ${noYear.slice(0, 5).join(", ")}` : ""}`);
  if (hasSkip && first.length > 0) {
    const next = await auditCatalog(catalog, `skip=${first.length}`, `${catalog.id} skip=${first.length}`, { mustHaveItems: false });
    const overlap = next.filter((m) => first.some((f) => f.id === m.id)).length;
    check(`${catalog.id} page 2 distinct`, overlap === 0, `${overlap} repeated`);
  }
});

// Meta: sample up to 2 items from each catalog (deduped), plus known titles.
// One Piece first: >1000 episodes including episode 0.
const metaIds = [["cbx_21105", "series"], ...[...metaSamples.entries()].filter(([id]) => id !== "cbx_21105")].slice(0, Number(process.env.AUDIT_MAX_META || 120));
let metaOk = 0;
await mapLimit(metaIds, AUDIT_CONCURRENCY, async ([id, type]) => {
  const r = await call(`/meta/${type}/${enc(id)}.json`);
  const problems = r.status === 200 ? validateMetaResponse(r.body, type, id) : [`HTTP ${r.status} ${JSON.stringify(r.body)}`];
  if (type === "series" && r.status === 200 && !(r.body.meta.videos || []).length) problems.push("series without episodes");
  if (problems.length) check(`meta ${type}/${id}`, false, problems.slice(0, 5).join("; "));
  else metaOk++;
});
check(`meta samples`, metaOk === metaIds.length, `${metaOk}/${metaIds.length} valid`);

// Seasons hidden from non-Iraqi IPs must still be listed (verified minimum counts).
await mapLimit([["cbx_21315", "Breaking Bad", 5], ["cbx_16789", "Supernatural", 15], ["cbx_14413", "The Simpsons", 30], ["cbx_17094", "Peaky Blinders", 5]], AUDIT_CONCURRENCY, async ([id, name, minSeasons]) => {
  const r = await call(`/meta/series/${id}.json`);
  const seasons = new Set((r.body?.meta?.videos || []).map((v) => v.season).filter((n) => n > 0));
  check(`seasons ${name}`, r.status === 200 && seasons.size >= minSeasons, `${seasons.size} seasons, ${r.ms}ms`);
});

// Cast with photos (CinemaBox omits cast in cached responses).
await mapLimit([["cbx_21315", "series", "Breaking Bad"], ["cbx_17412", "series", "Stranger Things"], ["cbx_10040", "movie", "Fifty Shades Freed"]], AUDIT_CONCURRENCY, async ([id, type, name]) => {
  const r = await call(`/meta/${type}/${id}.json`);
  const cast = r.body?.meta?.app_extras?.cast || [];
  const photos = cast.filter((c) => c.photo).length;
  check(`cast ${name}`, cast.length > 0 && photos > 0, `${cast.length} cast, ${photos} photos`);
  const trailers = r.body?.meta?.trailers || [];
  check(`trailer ${name}`, trailers.length > 0 && trailers.every((t) => /^[A-Za-z0-9_-]{11}$/.test(t.source)), `${trailers.length} trailers`);
});

// Images: posters must be small resized images that load quickly.
{
  const r = await call("/catalog/movie/cbx-latest-movies.json");
  const posters = (r.body?.metas || []).slice(0, 5).map((m) => m.poster).filter(Boolean);
  await mapLimit(posters, AUDIT_CONCURRENCY, async (url) => {
    const started = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      const bytes = (await res.arrayBuffer()).byteLength;
      const type = res.headers.get("content-type") || "";
      check(`poster image ${url.slice(0, 60)}...`, res.ok && type.startsWith("image/") && bytes < 250000, `${type} ${Math.round(bytes / 1024)}KB ${Date.now() - started}ms`);
    } catch (error) {
      check(`poster image ${url.slice(0, 60)}...`, false, `${error.name}: ${Date.now() - started}ms`);
    }
  });
}

const notFound = await call("/meta/movie/cbx_999999999.json");
check("unknown id -> 404", notFound.status === 404 && notFound.cors === "*");

console.log(report.join("\n"));
console.log(`\n${failures.length ? `FAILED: ${failures.length}` : "ALL CHECKS PASSED"} (${report.length} checks)`);
process.exit(failures.length ? 1 : 0);
