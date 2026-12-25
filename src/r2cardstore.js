// R2-backed global card store. Card payloads live outside D1; D1 remains the
// identity/index database. Objects are immutable JSON snapshots per CinemaBox ID.
import { CARD_STORE } from "./config.js";

const now = () => Math.floor(Date.now() / 1000);
const keyOf = (id) => `cards/${id}.json`;
// A per-card Cache API copy deduplicates overlapping batches whose ID groupings differ.
const CONCURRENCY = 24;
const EDGE_CACHE_TTL_MAX = 24 * 3600;
const EDGE_CACHE_STALE_TTL = 300;

function cacheKey(origin, id) {
  if (!origin) return null;
  return new Request(`${origin}/_cbx/r2-card-cache/v1/${id}.json`, { method: "GET" });
}

function batchCacheKey(origin, ids) {
  if (!origin || !ids.length) return null;
  const canonicalIds = [...ids].sort((a, b) => a - b);
  return new Request(`${origin}/_cbx/r2-card-cache/v2/batch/${canonicalIds.join(",")}.json`, { method: "GET" });
}

function edgeTtl(card, at, t) {
  const freshFor = card?.gone ? CARD_STORE.goneFreshS : CARD_STORE.freshS;
  const remaining = freshFor - (t - at);
  return remaining > 0 ? Math.min(EDGE_CACHE_TTL_MAX, Math.max(60, remaining)) : EDGE_CACHE_STALE_TTL;
}

async function cacheGet(cache, origin, id) {
  if (!cache?.match || !origin) return null;
  try {
    const response = await cache.match(cacheKey(origin, id));
    if (!response) return null;
    const value = await response.json();
    if (!value?.card || typeof value.card !== "object") return null;
    return value;
  } catch {
    return null;
  }
}

async function cachePut(cache, origin, id, card, at, t = now()) {
  if (!cache?.put || !origin) return;
  try {
    const ttl = edgeTtl(card, at, t);
    await cache.put(cacheKey(origin, id), Response.json({ card, at }, {
      headers: { "Cache-Control": `public, max-age=${ttl}` },
    }));
  } catch {
    // The R2 object remains the source of truth if edge caching is unavailable.
  }
}

async function pool(items, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i]); } catch { out[i] = null; }
    }
  }));
  return out;
}

const putCard = (bucket, id, card, at) => bucket.put(keyOf(Number(id)), JSON.stringify(card), {
  httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "public, max-age=300" },
  customMetadata: { fetched_at: String(at) },
});

