// LZ4 block format (https://github.com/lz4/lz4/blob/dev/doc/lz4_Block_format.md),
// 3.8.1. AIOMetadata compresses its cache and cold store with lz4 (lz4-napi,
// native Node); this implementation is portable across Node runtimes and avoids native modules.
// format in plain JavaScript, with no dependency. Decoding is byte copies only.

const MIN_MATCH = 4;
const LAST_LITERALS = 5;
const MF_LIMIT = 12;
const MAX_OFFSET = 65535;
const HASH_BITS = 16;

function writeLength(out, op, n) {
  while (n >= 255) {
    out[op++] = 255;
    n -= 255;
  }
  out[op++] = n;
  return op;
}

export function lz4Compress(src) {
  const n = src.length;
  const out = new Uint8Array(n + Math.ceil(n / 255) + 16);
  let op = 0;
  let anchor = 0;
  if (n >= MF_LIMIT + 1) {
    const table = new Int32Array(1 << HASH_BITS).fill(-1);
    const limit = n - MF_LIMIT;
    const matchLimit = n - LAST_LITERALS;
    let ip = 0;
    while (ip < limit) {
      const seq = src[ip] | (src[ip + 1] << 8) | (src[ip + 2] << 16) | (src[ip + 3] << 24);
      const h = Math.imul(seq, 2654435761) >>> (32 - HASH_BITS);
      const ref = table[h];
      table[h] = ip;
      if (ref < 0 || ip - ref > MAX_OFFSET || src[ref] !== src[ip] || src[ref + 1] !== src[ip + 1] || src[ref + 2] !== src[ip + 2] || src[ref + 3] !== src[ip + 3]) {
        ip++;
        continue;
      }
      let len = MIN_MATCH;
      while (ip + len < matchLimit && src[ref + len] === src[ip + len]) len++;
      const lit = ip - anchor;
      const tokenPos = op++;
      if (lit >= 15) op = writeLength(out, op, lit - 15);
      out.set(src.subarray(anchor, ip), op);
      op += lit;
      const offset = ip - ref;
      out[op++] = offset & 255;
      out[op++] = offset >>> 8;
      const ml = len - MIN_MATCH;
      if (ml >= 15) op = writeLength(out, op, ml - 15);
      out[tokenPos] = ((lit >= 15 ? 15 : lit) << 4) | (ml >= 15 ? 15 : ml);
      ip += len;
      anchor = ip;
    }
  }
  const lit = n - anchor;
  const tokenPos = op++;
  if (lit >= 15) op = writeLength(out, op, lit - 15);
  out[tokenPos] = (lit >= 15 ? 15 : lit) << 4;
  out.set(src.subarray(anchor), op);
  op += lit;
  return out.slice(0, op);
}

// size: length of the original bytes (stored with the block).
export function lz4Decompress(src, size) {
  const out = new Uint8Array(size);
  let ip = 0;
  let op = 0;
  const end = src.length;
  while (ip < end) {
    const token = src[ip++];
    let lit = token >>> 4;
    if (lit === 15) {
      let b;
      do {
        b = src[ip++];
        lit += b;
      } while (b === 255 && ip < end);
    }
    if (ip + lit > end || op + lit > size) throw new Error("lz4_corrupt");
    out.set(src.subarray(ip, ip + lit), op);
    ip += lit;
    op += lit;
    if (ip >= end) break;
    const offset = src[ip] | (src[ip + 1] << 8);
    ip += 2;
    let ml = token & 15;
    if (ml === 15) {
      let b;
      do {
        b = src[ip++];
        ml += b;
      } while (b === 255 && ip < end);
    }
    ml += MIN_MATCH;
    if (!offset || offset > op || op + ml > size) throw new Error("lz4_corrupt");
    let m = op - offset;
    if (offset >= ml) {
      out.copyWithin(op, m, m + ml);
      op += ml;
    } else {
      for (let i = 0; i < ml; i++) out[op++] = out[m++];
    }
  }
  if (op !== size) throw new Error("lz4_corrupt");
  return out;
}
