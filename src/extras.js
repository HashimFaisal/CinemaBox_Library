// Title page extras (3.22.0), shown in the page itself (no new catalogs):
//
// - Franchise of a film (TMDB collection, as AIOMetadata's collection pages):
//   "ضمن سلسلة: هاري بوتر — الجزء 3 من 8", every part with its year and
//   whether CinemaBox has it, and Stremio links that open the parts it has.
//   Built once with the page (one TMDB collection call, cached in runtime
//   memory for a week; availability comes from the in-memory identity registry).
// - "[جديد]" on the episodes out in the last NEW_EPISODE_DAYS days.
// - Series watch time: "مدة المشاهدة: نحو 62 ساعة (73 حلقة متوفرة)".
// The last two are applied when the page is answered (no rebuild, no request).

import { ID_PREFIX } from "./config.js";
import { applyAiring, applyBingePlan, applyCountdown, applyReminder, applyRuntime, applySeasonTimes } from "./planner.js";
import { applyAgeAndThemes, applyBoxOffice, applyScores, applySeasonTrend, applyEpisodeHighlights, applyExternalLinks, applyFinales, applyLongEpisodes } from "./highlights.js";

export const NEW_EPISODE_DAYS = 7;
export const NEW_MARK = "[جديد]";
export const FRANCHISE = { ttl: 7 * 86400, belongsTtl: 30 * 86400, waitMs: 3000, maxParts: 30 };

// "مجموعة : جون ويك", "هاري بوتر - السلسلة", "John Wick Collection" -> the name.
export function franchiseName(name) {
  const n = String(name || "")
    .replace(/^\s*(مجموعة|سلسلة|سلسلة أفلام)\s*[:：\-–]?\s*/u, "")
    .replace(/\s*[-–:]?\s*(السلسلة|المجموعة|سلسلة|مجموعة|Collection)\s*$/iu, "")
    .trim();
  return n || String(name || "").trim();
}
const year = (d) => (/^\d{4}/.test(String(d || "")) ? String(d).slice(0, 4) : "");
const arabicOr = (a, b) => (a && /[\u0600-\u06FF]/.test(a) ? a : b || a || "");

// TMDB collection -> { id, name, parts: [{ tmdb, title, year }] } in release order.
export function collectionParts(body) {
  if (!body?.id || !Array.isArray(body.parts)) return null;
  const parts = body.parts
    .filter((p) => Number(p?.id) > 0 && (p.release_date || p.title))
    .map((p) => ({ tmdb: Number(p.id), title: arabicOr(p.title, p.original_title), year: year(p.release_date), date: String(p.release_date || "") }))
    .sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"))
    .slice(0, FRANCHISE.maxParts)
    .map(({ date, ...p }) => p);
  return parts.length >= 2 ? { id: Number(body.id), name: franchiseName(body.name), parts } : null;
}

// Collection of a film: the stored record knows it (3.22.0); older records
// are looked up once on TMDB and remembered at the edge.
async function collectionIdOf({ tmdb, edge, tmdbId, known }) {
  if (known === null) return null;
  if (known?.id) return Number(known.id);
  const key = `franchise:belongs:${tmdbId}`;
  const kept = edge ? await edge.get(key).catch(() => null) : null;
  if (kept) return kept.id || null;
  const d = await tmdb.get(`movie/${tmdbId}`, { language: "ar" });
  const id = Number(d?.belongs_to_collection?.id) || 0;
  if (edge) await edge.put(key, { id }, FRANCHISE.belongsTtl).catch(() => {});
  return id || null;
}

