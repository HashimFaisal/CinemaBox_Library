// Identity registry backed by the configured shared store.
// Universal IDs are verified by the enrichment/linking pipeline and stored
// in Upstash Redis when configured; otherwise they remain per-runtime only.

import { ENRICH } from "./config.js";
import { claimXref, linkKey, rankOf, tmdbKind } from "./ids.js";

export const imdbXrefKey = (imdbId) => `xref:imdb:${imdbId}`;
export const tmdbXrefKey = (kind, id) => `xref:tmdb:${kind}:${id}`;

const TYPES = new Set(["movie", "series"]);
const keyOf = (type, cbx) => `${type}:${cbx}`;
const validImdb = (v) => (typeof v === "string" && /^tt\d{5,}$/.test(v) ? v : null);
const validTmdb = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

export function ownedIds({ imdb = null, tmdb = null, ownsImdb = false, ownsTmdb = false }) {
  if (imdb) return ownsImdb ? { imdb, ...(ownsTmdb && tmdb ? { tmdb } : {}) } : {};
  return ownsTmdb && tmdb ? { tmdb } : {};
}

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

const posterKey = (tt) => `bp1:${tt}`;

export function storeRegistry(store) {
  const reg = {
    kind: "store",
    async owned(type, cbx) {
      const link = await store.get(linkKey(type, cbx)).catch(() => null);
      return link && typeof link === "object" ? link : null;
    },
    async ownedMany(keys) {
      const links = new Map();
      await Promise.all(keys.map(async ([type, cbx]) => {
        const link = await reg.owned(type, cbx);
        if (link) links.set(keyOf(type, cbx), link);
      }));
      return { links, stale: new Set() };
    },
    async resolve(scheme, ext, type = null) {
      const key = scheme === "imdb" ? imdbXrefKey(ext) : tmdbXrefKey(tmdbKind(type), ext);
      const ref = await store.get(key).catch(() => null);
      if (!ref?.cbx || !TYPES.has(ref.type) || (type && ref.type !== type)) return null;
      return { cbx: ref.cbx, type: ref.type };
    },
    async resolveMany(items) {
      return Promise.all(items.map(({ scheme, ext, type = null }) => reg.resolve(scheme, ext, type).catch(() => null)));
    },
    async publish(type, cbx, link, { dubbed = false, rank = null } = {}) {
      const ownKey = linkKey(type, cbx);
      const previous = await store.get(ownKey).catch(() => null) || {};
      const release = async (scheme, ext) => {
        if (!ext) return;
        const key = scheme === "imdb" ? imdbXrefKey(ext) : tmdbXrefKey(tmdbKind(type), ext);
        const owner = await store.get(key).catch(() => null);
        if (owner?.type === type && Number(owner.cbx) === Number(cbx)) {
          await store.put(key, null, ENRICH.ttl.xref);
        }
      };
      if (link.status !== "linked") {
        await Promise.all([release("imdb", previous.imdb), release("tmdb", previous.tmdb)]);
        await store.put(ownKey, {}, ENRICH.ttl.none);
        return {};
      }

      const r = rank ?? rankOf(dubbed);
      const xref = { cbx, type, ...(r ? { dubbed: r } : {}) };
      const claim = async (scheme, ext) => {
        if (!ext) return false;
        const key = scheme === "imdb" ? imdbXrefKey(ext) : tmdbXrefKey(tmdbKind(type), ext);
        const before = await store.get(key).catch(() => null);
        const owns = await claimXref(store, key, xref);
        if (owns && before?.cbx && Number(before.cbx) !== Number(cbx) && before.type === type) {
          const oldKey = linkKey(type, before.cbx);
          const oldLink = await store.get(oldKey).catch(() => null) || {};
          if (scheme === "imdb" && oldLink.imdb === ext) delete oldLink.imdb;
          if (scheme === "tmdb" && Number(oldLink.tmdb) === Number(ext)) delete oldLink.tmdb;
          await store.put(oldKey, oldLink, ENRICH.ttl.xref);
        }
        return owns;
      };
      const ownsTmdb = await claim("tmdb", link.tmdb);
      const ownsImdb = await claim("imdb", link.imdb);
      const owned = ownedIds({ imdb: link.imdb, tmdb: link.tmdb, ownsImdb, ownsTmdb });
      if (previous.imdb && previous.imdb !== owned.imdb) await release("imdb", previous.imdb);
      if (previous.tmdb && previous.tmdb !== owned.tmdb) await release("tmdb", previous.tmdb);
      await store.put(ownKey, owned, ENRICH.ttl.xref);
      return owned;
    },
    async posterStatus(ids) {
      const out = new Map();
      await Promise.all(ids.map(async (tt) => {
        const value = await store.get(posterKey(tt)).catch(() => null);
        if (value && typeof value.ok === "boolean" && Number.isFinite(value.at)) out.set(tt, value);
      }));
      return out;
    },
    async savePosterStatus(entries, ttl) {
      await Promise.all(entries.map(([tt, value]) => store.put(posterKey(tt), value, ttl(value.ok)).catch(() => {})));
    },
    async status() {
      const persistent = store?.kind === "upstash-redis";
      return { backend: persistent ? "upstash-redis" : "memory", persistent };
    },
  };
  return reg;
}

export function createRegistry({ store }) {
  return storeRegistry(store);
}
