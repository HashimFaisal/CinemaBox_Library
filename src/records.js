// Compression helpers for enrichment records kept in the current runtime cache.
// No database or external persistence layer is used.

import { lz4Compress, lz4Decompress } from "./lz4.js";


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
  // Avoid compression when the encoded payload would be larger than plain JSON.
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

