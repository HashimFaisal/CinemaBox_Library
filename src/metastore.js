// Global meta store (migrations/0006_meta_store.sql), 3.8.0.
//
// Why: building a title page asks CinemaBox for its details (3 to 10 seconds
// each), and for a series its seasons and episodes too. AIOMetadata answers
// title pages from a layered cache (Redis, then a cold store on disk, shared by
// every user) and refreshes them after the answer. Here the edge cache of each
// data center is the fast layer and D1 the global cold store: a page built
// once (first open anywhere, or the scheduled sync) is answered at once by
// every data center, across deploys. CinemaBox is only asked again to refresh
// a page, after the answer (stale-while-revalidate).
//
// Freshness by title (how long a page is answered without a refresh):
//   incomplete (enrichment or poster pending)   10 minutes
//   series with an episode in the last 120 days  6 hours (new episodes)
//   other series                                  7 days
//   movie of this year or the last one            3 days
//   older movie                                  30 days
// A stored page is kept (answered while it is refreshed) for 180 days.

import { packRecord, unpackRecord } from "./records.js";

export const META_STORE = {
  incomplete: 10 * 60,
  seriesRecent: 6 * 3600,
  seriesRecentDays: 120,
  series: 7 * 24 * 3600,
  movieRecent: 3 * 24 * 3600,
  movie: 30 * 24 * 3600,
  keep: 180 * 24 * 3600,
  // Edge copy (one data center): short, so a page refreshed elsewhere (D1)
  // replaces the local copy soon.
  edge: 6 * 3600,
};

const DAY = 86400e3;

// Seconds a page stays fresh.
export function freshFor(type, meta, complete, now = Date.now()) {
  if (!complete) return META_STORE.incomplete;
  if (type === "series") {
    const recent = (meta?.videos || []).some((v) => {
      const t = Date.parse(v?.released || "");
      return Number.isFinite(t) && (t > now || now - t < META_STORE.seriesRecentDays * DAY);
    });
    return recent ? META_STORE.seriesRecent : META_STORE.series;
  }
  const year = Number(String(meta?.releaseInfo || meta?.year || "").slice(0, 4)) || Number(new Date(Date.parse(meta?.released || "")).getUTCFullYear());
  const thisYear = new Date(now).getUTCFullYear();
  return !year || year >= thisYear - 1 ? META_STORE.movieRecent : META_STORE.movie;
}

// The same page under another id of the title (cbx_N <-> tt... <-> tmdb:N):
// meta.id, the default video and every episode id ({id}:{season}:{episode}).
export function retarget(meta, from, to) {
  if (!meta || !from || !to || from === to) return meta;
  const out = { ...meta, id: to };
  if (out.behaviorHints?.defaultVideoId === from) out.behaviorHints = { ...out.behaviorHints, defaultVideoId: to };
  if (Array.isArray(out.videos)) {
    const prefix = `${from}:`;
    out.videos = out.videos.map((v) => (typeof v?.id === "string" && v.id.startsWith(prefix) ? { ...v, id: `${to}:${v.id.slice(prefix.length)}` } : v));
  }
  return out;
}

// record: { meta, publicId, v, s, complete, at (ms), fresh (ms) }
export function metaRecord({ type, meta, publicId, version, sources, complete, now = Date.now() }) {
  return { meta, publicId, v: version, s: sources, complete: Boolean(complete), at: now, fresh: now + freshFor(type, meta, complete, now) * 1000 };
}

// Records written by 3.7.3 (edge only) have no freshness: one hour.
export const freshUntil = (record) => Number(record?.fresh) || (Number(record?.at) || 0) + 3600e3;

export function createMetaStore(db) {
  if (!db || typeof db.prepare !== "function") return null;
  return {
    async get(type, cbx, now = Date.now()) {
      try {
        const row = await db
          .prepare("SELECT public_id, v, sources, complete, data, built_at, fresh_until, expires_at FROM meta_store WHERE type = ? AND cbx = ?")
          .bind(type, Number(cbx))
          .first();
        if (!row || Number(row.expires_at) * 1000 <= now) return null;
        const meta = await unpackRecord(row.data);
        if (!meta) return null;
        return { meta, publicId: row.public_id, v: row.v, s: row.sources, complete: Boolean(row.complete), at: Number(row.built_at) * 1000, fresh: Number(row.fresh_until) * 1000 };
      } catch {
        return null;
      }
    },
    async put(type, cbx, record) {
      try {
        const at = Math.floor((Number(record.at) || Date.now()) / 1000);
        await db
          .prepare(
            "INSERT INTO meta_store (type, cbx, public_id, v, sources, complete, data, built_at, fresh_until, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
              "ON CONFLICT (type, cbx) DO UPDATE SET public_id = excluded.public_id, v = excluded.v, sources = excluded.sources, complete = excluded.complete, " +
              "data = excluded.data, built_at = excluded.built_at, fresh_until = excluded.fresh_until, expires_at = excluded.expires_at",
          )
          .bind(type, Number(cbx), String(record.publicId), String(record.v), String(record.s || ""), record.complete ? 1 : 0, await packRecord(record.meta), at, Math.floor(freshUntil(record) / 1000), at + META_STORE.keep)
          .run();
        return true;
      } catch {
        return false;
      }
    },
    // Titles among ids whose page is missing or due for a refresh (the sync):
    // [{ cbx, why: "missing" | "stale" }] in the order of ids.
    async needs(type, ids, now = Date.now()) {
      const list = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      if (!list.length) return [];
      const known = new Map();
      for (let i = 0; i < list.length; i += 90) {
        const part = list.slice(i, i + 90);
        const { results } = await db
          .prepare(`SELECT cbx, fresh_until, expires_at FROM meta_store WHERE type = ? AND cbx IN (${part.map(() => "?").join(",")})`)
          .bind(type, ...part)
          .all();
        for (const r of results || []) known.set(Number(r.cbx), r);
      }
      const s = Math.floor(now / 1000);
      const out = [];
      for (const cbx of list) {
        const r = known.get(cbx);
        if (!r || Number(r.expires_at) <= s) out.push({ cbx, why: "missing" });
        else if (Number(r.fresh_until) <= s) out.push({ cbx, why: "stale" });
      }
      return out;
    },
    // A page that must be built again before it is answered (new seasons).
    async drop(type, cbx) {
      try {
        await db.prepare("DELETE FROM meta_store WHERE type = ? AND cbx = ?").bind(type, Number(cbx)).run();
      } catch {
        // ignore
      }
    },
    async status() {
      try {
        const { results } = await db
          .prepare("SELECT type, COUNT(*) AS n, SUM(complete) AS complete, SUM(CASE WHEN fresh_until > ? THEN 1 ELSE 0 END) AS fresh FROM meta_store GROUP BY type")
          .bind(Math.floor(Date.now() / 1000))
          .all();
        return Object.fromEntries((results || []).map((r) => [r.type, { stored: Number(r.n), complete: Number(r.complete), fresh: Number(r.fresh) }]));
      } catch {
        return null;
      }
    },
  };
}
