// Shared catalog-card store (3.38.0). Upstash Redis is used in production; D1 is retained only for tests.
//
// The global, permanent copy of the catalog cards (cards.js cardFromDetails).
// A card read once from CinemaBox is answered from here by every data center;
// a card older than CARD_STORE.freshS is still answered, and read again from
// CinemaBox after the answer (stale-while-revalidate), so a catalog page never
// waits for CinemaBox for a title it has seen before.
//
// Without D1 (tests, local runs) createCardStore returns null and the edge
// cache of the card batches stays the only copy.

import { CARD_STORE } from "./config.js";

const now = () => Math.floor(Date.now() / 1000);
// D1 binds at most 100 parameters per statement.
const READ_CHUNK = 90;

const SAVE_SQL =
  "INSERT INTO card_store (cbx, data, fetched_at) VALUES (?1, ?2, ?3) " +
  "ON CONFLICT (cbx) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at";

export function createCardStore(db) {
  // Redis-backed card records are shared by every Vercel instance. The card
  // payload is permanent; freshness only controls stale-while-revalidate.
  if (db && typeof db.get === "function" && typeof db.put === "function") {
    return {
      async getMany(ids) {
        const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
        const out = new Map();
        const t = now();
        await Promise.all(list.map(async (id) => {
          const kept = await db.get(`card:v1:${id}`).catch(() => null);
          if (!kept?.card || typeof kept.card !== "object") return;
          const at = Number(kept.at) || 0;
          const ttl = kept.card.gone ? CARD_STORE.goneFreshS : CARD_STORE.freshS;
          out.set(id, { card: kept.card, at, fresh: t - at < ttl });
        }));
        return out;
      },
      async putMany(cards) {
        const t = now();
        const rows = Object.entries(cards || {}).filter(([id, card]) => Number(id) > 0 && card && typeof card === "object");
        await Promise.all(rows.map(([id, card]) => db.put(`card:v1:${Number(id)}`, { card, at: t })));
        return rows.length;
      },
    };
  }
  if (!db || typeof db.prepare !== "function") return null;
  return {
    // Map(id -> { card, at, fresh })
    async getMany(ids) {
      const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      const out = new Map();
      const t = now();
      for (let i = 0; i < list.length; i += READ_CHUNK) {
        const part = list.slice(i, i + READ_CHUNK);
        const rows = await db.prepare(`SELECT cbx, data, fetched_at FROM card_store WHERE cbx IN (${part.map((_, j) => `?${j + 1}`).join(",")})`).bind(...part).all();
        for (const r of rows?.results || []) {
          let card = null;
          try { card = JSON.parse(r.data); } catch { card = null; }
          if (!card || typeof card !== "object") continue;
          const at = Number(r.fetched_at) || 0;
          const ttl = card.gone ? CARD_STORE.goneFreshS : CARD_STORE.freshS;
          out.set(Number(r.cbx), { card, at, fresh: t - at < ttl });
        }
      }
      return out;
    },
    // cards: { id: card } as read from CinemaBox now.
    async putMany(cards) {
      const t = now();
      const rows = Object.entries(cards || {}).filter(([id, c]) => Number(id) > 0 && c && typeof c === "object");
      if (!rows.length) return 0;
      await db.batch(rows.map(([id, c]) => db.prepare(SAVE_SQL).bind(Number(id), JSON.stringify(c), t)));
      return rows.length;
    },
  };
}
