// Enrichment records in D1 (migrations/0004_enrich_records.sql).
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
// recordStore(store, db) wraps the addon store: enrichment record keys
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

// No database wrapper in direct API mode: enrichment records use the
// same disposable per-runtime memory cache as every other record.
export function recordStore(store) {
  return store;
}

export const isRecordKey = (key) => RECORD_KEY.test(key);
