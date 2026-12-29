// Identity registry: the single source of the universal id of every CinemaBox
// title (tt..., tmdb:..., or cbx_...). Every place that publishes or resolves
// an id (catalog cards, meta, /_cbx/links, /_cbx/xref for the CinemaBox
// plugin, people pages, season reports) goes through this module.
//
// The CinemaBox data itself (details, seasons, episodes, cast) is not stored
// here; it keeps coming from CinemaBox. The registry only answers:
//   owned(type, cbx)      -> ids the title publishes ({ imdb?, tmdb? }, {} = none)
//   resolve(scheme, ext)  -> CinemaBox title that owns an external id
//   resolveMany(items)    -> resolve() of several ids in one round trip
//   publish(...)          -> records the verified link of a title (atomic)
//
// Backends:
//   Legacy D1 adapter (tests only; Vercel production does not bind a D1 database)
//     One transaction per publish (D1 batch). The published ids are derived on
//     read from the title row and the ownership table, so a title can never
//     publish an id it does not own, and an original that takes an id over
//     from a dubbed copy removes it from the copy in the same transaction.
//     Until the KV data is imported (registry_state.migrated = 1) titles the
//     registry does not know yet are read from the legacy store keys.
//   store (no D1 binding: tests, local runs, or before D1 is set up)
//     The store keys used since 3.0.0 (xref:*, idlink:*), unchanged behavior.
//
// Ownership rule (both backends): an external id keeps its owner unless the
// new claimant is the same title, the owner is of another type, or the owner
// has a higher copy rank (ids.js copyRank: 0 original, 1 Arabic-only title of
// a non-Arabic work, 2 dubbed copy) than the claimant.

import { ENRICH } from "./config.js";
import { claimXref, linkKey, rankOf, tmdbKind } from "./ids.js";

export const imdbXrefKey = (imdbId) => `xref:imdb:${imdbId}`;
export const tmdbXrefKey = (kind, id) => `xref:tmdb:${kind}:${id}`;

const TYPES = new Set(["movie", "series"]);
const keyOf = (type, cbx) => `${type}:${cbx}`;
const tmdbScheme = (type) => `tmdb:${tmdbKind(type)}`;
const validImdb = (v) => (typeof v === "string" && /^tt\d{5,}$/.test(v) ? v : null);
const validTmdb = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

// Ids a title publishes, from the ids of its link and the ids it owns.
// Same rule as 3.0.0: with an IMDb id the title publishes only when it owns
// it (a dubbed copy whose IMDb id belongs to the original publishes nothing,
// Nuvio would turn its TMDB id into the same IMDb id).
export function ownedIds({ imdb = null, tmdb = null, ownsImdb = false, ownsTmdb = false }) {
  if (imdb) return ownsImdb ? { imdb, ...(ownsTmdb && tmdb ? { tmdb } : {}) } : {};
  return ownsTmdb && tmdb ? { tmdb } : {};
}

// Link summary of an enrichment record (enrich.js), as stored in the registry.
// A record linked on OMDb only (no TMDB id) is linked by its IMDb id.
export function linkOf(record) {
  if (!record || record.none || (!validTmdb(record.ids?.tmdb) && !validImdb(record.ids?.imdb))) {
    return { status: "none", imdb: null, tmdb: null, method: null, reason: record?.reason || null, evidence: null, linker: Number(record?.linker) || 1 };
  }
  return {
    status: "linked",
    imdb: validImdb(record.ids.imdb),
    tmdb: validTmdb(record.ids.tmdb),
    method: record.link?.method || null,
    reason: null,
    evidence: record.link?.evidence ?? null,
    linker: Number(record.linker) || Number(record.link?.evidence?.linker) || 1,
  };
}

// ---- legacy store backend ---------------------------------------------------

const posterKey = (tt) => `bp1:${tt}`;
// KV of a layered store, a KV store, or the in-memory store of tests.
const posterKv = (store) => store?.kv || (store?.persistent || store?.kind === "kv" || store?.kind === "memory" ? store : null);

