// Global catalog-index snapshots. Upstash Redis is the production shared store; D1 remains only for legacy tests.
//
// The edge cache is per data center: without this copy, the first visit of a
// row in a data center that never built its index waited for a full build
// (INDEX.waitMs, up to 25 s). Complete builds are written here (at most every
// INDEX.globalRefresh per list, D1 write allowance), and a data center that
// has no index reads this copy instead of building one.
//
// store.indexDb is supplied only by legacy D1 tests; without a persistent Upstash store
// (tests without D1, KV-only deployments) every function is a no-op.

import { INDEX } from "./config.js";
import { packRecord, unpackRecord } from "./records.js";

const dbOf = (store) => (store?.indexDb && typeof store.indexDb.prepare === "function" ? store.indexDb : null);
const redisOf = (store) => (store?.persistent === true && typeof store.get === "function" && typeof store.put === "function" ? store : null);
const redisKey = (v, type, key, part = "head") => `ixglobal:v1:${listId(v, type, key)}:${part}`;
const listId = (v, type, key) => `${v}:${type}:${key}`;

// Built time (ms) of the stored copy of a list, or null.
export async function globalBuilt(store, v, type, key) {
  const redis = redisOf(store);
  if (redis) {
    const row = await redis.get(redisKey(v, type, key)).catch(() => null);
    return row && Number(row.expiresAt) > Date.now() ? Number(row.built) : null;
  }
  const db = dbOf(store);
  if (!db) return null;
  try {
    const row = await db.prepare("SELECT built, expires_at FROM catalog_index WHERE k = ?").bind(`${listId(v, type, key)}:head`).first();
    return row && Number(row.expires_at) * 1000 > Date.now() ? Number(row.built) : null;
  } catch {
    return null;
  }
}

// Writes a complete build (header + segments) in one batch and removes the
// segments of the previous build. Returns true when written.
export async function writeGlobal(store, head, segs) {
  if (!head?.complete) return false;
  const redis = redisOf(store);
  if (redis) {
    const list = listId(head.v, head.type, head.key);
    try {
      const old = await redis.get(redisKey(head.v, head.type, head.key)).catch(() => null);
      if (old && Number(old.built) >= Number(head.built)) return false;
      if (old && Number(head.built) - Number(old.built) < INDEX.globalRefresh * 1000) return false;
      const ttl = INDEX.globalTtl;
      const writes = [];
      for (let n = 0; n < segs.length; n++) writes.push(redis.put(redisKey(head.v, head.type, head.key, `seg:${n}`), { built: head.built, data: await packRecord(segs[n], "gzip") }, ttl));
      writes.push(redis.put(redisKey(head.v, head.type, head.key), { built: head.built, segments: segs.length, expiresAt: Date.now() + ttl * 1000, data: await packRecord(head, "gzip") }, ttl));
      await Promise.all(writes);
      return true;
    } catch { return false; }
  }
  const db = dbOf(store);
  if (!db) return false;
  const list = listId(head.v, head.type, head.key);
  try {
    const old = await globalBuilt(store, head.v, head.type, head.key);
    if (old && old >= head.built) return false;
    if (old && head.built - old < INDEX.globalRefresh * 1000) return false;
    const exp = Math.floor(Date.now() / 1000) + INDEX.globalTtl;
    const put = "INSERT INTO catalog_index (k, list, built, data, expires_at) VALUES (?, ?, ?, ?, ?) " +
      "ON CONFLICT (k) DO UPDATE SET list = excluded.list, built = excluded.built, data = excluded.data, expires_at = excluded.expires_at";
    const statements = [];
    for (let n = 0; n < segs.length; n++) statements.push(db.prepare(put).bind(`${list}:seg:${n}`, list, head.built, await packRecord(segs[n], "gzip"), exp));
    statements.push(db.prepare(put).bind(`${list}:head`, list, head.built, await packRecord(head, "gzip"), exp));
    statements.push(db.prepare("DELETE FROM catalog_index WHERE list = ? AND built <> ?").bind(list, head.built));
    await db.batch(statements);
    return true;
  } catch {
    return false;
  }
}

// The stored copy of a list: { head, segs } or null.
export async function readGlobal(store, v, type, key) {
  const redis = redisOf(store);
  if (redis) {
    try {
      const row = await redis.get(redisKey(v, type, key));
      if (!row || Number(row.expiresAt) <= Date.now()) return null;
      const head = await unpackRecord(row.data);
      if (!head || Number(head.built) !== Number(row.built)) return null;
      const segs = await Promise.all(Array.from({ length: Number(row.segments) || 0 }, async (_, n) => {
        const segment = await redis.get(redisKey(v, type, key, `seg:${n}`));
        if (!segment || Number(segment.built) !== Number(row.built)) return null;
        return unpackRecord(segment.data);
      }));
      if (!segs.length || segs.some((segment) => !Array.isArray(segment))) return null;
      return { head, segs };
    } catch { return null; }
  }
  const db = dbOf(store);
  if (!db) return null;
  try {
    const { results } = await db.prepare("SELECT k, built, data, expires_at FROM catalog_index WHERE list = ?").bind(listId(v, type, key)).all();
    const rows = Array.isArray(results) ? results : [];
    const headRow = rows.find((r) => String(r.k).endsWith(":head"));
    if (!headRow || Number(headRow.expires_at) * 1000 <= Date.now()) return null;
    const head = await unpackRecord(headRow.data);
    if (!head || Number(head.built) !== Number(headRow.built)) return null;
    const segs = new Array(head.segments);
    for (const r of rows) {
      const m = /:seg:(\d+)$/.exec(String(r.k));
      if (!m || Number(r.built) !== Number(head.built)) continue;
      const n = Number(m[1]);
      if (n < head.segments) segs[n] = await unpackRecord(r.data);
    }
    for (let n = 0; n < head.segments; n++) if (!Array.isArray(segs[n])) return null;
    return { head, segs };
  } catch {
    return null;
  }
}
