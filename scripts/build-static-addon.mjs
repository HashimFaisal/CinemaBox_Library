#!/usr/bin/env node
// Build a complete static Nuvio addon from the existing CinemaBox addon logic.
// This is a build-time runner only: no Worker, D1, R2, KV, or request server.
// GitHub Pages serves the generated JSON files as-is.
//
// Important protocol boundary: arbitrary search=... extras are dynamic. A static
// host cannot evaluate them, so search extras/search-only catalogs are omitted
// from the generated manifest rather than advertised and then returning 404.
// All finite catalog variants, pages, and title metadata (including series
// videos/seasons/episodes) are generated and validated before publication.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createAddon } from "../src/addon.js";
import { CACHE } from "../src/config.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.resolve(process.env.CBX_STATIC_ADDON_OUT || path.join(ROOT, "public", "static-addon"));
const ORIGIN = "https://cinemabox-static-build.invalid";
const SITE_ROOT = (process.env.CBX_STATIC_SITE_ROOT || "https://hashimfaisal.github.io/CinemaBox_Library").replace(/\/+$/, "");
const CONCURRENCY = Math.max(1, Number(process.env.CBX_STATIC_CONCURRENCY || 3));
const MAX_PAGES = Math.max(1, Number(process.env.CBX_STATIC_MAX_PAGES || 600));
const MAX_METAS = Math.max(1, Number(process.env.CBX_STATIC_MAX_METAS || 50000));

const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  return value;
};
const json = (value) => JSON.stringify(stable(value));
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

export function staticManifest(source) {
  if (!source || !Array.isArray(source.catalogs) || !Array.isArray(source.resources)) {
    throw new TypeError("A valid Nuvio addon manifest is required");
  }
  const catalogs = [];
  for (const catalog of source.catalogs) {
    const sourceExtras = Array.isArray(catalog.extra) ? catalog.extra : [];
    if (sourceExtras.some((extra) => extra?.name === "search" && extra?.isRequired)) continue;
    const extras = sourceExtras.filter((extra) => extra?.name !== "search");
    // A required, non-enumerable extra cannot be materialized into a static file.
    if (extras.some((extra) => extra?.isRequired && !Array.isArray(extra.options))) continue;
    catalogs.push({ ...catalog, extra: extras });
  }
  // Provider snapshots mix movie and series records; expose a type-correct
  // companion catalog for series in the static edition.
  for (const catalog of [...catalogs]) {
    if (catalog.type !== "movie" || (!/^cbx-on-/.test(catalog.id) && catalog.id !== "cbx-browse-providers")) continue;
    if (catalogs.some((item) => item.type === "series" && item.id === catalog.id)) continue;
    const arabic = /[\u0600-\u06FF]/.test(catalog.name || "");
    catalogs.push({ ...catalog, type: "series", name: catalog.name + (arabic ? " — مسلسلات" : " — Series") });
  }
  return {
    ...source,
    catalogs,
    behaviorHints: {
      ...(source.behaviorHints || {}),
      configurable: false,
      configurationRequired: false,
    },
  };
}

function optionVariants(extras) {
  let variants = [{}];
  for (const extra of extras) {
    if (!Array.isArray(extra?.options) || extra.options.length === 0) {
      if (extra?.isRequired) return [];
      continue;
    }
    const values = extra.options.map((option) =>
      typeof option === "string" ? option : String(option?.value ?? option?.label ?? ""),
    ).filter(Boolean);
    if (!values.length) {
      if (extra.isRequired) return [];
      continue;
    }
    const choices = extra.isRequired ? values : [null, ...values];
    variants = variants.flatMap((variant) => choices.map((value) =>
      value === null ? { ...variant } : { ...variant, [extra.name]: value },
    ));
  }
  return variants;
}

export function catalogPlans(manifest) {
  const plans = [];
  for (const catalog of manifest.catalogs) {
    const extras = (catalog.extra || []).filter((extra) => extra.name !== "search");
    const variants = optionVariants(extras);
    if (!variants.length) continue;
    for (const values of variants) {
      plans.push({
        type: catalog.type,
        id: catalog.id,
        name: catalog.name,
        pageSize: Number(catalog.pageSize) > 0 ? Number(catalog.pageSize) : 50,
        paged: extras.some((extra) => extra.name === "skip"),
        mixedProvider: /^cbx-on-/.test(catalog.id) || catalog.id === "cbx-browse-providers",
        values,
      });
    }
  }
  return plans;
}

export function catalogRoute(plan, skip = 0) {
  const args = Object.entries(plan.values).map(([key, value]) =>
    `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`,
  );
  if (skip > 0) args.push(`skip=${skip}`);
  const suffix = args.length ? `/${args.join("&")}` : "";
  return `/catalog/${encodeURIComponent(plan.type)}/${encodeURIComponent(plan.id)}${suffix}.json`;
}