// -> franchise { id, name, position, total, parts: [{ tmdb, title, year, cbx|null, current }] } | null
export async function franchiseOf({ tmdb, registry, edge = null, tmdbId, known }) {
  if (!tmdb || !(Number(tmdbId) > 0)) return null;
  const id = await collectionIdOf({ tmdb, edge, tmdbId: Number(tmdbId), known });
  if (!id) return null;
  const key = `franchise:collection:${id}`;
  let col = edge ? await edge.get(key).catch(() => null) : null;
  if (!col) {
    col = collectionParts(await tmdb.get(`collection/${id}`, { language: "ar" })) || { none: true };
    if (edge) await edge.put(key, col, FRANCHISE.ttl).catch(() => {});
  }
  if (col.none) return null;
  const found = registry?.resolveMany
    ? await registry.resolveMany(col.parts.map((p) => ({ scheme: "tmdb", ext: p.tmdb, type: "movie" }))).catch(() => null)
    : null;
  const parts = col.parts.map((p, i) => ({ ...p, cbx: found?.[i]?.cbx || null, current: p.tmdb === Number(tmdbId) }));
  const position = parts.findIndex((p) => p.current) + 1;
  return { id: col.id, name: franchiseName(col.name), position: position || null, total: parts.length, parts };
}

export function franchiseLines(f) {
  if (!f) return [];
  const head = f.position ? `ضمن سلسلة: ${f.name} — الجزء ${f.position} من ${f.total}` : `ضمن سلسلة: ${f.name} (${f.total} أجزاء)`;
  const rows = f.parts.map((p, i) => `• ${i + 1}. ${p.title}${p.year ? ` (${p.year})` : ""}${p.current ? " ← هذا الفيلم" : p.cbx ? " — متوفر" : " — غير متوفر"}`);
  return [`— ${head} —`, ...rows];
}

// Adds the franchise to a film page: lines after the story, app_extras and
// Stremio links (category "السلسلة") to the parts CinemaBox has.
export function applyFranchise(meta, f) {
  if (!meta || meta.type !== "movie" || !f) return meta;
  const lines = franchiseLines(f);
  const text = String(meta.description || "");
  const at = text.indexOf("— معلومات إضافية —");
  meta.description = at > 0 ? `${text.slice(0, at)}${lines.join("\n")}\n\n${text.slice(at)}` : [text, lines.join("\n")].filter(Boolean).join("\n\n");
  meta.app_extras = {
    ...(meta.app_extras || {}),
    collection: { id: f.id, name: f.name, position: f.position, total: f.total, parts: f.parts.map((p) => ({ tmdbId: p.tmdb, title: p.title, year: p.year || null, id: p.cbx ? `${ID_PREFIX}${p.cbx}` : null, current: p.current })) },
  };
  const links = f.parts
    .filter((p) => p.cbx && !p.current)
    .map((p) => ({ name: `${p.title}${p.year ? ` (${p.year})` : ""}`, category: "السلسلة", url: `stremio:///detail/movie/${ID_PREFIX}${p.cbx}` }));
  if (links.length) meta.links = [...(Array.isArray(meta.links) ? meta.links.filter((l) => l?.category !== "السلسلة") : []), ...links];
  return meta;
}

const DAY = 86400e3;

// "[جديد]" on episodes out in the last NEW_EPISODE_DAYS days (a copy of the
// videos is changed; the stored page stays as it is).
export function markNewEpisodes(meta, now = Date.now()) {
  if (!meta || meta.type !== "series" || !Array.isArray(meta.videos)) return 0;
  let marked = 0;
  meta.videos = meta.videos.map((v) => {
    const at = Date.parse(v?.released || "");
    if (v?.upcoming || !Number.isFinite(at) || at > now || now - at > NEW_EPISODE_DAYS * DAY || String(v.title || "").includes(NEW_MARK)) return v;
    marked++;
    return { ...v, title: `${v.title || ""} ${NEW_MARK}`.trim() };
  });
  if (marked) meta.app_extras = { ...(meta.app_extras || {}), newEpisodes: marked };
  return marked;
}

// Hours to watch every episode CinemaBox has (episode runtime x episodes).
export function watchTime(meta) {
  if (!meta || meta.type !== "series" || !Array.isArray(meta.videos)) return null;
  const minutes = parseInt(String(meta.runtime || ""), 10);
  const episodes = meta.videos.filter((v) => !v?.upcoming && Number(v?.season) > 0 && Number(v?.episode) > 0).length;
  if (!(minutes > 0) || !episodes) return null;
  const total = minutes * episodes;
  return { minutes: total, episodes };
}

