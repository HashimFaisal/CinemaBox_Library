// Pure metadata freshness and retention calculations for direct API responses.
// Complete title pages are held only in the current runtime memory cache.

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

// There is no persistent metadata database in direct API mode.
// Title pages are fetched from CinemaBox and may be held in the runtime cache.
export function createMetaStore() {
  return null;
}