function diskPath(root, route) {
  const parts = (route.startsWith("/") ? route.slice(1) : route).split("/").map((part) => decodeURIComponent(part));
  if (parts.some((part) => !part || part === "." || part === ".." || part.includes("/") || part.includes("\\"))) {
    throw new Error(`Unsafe static route: ${route}`);
  }
  const file = path.resolve(root, ...parts);
  if (!file.startsWith(path.resolve(root) + path.sep)) throw new Error(`Static route escaped output directory: ${route}`);
  return file;
}

function writeRoute(root, route, body, routeRecords) {
  const text = `${JSON.stringify(body)}\n`;
  const file = diskPath(root, route);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const rel = route.startsWith("/") ? route.slice(1) : route;
  routeRecords.set(rel, { path: rel, sha256: sha256(text), bytes: Buffer.byteLength(text) });
}

function sharedMaxAge(response) {
  const token = (response.headers.get("Cache-Control") || "")
    .split(",")
    .map((part) => part.trim())
    .find((part) => part.toLowerCase().startsWith("s-maxage="));
  return Number(token?.slice("s-maxage=".length) || 0);
}

// s-maxage is shortened at the top of every hour for otherwise-complete
// catalog pages. It describes cache lifetime, not completeness. The addon
// exposes its intended refresh interval separately: 10s means an empty
// upstream failure, 120s a partial page, and >=300s a complete page.
export function catalogRefreshTtl(response) {
  const header = response.headers.get("X-CBX-Refresh-TTL");
  return header === null ? sharedMaxAge(response) : Number(header) || 0;
}

// Wait beyond the upstream partial-response cache lifetime before retrying.
// Retrying inside its 10-second TTL only replays the same incomplete page.
export function catalogRetryDelay(refreshTtl, attempt) {
  const cacheExpiry = (Math.max(0, Number(refreshTtl) || 0) + 2) * 1000;
  return Math.max(1500 * (attempt + 1), cacheExpiry);
}

export function splitMetadataBatches(items, batchSize = 5000) {
  if (!Array.isArray(items)) throw new TypeError("Metadata items must be an array");
  const numericSize = Number(batchSize);
  const size = Number.isFinite(numericSize) ? Math.max(1, Math.floor(numericSize)) : 5000;
  const batches = [];
  for (let offset = 0; offset < items.length; offset += size) {
    batches.push(items.slice(offset, offset + size));
  }
  return batches;
}

export async function mapLimit(items, limit, worker) {
  let next = 0;
  let firstError = null;
  const results = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!firstError && next < items.length) {
      const index = next++;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        firstError ||= error;
      }
    }
  }));
  // Wait for every in-flight worker to settle before returning the failure.
  // This prevents background requests from continuing for hours after one
  // title fails, while ensuring no new title starts after the first failure.
  if (firstError) throw firstError;
  return results;
}

export function metadataRetryDelay(retryDelay, cacheAgeSeconds) {
  const configured = Math.max(0, Number(retryDelay) || 0);
  const age = Math.max(0, Number(cacheAgeSeconds) || 0);
  // Incomplete metadata is cached briefly upstream (often s-maxage=120).
  // Retrying before that cache expires only receives the same partial response.
  const cacheExpiry = age > 0 ? (age + 2) * 1000 : 0;
  return Math.max(configured, cacheExpiry);
}

async function addonJson(addon, env, route) {
  const response = await addon.handle(new Request(new URL(route, ORIGIN), {
    method: "GET",
    headers: { Accept: "application/json" },
  }), env);
  if (!response.ok) throw new Error(`${route}: addon returned HTTP ${response.status}`);
  const body = await response.json();
  if (!body || typeof body !== "object") throw new Error(`${route}: invalid JSON response`);
  return { body, response };
}

