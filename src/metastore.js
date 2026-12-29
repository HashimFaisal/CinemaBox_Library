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
// Durations: the same as AIOMetadata (META_TTL, metaAirWindow.ts,
// metaColdStore/stability.ts, defaults):
//   fresh (answered without a refresh)          7 days
//     series with a next episode on TMDB         until it aired + 24 hours
//                                                (+ up to 1 hour jitter, at
//                                                least 5 minutes)
//     pre-release status, released < 30 days    6 hours
//     incomplete (enrichment or poster pending)  10 minutes (still building:
//                                                AIOMetadata builds in one go)
//   kept (answered while it is refreshed)
//     frozen: settled, released / ended > 2 years    180 days
//     stable: movie released > 180 days, series
//             ended with its last episode > 90 days   60 days
//     partial: not complete in Arabic, or still
//              incomplete (built again meanwhile)     14 days
//     other (recent, ongoing): not in AIOMetadata's cold store, so kept only
//             while fresh (the scheduled sync builds it again).
// The edge copy (one data center) is AIOMetadata's memory cache: 5 minutes.

import { packRecord, unpackRecord } from "./records.js";

export const META_STORE = {
  ttl: 7 * 24 * 3600,
  minTtl: 300,
  airLag: 24 * 3600,
  airJitter: 3600,
  staleStatus: 6 * 3600,
  staleStatusDays: 30,
  incomplete: 10 * 60,
  // Series whose season list was not confirmed from Iraq (seasons.js).
  unconfirmedSeasons: 24 * 3600,
  settleMovieDays: 180,
  settleSeriesDays: 90,
  frozenAgeDays: 730,
  frozen: 180 * 24 * 3600,
  stable: 60 * 24 * 3600,
  partial: 14 * 24 * 3600,
  // Longest keep, for records written before 3.8.1 (no keep of their own).
  keep: 180 * 24 * 3600,
  edge: 300,
  // Size budget of the store (D1 free plan: 500 MB a database, shared with the
  // registry, enrichment records and catalog index). As AIOMetadata
  // (META_COLD_STORE_MAX_BYTES): least recently read titles removed past it,
  // down to 90%.
  maxBytes: 250 * 1024 * 1024,
  evictTo: 0.9,
  evictBatch: 200,
};

const DAY = 86400e3;
const PRE_RELEASE = new Set(["not yet aired", "upcoming", "unreleased", "tba", "planned", "rumored", "in production", "post production", "in development", "to be determined"]);
const ENDED = new Set(["ended", "canceled", "cancelled"]);
const ARABIC = /[\u0600-\u06FF]/;

const time = (v) => {
  const t = Date.parse(v || "");
  return Number.isFinite(t) ? t : null;
};
const firstRelease = (type, meta, hints) => {
  const t = time(hints?.released) ?? time(meta?.released);
  if (t != null) return t;
  const year = Number(String(meta?.releaseInfo || meta?.year || "").slice(0, 4));
  return year ? Date.UTC(year, 0, 1) : null;
};
// Next episode: TMDB's next one, or an episode of the page dated later.
const nextAir = (meta, hints, now) => {
  let next = time(hints?.nextAir);
  if (next != null && next <= now - META_STORE.airLag * 1000) next = null;
  for (const v of meta?.videos || []) {
    const t = time(v?.released);
    if (t != null && t > now && (next == null || t < next)) next = t;
  }
  return next;
};
const lastAired = (meta, hints, now) => {
  let last = time(hints?.lastAir);
  for (const v of meta?.videos || []) {
    const t = time(v?.released);
    if (t != null && t <= now && (last == null || t > last)) last = t;
  }
  return last;
};

// Seconds a page stays fresh. random: 0..1 for the jitter (tests).
export function freshFor(type, meta, complete, now = Date.now(), hints = null, random = Math.random) {
  if (!complete) return META_STORE.incomplete;
  let ttl = META_STORE.ttl;
  if (type === "series") {
    const next = nextAir(meta, hints, now);
    if (next != null) {
      const until = Math.floor((next - now) / 1000) + META_STORE.airLag + Math.floor(random() * META_STORE.airJitter);
      ttl = Math.min(ttl, Math.max(META_STORE.minTtl, until));
    }
  }
  // Seasons found by probing only (not CinemaBox's list read in Iraq): a
  // season uploaded later may be missing, so the page is checked daily.
  if (type === "series" && hints?.seasonsConfirmed === false) ttl = Math.min(ttl, META_STORE.unconfirmedSeasons);
  const status = String(hints?.status || "").trim().toLowerCase();
  const first = firstRelease(type, meta, hints);
  if (PRE_RELEASE.has(status) && first != null && first <= now && now - first <= META_STORE.staleStatusDays * DAY) {
    ttl = Math.min(ttl, META_STORE.staleStatus);
  }
  return ttl;
}

