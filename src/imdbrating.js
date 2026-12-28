// IMDb rating fallback from Cinemeta (Stremio's free IMDb metadata, no key).
// Used only when the enrichment record has no OMDb rating (OMDb quota used,
// OMDb was disabled when the record was built, or OMDb does not rate the title), so a page shows
// the same IMDb rating as the global catalogs instead of none or the older
// CinemaBox value. Answers are kept in runtime memory for a few days.

import { storeParts } from "./store.js";

const CINEMETA = "https://v3-cinemeta.strem.io/meta/";
const KEEP_S = 3 * 86400;
const MISS_S = 86400;
const TIMEOUT_MS = 1500;

export const imdbRatingKey = (tt) => `imr:${tt}`;

export function parseCinemetaRating(body) {
  const value = Number(body?.meta?.imdbRating);
  return Number.isFinite(value) && value > 0 && value <= 10 ? String(Math.round(value * 10) / 10) : null;
}

// -> rating string ("7.4") | "" (Cinemeta has none) | null (unknown now).
export async function cinemetaRating(fetchImpl, store, type, tt, { timeoutMs = TIMEOUT_MS } = {}) {
  if (!fetchImpl || !/^tt\d{5,}$/.test(String(tt || ""))) return null;
  const edge = store ? storeParts(store).edge : null;
  const kept = edge ? await edge.get(imdbRatingKey(tt)).catch(() => null) : null;
  if (kept && typeof kept.r === "string") return kept.r;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${CINEMETA}${type === "movie" ? "movie" : "series"}/${tt}.json`, {
      headers: { Accept: "application/json" },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res?.ok) return null;
    const r = parseCinemetaRating(await res.json()) || "";
    if (edge) await edge.put(imdbRatingKey(tt), { r }, r ? KEEP_S : MISS_S).catch(() => {});
    return r;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