export function storeRegistry(store) {
  const reg = {
    kind: "store",
    async owned(type, cbx) {
      const link = await store.get(linkKey(type, cbx)).catch(() => null);
      return link && typeof link === "object" ? link : null;
    },
    async ownedMany(keys) {
      const links = new Map();
      await Promise.all(
        keys.map(async ([type, cbx]) => {
          const link = await reg.owned(type, cbx);
          if (link) links.set(keyOf(type, cbx), link);
        }),
      );
      return { links, stale: new Set() };
    },
    async resolve(scheme, ext, type = null) {
      const key = scheme === "imdb" ? imdbXrefKey(ext) : tmdbXrefKey(tmdbKind(type), ext);
      const ref = await store.get(key).catch(() => null);
      if (!ref?.cbx || !TYPES.has(ref.type) || (type && ref.type !== type)) return null;
      return { cbx: ref.cbx, type: ref.type };
    },
    // resolve() of several external ids: [{ scheme, ext, type }] -> results in order.
    async resolveMany(items) {
      return Promise.all(items.map(({ scheme, ext, type = null }) => reg.resolve(scheme, ext, type).catch(() => null)));
    },
    async publish(type, cbx, link, { dubbed = false, rank = null } = {}) {
      if (link.status !== "linked") {
        await store.put(linkKey(type, cbx), {}, ENRICH.ttl.none);
        return {};
      }
      const r = rank ?? rankOf(dubbed);
      const xref = { cbx, type, ...(r ? { dubbed: r } : {}) };
      const [ownsTmdb, ownsImdb] = await Promise.all([
        link.tmdb ? claimXref(store, tmdbXrefKey(tmdbKind(type), link.tmdb), xref) : false,
        link.imdb ? claimXref(store, imdbXrefKey(link.imdb), xref) : false,
      ]);
      const owned = ownedIds({ imdb: link.imdb, tmdb: link.tmdb, ownsImdb, ownsTmdb });
      await store.put(linkKey(type, cbx), owned, ENRICH.ttl.xref);
      return owned;
    },
    // IMDb poster availability (posters.js): { tt: { ok, at } }, at in unix
    // seconds. Kept in KV (separate operation limit) or the in-memory store of
    // tests; never in the edge cache, whose calls share the 50 subrequests of
    // an invocation with the poster checks themselves.
    async posterStatus(ids) {
      const out = new Map();
      const kv = posterKv(store);
      if (!kv) return out;
      await Promise.all(ids.map(async (tt) => {
        const v = await kv.get(posterKey(tt)).catch(() => null);
        if (v && typeof v.ok === "boolean" && Number.isFinite(v.at)) out.set(tt, v);
      }));
      return out;
    },
    async savePosterStatus(entries, ttl) {
      const kv = posterKv(store);
      if (!kv) return;
      await Promise.all(entries.map(([tt, v]) => kv.put(posterKey(tt), v, ttl(v.ok)).catch(() => {})));
    },
    async status() {
      return { backend: "store", migrated: false };
    },
  };
  return reg;
}

// ---- D1 backend ---------------------------------------------------------------

// IMDb poster availability (migrations/0003_poster_status.sql).
const POSTER_STATUS_SQL = "SELECT imdb, ok, checked_at FROM poster_status WHERE imdb IN (SELECT value FROM json_each(?1))";
const SAVE_POSTER_SQL = `
INSERT INTO poster_status (imdb, ok, checked_at) VALUES (?1, ?2, ?3)
ON CONFLICT (imdb) DO UPDATE SET ok = excluded.ok, checked_at = excluded.checked_at`;

// Owned ids of the rows (type, cbx in json array), derived from both tables.
const RESOLVE_MANY_SQL = "SELECT ext, type, cbx FROM claims WHERE scheme = ?1 AND ext IN (SELECT value FROM json_each(?2))";

const OWNED_SQL = `
SELECT t.type AS type, t.cbx AS cbx, t.status AS status, t.imdb AS imdb, t.tmdb AS tmdb, t.updated_at AS updated_at,
  EXISTS (SELECT 1 FROM claims c WHERE c.scheme = 'imdb' AND c.ext = t.imdb AND c.type = t.type AND c.cbx = t.cbx) AS owns_imdb,
  EXISTS (SELECT 1 FROM claims c WHERE c.scheme = CASE t.type WHEN 'movie' THEN 'tmdb:movie' ELSE 'tmdb:tv' END
          AND c.ext = CAST(t.tmdb AS TEXT) AND c.type = t.type AND c.cbx = t.cbx) AS owns_tmdb
FROM titles t
WHERE t.type = ?1 AND t.cbx IN (SELECT value FROM json_each(?2))`;