// Cold-store tier of a page: frozen | stable | partial | hot (not settled).
export function tierOf(type, meta, complete, now = Date.now(), hints = null) {
  // Missing parts (enrichment or poster pending): answered while it is built
  // again, as AIOMetadata keeps pages missing a language for 14 days.
  if (!complete) return "partial";
  let end;
  if (type === "movie") {
    end = firstRelease(type, meta, hints);
    if (end == null || now - end < META_STORE.settleMovieDays * DAY) return "hot";
  } else {
    const status = String(hints?.status || "").trim().toLowerCase();
    if (!ENDED.has(status) || nextAir(meta, hints, now) != null) return "hot";
    // Ended series can arrive without episode dates. Fall back to the title's
    // first known release so old, settled series do not remain hot forever.
    end = lastAired(meta, hints, now) ?? firstRelease(type, meta, hints);
    if (end == null || now - end < META_STORE.settleSeriesDays * DAY) return "hot";
  }
  if (!ARABIC.test(String(meta?.name || "")) || !ARABIC.test(String(meta?.description || ""))) return "partial";
  return now - end > META_STORE.frozenAgeDays * DAY ? "frozen" : "stable";
}

// Seconds a page is kept from the time it was built (never shorter than fresh).
export function keepFor(type, meta, complete, now = Date.now(), hints = null, fresh = freshFor(type, meta, complete, now, hints)) {
  const tier = tierOf(type, meta, complete, now, hints);
  return Math.max(fresh, tier === "hot" ? 0 : META_STORE[tier]);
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

// record: { meta, publicId, v, s, complete, at, fresh, keep (ms) }
export function metaRecord({ type, meta, publicId, version, sources, complete, hints = null, now = Date.now() }) {
  const fresh = freshFor(type, meta, complete, now, hints);
  const tier = tierOf(type, meta, complete, now, hints);
  return { meta, publicId, v: version, s: sources, complete: Boolean(complete), at: now, fresh: now + fresh * 1000, keep: now + keepFor(type, meta, complete, now, hints, fresh) * 1000, tier };
}

// Until when a record may be answered (records before 3.8.1: 180 days).
export const keepUntil = (record) => Number(record?.keep) || (Number(record?.at) || 0) + META_STORE.keep * 1000;

// Records written by 3.7.3 (edge only) have no freshness: one hour.
export const freshUntil = (record) => Number(record?.fresh) || (Number(record?.at) || 0) + 3600e3;

// Parts of a page kept on their own (meta_parts), as AIOMetadata's components.
export const META_PARTS = ["extras", "links", "videos"];
const PART_FIELD = { extras: "app_extras", links: "links", videos: "videos" };

export function splitMeta(meta) {
  const core = { ...meta };
  const parts = {};
  for (const part of META_PARTS) {
    const field = PART_FIELD[part];
    if (core[field] !== undefined) {
      parts[part] = core[field];
      delete core[field];
    }
  }
  return { core, parts };
}

export function joinMeta(core, parts) {
  const meta = { ...core };
  for (const part of META_PARTS) if (parts[part] !== undefined) meta[PART_FIELD[part]] = parts[part];
  return meta;
}

function createRedisMetaStore(store) {
  const keyOf = (type, cbx) => `meta:v1:${type}:${Number(cbx)}`;
  const idsKey = (type) => `meta:v1:ids:${type}`;
  const validType = (type) => type === "movie" || type === "series";
  const decode = async (record) => {
    if (!record) return null;
    const core = await unpackRecord(record.core);
    if (!core) return null;
    const parts = {};
    for (const [name, packed] of Object.entries(record.parts || {})) {
      const value = await unpackRecord(packed);
      if (value === null) return null;
      parts[name] = value;
    }
    return { ...record, meta: joinMeta(core, parts) };
  };
  return {
    async get(type, cbx, now = Date.now(), later = null) {
      if (!validType(type)) return null;
      const key = keyOf(type, cbx);
      const stored = await store.get(key).catch(() => null);
      if (!stored || keepUntil(stored) <= now) {
        if (stored) await store.delete(key).catch(() => {});
        return null;
      }
      const record = await decode(stored);
      if (!record) return null;
      if (later && now - (Number(stored.readAt) || 0) > 86400e3) {
        const touch = store.put(key, { ...stored, readAt: now }, Math.max(60, Math.ceil((keepUntil(stored) - now) / 1000)));
        later(touch);
      }
      return record;
    },
    async put(type, cbx, record) {
      if (!validType(type) || !record?.meta || !Number.isInteger(Number(cbx)) || Number(cbx) <= 0) return false;
      try {
        const { core, parts } = splitMeta(record.meta);
        const packedCore = await packRecord(core);
        const packedParts = {};
        for (const [name, value] of Object.entries(parts)) packedParts[name] = await packRecord(value);
        const stored = {
          publicId: record.publicId, v: record.v, s: record.s || "", complete: Boolean(record.complete),
          at: Number(record.at) || Date.now(), fresh: freshUntil(record), keep: keepUntil(record),
          tier: record.tier || "hot", core: packedCore, parts: packedParts, readAt: Date.now(),
        };
        const ttl = Math.max(60, Math.ceil((keepUntil(stored) - Date.now()) / 1000));
        await store.put(keyOf(type, cbx), stored, ttl);
        if (typeof store.addToSet === "function") await store.addToSet(idsKey(type), Number(cbx));
        return true;
      } catch { return false; }
    },
    async needs(type, ids, now = Date.now(), version = null) {
      if (!validType(type)) return [];
      const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      const records = await Promise.all(list.map((id) => store.get(keyOf(type, id)).catch(() => null)));
      const out = [];
      list.forEach((cbx, i) => {
        const record = records[i];
        if (!record || keepUntil(record) <= now) out.push({ cbx, why: "missing" });
        else if (freshUntil(record) <= now) out.push({ cbx, why: "stale" });
        else if (version && String(record.v) !== String(version)) out.push({ cbx, why: "version" });
      });
      return out;
    },
    async drop(type, cbx) {
      if (validType(type)) await store.delete(keyOf(type, cbx)).catch(() => {});
    },
    async upkeep(now = Date.now(), maxBytes = META_STORE.maxBytes) {
      let bytes = 0, expired = 0, evicted = 0;
      const rows = [];
      for (const type of ["movie", "series"]) {
        const ids = typeof store.getSet === "function" ? await store.getSet(idsKey(type)) : [];
        for (const raw of ids) {
          const cbx = Number(raw);
          if (!Number.isInteger(cbx) || cbx <= 0) continue;
          const key = keyOf(type, cbx);
          const record = await store.get(key).catch(() => null);
          if (!record || keepUntil(record) <= now) {
            await store.delete(key).catch(() => {});
            if (typeof store.removeFromSet === "function") await store.removeFromSet(idsKey(type), cbx);
            expired++;
            continue;
          }
          const size = JSON.stringify(record).length;
          bytes += size;
          rows.push({ type, cbx, key, size, readAt: Number(record.readAt) || Number(record.at) || 0 });
        }
      }
      const target = Math.floor(maxBytes * META_STORE.evictTo);
      rows.sort((a, b) => a.readAt - b.readAt);
      while (bytes > maxBytes && rows.length) {
        const row = rows.shift();
        await store.delete(row.key).catch(() => {});
        if (typeof store.removeFromSet === "function") await store.removeFromSet(idsKey(row.type), row.cbx);
        bytes -= row.size;
        evicted++;
        if (bytes <= target) break;
      }
      return { expired, evicted, bytes, maxBytes };
    },
    async status() {
      const out = {};
      for (const type of ["movie", "series"]) {
        const ids = typeof store.getSet === "function" ? await store.getSet(idsKey(type)) : [];
        const t = out[type] = { stored: 0, complete: 0, fresh: 0, bytes: 0, tiers: {} };
        for (const raw of ids) {
          const record = await store.get(keyOf(type, raw)).catch(() => null);
          if (!record || keepUntil(record) <= Date.now()) continue;
          t.stored++;
          if (record.complete) t.complete++;
          if (freshUntil(record) > Date.now()) t.fresh++;
          t.bytes += JSON.stringify(record).length;
          const tier = String(record.tier || "hot");
          t.tiers[tier] = (t.tiers[tier] || 0) + 1;
        }
      }
      return out;
    },
  };
}

export function createMetaStore(db) {
  // Shared Upstash Redis is the production cold store; D1 remains only as a legacy test adapter.\n  if (db && typeof db.get === "function" && typeof db.put === "function") return createRedisMetaStore(db);\n  if (!db || typeof db.prepare !== "function") return null;
  const unpackParts = async (rows) => {
    const parts = {};
    for (const r of rows || []) {
      const value = await unpackRecord(r.data);
      if (value === null) return null;
      parts[r.part] = value;
    }
    return parts;
  };
  return {
    // later(promise): runs the read time update after the answer (waitUntil).
    async get(type, cbx, now = Date.now(), later = null) {
      try {
        const [head, rest] = await db.batch([
          db.prepare("SELECT public_id, v, sources, complete, data, built_at, fresh_until, expires_at, tier, read_at FROM meta_store WHERE type = ? AND cbx = ?").bind(type, Number(cbx)),
          db.prepare("SELECT part, data FROM meta_parts WHERE type = ? AND cbx = ?").bind(type, Number(cbx)),
        ]);
        const row = head?.results?.[0];
        if (!row) return null;
        if (Number(row.expires_at) * 1000 <= now) {
          const id = Number(cbx);
          const expiredAt = Math.floor(now / 1000);
          // Delete parts first, but only while the parent is still expired.
          // The predicate also protects a row refreshed between the initial
          // read and this cleanup batch.
          try {
            await db.batch([
              db.prepare(
                "DELETE FROM meta_parts WHERE type = ? AND cbx = ? AND EXISTS (SELECT 1 FROM meta_store WHERE type = ? AND cbx = ? AND expires_at <= ?)",
              ).bind(type, id, type, id, expiredAt),
              db.prepare("DELETE FROM meta_store WHERE type = ? AND cbx = ? AND expires_at <= ?").bind(type, id, expiredAt),
            ]);
          } catch {
            // Upkeep remains the fallback if read-time cleanup is unavailable.
          }
          return null;
        }
        const core = await unpackRecord(row.data);
        const parts = await unpackParts(rest?.results);
        if (!core || !parts) return null;
        const s = Math.floor(now / 1000);
        if (Number(row.read_at) < s - 86400) {
          const touch = db.prepare("UPDATE meta_store SET read_at = ? WHERE type = ? AND cbx = ?").bind(s, type, Number(cbx)).run().catch(() => {});
          if (later) later(touch);
          else await touch;
        }
        return {
          meta: joinMeta(core, parts), publicId: row.public_id, v: row.v, s: row.sources, complete: Boolean(row.complete),
          at: Number(row.built_at) * 1000, fresh: Number(row.fresh_until) * 1000, keep: Number(row.expires_at) * 1000, tier: row.tier,
        };
      } catch {
        return null;
      }
    },
    async put(type, cbx, record) {
      try {
        const at = Math.floor((Number(record.at) || Date.now()) / 1000);
        const { core, parts } = splitMeta(record.meta);
        const packed = await packRecord(core);
        const packedParts = [];
        for (const part of META_PARTS) if (parts[part] !== undefined) packedParts.push([part, await packRecord(parts[part])]);
        const bytes = packed.length + packedParts.reduce((n, [, d]) => n + d.length, 0);
        const id = Number(cbx);
        await db.batch([
          db.prepare(
            "INSERT INTO meta_store (type, cbx, public_id, v, sources, complete, data, built_at, fresh_until, expires_at, tier, bytes, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
              "ON CONFLICT (type, cbx) DO UPDATE SET public_id = excluded.public_id, v = excluded.v, sources = excluded.sources, complete = excluded.complete, " +
              "data = excluded.data, built_at = excluded.built_at, fresh_until = excluded.fresh_until, expires_at = excluded.expires_at, tier = excluded.tier, bytes = excluded.bytes, " +
              "read_at = MAX(meta_store.read_at, excluded.read_at)",
          ).bind(type, id, String(record.publicId), String(record.v), String(record.s || ""), record.complete ? 1 : 0, packed, at, Math.floor(freshUntil(record) / 1000), Math.floor(keepUntil(record) / 1000), String(record.tier || "hot"), bytes, at),
          db.prepare("DELETE FROM meta_parts WHERE type = ? AND cbx = ?").bind(type, id),
          ...packedParts.map(([part, data]) => db.prepare("INSERT INTO meta_parts (type, cbx, part, data) VALUES (?, ?, ?, ?)").bind(type, id, part, data)),
        ]);
        return true;
      } catch {
        return false;
      }
    },
    // Titles among ids whose page is missing or due for a refresh (the sync):
    // [{ cbx, why: "missing" | "stale" | "version" }] in the order of ids.
    // version: the running addon version. A page built by another version is
    // built again too, so a fix reaches every stored page with the next sync
    // instead of waiting for someone to open each title.
    async needs(type, ids, now = Date.now(), version = null) {
      const list = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      if (!list.length) return [];
      const known = new Map();
      for (let i = 0; i < list.length; i += 90) {
        const part = list.slice(i, i + 90);
        const { results } = await db
          .prepare(`SELECT cbx, v, fresh_until, expires_at FROM meta_store WHERE type = ? AND cbx IN (${part.map(() => "?").join(",")})`)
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
        else if (version && String(r.v) !== String(version)) out.push({ cbx, why: "version" });
      }
      return out;
    },
    // A page that must be built again before it is answered (new seasons).
    async drop(type, cbx) {
      try {
        await db.batch([
          db.prepare("DELETE FROM meta_store WHERE type = ? AND cbx = ?").bind(type, Number(cbx)),
          db.prepare("DELETE FROM meta_parts WHERE type = ? AND cbx = ?").bind(type, Number(cbx)),
        ]);
      } catch {
        // ignore
      }
    },
    // Upkeep (after every sync run), as AIOMetadata's sweep + evictIfNeeded:
    // expired pages removed, then, past maxBytes, the least recently read
    // titles until the store is back to 90% of it. Whole titles (page + parts).
    async upkeep(now = Date.now(), maxBytes = META_STORE.maxBytes) {
      const s = Math.floor(now / 1000);
      // Parts of the pages removed here only (a NOT EXISTS sweep of the whole
      // meta_parts table read 560,000 D1 rows a day).
      const partsOf = (rows) => rows.map((r) => db.prepare("DELETE FROM meta_parts WHERE type = ? AND cbx = ?").bind(r.type, r.cbx));
      const expired = await db.prepare("DELETE FROM meta_store WHERE expires_at <= ? RETURNING type, cbx").bind(s).all();
      const gone = expired?.results || [];
      for (let i = 0; i < gone.length; i += 50) await db.batch(partsOf(gone.slice(i, i + 50)));
      let bytes = Number((await db.prepare("SELECT COALESCE(SUM(bytes), 0) AS b FROM meta_store").first())?.b) || 0;
      let evicted = 0;
      const target = Math.floor(maxBytes * META_STORE.evictTo);
      while (bytes > maxBytes || (evicted && bytes > target)) {
        const { results } = await db
          .prepare("SELECT type, cbx, bytes FROM meta_store ORDER BY CASE WHEN read_at > 0 THEN read_at ELSE built_at END ASC LIMIT ?")
          .bind(META_STORE.evictBatch)
          .all();
        if (!results?.length) break;
        const out = [];
        for (const r of results) {
          if (bytes <= target) break;
          out.push(r);
          bytes -= Number(r.bytes) || 0;
        }
        if (!out.length) break;
        await db.batch(out.map((r) => db.prepare("DELETE FROM meta_store WHERE type = ? AND cbx = ?").bind(r.type, r.cbx)).concat(partsOf(out)));
        evicted += out.length;
      }
      return { expired: gone.length, evicted, bytes, maxBytes };
    },
    async status() {
      try {
        const { results } = await db
          .prepare("SELECT type, tier, COUNT(*) AS n, SUM(complete) AS complete, SUM(CASE WHEN fresh_until > ? THEN 1 ELSE 0 END) AS fresh, COALESCE(SUM(bytes), 0) AS bytes FROM meta_store GROUP BY type, tier")
          .bind(Math.floor(Date.now() / 1000))
          .all();
        const out = {};
        for (const r of results || []) {
          const t = (out[r.type] ||= { stored: 0, complete: 0, fresh: 0, bytes: 0, tiers: {} });
          t.stored += Number(r.n);
          t.complete += Number(r.complete);
          t.fresh += Number(r.fresh);
          t.bytes += Number(r.bytes);
          t.tiers[r.tier] = Number(r.n);
        }
        return out;
      } catch {
        return null;
      }
    },
  };
}
