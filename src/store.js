// Per-runtime in-memory cache for direct CinemaBox API mode.
// Each Vercel function instance may reuse these values while it remains warm;
// this cache is deliberately disposable and is never treated as shared storage.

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

// Generic shape used by catalog-index helpers. In direct mode the edge layer
// is the same disposable in-memory store; no external cache or database exists.
export function storeParts(store) {
  if (store?.edge || store?.kv) return { edge: store.edge || store.kv, kv: store.kv || null };
  return { edge: store, kv: null };
}

// Compatibility helper for tests and local callers; production Vercel requests
// use the same disposable in-memory store and no external bindings.
export function createStore() {
  return memoryStore();
}

const updatedAt = (value) => (value && typeof value === "object" && typeof value.updatedAt === "string" ? Date.parse(value.updatedAt) : NaN);
export function newer(a, b) {
  const ta = updatedAt(a);
  const tb = updatedAt(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta > tb;
}
