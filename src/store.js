// Small persistent JSON store used to remember data CinemaBox does not return on
// every request (cast lists, discovered season ids, year page index).
// Backends, in order of preference:
//   1. Cloudflare KV namespace bound as CBX_DATA (global, survives deploys)
//   2. Cloudflare edge cache (caches.default, per data center)
//   3. in-memory Map (tests / local runs)

const CACHE_ORIGIN = "https://cbx-store.internal/";

function kvStore(kv) {
  return {
    kind: "kv",
    async get(key) {
      try {
        return await kv.get(key, { type: "json" });
      } catch {
        return null;
      }
    },
    async put(key, value, ttl) {
      try {
        await kv.put(key, JSON.stringify(value), ttl ? { expirationTtl: Math.max(60, ttl) } : undefined);
      } catch {
        // KV write limits reached: data is simply not persisted.
      }
    },
  };
}

function edgeCacheStore(cache) {
  const keyUrl = (key) => new Request(`${CACHE_ORIGIN}${encodeURIComponent(key)}`);
  return {
    kind: "cache",
    async get(key) {
      try {
        const hit = await cache.match(keyUrl(key));
        return hit ? await hit.json() : null;
      } catch {
        return null;
      }
    },
    async put(key, value, ttl) {
      try {
        const res = new Response(JSON.stringify(value), {
          headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${Math.max(60, ttl || 86400)}` },
        });
        await cache.put(keyUrl(key), res);
      } catch {
        // ignore
      }
    },
  };
}

export function memoryStore() {
  const map = new Map();
  return {
    kind: "memory",
    map,
    async get(key) {
      const entry = map.get(key);
      if (!entry) return null;
      if (entry.expires && entry.expires < Date.now()) {
        map.delete(key);
        return null;
      }
      return JSON.parse(entry.value);
    },
    async put(key, value, ttl) {
      map.set(key, { value: JSON.stringify(value), expires: ttl ? Date.now() + ttl * 1000 : 0 });
    },
  };
}

const stamp = (v) => (v && typeof v === "object" && typeof v.updatedAt === "string" ? Date.parse(v.updatedAt) : NaN);
// a is newer than b (only when both carry an updatedAt).
export function newer(a, b) {
  const ta = stamp(a);
  const tb = stamp(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta > tb;
}

// KV (global) and the edge cache together: KV keeps data across data centers,
// the edge cache keeps it when KV write limits (free plan: 1000/day) are reached.
function layeredStore(kv, cache) {
  return {
    kind: "kv+cache",
    kv,
    edge: cache,
    // Both layers are read together. Records written to the edge only (the
    // backfill, or KV write limits reached) can be newer than the KV copy:
    // the one with the later updatedAt wins, so an old KV record does not
    // hide the current one (and trigger a new enrichment on every open).
    async get(key) {
      const [fromKv, fromEdge] = await Promise.all([kv.get(key), cache.get(key)]);
      if (fromKv == null) return fromEdge ?? null;
      if (fromEdge == null) return fromKv;
      return newer(fromEdge, fromKv) ? fromEdge : fromKv;
    },
    async put(key, value, ttl) {
      await Promise.all([kv.put(key, value, ttl), cache.put(key, value, ttl)]);
    },
  };
}

// The two layers of a store, for data that should not use KV writes on every
// update (catalog index): { edge, kv }. edge is the fast local layer (edge cache,
// or the store itself), kv the global layer (null without KV).
export function storeParts(store) {
  if (store?.edge || store?.kv) return { edge: store.edge || store.kv, kv: store.kv || null };
  if (store?.kind === "kv") return { edge: store, kv: store };
  return { edge: store, kv: null };
}

export function createStore(env) {
  const hasCache = typeof caches !== "undefined" && caches?.default;
  if (env?.CBX_DATA && typeof env.CBX_DATA.get === "function") {
    const kv = kvStore(env.CBX_DATA);
    return hasCache ? layeredStore(kv, edgeCacheStore(caches.default)) : kv;
  }
  if (typeof caches !== "undefined" && caches?.default) return edgeCacheStore(caches.default);
  return memoryStore();
}
