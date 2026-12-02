import { createAddon } from "./addon.js";
import { edgeCacheKey } from "./config.js";

const addon = createAddon();

async function cachedHandle(request, env, ctx) {
  // Admin calls (backfill, meta sync) always reach the addon and are not kept.
  const cache = request.method === "GET" && typeof caches !== "undefined" && !request.headers.has("X-CBX-Admin") ? caches.default : null;
  const key = cache ? edgeCacheKey(request.url) : null;
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch {
      // Cache API unavailable on this host; continue without it.
    }
  }
  const response = await addon.handle(request, env, ctx);
  if (cache && response.status === 200 && !/no-store/.test(response.headers.get("Cache-Control") || "")) {
    const put = cache.put(key, response.clone()).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(put);
  }
  return response;
}

export default {
  fetch(request, env, ctx) {
    return cachedHandle(request, env, ctx);
  },
};
