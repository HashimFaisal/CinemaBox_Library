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
    async putIfAbsent(key, value, ttl) {
      if (await this.get(key) !== null) return false;
      await this.put(key, value, ttl);
      return true;
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

// Shared durable KV adapter. Upstash Redis is accessed over its REST API, so
// Vercel Functions do not hold long-lived TCP connections. Values are JSON and
// the optional TTL is applied atomically by Redis.
export function redisStore({ url, token, fetchImpl = fetch, local = memoryStore(), namespace = "cbx:v1:" }) {
  if (!url || !token) throw new Error("Upstash Redis URL/token are required");
  const endpoint = url.replace(/\/+$/, "");
  const request = async (command) => {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(command),
    });
    if (!response.ok) throw new Error(`Redis REST HTTP ${response.status}`);
    const payload = await response.json();
    if (payload?.error) throw new Error(String(payload.error));
    return payload?.result;
  };
  return {
    kind: "upstash-redis",
    async get(key) {
      const localValue = await local.get(key);
      if (localValue !== null) return localValue;
      const raw = await request(["GET", namespace + key]);
      if (raw == null) return null;
      const value = JSON.parse(raw);
      await local.put(key, value, 60);
      return value;
    },
    async put(key, value, ttl) {
      // The local front cache is deliberately short even when Redis keeps
      // the shared record for hours or permanently; other instances may refresh it.
      await local.put(key, value, 60);
      const args = ["SET", namespace + key, JSON.stringify(value)];
      if (Number.isFinite(ttl) && ttl > 0) args.push("EX", String(Math.max(1, Math.ceil(ttl))));
      await request(args);
    },
    async putIfAbsent(key, value, ttl) {
      const args = ["SET", namespace + key, JSON.stringify(value), "NX"];
      if (Number.isFinite(ttl) && ttl > 0) args.push("EX", String(Math.max(1, Math.ceil(ttl))));
      const result = await request(args);
      if (result !== "OK") return false;
      await local.put(key, value, 60);
      return true;
    },
    async delete(key) {
      await request(["DEL", namespace + key]);
      if (typeof local.delete === "function") await local.delete(key);
    },
  };
}

// Generic shape used by catalog-index helpers.
export function storeParts(store) {
  return { edge: store };
}

// Local tests remain isolated. Vercel uses a shared Redis store when its
// Marketplace integration has injected the standard Upstash REST variables.
export const isPersistentStore = (store) => store?.kind === "upstash-redis";

export function createStore({ env = process.env, fetchImpl = fetch } = {}) {
  // Vercel Marketplace currently injects KV_REST_API_*; standalone Upstash
  // accounts commonly use UPSTASH_REDIS_REST_*.
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  return url && token ? redisStore({ url, token, fetchImpl }) : memoryStore();
}

const updatedAt = (value) => (value && typeof value === "object" && typeof value.updatedAt === "string" ? Date.parse(value.updatedAt) : NaN);
export function newer(a, b) {
  const ta = updatedAt(a);
  const tb = updatedAt(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta > tb;
}
