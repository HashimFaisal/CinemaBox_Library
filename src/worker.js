import { createAddon } from "./addon.js";
import { edgeCacheKey, INDEX } from "./config.js";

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

// Last good copy of a catalog page (3.21.3). Rows read live from CinemaBox
// ("أحدث الأفلام", "أُضيف حديثاً", collections) took 13 s or came back empty
// or 502 while CinemaBox was slow. Every complete page is also kept for
// LAST_GOOD.ttl under its own key (Cache API: free, no quota). When a page
// has to be built, the build gets LAST_GOOD.waitMs; past it, or when it ends
// in an error or a thinner partial page, the last good copy is answered
// (cached LAST_GOOD.answerTtl) and the build goes on in the background.
// Searches are not kept: their words change all the time.
export const LAST_GOOD = { ttl: 3 * 86400, waitMs: 3500, staleWaitMs: 12000, answerTtl: 60, partialTtl: 120 };
// A last good copy built in an earlier hour (INDEX.epoch) than now (3.47.6):
// its row may have moved since, so next to fresh pages it repeated titles
// (page 2 starting with titles of page 1). A slow build then gets up to
// LAST_GOOD.staleWaitMs more before such a copy is answered; failures still
// answer it at once.
export function sameEpoch(response, now = Date.now()) {
  const built = Number(response?.headers?.get(BUILT));
  const span = INDEX.epoch * 1000;
  return Number.isFinite(built) && built > 0 && Math.floor(built / span) === Math.floor(now / span);
}
const isSearch = (url) => /\/search=|[?&]search=/.test(new URL(url).pathname + new URL(url).search);
const keepsLastGood = (url) => isCatalog(url) && !isSearch(url);
export function lastGoodKey(key) {
  const url = new URL(key.url);
  url.searchParams.set("__cbx_lg", "1");
  return new Request(url.toString(), { method: "GET" });
}
const refreshTtl = (response) => Number(response.headers.get("X-CBX-Refresh-TTL")) || sharedMaxAge(response);
async function metasOf(response) {
  try {
    const body = await response.clone().json();
    return Array.isArray(body?.metas) ? body.metas.length : -1;
  } catch {
    return -1;
  }
}
// A complete page (not the short partial cache) with titles in it.
async function isGood(response) {
  return response.status === 200 && refreshTtl(response) > LAST_GOOD.partialTtl && (await metasOf(response)) > 0;
}
function asLastGood(response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", `public, max-age=${LAST_GOOD.ttl}, s-maxage=${LAST_GOOD.ttl}`);
  return new Response(response.body, { status: 200, headers });
}
function fromLastGood(response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", `public, max-age=${LAST_GOOD.answerTtl}, s-maxage=${LAST_GOOD.answerTtl}`);
  headers.set("X-CBX-Refresh-TTL", String(LAST_GOOD.answerTtl));
  headers.set("X-CBX-Last-Good", "1");
  headers.delete(BUILT);
  return new Response(response.body, { status: 200, headers });
}

async function build(request, env, ctx, cache, key) {
  let response = await addon.handle(request, env, ctx);
  if (cache && cacheable(response)) {
    if (isCatalog(request.url)) response = stamped(response);
    const put = cache.put(key, response.clone()).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(put);
    if (keepsLastGood(request.url) && (await isGood(response))) {
      const keep = cache.put(lastGoodKey(key), asLastGood(response.clone())).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(keep);
    }
  }
  return response;
}

// A catalog page to build: the build, or the last good copy when the build
// is slow, fails or is thinner than it.
async function buildOrLastGood(request, env, ctx, cache, key, waitMs = LAST_GOOD.waitMs) {
  if (!cache || !keepsLastGood(request.url)) return build(request, env, ctx, cache, key);
  const work = build(request, env, ctx, cache, key);
  const kept = cache.match(lastGoodKey(key)).catch(() => null);
  let timer;
  let first = await Promise.race([work.then((r) => ({ r }), (e) => ({ e })), new Promise((resolve) => (timer = setTimeout(() => resolve(null), waitMs)))]);
  clearTimeout(timer);
  if (first?.r && (await isGood(first.r))) return first.r;
  const last = await kept;
  if (!first && last && !sameEpoch(last)) {
    let wait;
    const late = await Promise.race([work.then((r) => ({ r }), (e) => ({ e })), new Promise((resolve) => (wait = setTimeout(() => resolve(null), LAST_GOOD.staleWaitMs)))]);
    clearTimeout(wait);
    if (late?.r && (await isGood(late.r))) return late.r;
    if (late) first = late;
  }
  if (!last) {
    if (first?.e) throw first.e;
    return first ? first.r : work;
  }
  if (!first) {
    if (ctx?.waitUntil) ctx.waitUntil(work.catch(() => null));
    return fromLastGood(last);
  }
  if (first.e || first.r.status !== 200) return fromLastGood(last);
  // A partial page: the fuller of the two.
  return (await metasOf(first.r)) >= (await metasOf(last)) ? first.r : fromLastGood(last);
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
  return buildOrLastGood(request, env, ctx, cache, key);
}

export default {
  fetch(request, env, ctx) {
    return cachedHandle(request, env, ctx);
  },
};
