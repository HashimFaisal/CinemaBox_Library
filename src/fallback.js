// Title pages for ids CinemaBox does not have (3.21.1). Nuvio's "More like
// this" row comes from TMDB itself and opens every title through the meta
// addons; a 404 shows "تعذر تحميل تفاصيل الصفحة". The page is built from TMDB
// alone (no CinemaBox request), says the title is not on CinemaBox, and has
// no episodes or streams. A title still being looked up (slow CinemaBox)
// gets the same page with a short cache, so the next open finds it.
import { buildRecord } from "./enrich.js";
import { applyEnrichment } from "./enrich-meta.js";

export const NOT_ON_CINEMABOX = "هذا العنوان غير متوفر حالياً في سينما بوكس.";
export const STILL_LOOKING = "جارٍ البحث عن هذا العنوان في سينما بوكس، أعد فتح الصفحة بعد قليل.";
export const UPSTREAM_SLOW = "خادم سينما بوكس بطيء الآن فلم تُحمَّل الحلقات والتشغيل بعد، أعد فتح الصفحة بعد قليل.";

// tmdb: createTmdb client. parsed: { kind: "imdb" | "tmdb", value }.
export async function fallbackMeta(tmdb, type, id, parsed, { pending = false, note: given = "" } = {}) {
  if (!tmdb || (type !== "movie" && type !== "series")) return null;
  const kind = type === "movie" ? "movie" : "tv";
  let tmdbId = parsed?.kind === "tmdb" ? Number(parsed.value) : null;
  if (!tmdbId && parsed?.kind === "imdb") {
    const found = await tmdb.findImdb(parsed.value).catch(() => null);
    const hit = (kind === "movie" ? found?.movie_results : found?.tv_results)?.[0];
    tmdbId = Number(hit?.id) || null;
  }
  if (!(tmdbId > 0)) return null;
  const details = await (kind === "movie" ? tmdb.movie(tmdbId) : tmdb.tv(tmdbId)).catch(() => null);
  if (!details?.id) return null;
  const record = buildRecord({ cbxId: null, type, link: { tmdbId, details } });
  const meta = { id, type, name: details.title || details.name || "", posterShape: "poster" };
  if (type === "series") meta.videos = [];
  applyEnrichment(meta, record);
  meta.id = id;
  const note = given || (pending ? STILL_LOOKING : NOT_ON_CINEMABOX);
  meta.description = [note, meta.description].filter(Boolean).join("\n\n");
  meta.app_extras = { ...(meta.app_extras || {}), cinemabox: given ? "slow" : pending ? "pending" : "missing" };
  // No episodes yet on CinemaBox: Nuvio shows "not published yet".
  meta.behaviorHints = { ...(meta.behaviorHints || {}), defaultVideoId: type === "movie" ? id : undefined, hasScheduledVideos: type === "series" ? true : undefined };
  for (const k of Object.keys(meta.behaviorHints)) if (meta.behaviorHints[k] === undefined) delete meta.behaviorHints[k];
  return meta;
}
