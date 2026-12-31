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
export const LAST_GOOD = { ttl: 3 * 86400, waitMs: 3500, answerTtl: 60, partialTtl: 120 };
// True when a copy was built in the current hour (INDEX.epoch).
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
  const first = await Promise.race([work.then((r) => ({ r }), (e) => ({ e })), new Promise((resolve) => (timer = setTimeout(() => resolve(null), waitMs)))]);
  clearTimeout(timer);
  if (first?.r && (await isGood(first.r))) return first.r;
  const last = await kept;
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

const searchInflight = new Map();
const searchKvKey = (key) => `cbx:search:v1:${encodeURIComponent(new URL(key.url).pathname + new URL(key.url).search)}`;

async function restoreSharedSearch(key, env, cache) {
  if (!env?.CBX_SEARCH_CACHE || typeof env.CBX_SEARCH_CACHE.get !== "function") return null;
  try {
    const saved = await env.CBX_SEARCH_CACHE.get(searchKvKey(key), "json");
    if (!saved || saved.status !== 200 || typeof saved.body !== "string" || !saved.headers) return null;
    const response = new Response(saved.body, { status: 200, headers: saved.headers });
    if (cache) await cache.put(key, response.clone()).catch(() => {});
    return response;
  } catch {
    return null;
  }
}

async function persistSharedSearch(key, response, env, ctx) {
  if (!env?.CBX_SEARCH_CACHE || typeof env.CBX_SEARCH_CACHE.put !== "function" || !cacheable(response)) return;
  const ttl = sharedMaxAge(response);
  if (ttl < 60) return;
  const task = (async () => {
    try {
      const saved = {
        status: response.status,
        body: await response.clone().text(),
        headers: Object.fromEntries(response.headers.entries()),
      };
      await env.CBX_SEARCH_CACHE.put(searchKvKey(key), JSON.stringify(saved), { expirationTtl: Math.max(60, ttl) });
    } catch {
      // KV is an optional global layer; the per-colo Cache API remains usable.
    }
  })();
  if (ctx?.waitUntil) ctx.waitUntil(task);
  else await task;
}

export async function cachedHandle(request, env, ctx, cache = request.method === "GET" && typeof caches !== "undefined" && !request.headers.has("X-CBX-Admin") ? caches.default : null) {
  // Admin calls (backfill, meta sync) always reach the addon and are not kept.
  const key = cache ? edgeCacheKey(request.url) : null;
  const search = isSearch(request.url) && request.method === "GET" && !request.headers.has("X-CBX-Admin");
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const id = key.url;
        if (isCatalog(request.url) && dueForRefresh(hit) && !(await saverMode(env))) {
          scheduleRefresh(id, () => build(request.clone(), env, ctx, cache, key), ctx);
        }
        return hit;
      }
    } catch {
      // Cache API unavailable on this host; continue without it.
    }
  }
  if (search && key && env?.CBX_SEARCH_CACHE) {
    const shared = await restoreSharedSearch(key, env, cache);
    if (shared) return shared;
    const id = key.url;
    if (searchInflight.has(id)) return (await searchInflight.get(id)).clone();
    const task = (async () => {
      const response = await buildOrLastGood(request, env, ctx, cache, key);
      await persistSharedSearch(key, response, env, ctx);
      return response;
    })();
    searchInflight.set(id, task);
    try {
      return await task;
    } finally {
      searchInflight.delete(id);
    }
  }
  return buildOrLastGood(request, env, ctx, cache, key);
}

