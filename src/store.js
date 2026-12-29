// Shared JSON storage for the addon.
// Production: Upstash Redis REST (shared across Vercel instances and regions).
// Tests/local runs: in-memory store. No Cloudflare bindings or APIs are used.

const LOCAL_TTL_MS = 60_000;

function redisStore(env) {
  const url = String(env?.KV_REST_API_URL || env?.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
  const token = String(env?.KV_REST_API_TOKEN || env?.UPSTASH_REDIS_REST_TOKEN || "");
  if (!url || !token) return null;

  const local = new Map();
  const fallback = memoryStore();
  let healthy = false;
  async function command(parts) {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(parts),
    });
    if (!response.ok) throw new Error(`redis_http_${response.status}`);
    const payload = await response.json();
    if (payload?.error) throw new Error(String(payload.error));
    return payload?.result;
  }
  const ready = command(["PING"]).then((value) => { healthy = value === "PONG"; return healthy; }).catch(() => { healthy = false; return false; });
  const cacheGet = (key) => {
    const entry = local.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) { local.delete(key); return undefined; }
    return entry.value;
  };
  const cachePut = (key, value, ttl) => {
    local.set(key, { value, expiresAt: Date.now() + Math.min(LOCAL_TTL_MS, ttl ? ttl * 1000 : LOCAL_TTL_MS) });
  };
  const decode = (value) => {
    if (value == null) return null;
    try { return JSON.parse(value); } catch { return null; }
  };
  const failed = () => { healthy = false; local.clear(); };

  return {
    ready,
    get kind() { return healthy ? "redis" : "memory"; },
    get persistent() { return healthy; },
    async get(key) {
      await ready;
      if (!healthy) return fallback.get(key);
      const cached = cacheGet(key);
      if (cached !== undefined) return cached;
      try {
        const value = decode(await command(["GET", String(key)]));
        if (value !== null) cachePut(key, value);
        return value;
      } catch {
        failed();
        return fallback.get(key);
      }
    },
    async put(key, value, ttl) {
      await ready;
      if (!healthy) return fallback.put(key, value, ttl);
      try {
        const args = ["SET", String(key), JSON.stringify(value)];
        if (Number(ttl) > 0) args.push("EX", String(Math.max(1, Math.floor(ttl))));
        await command(args);
        cachePut(key, value, ttl);
        return true;
      } catch {
        failed();
        await fallback.put(key, value, ttl);
        return false;
      }
    },
    async delete(key) {
      await ready;
      local.delete(key);
      if (!healthy) return fallback.delete(key);
      try { await command(["DEL", String(key)]); return true; }
      catch { failed(); return fallback.delete(key); }
    },
    async addToSet(key, value) {
      await ready;
      if (!healthy) return fallback.addToSet(key, value);
      try { await command(["SADD", String(key), String(value)]); return true; }
      catch { failed(); return fallback.addToSet(key, value); }
    },
    async getSet(key) {
      await ready;
      if (!healthy) return fallback.getSet(key);
      try {
        const values = await command(["SMEMBERS", String(key)]);
        return Array.isArray(values) ? values : [];
      } catch { failed(); return fallback.getSet(key); }
    },
    async removeFromSet(key, value) {
      await ready;
      if (!healthy) return fallback.removeFromSet(key, value);
      try { await command(["SREM", String(key), String(value)]); return true; }
      catch { failed(); return fallback.removeFromSet(key, value); }
    },
    async putIfAbsent(key, value, ttl = 30) {
      await ready;
      if (!healthy) return fallback.putIfAbsent(key, value, ttl);
      try {
        const result = await command(["SET", String(key), JSON.stringify(value), "NX", "EX", String(Math.max(1, Math.floor(ttl)))]);
        if (result !== "OK") return false;
        cachePut(key, value, ttl);
        return true;
      } catch {
        failed();
        return fallback.putIfAbsent(key, value, ttl);
      }
    },
  };
}

export function memoryStore() {
  const map = new Map();
  return {
    kind: "memory",
    persistent: false,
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
      return true;
    },
    async delete(key) { map.delete(key); },
    async addToSet(key, value) {
      const current = (await this.get(key)) || [];
      if (!current.includes(String(value))) current.push(String(value));
      await this.put(key, current);
      return true;
    },
    async getSet(key) { return (await this.get(key)) || []; },
    async removeFromSet(key, value) { const current = (await this.get(key)) || []; await this.put(key, current.filter((v) => String(v) !== String(value))); return true; },
    async putIfAbsent(key, value, ttl = 30) {
      if (await this.get(key) !== null) return false;
      await this.put(key, value, ttl);
      return true;
    },
  };
}

const stamp = (v) => (v && typeof v === "object" && typeof v.updatedAt === "string" ? Date.parse(v.updatedAt) : NaN);
export function newer(a, b) {
  const ta = stamp(a);
  const tb = stamp(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta > tb;
}

export function storeParts(store) {
  if (store?.edge || store?.kv) return { edge: store.edge || store.kv, kv: store.kv || null };
  // Redis itself is the shared backing layer; its short local front cache is
  // only an optimization and never the source of truth.
  if (store?.kind === "redis") return { edge: store, kv: null };
  if (store?.kind === "kv") return { edge: store, kv: store };
  return { edge: store, kv: null };
}

export function createStore(env = {}) {
  return redisStore(env) || memoryStore();
}
