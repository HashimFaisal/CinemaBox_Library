// IMDb poster availability for the BTTTR poster source (config.js
// IMDB_POSTER_TEMPLATE). The poster URL is only published for ids BTTTR has an
// image for; every other title keeps the library poster chain, so no card is
// left empty (requirement: no missing images, no guessed posters).
//
// One HEAD request per IMDb id, without following redirects: 200 + image/* is
// an image; a redirect (BTTTR forwards unknown ids to metahub) or 404 is none.
// 5xx, network errors and timeouts are "unknown" (not stored, checked again).
// Results live in the identity registry (D1 table poster_status, or KV).

import { POSTER_CHECK } from "./config.js";
import { imdbPosterUrl } from "./mappers.js";

const IMDB_ID = /^tt[0-9]{5,}$/;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const ttlOf = (ok) => (ok ? POSTER_CHECK.okTtl : POSTER_CHECK.missingTtl);
const fresh = (v, now) => v && now - v.at < ttlOf(v.ok);

export async function probePoster(fetchImpl, imdbId, timeoutMs = POSTER_CHECK.timeoutMs) {
  const url = imdbPosterUrl(imdbId);
  if (!url) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { method: "HEAD", redirect: "manual", signal: ctrl.signal, headers: { Accept: "image/*" } });
    try {
      await res.body?.cancel?.();
    } catch {
      // no body
    }
    if (res.status >= 500) return null;
    const type = res.headers.get("content-type") || "";
    return res.status === 200 && type.startsWith("image/");
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Availability of IMDb ids: Map(tt -> true | false). Ids missing from the map
// are unknown (not checked in time).
export async function posterAvailability(ids, { registry, fetchImpl, now = nowSeconds(), maxChecks = POSTER_CHECK.maxChecks, timeoutMs = POSTER_CHECK.timeoutMs } = {}) {
  const out = new Map();
  const wanted = [...new Set(ids.filter((id) => typeof id === "string" && IMDB_ID.test(id)))];
  if (!wanted.length) return out;
  const known = registry?.posterStatus ? await registry.posterStatus(wanted).catch(() => new Map()) : new Map();
  const toCheck = [];
  for (const tt of wanted) {
    const v = known.get(tt);
    if (fresh(v, now)) out.set(tt, v.ok);
    else toCheck.push(tt);
  }
  if (!fetchImpl || !toCheck.length) return out;
  const checked = [];
  await Promise.all(
    toCheck.slice(0, maxChecks).map(async (tt) => {
      const ok = await probePoster(fetchImpl, tt, timeoutMs);
      if (ok === null) return;
      out.set(tt, ok);
      checked.push([tt, { ok, at: now }]);
    }),
  );
  if (checked.length && registry?.savePosterStatus) await registry.savePosterStatus(checked, ttlOf).catch(() => {});
  return out;
}

// Adds poster: true | false to the links ({ "type:cbx": { imdb, tmdb } }) of
// a catalog page. Links without an IMDb id are left as they are.
export async function annotateLinks(links, options) {
  const ids = [];
  for (const link of links.values()) if (link?.imdb) ids.push(link.imdb);
  if (!ids.length) return links;
  const avail = await posterAvailability(ids, options);
  for (const [k, link] of links) {
    if (link?.imdb && avail.has(link.imdb)) links.set(k, { ...link, poster: avail.get(link.imdb) });
  }
  return links;
}
