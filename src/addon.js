// HTTP layer implementing the Stremio/Nuvio addon protocol.

import { ADDON_VERSION, CACHE, DISCOVER_CATALOGS, DISCOVER_OPTIONS, HOME_CATALOGS, ID_PREFIX, SEARCH_CATALOGS } from "./config.js";
import { createClient, NotFoundError, UpstreamError } from "./cinemabox.js";
import { resolveCatalog } from "./catalogs.js";
import { resolveMeta } from "./meta.js";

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
        { name: "genre", isRequired: true, options: DISCOVER_OPTIONS[c.type].map((o) => o.label) },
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

function json(body, status = 200, maxAge = 0) {
  const headers = { "Content-Type": "application/json; charset=utf-8", ...CORS };
  headers["Cache-Control"] = maxAge > 0 ? `public, max-age=${maxAge}, s-maxage=${maxAge}` : "no-store";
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

export function createAddon({ fetchImpl } = {}) {
  const client = createClient(fetchImpl ? { fetchImpl } : {});

  async function handle(request) {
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

    const [resource, rawType, ...rest] = parts;
    const type = safeDecode(rawType || "");
    if (type !== "movie" && type !== "series") return json({ error: "not_found" }, 404);

    try {
      if (resource === "catalog" && (rest.length === 1 || rest.length === 2)) {
        const id = safeDecode(rest.length === 1 ? stripJson(rest[0]) : rest[0]);
        const extra = rest.length === 2 ? parseExtra(stripJson(rest[1])) : {};
        // Stremio-style query string extras are accepted too.
        for (const [k, v] of url.searchParams) if (!(k in extra)) extra[k] = v;
        const result = await resolveCatalog(client, type, id, extra);
        if (!result) return json({ error: "catalog_not_found" }, 404);
        const maxAge = result.kind === "search" ? CACHE.search : CACHE.catalog;
        return json({ metas: result.metas }, 200, maxAge);
      }

      if (resource === "meta" && rest.length === 1) {
        const id = safeDecode(stripJson(rest[0]));
        const { meta, complete } = await resolveMeta(client, type, id);
        return json({ meta }, 200, complete ? CACHE.meta : CACHE.metaPartial);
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
