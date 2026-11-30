// HTTP layer implementing the Stremio/Nuvio addon protocol.

import { ADDON_VERSION, CACHE, CARD_BATCH, edgeCacheKey, DISCOVER_CATALOGS, discoverOptions, HOME_CATALOGS, ID_PREFIX, SEARCH_CATALOGS } from "./config.js";
import { createClient, NotFoundError, UpstreamError } from "./cinemabox.js";
import { cardsBatch } from "./cards.js";
import { resolveCatalog } from "./catalogs.js";
import { resolveMeta } from "./meta.js";
import { episodesBatch, nextSyncBatch, probeDirection, reportSeasons } from "./seasons.js";
import { createStore, memoryStore } from "./store.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

export function buildManifest(origin = "") {
  const catalogs = [
    ...HOME_CATALOGS.map((c) => ({
      type: c.type,
      id: c.id,
      name: c.name,
      ...(c.paged ? { extra: [{ name: "skip", isRequired: false }] } : {}),
    })),
    ...DISCOVER_CATALOGS.map((c) => ({
      type: c.type,
      id: c.id,
      name: c.name,
      extra: [
        { name: "genre", isRequired: true, options: discoverOptions(c.type).map((o) => o.label) },
        { name: "skip", isRequired: false },
      ],
    })),
    ...SEARCH_CATALOGS.map((c) => ({
      type: c.type,
      id: c.id,
      name: c.name,
      extra: [
        { name: "search", isRequired: true },
        { name: "skip", isRequired: false },
      ],
    })),
  ];

  const manifest = {
    id: "tv.hashimfaisal.cinemabox.library",
    version: ADDON_VERSION,
    name: "CinemaBox Library",
    description: "كتالوجات وبيانات أفلام ومسلسلات CinemaBox (العربية) لتطبيق Nuvio: الرئيسية، الاستكشاف حسب القسم والتصنيف، والبحث. إضافة بيانات فقط؛ التشغيل عبر إضافة CinemaBox.",
    types: ["movie", "series"],
    idPrefixes: [ID_PREFIX],
    resources: ["catalog", { name: "meta", types: ["movie", "series"], idPrefixes: [ID_PREFIX] }],
    catalogs,
    behaviorHints: { configurable: false, configurationRequired: false },
  };
  if (origin) manifest.logo = `${origin}/logo.png`;
  return manifest;
}

function json(body, status = 200, maxAge = 0, clientMaxAge = maxAge) {
  const headers = { "Content-Type": "application/json; charset=utf-8", ...CORS };
  headers["Cache-Control"] = maxAge > 0 ? `public, max-age=${Math.min(maxAge, clientMaxAge)}, s-maxage=${maxAge}` : "no-store";
  return new Response(JSON.stringify(body), { status, headers });
}

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// "genre=a&skip=50" -> { genre: "a", skip: "50" }. Split on "&" before decoding
// so that encoded "&" (%26) inside a value is preserved.
export function parseExtra(segment) {
  const extra = {};
  if (!segment) return extra;
  for (const part of segment.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = safeDecode(eq === -1 ? part : part.slice(0, eq)).trim();
    const value = eq === -1 ? "" : safeDecode(part.slice(eq + 1).replace(/\+/g, "%20"));
    if (key) extra[key] = value;
  }
  return extra;
}

function stripJson(segment) {
  return segment.endsWith(".json") ? segment.slice(0, -5) : segment;
}