export function watchTimeText(w) {
  if (!w) return "";
  const h = Math.round(w.minutes / 60);
  const span = w.minutes < 90 ? `${w.minutes} دقيقة` : h === 1 ? "ساعة واحدة" : h === 2 ? "ساعتان" : h <= 10 ? `${h} ساعات` : `${h} ساعة`;
  return `مدة المشاهدة الكاملة: نحو ${span} (${w.episodes} ${w.episodes === 1 ? "حلقة" : w.episodes === 2 ? "حلقتان" : w.episodes <= 10 ? "حلقات" : "حلقة"} متوفرة)`;
}

export function applyWatchTime(meta) {
  if (!meta || meta.app_extras?.watchTime) return meta;
  const w = watchTime(meta);
  if (!w) return meta;
  const line = watchTimeText(w);
  const rows = String(meta.description || "").split("\n");
  const at = rows.findIndex((l) => l.startsWith("عدد المواسم:"));
  if (at >= 0) rows.splice(at + 1, 0, line);
  else rows.push("", line);
  meta.description = rows.join("\n").replace(/^\n+/, "");
  meta.app_extras = { ...(meta.app_extras || {}), watchTime: w };
  return meta;
}

// Pages stored before 3.22.4 carry the raw TMDB name ("مجموعة : جون ويك").
function cleanFranchise(meta) {
  const text = String(meta.description || "");
  if (text.includes("ضمن سلسلة: ")) {
    meta.description = text.replace(/ضمن سلسلة: ([^\n—]+?)(\s*—|\s*\(|\s*$)/mu, (_, n, end) => `ضمن سلسلة: ${franchiseName(n)}${end}`);
  }
  const col = meta.app_extras?.collection;
  if (col?.name) meta.app_extras = { ...meta.app_extras, collection: { ...col, name: franchiseName(col.name) } };
  return meta;
}

// Everything applied when a page is answered.
// Nuvio fields (nuvio.tv/docs/addon-protocol): landscapePoster (wide
// artwork) and videos[].available: false for an episode not out yet.
export function presentMeta(meta, now = Date.now()) {
  if (!meta) return meta;
  const out = { ...meta };
  if (!out.landscapePoster && out.background) out.landscapePoster = out.background;
  // Combined score, critics against the audience, badges, anniversary,
  // limited series (3.25.0), before the quick line that shows the badges.
  applyScores(out, now);
  // Age guide, themes and the quick line (3.23.0, highlights.js).
  applyAgeAndThemes(out);
  // Pages of the title on IMDb, Letterboxd and Trakt (3.25.0).
  applyExternalLinks(out);
  // Countdown to the next episode / season / release (3.26.0, planner.js).
  applyCountdown(out, now);
  // Calendar reminder for what is coming (3.28.0).
  applyReminder(out, now);
  if (out.type === "movie") return cleanFranchise(applyBoxOffice(applyRuntime(out)));
  if (out.type !== "series") return out;
  applyWatchTime(out);
  // Binge plan, last aired episode and current season (3.26.0).
  applyBingePlan(out);
  applyAiring(out, now);
  applySeasonTimes(out);
  // Best episodes and season ratings (3.23.0), before the other marks.
  applyEpisodeHighlights(out);
  // Season trend (3.25.0), from the season averages.
  applySeasonTrend(out);
  // Season / series finale marks (3.24.0).
  applyFinales(out);
  // Episodes much longer than usual (3.25.0).
  applyLongEpisodes(out);
  markNewEpisodes(out, now);
  if (Array.isArray(out.videos) && out.videos.some((v) => v?.upcoming && v.available !== false)) {
    out.videos = out.videos.map((v) => (v?.upcoming && v.available !== false ? { ...v, available: false } : v));
  }
  return out;
}