// Prebuilt next pages of the home rows (3.47.8, scripts/build-static.mjs):
// /catalog/<type>/<id>/skip=50|100|150.json saved at deploy with the first
// page, read through ASSETS: answered in milliseconds, without CinemaBox, D1
// or a build, and from the same moment as the static first page, so the
// pages never repeat titles. Rows not prebuilt stay dynamic.
export const STATIC_PAGES = { prefix: "/st", skips: [50, 100, 150], ttl: 300 };
const STATIC_BUILD_UA = "cinemabox-library-static-build";
// Prebuilt movie pages (scripts/build-static-meta.mjs): /meta/movie/<id>.json
// of the movies on the home rows, saved once a day under /sm/.
export const STATIC_META = { prefix: "/sm", ttl: 3600 };
export async function staticPage(request, env) {
  if (request.method !== "GET" || !env?.ASSETS?.fetch) return null;
  if ((request.headers.get("User-Agent") || "").includes(STATIC_BUILD_UA)) return null;
  const url = new URL(request.url);
  if (url.search) return null;
  const m = /^\/catalog\/(movie|series)\/([A-Za-z0-9_-]+)\/skip=(\d+)\.json$/.exec(url.pathname);
  const meta = /^\/meta\/movie\/(cbx_\d+|tt\d+)\.json$/i.exec(url.pathname);
  if (!(m && STATIC_PAGES.skips.includes(Number(m[3]))) && !meta) return null;
  const asset = meta ? `${STATIC_META.prefix}/meta/movie/${meta[1]}.json` : `${STATIC_PAGES.prefix}${url.pathname}`;
  const ttl = meta ? STATIC_META.ttl : STATIC_PAGES.ttl;
  try {
    const res = await env.ASSETS.fetch(new Request(`${url.origin}${asset}`));
    if (!res.ok || !/json/.test(res.headers.get("Content-Type") || "")) return null;
    const body = await res.text();
    if (!body.startsWith(meta ? '{"meta":{' : '{"metas":[')) return null;
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "*",
        "Cache-Control": `public, max-age=${ttl}, s-maxage=${ttl}`,
        "X-CBX-Static": "1",
      },
    });
  } catch {
    return null;
  }
}

// The first live page after the prebuilt ones (skip=200): the row may have
// moved since the deploy snapshot, so titles already on the last prebuilt
// page (skip=150) are dropped, so the boundary never repeats a title.
export async function afterStatic(request, env, res) {
  try {
    if (request.method !== "GET" || !env?.ASSETS?.fetch || !res?.ok) return res;
    if ((request.headers.get("User-Agent") || "").includes(STATIC_BUILD_UA)) return res;
    const url = new URL(request.url);
    if (url.search) return res;
    const last = STATIC_PAGES.skips[STATIC_PAGES.skips.length - 1];
    const m = /^\/catalog\/(movie|series)\/([A-Za-z0-9_-]+)\/skip=(\d+)\.json$/.exec(url.pathname);
    if (!m || Number(m[3]) !== last + 50) return res;
    const prev = await env.ASSETS.fetch(new Request(`${url.origin}${STATIC_PAGES.prefix}/catalog/${m[1]}/${m[2]}/skip=${last}.json`));
    if (!prev.ok || !/json/.test(prev.headers.get("Content-Type") || "")) return res;
    const shown = new Set(((await prev.json())?.metas || []).map((x) => x?.id));
    if (!shown.size) return res;
    const body = await res.clone().json();
    if (!Array.isArray(body?.metas) || !body.metas.some((x) => shown.has(x?.id))) return res;
    body.metas = body.metas.filter((x) => !shown.has(x?.id));
    const headers = new Headers(res.headers);
    headers.delete("Content-Length");
    return new Response(JSON.stringify(body), { status: res.status, headers });
  } catch {
    return res;
  }
}

// Device HTTP caches (Nuvio/OkHttp) can validate an expired JSON response
// without downloading its body again. Keep the full 200 response in the edge
// cache; only turn the response sent to the device into 304 when its validator
// matches. This also covers prebuilt ASSETS responses and pages adjusted by
// afterStatic, so the validator always describes the exact bytes being sent.
export async function withDeviceValidator(request, response) {
  if (request.method !== "GET" || response?.status !== 200) return response;
  const cacheControl = response.headers.get("Cache-Control") || "";
  const contentType = response.headers.get("Content-Type") || "";
  if (/no-store/i.test(cacheControl) || !/json/i.test(contentType)) return response;

  const bytes = await response.clone().arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const binary = Array.from(new Uint8Array(digest), (b) => String.fromCharCode(b)).join("");
  const etag = `"${btoa(binary)}"`;
  const headers = new Headers(response.headers);
  headers.set("ETag", etag);

  const supplied = request.headers.get("If-None-Match");
  const matches = supplied?.split(",").some((candidate) => {
    const value = candidate.trim();
    return value === "*" || value.replace(/^W\//, "") === etag;
  });
  if (matches) {
    headers.delete("Content-Length");
    headers.delete("Content-Type");
    return new Response(null, { status: 304, headers });
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request, env, ctx) {
    const response = (await staticPage(request, env)) || afterStatic(request, env, await cachedHandle(request, env, ctx));
    return withDeviceValidator(request, response);
  },
};
