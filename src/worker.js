import { createAddon } from "./addon.js";
import { edgeCacheKey } from "./config.js";

const addon = createAddon();
const saverMode = (env) => (addon.saver ? addon.saver(env).catch(() => false) : false);

// Catalog refresh-ahead (3.8.1), as AIOMetadata (CATALOG_REFRESH_AHEAD_*,
// defaults): a catalog answered from the edge cache in the last tenth of its
// lifetime is rebuilt after the answer, so the copy is replaced before it
// expires and no user waits for a rebuild. Due catalogs wait in a deduplicated
// queue when all rebuild slots are occupied; they are not silently discarded.
export const REFRESH_AHEAD = { fraction: 0.1, maxConcurrent: 3 };
const BUILT = "X-CBX-Built";
const refreshing = new Map();
const refreshQueue = new Map();
let refreshDrain = null;

const isCatalog = (url) => /^(\/cfg_[A-Za-z0-9_-]+)?\/catalog\//.test(new URL(url).pathname);
const sharedMaxAge = (response) => {
  const cc = response.headers.get("Cache-Control") || "";
  const m = /s-maxage=(\d+)/.exec(cc) || /max-age=(\d+)/.exec(cc);
  return m ? Number(m[1]) : 0;
};

// True when a cached catalog is due for a rebuild (now and built in ms).
export function dueForRefresh(response, now = Date.now()) {
  const built = Number(response.headers.get(BUILT));
  // Catalog Cache-Control may be shortened to the end of the current hour so
  // all pages stay on one index build. That boundary is not the refresh
  // interval: use the original catalog TTL to avoid a shrinking refresh loop.
  const hintedTtl = Number(response.headers.get("X-CBX-Refresh-TTL"));
  const ttl = Number.isFinite(hintedTtl) && hintedTtl > 0 ? hintedTtl : sharedMaxAge(response);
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

// Start queued work immediately whenever a slot is available. The drain
// promise remains registered with waitUntil until both active and queued work
// finish, so jobs added during a rebuild are included as well.
function startQueuedRefreshes() {
  while (refreshing.size < REFRESH_AHEAD.maxConcurrent && refreshQueue.size) {
    const [id, run] = refreshQueue.entries().next().value;
    refreshQueue.delete(id);
    const task = Promise.resolve()
      .then(run)
      .catch(() => {})
      .finally(() => refreshing.delete(id));
    refreshing.set(id, task);
  }
}

async function drainRefreshQueue() {
  try {
    while (refreshQueue.size || refreshing.size) {
      startQueuedRefreshes();
      if (refreshing.size) await Promise.race(refreshing.values());
    }
  } finally {
    refreshDrain = null;
  }
}

// Exported to make the concurrency/queue contract directly testable.
export function scheduleRefresh(id, run, ctx) {
  if (!ctx?.waitUntil || refreshing.has(id) || refreshQueue.has(id)) return false;
  refreshQueue.set(id, run);
  if (!refreshDrain) {
    const drain = drainRefreshQueue();
    refreshDrain = drain;
    ctx.waitUntil(drain);
  } else {
    startQueuedRefreshes();
  }
  return true;
}

export async function cachedHandle(request, env, ctx, cache = request.method === "GET" && typeof caches !== "undefined" && !request.headers.has("X-CBX-Admin") ? caches.default : null) {
  // Admin calls (backfill, meta sync) always reach the addon and are not kept.
  const key = cache ? edgeCacheKey(request.url) : null;
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const id = key.url;
        // Saver mode (quota.js): no early rebuild, the copy is rebuilt when it
        // expires. Checked only for a due catalog (memoized per isolate).
        if (isCatalog(request.url) && dueForRefresh(hit) && !(await saverMode(env))) {
          scheduleRefresh(id, () => build(request.clone(), env, ctx, cache, key), ctx);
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
