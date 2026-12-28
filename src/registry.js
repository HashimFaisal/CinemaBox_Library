// In-memory identity registry for direct CinemaBox API mode.
// Universal IDs are verified by the enrichment/linking pipeline and cached
// only for the lifetime of the current serverless runtime. No database or
// external key-value service is used.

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
    kind: "memory",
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
      return { backend: "memory", persistent: false };
    },
  };
  return reg;
}

export function createRegistry({ store }) {
  return storeRegistry(store);
}
