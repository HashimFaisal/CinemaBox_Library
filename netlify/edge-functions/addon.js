import { createAddon } from "../../src/addon.js";
import { memoryStore } from "../../src/store.js";

const STATIC_BASE = "https://hashimfaisal.github.io/CinemaBox_Library";
const STORE = memoryStore();
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

const STATIC_ASSETS = {
  async fetch(request) {
    const source = new URL(request.url);
    const target = new URL(source.pathname + source.search, STATIC_BASE);
    return fetch(target, { headers: { Accept: "application/json" } });
  },
};

function envValue(context, key) {
  try {
    return context?.env?.get?.(key)
      ?? globalThis.Netlify?.env?.get?.(key)
      ?? null;
  } catch {
    return null;
  }
}

export function withSearchCatalog(manifest) {
  const catalogs = Array.isArray(manifest.catalogs) ? [...manifest.catalogs] : [];
  const search = {
    type: "movie",
    id: "cbx-search",
    name: "نتائج البحث",
    extra: [
      { name: "search", isRequired: true },
      { name: "skip", isRequired: false },
    ],
  };
  const index = catalogs.findIndex((catalog) => catalog?.id === search.id && catalog?.type === search.type);
  if (index >= 0) catalogs[index] = search;
  else catalogs.push(search);

  const resources = Array.isArray(manifest.resources) ? [...manifest.resources] : ["catalog"];
  if (!resources.some((resource) => resource === "catalog" || resource?.name === "catalog")) {
    resources.unshift("catalog");
  }
  return { ...manifest, resources, catalogs };
}

export function isSearchRequest(url) {
  const parsed = url instanceof URL ? url : new URL(url);
  if (!parsed.pathname.startsWith("/catalog/movie/cbx-search/")) return false;
  return parsed.pathname.split("/").some((segment) => {
    try {
      return /^search=.+$/i.test(decodeURIComponent(segment));
    } catch {
      return /^search=.+$/i.test(segment);
    }
  }) || parsed.searchParams.has("search");
}

async function manifestResponse(request) {
  const upstream = await fetch(`${STATIC_BASE}/manifest.json`, {
    headers: { Accept: "application/json" },
  });
  if (!upstream.ok) {
    return Response.json({ error: "static_manifest_unavailable", status: upstream.status }, {
      status: 502,
      headers: CORS,
    });
  }
  const manifest = withSearchCatalog(await upstream.json());
  const headers = new Headers(CORS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=60");
  headers.set("Netlify-CDN-Cache-Control", "public, s-maxage=300, stale-while-revalidate=60");
  return new Response(JSON.stringify(manifest), { status: 200, headers });
}

async function searchResponse(request, context) {
  const env = {
    ASSETS: STATIC_ASSETS,
    ...(envValue(context, "TMDB_API_KEY") ? { TMDB_API_KEY: envValue(context, "TMDB_API_KEY") } : {}),
    ...(envValue(context, "TMDB_ACCESS_TOKEN") ? { TMDB_ACCESS_TOKEN: envValue(context, "TMDB_ACCESS_TOKEN") } : {}),
    ...(envValue(context, "OMDB_API_KEY") ? { OMDB_API_KEY: envValue(context, "OMDB_API_KEY") } : {}),
  };

  let addon;
  const selfFetch = (internalRequest) => addon.handle(internalRequest, env, context);
  addon = createAddon({ store: STORE, selfFetch });

  const response = await addon.handle(request, env, context);
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  if (response.status === 200) {
    headers.set("Cache-Control", "public, max-age=60");
    headers.set("Netlify-CDN-Cache-Control", "public, s-maxage=600, stale-while-revalidate=60");
  } else {
    headers.set("Cache-Control", "no-store");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default async function addonEdge(request, context) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }
  if (url.pathname === "/manifest.json") return manifestResponse(request);
  if (isSearchRequest(url)) return searchResponse(request, context);
  return context.next();
}
