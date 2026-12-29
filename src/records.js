// Enrichment records. Upstash Redis is the production shared store; the D1 adapter is retained only for legacy tests.
//
// Why: the enrichment record of a title (enrich.js: TMDB / OMDb cast, crew,
// person ids and photos, companies...) used to live in KV and in the edge cache
// of one data center. KV allows 1000 writes a day on the free plan and the
// backfill (registry-backfill.yml) wrote to the edge cache of the GitHub runner's
// data center only, so most titles opened for the first time in Iraq had no
// record yet: Nuvio received the CinemaBox cast (names and photos, no TMDB
// person ids) and the actor pages had nothing to open. D1 is global: a record
// stored once (backfill or first open) is read by every data center.
//
// recordStore(store, db) wraps the addon store only when a legacy test injects D1: enrichment record keys
// (enrich.js enrichKey "x1:{type}:{id}") are read from the edge cache, then D1,
// then the previous store (KV records written before 3.5.0); they are written to
// the edge cache and D1 (not KV). Every other key goes to the store unchanged.
// Without D1 (tests, KV-only deployments) the store is returned as it is.

import { lz4Compress, lz4Decompress } from "./lz4.js";
import { storeParts } from "./store.js";

const RECORD_KEY = /^x1:(movie|series):(\d+)$/;
// Edge copy of a D1 record: short, so a record updated in D1 (backfill in
// another data center) replaces the local copy within hours.
const EDGE_TTL = 6 * 3600;

const toBase64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function streamBytes(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Stored payloads, self-describing (every format stays readable, no
// migration): as AIOMetadata's cacheCodec.ts, JSON under 2 KB is stored as it
// is and larger JSON lz4-compressed ("l:{bytes}:{base64}"). "gzip" (the catalog
// index segments, large lists where the ratio matters more) gives "g:{base64}".
export const COMPRESSION_MIN_BYTES = 2 * 1024;

export async function packRecord(record, codec = "lz4") {
  const text = JSON.stringify(record);
  const json = new TextEncoder().encode(text);
  if (codec === "gzip") return `g:${toBase64(await streamBytes(json, new CompressionStream("gzip")))}`;
  if (json.length < COMPRESSION_MIN_BYTES) return text;
  // D1 keeps text: base64 adds a third, so a payload lz4 barely shrinks (short
  // Arabic text) is kept plain when that is smaller.
  const packed = `l:${json.length}:${toBase64(lz4Compress(json))}`;
  return packed.length < json.length ? packed : text;
}

export async function unpackRecord(text) {
  if (typeof text !== "string") return null;
  try {
    if (text.startsWith("l:")) {
      const sep = text.indexOf(":", 2);
      return JSON.parse(new TextDecoder().decode(lz4Decompress(fromBase64(text.slice(sep + 1)), Number(text.slice(2, sep)))));
    }
    if (text.startsWith("g:")) return JSON.parse(new TextDecoder().decode(await streamBytes(fromBase64(text.slice(2)), new DecompressionStream("gzip"))));
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function recordStore(store, db) {
  if (!db || typeof db.prepare !== "function") return store;
  return { ...recordLayer(store, db), indexDb: db };
}

function recordLayer(store, db) {
  const { edge } = storeParts(store);
  const local = edge && edge !== store ? edge : null;
  return {
    ...store,
    kind: `${store.kind || "store"}+d1`,
    records: "d1",
    edge: store.edge || (store.kv ? undefined : store),
    kv: store.kv,
    async get(key) {
      const m = RECORD_KEY.exec(key);
      if (!m) return store.get(key);
      if (local) {
        const hit = await local.get(key);
        if (hit) return hit;
      }
      try {
        const row = await db.prepare("SELECT data, expires_at FROM enrich_records WHERE type = ? AND cbx = ?").bind(m[1], Number(m[2])).first();
        if (row && Number(row.expires_at) * 1000 > Date.now()) {
          const record = await unpackRecord(row.data);
          if (record) {
            if (local) await local.put(key, record, Math.min(EDGE_TTL, Number(row.expires_at) - Math.floor(Date.now() / 1000)));
            return record;
          }
        }
      } catch {
        // D1 unavailable (or table not migrated yet): previous store below.
      }
      // Records written before D1 held them (KV).
      return store.get(key);
    },
    async put(key, value, ttl) {
      const m = RECORD_KEY.exec(key);
      if (!m) return store.put(key, value, ttl);
      const life = Math.max(60, Number(ttl) || 86400);
      try {
        const now = Math.floor(Date.now() / 1000);
        await db
          .prepare(
            "INSERT INTO enrich_records (type, cbx, v, none, data, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
              "ON CONFLICT (type, cbx) DO UPDATE SET v = excluded.v, none = excluded.none, data = excluded.data, updated_at = excluded.updated_at, expires_at = excluded.expires_at",
          )
          .bind(m[1], Number(m[2]), Number(value?.v) || 0, value?.none ? 1 : 0, await packRecord(value), now, now + life)
          .run();
      } catch {
        // D1 unavailable: keep the record in the previous store instead.
        return store.put(key, value, ttl);
      }
      if (local) await local.put(key, value, Math.min(EDGE_TTL, life));
      else if (store.kind !== "kv") await store.put(key, value, ttl);
    },
  };
}

export const isRecordKey = (key) => RECORD_KEY.test(key);