async function buildMixedProviderCatalog(addon, env, root, plan, routeRecords, maxPages = MAX_PAGES) {
  // The provider source route is movie-typed but returns a mixed list. Read it
  // once per provider/type plan, retain only the requested type, and repack the
  // filtered records into contiguous Nuvio pages.
  const sourcePlan = { ...plan, type: "movie" };
  const seen = new Set();
  const seenSource = new Set();
  const pending = [];
  const pages = [];
  let sourceSkip = 0;
  let outputSkip = 0;
  let stalledPages = 0;
  let terminal = false;
  const publishPage = (items, partial = false) => {
    const route = catalogRoute(plan, outputSkip);
    writeRoute(root, route, { metas: items }, routeRecords);
    pages.push({ route: route.startsWith("/") ? route.slice(1) : route, count: items.length, partial });
    outputSkip += items.length;
  };
  for (let page = 0; page < maxPages; page++) {
    const sourceRoute = catalogRoute(sourcePlan, sourceSkip);
    let body = null;
    let refreshTtl = 0;
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      let result;
      try { result = await addonJson(addon, env, sourceRoute); }
      catch (error) { lastError = error; if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1))); continue; }
      body = result.body;
      if (!Array.isArray(body.metas)) throw new Error(sourceRoute + ": response has no metas array");
      refreshTtl = catalogRefreshTtl(result.response);
      if (refreshTtl >= CACHE.catalogPartial && (body.metas.length > 0 || refreshTtl >= CACHE.catalogLinking)) break;
      lastError = new Error(sourceRoute + ": incomplete/empty provider page (refresh-ttl=" + refreshTtl + "s)");
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, catalogRetryDelay(refreshTtl, attempt)));
    }
    if (!body || !Array.isArray(body.metas) || refreshTtl < CACHE.catalogPartial || (refreshTtl < CACHE.catalogLinking && body.metas.length === 0)) throw lastError || new Error(sourceRoute + ": incomplete provider page");
    if (body.metas.length > sourcePlan.pageSize) throw new Error(sourceRoute + ": returned " + body.metas.length + " items, exceeding page size " + sourcePlan.pageSize);
    let newSourceIds = 0;
    for (let itemIndex = 0; itemIndex < body.metas.length; itemIndex++) {
      const meta = body.metas[itemIndex];
      if (!meta || !["movie", "series"].includes(meta.type) || typeof meta.id !== "string" || !meta.id || typeof meta.name !== "string") {
        const sample = JSON.stringify(meta ?? null);
        throw new Error(sourceRoute + ": malformed mixed provider item at index " + itemIndex + "; received=" + sample.slice(0, 700));
      }
      if (!seenSource.has(meta.id)) { seenSource.add(meta.id); newSourceIds++; }
      if (meta.type !== plan.type || seen.has(meta.id)) continue;
      seen.add(meta.id);
      pending.push(meta);
    }
    if (body.metas.length > 0 && newSourceIds === 0) {
      stalledPages++;
      if (stalledPages >= 3) throw new Error(sourceRoute + ": mixed provider pagination made no progress for " + stalledPages + " consecutive pages");
    } else stalledPages = 0;
    while (pending.length >= plan.pageSize) publishPage(pending.splice(0, plan.pageSize), refreshTtl < CACHE.catalogLinking);
    const partial = refreshTtl < CACHE.catalogLinking;
    if (body.metas.length === 0 || (!partial && body.metas.length < sourcePlan.pageSize)) { terminal = true; break; }
    sourceSkip += body.metas.length;
    if (page === maxPages - 1) throw new Error(plan.type + "/" + plan.id + ": exceeded MAX_PAGES=" + maxPages);
  }
  if (pending.length) publishPage(pending, false);
  if (!pages.length) publishPage([], false);
  if (!terminal && pages.length === 0) throw new Error(plan.type + "/" + plan.id + ": provider catalog did not reach a terminal page");
  return { plan, pages, ids: [...seen] };
}
async function completeMetadata(addon, env, route, type, id, retryDelays) {
  let lastError = null;
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    let cacheAge = 0;
    try {
      const { body, response } = await addonJson(addon, env, route);
      const meta = body.meta;
      const valid = meta && meta.type === type && typeof meta.id === "string" &&
        meta.id === id && typeof meta.name === "string" && meta.name &&
        (type !== "series" || Array.isArray(meta.videos));
      cacheAge = sharedMaxAge(response);
      if (valid && cacheAge >= CACHE.meta) return { body, pendingRefresh: false };
      // A movie's core details/cast can be usable while optional enrichment or
      // the IMDb poster availability check is still pending. Save that valid
      // page now and put it on the next-build refresh queue instead of waiting
      // through the same 120-second partial cache repeatedly. Series are kept
      // strict: their short cache can mean seasons/episodes are not complete.
      if (valid && type === "movie" && cacheAge >= CACHE.metaPartial) {
        return { body, pendingRefresh: true };
      }
      lastError = new Error(!valid
        ? route + ": metadata is missing, incomplete, or does not match the catalog identity"
        : route + ": incomplete metadata (s-maxage=" + cacheAge + "s)");
    } catch (error) {
      lastError = error;
      // A 404 for a catalogued title means CinemaBox no longer resolves that
      // identity (deleted/stale listing or type mismatch). The static exporter
      // prunes it from every catalog page instead of failing the whole snapshot.
      if (/HTTP 404\b/.test(String(error?.message || error))) return null;
      // Other permanent client errors remain fatal; retrying cannot repair them.
      if (/HTTP (?:400|401|403|405|410|422)\b/.test(String(error?.message || error))) throw error;
    }
    if (attempt < retryDelays.length) {
      const delay = metadataRetryDelay(retryDelays[attempt], cacheAge);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError || new Error(route + ": metadata did not become complete");
}

async function buildCatalog(addon, env, root, plan, routeRecords, maxPages = MAX_PAGES) {
  // Source offsets and published offsets are intentionally separate. CinemaBox
  // can shift live results and repeat ids across source pages. We advance the
  // source by the number actually returned, but publish only unique ids and
  // advance Nuvio's skip by the number actually published.
  const seen = new Set();
  const pages = [];
  let sourceSkip = 0;
  let outputSkip = 0;
  let stalledPages = 0;

  for (let page = 0; page < (plan.paged ? maxPages : 1); page++) {
    const sourceRoute = catalogRoute(plan, sourceSkip);
    let body = null;
    let sharedAge = 0;
    let refreshTtl = 0;
    let lastError = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      let result;
      try {
        result = await addonJson(addon, env, sourceRoute);
      } catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
        continue;
      }
      body = result.body;
      if (!Array.isArray(body.metas)) throw new Error(`${sourceRoute}: response has no metas array`);
      sharedAge = sharedMaxAge(result.response);
      refreshTtl = catalogRefreshTtl(result.response);
      if (refreshTtl >= CACHE.catalogPartial && (body.metas.length > 0 || refreshTtl >= CACHE.catalogLinking)) break;
      lastError = new Error(`${sourceRoute}: incomplete/empty catalog page (refresh-ttl=${refreshTtl}s, s-maxage=${sharedAge}s)`);
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, catalogRetryDelay(refreshTtl, attempt)));
      }
    }

    if (!body || !Array.isArray(body.metas) || refreshTtl < CACHE.catalogPartial ||
        (refreshTtl < CACHE.catalogLinking && body.metas.length === 0)) {
      throw lastError || new Error(`${sourceRoute}: incomplete catalog page`);
    }
    if (body.metas.length > plan.pageSize) {
      throw new Error(`${sourceRoute}: returned ${body.metas.length} items, exceeding page size ${plan.pageSize}`);
    }

    const unique = [];
    for (let itemIndex = 0; itemIndex < body.metas.length; itemIndex++) {
      const meta = body.metas[itemIndex];
      if (!meta || typeof meta.id !== "string" || !meta.id || typeof meta.name !== "string") {
        // Invalid identities remain fatal: skipping them could silently truncate
        // a catalog or create metadata routes that cannot be resolved.
        const sample = JSON.stringify(meta ?? null);
        throw new Error(`${sourceRoute}: malformed catalog item at index ${itemIndex}; expected string id and string name; received=${sample.slice(0, 700)}`);
      }
      // CinemaBox occasionally leaks a record from the opposite media type
      // into an otherwise type-specific catalog. Keep the static route pure:
      // skip and report the contaminating record rather than aborting the
      // entire snapshot or publishing it under the wrong type.
      if (meta.type !== plan.type) {
        console.warn(`[static-build] skipped cross-type item ${meta.id} from ${sourceRoute}: expected ${plan.type}, received ${meta.type}`);
        continue;
      }
      if (seen.has(meta.id)) continue;
      seen.add(meta.id);
      unique.push(meta);
    }

    // A moving source can repeat a page when pagination stops advancing.
    // Allow occasional overlap, but fail closed after three consecutive
    // non-empty pages add no new ids; never publish a silently truncated row.
    if (body.metas.length > 0 && unique.length === 0) {
      stalledPages++;
      if (stalledPages >= 3) {
        throw new Error(`${sourceRoute}: pagination made no progress for ${stalledPages} consecutive pages`);
      }
    } else {
      stalledPages = 0;
    }

    const outputRoute = catalogRoute(plan, outputSkip);
    writeRoute(root, outputRoute, { metas: unique }, routeRecords);
    pages.push({
      route: outputRoute.startsWith("/") ? outputRoute.slice(1) : outputRoute,
      count: unique.length,
      partial: refreshTtl < CACHE.catalogLinking,
    });

    const partial = refreshTtl < CACHE.catalogLinking;
    if (partial && !plan.paged) throw new Error(`${sourceRoute}: partial catalog cannot be paged further`);
    if (!plan.paged || body.metas.length === 0) break;
    if (!partial && body.metas.length < plan.pageSize) break;

    // Advance source and Nuvio offsets independently: duplicate source items
    // are not included in the published skip count.
    sourceSkip += body.metas.length;
    outputSkip += unique.length;
    if (page === maxPages - 1) throw new Error(`${plan.type}/${plan.id}: exceeded MAX_PAGES=${maxPages}`);
  }

  return { plan, pages, ids: [...seen] };
}

