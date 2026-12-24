// R2-backed global card store. Card payloads live outside D1; D1 remains the
// identity/index database. Objects are immutable JSON snapshots per CinemaBox ID.
import { CARD_STORE } from "./config.js";

const now = () => Math.floor(Date.now() / 1000);
const keyOf = (id) => `cards/${id}.json`;
const CONCURRENCY = 12;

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

export function createCardStore(bucket) {
  if (!bucket || typeof bucket.get !== "function" || typeof bucket.put !== "function") return null;
  return {
    async getMany(ids) {
      const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      const out = new Map();
      const t = now();
      await pool(list, async (id) => {
        const object = await bucket.get(keyOf(id));
        if (!object) return;
        const card = JSON.parse(await object.text());
        if (!card || typeof card !== "object") return;
        const at = Number(object.customMetadata?.fetched_at || object.uploaded?.getTime?.() / 1000 || 0);
        const ttl = card.gone ? CARD_STORE.goneFreshS : CARD_STORE.freshS;
        out.set(id, { card, at, fresh: t - at < ttl });
      });
      return out;
    },
    async putMany(cards) {
      const t = now();
      const rows = Object.entries(cards || {}).filter(([id, card]) => Number(id) > 0 && card && typeof card === "object");
      const saved = await pool(rows, async ([id, card]) => { await bucket.put(keyOf(Number(id)), JSON.stringify(card), {
        httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "public, max-age=300" },
        customMetadata: { fetched_at: String(t) },
      }); return true; });
      return saved.filter(Boolean).length;
    },
  };
}