// Claim an external id: insert, or take it over under the ownership rule.
const CLAIM_SQL = `
INSERT INTO claims (scheme, ext, type, cbx, dubbed, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT (scheme, ext) DO UPDATE SET
  type = excluded.type, cbx = excluded.cbx, dubbed = excluded.dubbed, updated_at = excluded.updated_at
WHERE claims.cbx = excluded.cbx OR claims.type <> excluded.type OR claims.dubbed > excluded.dubbed`;

const UPSERT_TITLE_SQL = `
INSERT INTO titles (type, cbx, status, imdb, tmdb, dubbed, method, reason, evidence, source, updated_at, linker)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
ON CONFLICT (type, cbx) DO UPDATE SET
  status = excluded.status, imdb = excluded.imdb, tmdb = excluded.tmdb, dubbed = excluded.dubbed,
  method = excluded.method, reason = excluded.reason, evidence = excluded.evidence,
  source = excluded.source, updated_at = excluded.updated_at, linker = excluded.linker`;

// Claims of this title for ids its link no longer points to.
const RELEASE_SQL = `
DELETE FROM claims WHERE type = ?1 AND cbx = ?2
  AND NOT (scheme = 'imdb' AND ext IS ?3)
  AND NOT (scheme = ?4 AND ext IS ?5)`;

function rowOwned(row) {
  return ownedIds({
    imdb: row.status === "linked" ? row.imdb : null,
    tmdb: row.status === "linked" ? row.tmdb : null,
    ownsImdb: Boolean(row.owns_imdb),
    ownsTmdb: Boolean(row.owns_tmdb),
  });
}

// Rows older than the store TTLs of 3.0.0 are reported stale, so catalogs
// keep re-checking them in the background exactly as before.
function isStale(row, now = Date.now()) {
  const age = (now - Date.parse(row.updated_at)) / 1000;
  if (!Number.isFinite(age)) return true;
  return age > (row.status === "none" ? ENRICH.ttl.none : ENRICH.ttl.linked);
}

const STATE_TTL_MS = 60 * 1000;
// Registry counts (status()): recounted at most every 6 hours.
const STATUS_KEY = "status_cache";
const STATUS_TTL_S = 6 * 3600;

// Migration state per database binding, kept for the life of the isolate
// (re-read every STATE_TTL_MS) instead of once per request.
const migratedCache = new WeakMap();