// Internal endpoints used to split series loading over several invocations:
//   /_cbx/probe/{showId}/{startSeasonId}/{dir}.json   (dir = 1 | -1)
//   /_cbx/episodes/{seasonId,seasonId,...}.json
//   /_cbx/report/{showId}/{seasonId,seasonId,...}.json (from the CinemaBox plugin)
//   /_cbx/cards/{showId,showId,...}.json  (details records for catalog cards)
//   /_cbx/sync/next.json?total=N  (which series the plugin should read next)
async function handleInternal(client, store, parts, origin, searchParams = new URLSearchParams()) {
  if (parts[1] === "report" && parts.length === 4) {
    const showId = Number(parts[2]);
    const ids = stripJson(parts[3]).split(",").map(Number);
    if (!Number.isInteger(showId) || showId <= 0 || !ids.length || ids.length > 100 || ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
    const result = await reportSeasons(client, store, showId, ids);
    if (result.added > 0 && typeof caches !== "undefined" && caches?.default) {
      // Drop this data center's cached meta so the next open shows every season.
      try {
        await caches.default.delete(edgeCacheKey(`${origin}/meta/series/cbx_${showId}.json`));
      } catch {
        // ignore
      }
    }
    return json(result, 200, 0);
  }
  if (parts[1] === "sync" && parts.length === 3 && stripJson(parts[2]) === "next") {
    const total = Number(searchParams.get("total"));
    return json(await nextSyncBatch(store, Number.isInteger(total) && total > 0 ? total : null), 200, 0);
  }
  if (parts[1] === "probe" && parts.length === 5) {
    const showId = Number(parts[2]);
    const start = Number(parts[3]);
    const dir = Number(stripJson(parts[4]));
    if (!Number.isInteger(showId) || showId <= 0 || !Number.isInteger(start) || start <= 0 || (dir !== 1 && dir !== -1)) return null;
    const streak = Number(searchParams.get("streak"));
    const result = await probeDirection(client, showId, start, dir, { streak: Number.isInteger(streak) && streak > 0 ? streak : 0 });
    return json(result, 200, result.next === null ? CACHE.meta : 0);
  }
  if (parts[1] === "cards" && parts.length === 3) {
    const ids = stripJson(parts[2]).split(",").map(Number);
    if (!ids.length || ids.length > CARD_BATCH || ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
    const result = await cardsBatch(client, ids);
    return json(result, 200, result.complete ? CACHE.cards : 0);
  }
  if (parts[1] === "episodes" && parts.length === 3) {
    const ids = stripJson(parts[2]).split(",").map(Number);
    if (!ids.length || ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
    const result = await episodesBatch(client, ids);
    return json(result, 200, result.complete ? CACHE.catalog : 0);
  }
  return null;
}

// options.fetchImpl: upstream fetch (tests). options.selfFetch: how internal
// endpoints of this addon are called (defaults to global fetch of the same origin).
export function createAddon({ fetchImpl, selfFetch, store: fixedStore } = {}) {
  const clientState = { preferred: 0 };
  const fallbackStore = fixedStore || null;
  let memory = null;

  async function handle(request, env = {}) {
    const client = createClient({ ...(fetchImpl ? { fetchImpl } : {}), state: clientState });
    const store = fallbackStore || (env?.CBX_DATA || typeof caches !== "undefined" ? createStore(env) : (memory ||= memoryStore()));
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Max-Age": "86400" } });
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method_not_allowed" }, 405);

    const url = new URL(request.url);
    // Raw (still encoded) segments; strip an optional leading configuration-free prefix.
    const parts = url.pathname.split("/").filter(Boolean);

    if (parts.length === 0 || (parts.length === 1 && parts[0] === "manifest.json")) {
      return json(buildManifest(url.origin), 200, CACHE.manifest);
    }
    if (parts.length === 1 && parts[0] === "health") {
      return json({ ok: true, version: ADDON_VERSION }, 200, 0);
    }

    if (parts[0] === "_cbx") {
      try {
        const res = await handleInternal(client, store, parts, url.origin, url.searchParams);
        if (res) return res;
      } catch (err) {
        if (err instanceof UpstreamError) return json({ error: "upstream_unavailable", message: err.message }, 502);
        return json({ error: "internal_error" }, 500);
      }
      return json({ error: "not_found" }, 404);
    }

    // Calls this addon's internal endpoints as separate invocations (own
    // subrequest budget). A custom upstream (tests) without selfFetch runs
    // everything inline.
    const fanoutFor = () => {
      const doSelfFetch = selfFetch || (fetchImpl ? null : (req) => fetch(req));
      return doSelfFetch
        ? (path) => doSelfFetch(new Request(`${url.origin}${path}`, { headers: { Accept: "application/json" } }), env)
        : null;
    };

    const [resource, rawType, ...rest] = parts;
    const type = safeDecode(rawType || "");
    if (type !== "movie" && type !== "series") return json({ error: "not_found" }, 404);

    try {
      if (resource === "catalog" && (rest.length === 1 || rest.length === 2)) {
        const id = safeDecode(rest.length === 1 ? stripJson(rest[0]) : rest[0]);
        const extra = rest.length === 2 ? parseExtra(stripJson(rest[1])) : {};
        // Stremio-style query string extras are accepted too.
        for (const [k, v] of url.searchParams) if (!(k in extra)) extra[k] = v;
        const result = await resolveCatalog(client, store, type, id, extra, { fanout: fanoutFor() });
        if (!result) return json({ error: "catalog_not_found" }, 404);
        const maxAge = !result.complete ? CACHE.catalogPartial : result.kind === "search" ? CACHE.search : CACHE.catalog;
        return json({ metas: result.metas }, 200, maxAge);
      }

      if (resource === "meta" && rest.length === 1) {
        const id = safeDecode(stripJson(rest[0]));
        const { meta, complete } = await resolveMeta(client, store, type, id, { fanout: fanoutFor() });
        return json({ meta }, 200, complete ? CACHE.meta : CACHE.metaPartial, CACHE.metaClient);
      }
    } catch (err) {
      if (err instanceof NotFoundError) return json({ error: "not_found" }, 404);
      if (err instanceof UpstreamError) return json({ error: "upstream_unavailable", message: err.message }, 502);
      return json({ error: "internal_error" }, 500);
    }

    return json({ error: "not_found" }, 404);
  }

  return { handle };
}