// fallback: the D1 card store (cardstore.js). The bucket started empty
// (2026-12-24) while D1 held every card read before: a card missing in R2 is
// read from D1 once and copied to R2 with its original fetched_at, so the
// cards move to R2 as they are read and D1 is no longer read for them.
export function createCardStore(bucket, fallback = null, db = null, options = {}) {
  if (!bucket || typeof bucket.get !== "function" || typeof bucket.put !== "function") return null;
  return {
    // Bounded one-time migration from D1. Small pages and low concurrency stay within Worker resource limits; existing R2 objects are never overwritten.
    async migrateBatch(cursor = 0, limit = 100) {
      if (!db || typeof db.prepare !== "function") throw new Error("d1_unavailable");
      const take = Math.max(1, Math.min(50, Number(limit) || 50));
      const after = Math.max(0, Number(cursor) || 0);
      const page = await db.prepare(
        "SELECT cbx, data, fetched_at FROM card_store WHERE cbx > ?1 ORDER BY cbx LIMIT ?2"
      ).bind(after, take).all();
      const rows = page?.results || [];
      let copied = 0, skipped = 0, failed = 0, next = 0;
      let index = 0;
      await Promise.all(Array.from({ length: Math.min(4, rows.length) }, async () => {
        while (index < rows.length) {
          const row = rows[index++];
          const id = Number(row.cbx);
          try {
            const key = keyOf(id);
            const exists = await bucket.head(key);
            if (exists) { skipped++; continue; }
            const card = JSON.parse(row.data);
            if (!card || typeof card !== "object") { failed++; continue; }
            await putCard(bucket, id, card, Number(row.fetched_at) || 0);
            copied++;
          } catch { failed++; }
        }
      }));
      return { scanned: rows.length, copied, skipped, failed,
        cursor: rows.length ? Number(rows[rows.length - 1].cbx) : after,
        done: rows.length < take };
    },
    async getMany(ids) {
      const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      const out = new Map();
      const t = now();
      // Catalog pages request the same sorted CARD_BATCH groups repeatedly.
      // One batch cache lookup avoids N per-card Cache API lookups on warm pages.
      if (options.cache?.match && options.origin && list.length) {
        try {
          const hit = await options.cache.match(batchCacheKey(options.origin, list));
          if (hit) {
            const payload = await hit.json();
            const cards = payload?.cards || {};
            for (const id of list) {
              const value = cards[id];
              if (!value?.card || typeof value.card !== "object") continue;
              const at = Number(value.at) || 0;
              const ttl = value.card.gone ? CARD_STORE.goneFreshS : CARD_STORE.freshS;
              out.set(id, { card: value.card, at, fresh: t - at < ttl });
            }
            if (out.size === list.length) return out;
            out.clear();
          }
        } catch {
          // A malformed/expired batch entry falls through to per-card cache/R2.
        }
      }
      await pool(list, async (id) => {
        const cached = await cacheGet(options.cache, options.origin, id);
        if (cached) {
          const at = Number(cached.at) || 0;
          const ttl = cached.card.gone ? CARD_STORE.goneFreshS : CARD_STORE.freshS;
          out.set(id, { card: cached.card, at, fresh: t - at < ttl });
          return;
        }
        const object = await bucket.get(keyOf(id));
        if (!object) return;
        const card = JSON.parse(await object.text());
        if (!card || typeof card !== "object") return;
        const at = Number(object.customMetadata?.fetched_at || object.uploaded?.getTime?.() / 1000 || 0);
        const ttl = card.gone ? CARD_STORE.goneFreshS : CARD_STORE.freshS;
        out.set(id, { card, at, fresh: t - at < ttl });
        await cachePut(options.cache, options.origin, id, card, at, t);
      });
      const missing = list.filter((id) => !out.has(id));
      if (missing.length && fallback) {
        const old = await fallback.getMany(missing).catch(() => new Map());
        const moved = [...old];
        for (const [id, v] of moved) out.set(id, v);
        await pool(moved, ([id, v]) => putCard(bucket, id, v.card, v.at));
      }
      // Cache only complete batches: a missing card must not be hidden by a
      // partial batch snapshot. TTL is bounded by the earliest card expiry.
      if (out.size === list.length && options.cache?.put && options.origin && list.length) {
        try {
          const cards = {};
          let ttl = EDGE_CACHE_TTL_MAX;
          for (const id of list) {
            const value = out.get(id);
            cards[id] = { card: value.card, at: value.at };
            ttl = Math.min(ttl, edgeTtl(value.card, value.at, t));
          }
          await options.cache.put(batchCacheKey(options.origin, list), Response.json({ cards }, {
            headers: { "Cache-Control": `public, max-age=${Math.max(60, ttl)}` },
          }));
        } catch {
          // Per-card cache and R2 remain available if batch caching fails.
        }
      }
      return out;
    },
    async putMany(cards) {
      const t = now();
      const rows = Object.entries(cards || {}).filter(([id, card]) => Number(id) > 0 && card && typeof card === "object");
      const saved = await pool(rows, async ([id, card]) => {
        await putCard(bucket, id, card, t);
        await cachePut(options.cache, options.origin, Number(id), card, t, t);
        return true;
      });
      return saved.filter(Boolean).length;
    },
  };
}