export function d1Registry(db, { legacy = null, log = console } = {}) {
  const fallback = legacy ? storeRegistry(legacy) : null;

  async function isMigrated() {
    const hit = migratedCache.get(db);
    if (hit && Date.now() - hit.at < STATE_TTL_MS) return hit.value;
    let value = false;
    try {
      const row = await db.prepare("SELECT v FROM registry_state WHERE k = 'migrated'").first();
      value = row?.v === "1";
    } catch {
      value = false;
    }
    // Once migrated, always migrated; before that, re-check after the TTL.
    migratedCache.set(db, { value, at: value ? Infinity : Date.now() });
    return value;
  }

  async function ownedRows(type, ids) {
    const { results } = await db.prepare(OWNED_SQL).bind(type, JSON.stringify(ids)).all();
    return results || [];
  }

  const reg = {
    kind: "d1",
    async owned(type, cbx) {
      try {
        const [row] = await ownedRows(type, [cbx]);
        if (row) return rowOwned(row);
      } catch (err) {
        log?.error?.("registry.owned", err?.message || err);
        return fallback ? fallback.owned(type, cbx) : null;
      }
      return fallback && !(await isMigrated()) ? fallback.owned(type, cbx) : null;
    },
    async ownedMany(keys) {
      const links = new Map();
      const stale = new Set();
      const byType = new Map();
      for (const [type, cbx] of keys) {
        if (!TYPES.has(type)) continue;
        if (!byType.has(type)) byType.set(type, []);
        byType.get(type).push(cbx);
      }
      try {
        for (const [type, ids] of byType) {
          for (const row of await ownedRows(type, ids)) {
            const k = keyOf(row.type, row.cbx);
            links.set(k, rowOwned(row));
            if (isStale(row)) stale.add(k);
          }
        }
      } catch (err) {
        log?.error?.("registry.ownedMany", err?.message || err);
        return fallback ? fallback.ownedMany(keys) : { links, stale };
      }
      if (fallback && !(await isMigrated())) {
        const missing = keys.filter(([t, n]) => !links.has(keyOf(t, n)));
        if (missing.length) for (const [k, v] of (await fallback.ownedMany(missing)).links) links.set(k, v);
      }
      return { links, stale };
    },
    async resolve(scheme, ext, type = null) {
      const s = scheme === "imdb" ? "imdb" : tmdbScheme(type);
      try {
        const row = await db.prepare("SELECT type, cbx FROM claims WHERE scheme = ?1 AND ext = ?2").bind(s, String(ext)).first();
        if (row) return type && row.type !== type ? null : { cbx: row.cbx, type: row.type };
      } catch (err) {
        log?.error?.("registry.resolve", err?.message || err);
        return fallback ? fallback.resolve(scheme, ext, type) : null;
      }
      return fallback && !(await isMigrated()) ? fallback.resolve(scheme, ext, type) : null;
    },
    // resolve() of several external ids in one query per scheme (a person page
    // looks up to ENRICH.personCreditLookup works; one query each would go
    // past the D1 queries-per-invocation limit).
    async resolveMany(items) {
      const out = items.map(() => null);
      const byScheme = new Map();
      items.forEach(({ scheme, ext, type = null }, i) => {
        const s = scheme === "imdb" ? "imdb" : tmdbScheme(type);
        if (!byScheme.has(s)) byScheme.set(s, []);
        byScheme.get(s).push(i);
      });
      try {
        for (const [s, idx] of byScheme) {
          const exts = [...new Set(idx.map((i) => String(items[i].ext)))];
          const { results } = await db.prepare(RESOLVE_MANY_SQL).bind(s, JSON.stringify(exts)).all();
          const rows = new Map((results || []).map((r) => [String(r.ext), r]));
          for (const i of idx) {
            const row = rows.get(String(items[i].ext));
            const type = items[i].type || null;
            if (row && !(type && row.type !== type)) out[i] = { cbx: row.cbx, type: row.type };
          }
        }
      } catch (err) {
        log?.error?.("registry.resolveMany", err?.message || err);
        return fallback ? fallback.resolveMany(items) : out;
      }
      if (fallback && !(await isMigrated())) {
        const missing = items.map((_, i) => i).filter((i) => !out[i]);
        if (missing.length) {
          const found = await fallback.resolveMany(missing.map((i) => items[i]));
          missing.forEach((i, j) => (out[i] = found[j]));
        }
      }
      return out;
    },
    // One D1 transaction: title row, release of ids no longer linked, claims,
    // then the owned ids read back inside the same transaction.
    async publish(type, cbx, link, { dubbed = false, rank = null, source = "enrich", now = new Date() } = {}) {
      const at = now.toISOString();
      const linked = link.status === "linked";
      const imdb = linked ? link.imdb : null;
      const tmdb = linked ? link.tmdb : null;
      const scheme = tmdbScheme(type);
      const d = rank ?? rankOf(dubbed);
      const stmts = [
        db.prepare(UPSERT_TITLE_SQL).bind(
          type, cbx, linked ? "linked" : "none", imdb, tmdb, d,
          link.method || null, link.reason || null, link.evidence == null ? null : JSON.stringify(link.evidence), source, at,
          Number(link.linker) || 1,
        ),
        db.prepare(RELEASE_SQL).bind(type, cbx, imdb, scheme, tmdb ? String(tmdb) : null),
      ];
      if (tmdb) stmts.push(db.prepare(CLAIM_SQL).bind(scheme, String(tmdb), type, cbx, d, at));
      if (imdb) stmts.push(db.prepare(CLAIM_SQL).bind("imdb", imdb, type, cbx, d, at));
      stmts.push(db.prepare(OWNED_SQL).bind(type, JSON.stringify([cbx])));
      try {
        const results = await db.batch(stmts);
        const row = results[results.length - 1]?.results?.[0];
        return row ? rowOwned(row) : {};
      } catch (err) {
        // Nothing was written (the batch is one transaction).
        log?.error?.("registry.publish", err?.message || err);
        return fallback ? fallback.publish(type, cbx, link, { rank: d }) : {};
      }
    },
    async posterStatus(ids) {
      const out = new Map();
      if (!ids.length) return out;
      try {
        const { results } = await db.prepare(POSTER_STATUS_SQL).bind(JSON.stringify(ids)).all();
        for (const r of results || []) out.set(r.imdb, { ok: r.ok === 1, at: Number(r.checked_at) });
      } catch (err) {
        // Table not migrated yet: every poster is checked again (not cached).
        log?.error?.("registry.posterStatus", err?.message || err);
      }
      return out;
    },
    async savePosterStatus(entries) {
      if (!entries.length) return;
      try {
        await db.batch(entries.map(([tt, v]) => db.prepare(SAVE_POSTER_SQL).bind(tt, v.ok ? 1 : 0, v.at)));
      } catch (err) {
        log?.error?.("registry.savePosterStatus", err?.message || err);
      }
    },
    // The counts scan titles and claims (about 225,000 rows a call); the
    // public status page and the backfill asked for them on every visit and
    // read 7M of the 5M free daily rows on 2026-12-23. They are counted at
    // most once every STATUS_TTL_S and kept in registry_state (one row read).
    async status({ now = Date.now() } = {}) {
      try {
        const kept = safeJson(await db.prepare("SELECT v FROM registry_state WHERE k = ?1").bind(STATUS_KEY).first("v"));
        if (kept && kept.at > now - STATUS_TTL_S * 1000 && kept.status?.backend === "d1") return { ...kept.status, countedAt: new Date(kept.at).toISOString() };
        const status = await this.countStatus();
        if (!status.error) {
          await db.prepare("INSERT INTO registry_state (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(STATUS_KEY, JSON.stringify({ at: now, status })).run().catch(() => null);
        }
        return { ...status, countedAt: new Date(now).toISOString() };
      } catch (err) {
        return { backend: "d1", error: String(err?.message || err) };
      }
    },
    async countStatus() {
      try {
        const rows = (await db.prepare("SELECT type, status, COUNT(*) AS n FROM titles GROUP BY type, status").all()).results || [];
        const claims = (await db.prepare("SELECT scheme, COUNT(*) AS n FROM claims GROUP BY scheme").all()).results || [];
        const published = (await db
          .prepare(
            `SELECT t.type AS type,
               SUM(EXISTS (SELECT 1 FROM claims c WHERE c.scheme = 'imdb' AND c.ext = t.imdb AND c.type = t.type AND c.cbx = t.cbx)) AS imdb
             FROM titles t WHERE t.status = 'linked' GROUP BY t.type`,
          )
          .all()).results || [];
        const state = ((await db.prepare("SELECT k, v FROM registry_state").all()).results || []).filter((r) => r.k !== STATUS_KEY);
        return {
          backend: "d1",
          migrated: state.some((s) => s.k === "migrated" && s.v === "1"),
          state: Object.fromEntries(state.map((s) => [s.k, s.v])),
          titles: rows,
          claims,
          publishedImdb: published,
        };
      } catch (err) {
        return { backend: "d1", error: String(err?.message || err) };
      }
    },
    // Titles of a list that the backfill should link (in list order):
    //   unknown to the registry                  -> { force: false } (a stored
    //     record is published as is; otherwise the title is linked)
    //   unlinked by older rules (linker)         -> { force: true }
    //   unlinked for more than noneDays          -> { force: true }
    //   linked to TMDB only (no IMDb id) for more than tmdbOnlyDays
    //                                            -> { force: true }
    //   linked by older rules (copy rank unknown before Phase 2)
    //                                            -> { force: false, republish: true }
    //   linked, but its IMDb id is owned by a copy of higher rank (the copy
    //   was ranked after this title was published)
    //                                            -> { force: false, republish: true }
    async needsLink(type, ids, { linker = 1, noneDays = 30, tmdbOnlyDays = 14, now = Date.now() } = {}) {
      if (!ids.length) return [];
      const rows = (await db
        .prepare(
          `SELECT j.value AS cbx, t.status AS status, t.linker AS linker, t.imdb AS imdb, t.updated_at AS updated_at,
             (c.cbx IS NOT NULL AND c.type = t.type AND c.cbx <> t.cbx AND c.dubbed > t.dubbed) AS outranked,
             (r.cbx IS NOT NULL) AS stored
           FROM json_each(?2) j
           LEFT JOIN titles t ON t.type = ?1 AND t.cbx = j.value
           LEFT JOIN claims c ON c.scheme = 'imdb' AND c.ext = t.imdb
           LEFT JOIN enrich_records r ON r.type = ?1 AND r.cbx = j.value AND r.expires_at > ?3
           ORDER BY j.key`,
        )
        .bind(type, JSON.stringify(ids), Math.floor(now / 1000))
        .all()).results || [];
      const older = (at, days) => !(Date.parse(at) > now - days * 86400e3);
      const out = [];
      for (const r of rows) {
        if (!r.status) out.push({ cbx: r.cbx, force: false, why: "unknown" });
        else if (r.status === "none" && (Number(r.linker) || 1) < linker) out.push({ cbx: r.cbx, force: true, why: "old_rules" });
        else if (r.status === "none" && older(r.updated_at, noneDays)) out.push({ cbx: r.cbx, force: true, why: "none_expired" });
        else if (r.status === "linked" && !r.imdb && older(r.updated_at, tmdbOnlyDays)) out.push({ cbx: r.cbx, force: true, why: "no_imdb" });
        else if (r.status === "linked" && (Number(r.linker) || 1) < linker) out.push({ cbx: r.cbx, force: false, republish: true, why: "old_rank" });
        else if (r.status === "linked" && r.outranked) out.push({ cbx: r.cbx, force: false, republish: true, why: "reclaim" });
        // Linked, but its enrichment record (cast, crew, person ids) is not in
        // the global record store yet (records.js): stored again, or rebuilt.
        else if (r.status === "linked" && !r.stored) out.push({ cbx: r.cbx, force: false, persist: true, why: "record" });
      }
      return out;
    },
    async getState(k) {
      const v = await db.prepare("SELECT v FROM registry_state WHERE k = ?1").bind(k).first("v");
      return v == null ? null : safeJson(v);
    },
    async setState(k, value) {
      await db
        .prepare("INSERT INTO registry_state (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v")
        .bind(k, JSON.stringify(value))
        .run();
    },
    // TMDB id of a linked title, owned or not (similar.js: the source of
    // "similar titles" may be a dubbed copy that publishes no id).
    async tmdbOf(type, cbx) {
      try {
        const row = await db.prepare("SELECT tmdb FROM titles WHERE type = ?1 AND cbx = ?2 AND status = 'linked'").bind(type, Number(cbx)).first();
        return validTmdb(row?.tmdb);
      } catch {
        return null;
      }
    },
    async row(type, cbx) {
      const row = await db.prepare("SELECT * FROM titles WHERE type = ?1 AND cbx = ?2").bind(type, cbx).first();
      if (!row) return null;
      const [o] = await ownedRows(type, [cbx]);
      const claims = (await db.prepare("SELECT scheme, ext, dubbed, updated_at FROM claims WHERE type = ?1 AND cbx = ?2").bind(type, cbx).all()).results || [];
      return { ...row, evidence: row.evidence ? safeJson(row.evidence) : null, owned: o ? rowOwned(o) : {}, claims };
    },
    db,
    isMigrated,
  };
  return reg;
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// D1 when bound (env.CBX_IDS), the legacy store keys otherwise.
export function createRegistry({ d1 = null, store }) {
  if (d1 && typeof d1.prepare === "function" && typeof d1.batch === "function") return d1Registry(d1, { legacy: store });
  return storeRegistry(store);
}

// ---- migration from the KV store keys -----------------------------------------
// Imports the state of 3.0.0 into D1 in bounded steps (one call per step):
//   phase "claims": xref:imdb:* and xref:tmdb:* -> claims (existing owners kept)
//   phase "titles": x1:* enrichment records -> titles, and their still free ids
//                   are claimed (this repairs titles whose idlink key was lost)
// Rows written by the live addon since D1 was bound are newer and are kept.
// When the last step of "titles" is done, registry_state.migrated = 1 and the
// legacy keys are no longer read.

const MIGRATE_PHASES = ["claims", "titles"];

export async function migrateStep({ kv, db, phase = "claims", cursor = null, limit = 200, now = new Date() }) {
  if (!MIGRATE_PHASES.includes(phase)) throw new Error("invalid_phase");
  const at = now.toISOString();
  const lim = Math.max(1, Math.min(500, Number(limit) || 200));
  const listing = [];
  let next = null;
  if (phase === "claims") {
    // Both prefixes share the cursor: "imdb|<cursor>" then "tmdb|<cursor>".
    const [which, inner] = cursor ? String(cursor).split("|", 2) : ["imdb", ""];
    const prefix = which === "tmdb" ? "xref:tmdb:" : "xref:imdb:";
    const page = await kv.list({ prefix, limit: lim, ...(inner ? { cursor: inner } : {}) });
    listing.push(...page.keys.map((k) => k.name));
    next = !page.list_complete && page.cursor ? `${which}|${page.cursor}` : which === "imdb" ? "tmdb|" : null;
  } else {
    const page = await kv.list({ prefix: "x1:", limit: lim, ...(cursor ? { cursor } : {}) });
    listing.push(...page.keys.map((k) => k.name));
    next = !page.list_complete && page.cursor ? page.cursor : null;
  }

  const values = await Promise.all(listing.map((name) => kv.get(name, { type: "json" }).catch(() => null)));
  const stmts = [];
  let imported = 0;
  listing.forEach((name, i) => {
    const v = values[i];
    if (phase === "claims") {
      if (!v?.cbx || !TYPES.has(v.type)) return;
      let scheme;
      let ext;
      let m = /^xref:imdb:(tt\d{5,})$/.exec(name);
      if (m) [scheme, ext] = ["imdb", m[1]];
      m = /^xref:tmdb:(movie|tv):(\d+)$/.exec(name);
      if (m) [scheme, ext] = [`tmdb:${m[1]}`, m[2]];
      if (!scheme) return;
      stmts.push(
        db
          .prepare("INSERT INTO claims (scheme, ext, type, cbx, dubbed, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (scheme, ext) DO NOTHING")
          .bind(scheme, ext, v.type, Number(v.cbx), rankOf(v.dubbed), at),
      );
      imported++;
      return;
    }
    const m = /^x1:(movie|series):(\d+)$/.exec(name);
    if (!m || !v || typeof v !== "object") return;
    const type = m[1];
    const cbx = Number(m[2]);
    const link = linkOf(v);
    const updated = typeof v.updatedAt === "string" && !Number.isNaN(Date.parse(v.updatedAt)) ? v.updatedAt : at;
    stmts.push(
      db
        .prepare(
          `INSERT INTO titles (type, cbx, status, imdb, tmdb, dubbed, method, reason, evidence, source, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, 'kv-migration', ?9) ON CONFLICT (type, cbx) DO NOTHING`,
        )
        .bind(type, cbx, link.status, link.imdb, link.tmdb, link.method, link.reason, link.evidence == null ? null : JSON.stringify(link.evidence), updated),
    );
    // Free ids of the record are claimed (never taken from another owner here).
    const claim = "INSERT INTO claims (scheme, ext, type, cbx, dubbed, updated_at) VALUES (?1, ?2, ?3, ?4, 0, ?5) ON CONFLICT (scheme, ext) DO NOTHING";
    if (link.tmdb) stmts.push(db.prepare(claim).bind(tmdbScheme(type), String(link.tmdb), type, cbx, at));
    if (link.imdb) stmts.push(db.prepare(claim).bind("imdb", link.imdb, type, cbx, at));
    imported++;
  });

  let nextPhase = phase;
  let nextCursor = next;
  if (phase === "claims" && next === null) [nextPhase, nextCursor] = ["titles", null];
  const done = phase === "titles" && next === null;
  stmts.push(
    db
      .prepare("INSERT INTO registry_state (k, v) VALUES ('migration', ?1) ON CONFLICT (k) DO UPDATE SET v = excluded.v")
      .bind(JSON.stringify({ phase: done ? "done" : nextPhase, cursor: done ? null : nextCursor, at })),
  );
  if (done) stmts.push(db.prepare("INSERT INTO registry_state (k, v) VALUES ('migrated', '1') ON CONFLICT (k) DO UPDATE SET v = '1'"));
  await db.batch(stmts);
  if (done) migratedCache.set(db, { value: true, at: Infinity });
  return { phase, read: listing.length, imported, next: done ? null : { phase: nextPhase, cursor: nextCursor }, done };
}
