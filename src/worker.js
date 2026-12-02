import { createAddon } from "./addon.js";
import { edgeCacheKey } from "./config.js";

const addon = createAddon();

// Catalog refresh-ahead (3.8.1), as AIOMetadata (CATALOG_REFRESH_AHEAD_*,
// defaults): a catalog answered from the edge cache in the last tenth of its
// lifetime is rebuilt after the answer, so the copy is replaced before it
// expires and no user waits for a rebuild. At most 3 rebuilds at once in one
// isolate; more are skipped (the copy is still valid). Cache lifetimes are
// unchanged.
export const REFRESH_AHEAD = { fraction: 0.1, maxConcurrent: 3 };
const BUILT = "X-CBX-Built";
const refreshing = new Set();

const isCatalog = (url) => /^(\/cfg_[A-Za-z0-9_-]+)?\/catalog\//.test(new URL(url).pathname);
const sharedMaxAge = (response) => {
  const cc = response.headers.get("Cache-Control") || "";
  const m = /s-maxage=(\d+)/.exec(cc) || /max-age=(\d+)/.exec(cc);
  return m ? Number(m[1]) : 0;
};

// True when a cached catalog is due for a rebuild (now and built in ms).
export function dueForRefresh(response, now = Date.now()) {
  const built = Number(response.headers.get(BUILT));
  const ttl = sharedMaxAge(response);
  if (!built || !ttl) return false;
  return now - built >= ttl * 1000 * (1 - REFRESH_AHEAD.fraction);
}

function stamped(response) {
  const headers = new Headers(response.headers);
  headers.set(BUILT, String(Date.now()));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const cacheable = (response) => response.status === 200 && !/no-store/.test(response.headers.get("Cache-Control") || "");

async function build(request, env, ctx, cache, key) {
  let response = await addon.handle(request, env, ctx);
  if (cache && cacheable(response)) {
    if (isCatalog(request.url)) response = stamped(response);
    const put = cache.put(key, response.clone()).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(put);
  }
  return response;
}

export async function cachedHandle(request, env, ctx, cache = request.method === "GET" && typeof caches !== "undefined" && !request.headers.has("X-CBX-Admin") ? caches.default : null) {
  // Admin calls (backfill, meta sync) always reach the addon and are not kept.
  const key = cache ? edgeCacheKey(request.url) : null;
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const id = key.url;
        if (isCatalog(request.url) && ctx?.waitUntil && !refreshing.has(id) && refreshing.size < REFRESH_AHEAD.maxConcurrent && dueForRefresh(hit)) {
          refreshing.add(id);
          ctx.waitUntil(build(request.clone(), env, ctx, cache, key).catch(() => {}).finally(() => refreshing.delete(id)));
        }
        return hit;
      }
    } catch {
      // Cache API unavailable on this host; continue without it.
    }
  }
  return build(request, env, ctx, cache, key);
}

export default {
  fetch(request, env, ctx) {
    return cachedHandle(request, env, ctx);
  },
};