function reusableMetadata(outDir, prior, type, id) {
  if (!prior || !Array.isArray(prior.routes)) return null;
  const route = `meta/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
  const record = prior.routes.find((item) => item?.path === route);
  if (!record || typeof record.sha256 !== "string") return null;
  try {
    const file = diskPath(outDir, `/${route}`);
    const raw = fs.readFileSync(file, "utf8");
    if (sha256(raw) !== record.sha256) return null;
    const body = JSON.parse(raw);
    const meta = body?.meta;
    if (!meta || meta.type !== type || meta.id !== id || typeof meta.name !== "string" || !meta.name) return null;
    if (type === "series" && !Array.isArray(meta.videos)) return null;
    return body;
  } catch {
    return null;
  }
}

function previousIndex(outDir) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(outDir, "library-index.json"), "utf8"));
    return value && Array.isArray(value.routes) ? value : null;
  } catch {
    return null;
  }
}

function saveCheckpoint(dir, state) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "checkpoint.json");
  const temporary = target + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(state));
  fs.renameSync(temporary, target);
}

function loadCheckpoint(dir, fingerprint) {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(dir, "checkpoint.json"), "utf8"));
    if (state?.schema !== 1 || state.fingerprint !== fingerprint ||
        !state.completedCatalogs || !Array.isArray(state.routes)) return null;
    return state;
  } catch {
    return null;
  }
}

function validCheckpointRoute(root, entry) {
  try {
    const raw = fs.readFileSync(diskPath(root, "/" + entry.path), "utf8");
    return sha256(raw) === entry.sha256;
  } catch {
    return false;
  }
}

export async function buildStaticAddon({
  addon,
  env = {},
  outDir = OUT,
  concurrency = CONCURRENCY,
  metadataConcurrency = Math.max(1, Number(process.env.CBX_STATIC_META_CONCURRENCY || 6)),
  metadataRetryDelays = [3000, 7000, 15000, 30000],
  maxMetas = MAX_METAS,
  maxPages = MAX_PAGES,
  now = new Date(),
} = {}) {
  if (!addon || typeof addon.handle !== "function") throw new TypeError("An addon with handle(request, env) is required");
  const prior = previousIndex(outDir);
  const checkpointDir = `${outDir}.checkpoint`;
  const stage = `${outDir}.staging-${process.pid}`;
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  const records = new Map();
  fs.mkdirSync(checkpointDir, { recursive: true });

  try {
    const { body: sourceManifest } = await addonJson(addon, env, "/manifest.json");
    const manifest = staticManifest(sourceManifest);
    const plans = catalogPlans(manifest);
    if (!plans.length) throw new Error("No finite catalogs can be built for the static manifest");

    const fingerprint = sha256(json({ id: manifest.id, version: sourceManifest.version, plans }));
    let checkpoint = loadCheckpoint(checkpointDir, fingerprint);
    if (!checkpoint) {
      fs.rmSync(checkpointDir, { recursive: true, force: true });
      checkpoint = { schema: 1, fingerprint, startedAt: now.toISOString(), completedCatalogs: {}, routes: [] };
      fs.mkdirSync(checkpointDir, { recursive: true });
      saveCheckpoint(checkpointDir, checkpoint);
    }

    // Metadata routes are journaled append-only. Rewriting the full checkpoint
    // JSON after every one of ~70k titles made the build quadratic in disk I/O.
    // Replay the journal on resume, validating each route hash before reuse.
    const metadataJournal = path.join(checkpointDir, "metadata-routes.jsonl");
    const routeMap = new Map(
      checkpoint.routes.filter((entry) => validCheckpointRoute(checkpointDir, entry))
        .map((entry) => [entry.path, entry]),
    );
    try {
      for (const line of fs.readFileSync(metadataJournal, "utf8").split("\n")) {
        if (!line) continue;
        try {
          const entry = JSON.parse(line);
          if (entry?.path && validCheckpointRoute(checkpointDir, entry)) {
            routeMap.set(entry.path, { path: entry.path, sha256: entry.sha256, bytes: entry.bytes });
          }
        } catch {}
      }
    } catch {}
    checkpoint.routes = [...routeMap.values()];
    checkpoint.missingMetadata ||= {};
    checkpoint.pendingMetadata ||= {};
    // Replay pending markers in journal order so a later complete response
    // clears an earlier pending marker after an interrupted build.
    try {
      for (const line of fs.readFileSync(metadataJournal, "utf8").split("\n")) {
        if (!line) continue;
        try {
          const entry = JSON.parse(line);
          if (!entry?.type || !entry?.id || typeof entry.pendingRefresh !== "boolean") continue;
          const key = `${entry.type}:${entry.id}`;
          if (entry.pendingRefresh) checkpoint.pendingMetadata[key] = entry.updatedAt || now.toISOString();
          else delete checkpoint.pendingMetadata[key];
        } catch {}
      }
    } catch {}
    for (const entry of checkpoint.routes) records.set(entry.path, entry);
    for (const [key, saved] of Object.entries(checkpoint.completedCatalogs)) {
      if (!Array.isArray(saved?.routes) || !saved.routes.every((entry) => validCheckpointRoute(checkpointDir, entry))) {
        delete checkpoint.completedCatalogs[key];
      }
    }
    saveCheckpoint(checkpointDir, checkpoint);

    console.log(`[static-build] catalogs: ${plans.length} variants; concurrency=${concurrency}; resumed=${Object.keys(checkpoint.completedCatalogs).length}`);
    let completedCatalogs = 0;
    const catalogResults = await mapLimit(plans, concurrency, async (plan, index) => {
      const saved = checkpoint.completedCatalogs[String(index)];
      if (saved && saved.fingerprint === fingerprint && saved.result) {
        completedCatalogs++;
        console.log(`[static-build] catalog reused ${completedCatalogs}/${plans.length} ${plan.type}/${plan.id}`);
        return saved.result;
      }
      const started = Date.now();
      console.log(`[static-build] catalog start ${plan.type}/${plan.id}`);
      const bounded = { ...plan, pageSize: plan.pageSize, paged: plan.paged };
      const result = await (bounded.mixedProvider
        ? buildMixedProviderCatalog(addon, env, checkpointDir, bounded, records, maxPages)
        : buildCatalog(addon, env, checkpointDir, bounded, records, maxPages));
      const routeEntries = result.pages.map((page) => records.get(page.route)).filter(Boolean);
      checkpoint.completedCatalogs[String(index)] = { fingerprint, result, routes: routeEntries };
      const routeMap = new Map(checkpoint.routes.map((entry) => [entry.path, entry]));
      for (const entry of routeEntries) routeMap.set(entry.path, entry);
      checkpoint.routes = [...routeMap.values()];
      saveCheckpoint(checkpointDir, checkpoint);
      completedCatalogs++;
      console.log(`[static-build] catalog checkpointed ${completedCatalogs}/${plans.length} ${plan.type}/${plan.id}: ${result.ids.length} ids, ${result.pages.length} pages, ${Math.round((Date.now()-started)/1000)}s`);
      return result;
    });

    const titleMap = new Map();
    for (const result of catalogResults) {
      for (const id of result.ids) titleMap.set(`${result.plan.type}:${id}`, { type: result.plan.type, id });
    }
    if (titleMap.size > maxMetas) throw new Error(`Static metadata count ${titleMap.size} exceeds safety limit ${maxMetas}`);
    const titles = [...titleMap.values()];

    const journalMetadataRoute = (route, type, id, pendingRefresh = false) => {
      const entry = records.get(route);
      if (entry) fs.appendFileSync(metadataJournal, `${JSON.stringify({
        ...entry, type, id, pendingRefresh, updatedAt: now.toISOString(),
      })}\n`);
    };
    const reusable = [];
    const pendingTitles = [];
    const missingMetadata = new Map();
    const missingTtlMs = 24 * 60 * 60 * 1000;
    for (const title of titles) {
      const key = `${title.type}:${title.id}`;
      const missingAt = Number(checkpoint.missingMetadata[key] || 0);
      if (missingAt && now.getTime() - missingAt < missingTtlMs) {
        missingMetadata.set(key, title);
        continue;
      }
      const needsRefresh = Boolean(checkpoint.pendingMetadata[key] || prior?.pendingMetadata?.[key]);
      const body = needsRefresh ? null : (
        reusableMetadata(checkpointDir, checkpoint, title.type, title.id) ||
        reusableMetadata(outDir, prior, title.type, title.id)
      );
      if (body) {
        const route = `/meta/${encodeURIComponent(title.type)}/${encodeURIComponent(title.id)}.json`;
        writeRoute(checkpointDir, route, body, records);
        reusable.push({ type: title.type, id: title.id, videos: Array.isArray(body.meta.videos) ? body.meta.videos.length : 0 });
        const rel = route.slice(1);
        journalMetadataRoute(rel);
      } else pendingTitles.push(title);
    }
    console.log(`[static-build] metadata: ${titles.length} titles; reuse=${reusable.length}; fetch=${pendingTitles.length}; concurrency=${metadataConcurrency}`);
    let completed = 0;
    const startedMetadata = Date.now();
    let lastProgressAt = Date.now();
    const fetchedResults = [];
    // Work in explicit 5,000-title batches. Each completed batch checkpoints
    // the route journal and progress so a later retry can reuse finished titles.
    const metadataBatchSize = Math.max(1, Number(process.env.CBX_STATIC_BATCH_SIZE || 5000));
    const metadataBatches = splitMetadataBatches(pendingTitles, metadataBatchSize);
    const metadataBatchCount = metadataBatches.length;
    for (let batchIndex = 0; batchIndex < metadataBatches.length; batchIndex++) {
      const batch = metadataBatches[batchIndex];
      const batchNumber = batchIndex + 1;
      const batchStarted = Date.now();
      const batchResults = await mapLimit(batch, Math.max(1, Number(metadataConcurrency) || 1), async ({ type, id }) => {
        const route = `/meta/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
        const fetched = await completeMetadata(addon, env, route, type, id, metadataRetryDelays);
        completed++;
        if (!fetched) {
          const key = `${type}:${id}`;
          missingMetadata.set(key, { type, id });
          checkpoint.missingMetadata[key] = now.getTime();
          saveCheckpoint(checkpointDir, checkpoint);
          console.warn(`[static-build] skipped unresolved catalog title ${key} (metadata HTTP 404)`);
          return { type, id, missing: true };
        }
        const { body, pendingRefresh } = fetched;
        const meta = body.meta;
        writeRoute(checkpointDir, route, body, records);
        const rel = route.slice(1);
        const key = `${type}:${id}`;
        if (pendingRefresh) checkpoint.pendingMetadata[key] = now.toISOString();
        else delete checkpoint.pendingMetadata[key];
        journalMetadataRoute(rel, type, id, pendingRefresh);
        if (completed % 25 === 0 || Date.now() - lastProgressAt >= 30000 || completed === pendingTitles.length) {
          console.log(`[static-build] metadata progress ${completed}/${pendingTitles.length} fetched (+${reusable.length} reused), elapsed=${Math.round((Date.now()-startedMetadata)/1000)}s`);
          lastProgressAt = Date.now();
        }
        return { type, id, videos: Array.isArray(meta.videos) ? meta.videos.length : 0, pendingRefresh };
      });
      fetchedResults.push(...batchResults);
      // Persist the accumulated journal index once per batch, not once per title.
      checkpoint.routes = [...records.values()];
      checkpoint.metadataProgress = {
        batchSize: metadataBatchSize,
        total: pendingTitles.length,
        completed: Math.min(batchNumber * metadataBatchSize, pendingTitles.length),
        completedBatches: batchNumber,
        batchCount: metadataBatchCount,
        updatedAt: now.toISOString(),
      };
      saveCheckpoint(checkpointDir, checkpoint);
      console.log(`[static-build] metadata batch ${batchNumber}/${metadataBatchCount} checkpointed: ${batchResults.length} titles, total ${checkpoint.metadataProgress.completed}/${pendingTitles.length}, elapsed=${Math.round((Date.now()-batchStarted)/1000)}s`);
    }
    // Commit the accumulated route journal once, rather than serializing the
    // ever-growing checkpoint after every metadata response.
    checkpoint.routes = [...records.values()];
    saveCheckpoint(checkpointDir, checkpoint);

    // Remove unresolved identities from every catalog page that references them.
    // This guarantees that every published catalog card has a matching meta route.
    if (missingMetadata.size) {
      const missingKeys = new Set(missingMetadata.keys());
      let removedReferences = 0;
      for (const result of catalogResults) {
        for (const page of result.pages) {
          const file = diskPath(checkpointDir, `/${page.route}`);
          const body = JSON.parse(fs.readFileSync(file, "utf8"));
          const before = body.metas.length;
          body.metas = body.metas.filter((meta) => !missingKeys.has(`${meta.type}:${meta.id}`));
          removedReferences += before - body.metas.length;
          page.count = body.metas.length;
          writeRoute(checkpointDir, `/${page.route}`, body, records);
        }
        result.ids = result.ids.filter((id) => !missingKeys.has(`${result.plan.type}:${id}`));
      }
      console.warn(`[static-build] pruned ${missingMetadata.size} unresolved titles from ${removedReferences} catalog references`);
    }
    const metadataResults = [
      ...reusable,
      ...fetchedResults.filter((item) => !item.missing),
    ];

    const usedPaths = new Set([
      ...catalogResults.flatMap((result) => result.pages.map((page) => page.route)),
      ...metadataResults.map((item) => `meta/${encodeURIComponent(item.type)}/${encodeURIComponent(item.id)}.json`),
    ]);
    const routeList = [...usedPaths].map((route) => records.get(route)).filter(Boolean).sort((a, b) => a.path.localeCompare(b.path));
    const version = sha256(json(routeList)).slice(0, 16);
    manifest.version = `${sourceManifest.version || "1.0.0"}-static.${version}`;
    const sourceDescription = String(sourceManifest.description || "");
    const english = /[A-Za-z]/.test(sourceDescription) && !/[\u0600-\u06FF]/.test(sourceDescription);
    manifest.description = english
      ? "CinemaBox Library: browse movie and series catalogs with full details, seasons and episodes. Search is unavailable in this static edition."
      : "مكتبة CinemaBox لتصفح الأفلام والمسلسلات وفتح التفاصيل والمواسم والحلقات. البحث المباشر غير متاح في النسخة الثابتة.";
    if (sourceManifest.logo) manifest.logo = SITE_ROOT + "/logo.png";
    // Assemble the public snapshot from verified checkpoint files. The public
    // directory is swapped only after every route and metadata record is complete.
    for (const entry of routeList) {
      const source = diskPath(checkpointDir, "/" + entry.path);
      const target = diskPath(stage, "/" + entry.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
    }
    fs.writeFileSync(path.join(stage, ".nojekyll"), "");
    writeRoute(stage, "/manifest.json", manifest, records);

    const finalRoutes = [...routeList, records.get("manifest.json")].filter(Boolean).sort((a, b) => a.path.localeCompare(b.path));
    const currentByPath = new Map(finalRoutes.map((entry) => [entry.path, entry]));
    const previousByPath = new Map((prior?.routes || []).map((entry) => [entry.path, entry]));
    const upsert = finalRoutes.filter((entry) => previousByPath.get(entry.path)?.sha256 !== entry.sha256);
    const removed = [...previousByPath.keys()].filter((route) => !currentByPath.has(route)).sort();
    const delta = {
      schema: 1,
      from: prior?.version || null,
      to: version,
      generatedAt: now.toISOString(),
      upsert,
      removed,
    };
    fs.writeFileSync(path.join(stage, "delta.json"), `${JSON.stringify(delta)}\n`);
    fs.writeFileSync(path.join(stage, "library-index.json"), `${JSON.stringify({
      schema: 1,
      version,
      generatedAt: now.toISOString(),
      catalogCount: plans.length,
      titleCount: titles.length,
      routeCount: finalRoutes.length,
      // Builder-only retry queue: valid movie pages with optional enrichment
      // still pending are refreshed on the next scheduled snapshot build.
      pendingMetadata: checkpoint.pendingMetadata || {},
      routes: finalRoutes,
    })}\n`);

    const backup = `${outDir}.previous-${process.pid}`;
    fs.rmSync(backup, { recursive: true, force: true });
    if (fs.existsSync(outDir)) fs.renameSync(outDir, backup);
    try {
      fs.mkdirSync(path.dirname(outDir), { recursive: true });
      fs.renameSync(stage, outDir);
      fs.rmSync(backup, { recursive: true, force: true });
      fs.rmSync(checkpointDir, { recursive: true, force: true });
    } catch (error) {
      if (fs.existsSync(backup) && !fs.existsSync(outDir)) fs.renameSync(backup, outDir);
      throw error;
    }

    return {
      version,
      catalogVariants: plans.length,
      catalogPages: catalogResults.reduce((n, item) => n + item.pages.length, 0),
      titleCount: catalogResults.reduce((count, item) => count + item.ids.length, 0),
      metadataCount: metadataResults.length,
      movieCount: metadataResults.filter((item) => item.type === "movie").length,
      seriesCount: metadataResults.filter((item) => item.type === "series").length,
      routeCount: finalRoutes.length,
      changedRoutes: upsert.length,
      removedRoutes: removed.length,
      outDir,
    };
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

async function main() {
  // selfFetch routes internal season/cast fan-out back through this same addon
  // instance, keeping the existing API logic and memory-only stores.
  let addon;
  addon = createAddon({ selfFetch: (request, env) => addon.handle(request, env) });
  const env = {
    TMDB_API_KEY: process.env.TMDB_API_KEY,
    TMDB_ACCESS_TOKEN: process.env.TMDB_ACCESS_TOKEN,
    OMDB_API_KEY: process.env.OMDB_API_KEY,
  };
  const report = await buildStaticAddon({ addon, env });
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.stack || error?.message || error);
    process.exitCode = 1;
  });
}
