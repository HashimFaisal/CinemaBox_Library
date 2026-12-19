// Applies an enrichment record (enrich.js: TMDB + OMDb) to a CinemaBox meta
// (Nuvio / Stremio fields).
//
// Priority: when the title was found on either enrichment source, the
// enrichment is the primary source of every field it has (name, overview,
// poster, background, logo, year, release date, runtime, genres, rating,
// cast, crew, countries, language, status, age rating, episode titles,
// overviews and stills). A CinemaBox value is kept only for a field neither
// source has. When the title was found on neither source, the CinemaBox meta
// is returned exactly as it is.
//
// Never changed: meta.id, behaviorHints.defaultVideoId and every video id
// ({metaId}:{season}:{episode}) and the list of episodes itself (an episode
// exists in Nuvio only when CinemaBox has it, so playback, subtitles and the
// other sources keep working). Trailers stay CinemaBox's; a title without
// any trailer on CinemaBox gets the TMDB trailers (YouTube).

import { isDubbed } from "./ids.js";
import { isReadableName, ltr, ONGOING_STATUS, seriesYears } from "./text.js";
import { seriesRuntime } from "./enrich.js";
import { localReleaseLine, officialLinks, watchLine } from "./watch.js";
import { ageGuide, ageText, postCredits, postCreditsText, themeTags, warningTags } from "./highlights.js";

export const UNAVAILABLE = "غير متاح";

const nf = new Intl.NumberFormat("en-US");
const money = (n) => (Number.isFinite(n) ? `$${nf.format(n)}` : UNAVAILABLE);
const list = (items, max = 6) => (items && items.length ? items.slice(0, max).join("، ") : UNAVAILABLE);
const names = (people, max = 6) => list((people || []).map((p) => p.name).filter(Boolean), max);
const rating = (r) => (r && r.value ? `${r.value}/10${r.votes ? ` (${nf.format(r.votes)} صوت)` : ""}` : UNAVAILABLE);
const isTmdbId = (id) => Number.isInteger(id) && id > 0;

function dateAr(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? UNAVAILABLE : d.toISOString().slice(0, 10);
}

const hasTmdb = (record) => Boolean(record?.ids?.tmdb) || (record?.sources?.primary !== "omdb" && Boolean(record?.sources?.tmdb));

// Seasons of a series (3.21.0): episodes TMDB lists per season, how many of
// them CinemaBox has, the next episode and the season still to come.
//   seasons: [{ season, episodes, available, airDate }]  (specials left out)
//   nextEpisode: { season, episode, airDate } | null     (inside a running season)
//   nextSeason: { season, airDate, episodes } | null     (airDate null: not announced)
export function seasonsInfo(record, videos = [], now = Date.now()) {
  if (!record || record.none || record.type !== "series") return null;
  const today = new Date(now).toISOString().slice(0, 10);
  const have = new Map();
  for (const v of Array.isArray(videos) ? videos : []) {
    if (v?.upcoming) continue;
    const n = Number(v?.season);
    if (Number.isInteger(n) && n >= 1) have.set(n, (have.get(n) || 0) + 1);
  }
  const listed = (Array.isArray(record.seasons) ? record.seasons : []).filter((s) => Number.isInteger(s?.number) && s.number >= 1);
  const future = (day) => Boolean(day) && day > today;
  const next = record.nextEpisode && future(record.nextEpisode.airDate || "9999") ? record.nextEpisode : null;
  // A season that has not started: its first episode is the next one, its
  // date is still ahead, or the series is running and TMDB lists it without
  // a date or episodes yet.
  const ongoing = ONGOING_STATUS.has(record.status);
  const upcoming = (s) =>
    (next && next.episode === 1 && next.season === s.number) ||
    future(s.airDate) ||
    (ongoing && !s.airDate && !have.get(s.number));
  const seasons = [];
  let nextSeason = null;
  for (const s of listed.sort((a, b) => a.number - b.number)) {
    if (!nextSeason && upcoming(s)) {
      const airDate = next && next.episode === 1 && next.season === s.number ? next.airDate || s.airDate : s.airDate;
      nextSeason = { season: s.number, airDate: future(airDate) ? airDate : null, episodes: s.episodeCount || null };
      continue;
    }
    if (upcoming(s)) continue; // later seasons announced too: only the next one is named
    seasons.push({ season: s.number, episodes: Number.isInteger(s.episodeCount) ? s.episodeCount : null, available: have.get(s.number) || 0, airDate: s.airDate || null });
  }
  // A season with no episodes listed and none on CinemaBox says nothing.
  for (let i = seasons.length - 1; i >= 0; i--) if (!seasons[i].episodes && !seasons[i].available) seasons.splice(i, 1);
  // Seasons CinemaBox has that TMDB does not list (other numbering).
  for (const [n, count] of [...have].sort((a, b) => a[0] - b[0])) {
    if (!listed.some((s) => s.number === n)) seasons.push({ season: n, episodes: null, available: count, airDate: null });
  }
  seasons.sort((a, b) => a.season - b.season);
  const nextEpisode = next && !(nextSeason && next.season === nextSeason.season && next.episode === 1)
    ? { season: next.season, episode: next.episode, airDate: next.airDate || null }
    : !next && future(record.nextAirDate) && !nextSeason ? { season: null, episode: null, airDate: record.nextAirDate } : null;
  return { seasons, nextEpisode, nextSeason };
}

const episodesAr = (n) => (n === 1 ? "حلقة واحدة" : n === 2 ? "حلقتان" : n >= 3 && n <= 10 ? `${n} حلقات` : `${n} حلقة`);

// The lines of the seasons part of the block (and the line put above the story).
export function seasonLines(info) {
  if (!info) return { headline: "", lines: [] };
  const lines = [];
  let headline = "";
  const ns = info.nextSeason;
  if (ns) {
    const count = ns.episodes ? ` (${episodesAr(ns.episodes)})` : "";
    const when = ns.airDate ? `يبدأ عرضه ${ns.airDate}` : "موعده لم يُعلن بعد";
    headline = `الموسم ${ns.season} قادم: ${when}${count}`;
    lines.push(`الموسم القادم: الموسم ${ns.season} — ${ns.airDate || "الموعد غير معلن"}${count}`);
  }
  const ne = info.nextEpisode;
  if (ne) {
    const which = ne.season ? `الموسم ${ne.season} الحلقة ${ne.episode}` : "";
    lines.push(`الحلقة القادمة: ${[which, ne.airDate].filter(Boolean).join(" — ")}`);
    if (!headline && ne.airDate) headline = `الحلقة القادمة${which ? ` (${which})` : ""}: ${ne.airDate}`;
  }
  if (info.seasons.length) {
    lines.push("الحلقات في كل موسم:");
    for (const s of info.seasons) {
      const total = s.episodes ? episodesAr(s.episodes) : "";
      const avail = s.episodes && s.available >= s.episodes ? "متوفرة كلها" : `المتوفر ${s.available}`;
      lines.push(`• الموسم ${s.season}: ${[total, avail].filter(Boolean).join(" — ")}`);
    }
  }
  return { headline, lines };
}

// Seasons lines added to a page built before 3.21.0 (stored pages are kept for
// weeks and rebuilding needs CinemaBox): the headline above the story, the
// lines after "عدد المواسم", and the app_extras fields. Done once per page.
export function applySeasons(meta, record, now = Date.now()) {
  if (!meta || meta.type !== "series" || !record || record.none) return meta;
  if (Array.isArray(meta.app_extras?.seasonsInfo)) return meta;
  const info = seasonsInfo(record, meta.videos, now);
  if (!info) return meta;
  const { headline, lines } = seasonLines(info);
  let text = String(meta.description || "");
  if (lines.length) {
    const at = text.split("\n").findIndex((l) => l.startsWith("عدد المواسم:"));
    if (at >= 0) {
      const rows = text.split("\n");
      rows.splice(at + 1, 0, ...lines);
      text = rows.join("\n");
    } else text = [text, lines.join("\n")].filter(Boolean).join("\n\n");
  }
  meta.description = [headline, text].filter(Boolean).join("\n\n");
  const extras = { ...(meta.app_extras || {}), seasonsInfo: info.seasons };
  if (info.nextSeason) extras.nextSeason = info.nextSeason;
  if (info.nextEpisode) extras.nextEpisode = info.nextEpisode;
  meta.app_extras = extras;
  return meta;
}

// "— معلومات إضافية —" block appended to the overview: the facts Nuvio has
// no field for (budget, revenue, profit, companies, every rating...).
export function enrichmentBlock(record, { titleUrl = "", cbxRating = "", seasons = null } = {}) {
  if (!record || record.none) return "";
  const m = record.money || {};
  const tmdb = hasTmdb(record);
  const lines = ["— معلومات إضافية —"];
  const shown = record.titles?.ar || record.titles?.en;
  if (record.titles?.en && record.titles.en !== shown) lines.push(`الاسم بالإنجليزية: ${ltr(record.titles.en)}`);
  if (record.titles?.original && record.titles.original !== record.titles?.en && record.titles.original !== shown) lines.push(`الاسم الأصلي: ${ltr(record.titles.original)}`);
  if (record.tagline) lines.push(`الشعار: ${ltr(record.tagline)}`);
  const themes = themeTags(record.keywords);
  if (themes.length) lines.push(`طابع العمل: ${themes.join(" · ")}`);
  const warnings = warningTags(record.keywords);
  if (warnings.length) lines.push(`تنبيهات المحتوى: ${warnings.join("، ")}`);
  const stinger = postCredits(record.keywords);
  if (stinger) lines.push(`مشاهد بعد التترات: ${postCreditsText(stinger)}`);
  lines.push(`الحالة: ${record.statusAr || UNAVAILABLE}`);
  lines.push(`تاريخ الإصدار: ${record.released || UNAVAILABLE}`);
  if (record.localRelease) lines.push(localReleaseLine(record.localRelease));
  if (record.watch) lines.push(watchLine(record.watch));
  if (record.type === "series") {
    lines.push(`آخر عرض: ${record.lastAirDate || UNAVAILABLE}`);
    lines.push(`عدد المواسم: ${record.numberOfSeasons ?? UNAVAILABLE} — عدد الحلقات: ${record.numberOfEpisodes ?? UNAVAILABLE}`);
    lines.push(...seasonLines(seasons).lines);
  }
  lines.push(`بلد الإنتاج: ${list(record.countries)}`);
  lines.push(`اللغة الأصلية: ${record.originalLanguage || UNAVAILABLE}`);
  if (record.type === "movie") {
    lines.push(`الميزانية: ${money(m.budget)}`);
    lines.push(`الإيرادات العالمية (الإجمالي): ${money(m.revenue)}`);
    lines.push(`الإيرادات المحلية (الولايات المتحدة وكندا): ${money(m.domestic)}`);
    lines.push(
      `الربح التقديري: ${m.profit !== null && m.profit !== undefined ? money(m.profit) : UNAVAILABLE} (الإيرادات العالمية ناقص الميزانية؛ تقدير وليس صافي الربح، لا يشمل التسويق وحصص دور العرض)`,
    );
  } else {
    lines.push(`الميزانية والإيرادات: ${UNAVAILABLE}`);
  }
  lines.push(
    record.ratings?.imdb || !cbxRating
      ? `تقييم IMDb: ${rating(record.ratings?.imdb)}`
      : `تقييم IMDb: ${cbxRating}/10 (حسب CinemaBox؛ عدد المصوّتين غير متاح)`,
  );
  lines.push(`تقييم TMDB: ${rating(record.ratings?.tmdb)}`);
  if (record.ratings?.rottenTomatoes) lines.push(`تقييم Rotten Tomatoes: ${record.ratings.rottenTomatoes}`);
  if (record.ratings?.metacritic) lines.push(`تقييم Metacritic: ${record.ratings.metacritic}/100`);
  if (record.certification) {
    const guide = ageGuide(record.certification);
    lines.push(`التصنيف العمري: ${guide ? ageText(guide) : record.certification}`);
  }
  if (record.type === "series" && record.writers?.some((w) => w.job === "Creator")) {
    lines.push(`صنّاع العمل: ${names(record.writers.filter((w) => w.job === "Creator"))}`);
  }
  lines.push(`الإخراج: ${names(record.directors)}`);
  lines.push(`الكتابة: ${names(record.writers?.filter((w) => w.job !== "Creator"))}`);
  lines.push(`الإنتاج: ${names(record.producers)}`);
  lines.push(`شركات الإنتاج: ${names(record.companies)}`);
  if (record.type === "series") lines.push(`القنوات / المنصات: ${names(record.networks)}`);
  lines.push(`شركات التوزيع: ${UNAVAILABLE}`);
  lines.push(`الجوائز والترشيحات: ${record.awards || UNAVAILABLE}`);
  if (titleUrl) lines.push(`صفحة التفاصيل والممثلين: ${titleUrl}`);
  const sources = [tmdb ? "TMDB" : null, record.sources?.omdb ? "OMDb (IMDb)" : null].filter(Boolean).join("، ");
  lines.push(`آخر تحديث: ${dateAr(record.updatedAt)} — المصادر: ${sources}`);
  if (tmdb) lines.push("يستخدم هذا المنتج واجهة TMDB البرمجية لكنه غير معتمد أو مصدّق من TMDB.");
  return lines.join("\n");
}

const GENERIC = /^(?:الحلقة|episode|ep\.?)\s*#?\s*[\d.]+$/i;
const goodName = (v) => (typeof v === "string" && v.trim() && !GENERIC.test(v.trim()) ? v.trim() : null);

function isoDate(day) {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Episode details of the enrichment, by season and episode number. Applied
// to a season only when every CinemaBox episode number of that season exists
// in the enrichment season (CinemaBox may have fewer episodes uploaded, never
// a different numbering); otherwise the season keeps its CinemaBox details.
// Episodes are never added or removed and their ids never change.
function applyEpisodes(videos, episodes) {
  if (!Array.isArray(videos) || !episodes) return;
  const bySeason = new Map();
  for (const v of videos) {
    if (!(v.season >= 1)) continue;
    if (!bySeason.has(v.season)) bySeason.set(v.season, []);
    bySeason.get(v.season).push(v);
  }
  for (const [season, vids] of bySeason) {
    const eps = episodes[season];
    if (!Array.isArray(eps) || !eps.length || vids.length > eps.length) continue;
    const byNumber = new Map(eps.map((e) => [e.e, e]));
    if (!vids.every((v) => byNumber.has(v.episode))) continue;
    for (const v of vids) {
      const e = byNumber.get(v.episode);
      const name = goodName(e.name);
      if (name) v.title = name;
      if (e.overview) v.overview = ltr(e.overview);
      if (e.still) v.thumbnail = e.still;
      if (Number.isInteger(e.runtime) && e.runtime > 0) v.runtime = e.runtime;
      // Episode rating (Nuvio videos[].rating, TMDB vote average).
      if (Number(e.rating) > 0) v.rating = Number(e.rating);
      if (Number.isInteger(e.votes)) v.votes = e.votes;
      const released = e.airDate ? isoDate(e.airDate) : null;
      if (released) v.released = released;
    }
  }
}

// TMDB seasons in the episode list (3.37.0).
//
// Outside Iraq CinemaBox names only one season of a series, so the library
// (on Cloudflare) cannot read the other season ids, and a season uploaded
// long after the first one was missing from the page. TMDB is the source of
// truth for which seasons and episodes a series has: every aired season TMDB
// lists is shown, numbered as TMDB numbers it. Playing an episode needs no
// season id here: the CinemaBox plugin runs on the user's device (an Iraqi
// network, where CinemaBox lists every season) and opens the season by its
// number. Nothing to sync, nothing for the user to do.
// Added only when the numbering agrees: every season CinemaBox already has
// is a season TMDB lists, with no more episodes than TMDB's (+2), so TMDB's
// season N is CinemaBox's season N. Dubbed copies are left as CinemaBox lists
// them (only some seasons may be dubbed). Episodes CinemaBox has always win.
export const TMDB_EPISODE_SLACK = 2;
export function addTmdbSeasons(meta, record, { cbxName = "", now = Date.now() } = {}) {
  if (!meta || meta.type !== "series" || !record || record.none || !Array.isArray(meta.videos)) return 0;
  if (isDubbed(cbxName)) return 0;
  const listed = (Array.isArray(record.seasons) ? record.seasons : []).filter((s) => Number.isInteger(s?.number) && s.number >= 1);
  if (!listed.length) return 0;
  const today = new Date(now).toISOString().slice(0, 10);
  const have = new Map();
  for (const v of meta.videos) {
    if (v?.upcoming) continue;
    const n = Number(v?.season);
    if (Number.isInteger(n) && n >= 1) have.set(n, (have.get(n) || 0) + 1);
  }
  const byNumber = new Map(listed.map((s) => [s.number, s]));
  for (const [n, count] of have) {
    const t = byNumber.get(n);
    const tmdbCount = Array.isArray(record.episodes?.[n]) ? record.episodes[n].length : t?.episodeCount;
    if (!t || !Number.isInteger(tmdbCount) || count > tmdbCount + TMDB_EPISODE_SLACK) return 0;
  }
  const added = [];
  for (const s of listed.sort((a, b) => a.number - b.number)) {
    if (have.has(s.number)) continue;
    const eps = Array.isArray(record.episodes?.[s.number]) ? record.episodes[s.number].filter((e) => Number.isInteger(e?.e) && e.e >= 1) : null;
    // Aired episodes only (the coming ones are added by addUpcomingEpisodes).
    const aired = eps
      ? eps.filter((e) => e.airDate && e.airDate.slice(0, 10) <= today)
      : s.airDate && s.airDate <= today && Number.isInteger(s.episodeCount) && s.episodeCount > 0 && !ONGOING_STATUS.has(record.status)
        ? Array.from({ length: s.episodeCount }, (_, i) => ({ e: i + 1 }))
        : [];
    for (const e of aired) {
      const video = { id: `${meta.id}:${s.number}:${e.e}`, title: goodName(e.name) || `الحلقة ${e.e}`, season: s.number, episode: e.e };
      if (e.overview) video.overview = ltr(e.overview);
      if (e.still) video.thumbnail = e.still;
      if (Number.isInteger(e.runtime) && e.runtime > 0) video.runtime = e.runtime;
      if (Number(e.rating) > 0) video.rating = Number(e.rating);
      const released = e.airDate ? isoDate(e.airDate) : null;
      if (released) video.released = released;
      added.push(video);
    }
  }
  meta.app_extras = { ...(meta.app_extras || {}), tmdbSeasonEpisodes: added.length };
  if (!added.length) return 0;
  meta.videos = [...meta.videos, ...added].sort((a, b) => (Number(a.season) || 0) - (Number(b.season) || 0) || (Number(a.episode) || 0) - (Number(b.episode) || 0));
  return added.length;
}

// Coming episodes in the episode list (3.22.1), as Cinemeta lists them: the
// episodes TMDB dates after today (the rest of a running season, the next
// season) and, for an announced season without episode pages yet, its
// episodes numbered 1..N (one when the count is unknown). Each is marked
// "[قريباً]" with its date, has upcoming: true, and never replaces an
// episode CinemaBox has. Nuvio shows them as not aired yet.
export const SOON_MARK = "[قريباً]";
export const UPCOMING_MAX = 40;
export function addUpcomingEpisodes(meta, record, now = Date.now()) {
  if (!meta || meta.type !== "series" || !record || record.none || !Array.isArray(meta.videos)) return 0;
  const today = new Date(now).toISOString().slice(0, 10);
  const have = new Set(meta.videos.map((v) => `${v.season}:${v.episode}`));
  const info = seasonsInfo(record, meta.videos, now);
  const episodes = record.episodes || {};
  const added = [];
  const add = (season, number, e) => {
    if (added.length >= UPCOMING_MAX || have.has(`${season}:${number}`)) return;
    have.add(`${season}:${number}`);
    const day = e?.airDate && /^\d{4}-\d{2}-\d{2}/.test(e.airDate) ? e.airDate.slice(0, 10) : null;
    const name = goodName(e?.name);
    const when = day ? `تُعرض في ${day}` : "موعد عرضها لم يُعلن بعد";
    const video = {
      id: `${meta.id}:${season}:${number}`,
      title: `${name || `الحلقة ${number}`} ${SOON_MARK}`,
      season,
      episode: number,
      overview: e?.overview ? `${when}\n\n${ltr(e.overview)}` : when,
      upcoming: true,
      available: false,
    };
    const released = day ? isoDate(day) : null;
    if (released) video.released = released;
    if (e?.still || meta.background) video.thumbnail = e?.still || meta.background;
    added.push(video);
  };
  // Episodes dated after today, in any season TMDB lists.
  for (const [n, eps] of Object.entries(episodes)) {
    const season = Number(n);
    if (!(season >= 1) || !Array.isArray(eps)) continue;
    for (const e of eps) if (Number.isInteger(e?.e) && e.e >= 1 && e.airDate && e.airDate.slice(0, 10) > today) add(season, e.e, e);
  }
  // The next season: its listed episodes without a date, or 1..N.
  const ns = info?.nextSeason;
  if (ns) {
    const listed = (Array.isArray(episodes[ns.season]) ? episodes[ns.season] : []).filter((e) => Number.isInteger(e?.e) && e.e >= 1);
    if (listed.length) for (const e of listed) add(ns.season, e.e, e.airDate ? e : { ...e, airDate: e.e === 1 ? ns.airDate : null });
    else for (let i = 1; i <= Math.max(1, Math.min(Number(ns.episodes) || 1, UPCOMING_MAX)); i++) add(ns.season, i, { airDate: i === 1 ? ns.airDate : null });
  }
  if (!added.length) return 0;
  meta.videos = [...meta.videos, ...added].sort((a, b) => (Number(a.season) || 0) - (Number(b.season) || 0) || (Number(a.episode) || 0) - (Number(b.episode) || 0));
  meta.behaviorHints = { ...(meta.behaviorHints || {}), hasScheduledVideos: true };
  meta.app_extras = { ...(meta.app_extras || {}), upcomingEpisodes: added.length };
  return added.length;
}

// Name shown for the title: the enrichment title (Arabic, then English, then
// original). A dubbed CinemaBox copy keeps the mark so it is not confused
// with the original in Nuvio.
// A name in a script the users of this library do not read (Chinese,
// Korean...) is skipped for a readable one: TMDB answers the original name
// when it has no Arabic title, while CinemaBox usually has the English one.
function titleName(record, cbxName) {
  const t = record.titles || {};
  const name =
    // TMDB's "Arabic" title is the original one when it has no translation
    // ("Perfectos mentirosos"): it counts as Arabic only in Arabic letters.
    (isReadableName(t.ar) && /[\u0600-\u06FF]/.test(t.ar) ? t.ar : null) ||
    // Same for English: an "English" title equal to the original one is no
    // translation, and CinemaBox's own name is preferred to it.
    (isReadableName(t.en) && (t.en !== t.original || !isReadableName(cbxName)) ? t.en : null) ||
    (isReadableName(cbxName) ? cbxName : null) ||
    [t.original, t.ar, t.en].find(Boolean) ||
    null;
  if (!name) return cbxName;
  return isDubbed(cbxName) && !isDubbed(name) ? `${name} (مدبلج)` : name;
}

const people = (list) =>
  list.map((p) => ({
    name: p.name,
    ...(p.character ? { character: p.character } : {}),
    ...(p.photo ? { photo: p.photo } : {}),
    ...(isTmdbId(p.id) ? { tmdbId: p.id } : {}),
  }));

// TMDB trailers in the fields Nuvio reads (MetaDetailsParser: source/key,
// name, type, official, published_at), plus the Stremio ones.
// Stremio and Nuvio accept the type "Trailer" only (3.47.1): TMDB teasers are
// sent as trailers; clips and featurettes only when there is no trailer.
const TRAILER_KINDS = new Set(["Trailer", "Teaser"]);
const trailersOf = (all) => {
  const main = all.filter((t) => TRAILER_KINDS.has(t.type || "Trailer"));
  return (main.length ? main : all).map((t) => ({
    source: t.key,
    ytId: t.key,
    site: "YouTube",
    type: "Trailer",
    ...(t.name ? { name: t.name } : {}),
    ...(t.official ? { official: true } : {}),
    ...(t.publishedAt ? { published_at: t.publishedAt } : {}),
  }));
};


// CinemaBox labels its rating "IMDb", but for many titles (new, Arabic) it
// is TMDB's average of a few votes ("الزرفة": 6.7 from 3 TMDB votes, IMDb
// 3.4). The same value as a TMDB rating of under 100 votes is not shown as
// IMDb's.
export function cbxImdbRating(value, record) {
  const v = Number(value);
  if (!value || !Number.isFinite(v)) return "";
  // A whole number ("5", "7") is CinemaBox's own placeholder, not IMDb's: 72%
  // of them were more than 0.5 off the IMDb rating (Cinemeta comparison).
  if (Number.isInteger(v) && !/\.\d/.test(String(value))) return "";
  const tmdb = record?.ratings?.tmdb;
  const t = Number(tmdb?.value);
  if (Number.isFinite(t) && Math.round(t * 10) / 10 === Math.round(v * 10) / 10 && !(Number(tmdb?.votes) >= 100)) return "";
  return String(value);
}

export function applyEnrichment(meta, record, { titleUrl = "", now = Date.now() } = {}) {
  // Not found on either enrichment source: the CinemaBox meta, unchanged.
  if (!meta || !record || record.none) return meta;

  const cbxName = meta.name || "";
  const cbxRating = cbxImdbRating(meta.imdbRating, record);
  if (!cbxRating) delete meta.imdbRating;
  meta.name = titleName(record, meta.name);
  if (record.poster) {
    meta.poster = record.poster;
    meta.posterShape = "poster";
  }
  if (record.backdrop) meta.background = record.backdrop;
  if (record.logo) meta.logo = record.logo;
  if (!meta.trailers?.length && record.trailers?.length) meta.trailers = trailersOf(record.trailers);

  const seasons = meta.type === "series" ? seasonsInfo(record, meta.videos, now) : null;
  const block = enrichmentBlock(record, { titleUrl, cbxRating, seasons });
  const story = ltr(record.overview || meta.description || "");
  // The coming season / episode first, where it is seen without scrolling.
  const { headline } = seasonLines(seasons);
  meta.description = [headline, story, block].filter(Boolean).join("\n\n");

  if (record.ids?.imdb) meta.imdb_id = record.ids.imdb;
  if (record.countries?.length) meta.country = record.countries.join("، ");
  if (record.originalLanguage) meta.language = record.originalLanguage;
  if (record.statusAr) meta.status = record.statusAr;
  if (record.awards) meta.awards = record.awards;
  if (record.genres?.length) meta.genres = [...new Set(record.genres)];
  const directors = (record.directors || []).map((p) => p.name).filter(Boolean);
  const writers = (record.writers || []).map((p) => p.name).filter(Boolean);
  if (directors.length) meta.director = [...new Set(directors)];
  if (writers.length) meta.writer = [...new Set(writers)];

  const released = record.released ? isoDate(record.released) : null;
  if (released) {
    meta.released = released;
    meta.releaseInfo = released.slice(0, 4);
  } else if (record.year) {
    meta.releaseInfo = String(record.year);
  }
  if (record.type === "series" && (record.released || record.year)) {
    const first = record.released ? record.released.slice(0, 4) : String(record.year);
    const last = record.lastAirDate ? record.lastAirDate.slice(0, 4) : record.yearEnd ? String(record.yearEnd) : "";
    meta.releaseInfo = seriesYears(first, last, ONGOING_STATUS.has(record.status)) || first;
  }
  // Records built before 3.10.8 have no series runtime (TMDB episode_run_time
  // empty): the runtime of their stored episodes.
  const runtime = record.runtime || (record.type === "series" ? seriesRuntime(null, record.episodes) : null);
  // A film: the CinemaBox file length wins over a TMDB runtime far from it
  // (same rule as buildRecord, for records built before 3.10.15).
  const file = record.type === "movie" ? parseInt(String(meta.runtime || ""), 10) : NaN;
  const far = Number.isFinite(file) && file > 0 && runtime && Math.abs(file - runtime) > Math.max(15, Math.round(Math.max(file, runtime) * 0.12));
  if (runtime && !far) meta.runtime = `${runtime} min`;
  // imdbRating is an IMDb rating (OMDb). Without it the CinemaBox value (also
  // IMDb's, per CinemaBox) stays; TMDB's rating is listed in the block.
  if (record.ratings?.imdb?.value) meta.imdbRating = String(record.ratings.imdb.value);
  if (record.lastAirDate) meta.lastAirDate = record.lastAirDate;

  const extras = meta.app_extras || {};
  if (record.cast?.length) {
    extras.cast = people(record.cast);
    meta.cast = [...new Set(record.cast.map((c) => c.name).filter(Boolean))];
  }
  if (record.directors?.length) extras.directors = people(record.directors.map(({ character, ...p }) => p));
  if (record.writers?.length) extras.writers = people(record.writers.map(({ character, ...p }) => p));
  if (record.certification) {
    extras.certification = record.certification;
    const guide = ageGuide(record.certification);
    if (guide) {
      extras.ageGuide = { ...guide, ...(record.certificationRegion ? { region: record.certificationRegion } : {}) };
      if (guide.family) extras.familyFriendly = true;
    }
  }
  const themes = themeTags(record.keywords);
  if (themes.length) extras.themes = themes;
  const warnings = warningTags(record.keywords);
  if (warnings.length) extras.warnings = warnings;
  const stinger = postCredits(record.keywords);
  if (stinger) extras.postCredits = stinger;
  if (record.watch) extras.watchProviders = record.watch;
  if (record.localRelease) extras.localRelease = record.localRelease;
  const official = officialLinks(record.pages, record.watch);
  if (official.length) meta.links = [...(Array.isArray(meta.links) ? meta.links.filter((l) => l?.category !== "روابط رسمية") : []), ...official];
  if (record.lastAirDate) extras.lastAirDate = record.lastAirDate;
  if (meta.type === "series" && Array.isArray(record.seasons)) {
    const posters = { ...(extras.seasonPosters || {}) };
    for (const s of record.seasons) if (Number.isInteger(s.number) && s.number >= 0 && s.poster) posters[String(s.number)] = s.poster;
    if (Object.keys(posters).length) extras.seasonPosters = posters;
  }
  if (seasons) {
    extras.seasonsInfo = seasons.seasons;
    if (seasons.nextSeason) extras.nextSeason = seasons.nextSeason;
    if (seasons.nextEpisode) extras.nextEpisode = seasons.nextEpisode;
  }
  meta.app_extras = extras;

  if (meta.type === "series") {
    applyEpisodes(meta.videos, record.episodes);
    addTmdbSeasons(meta, record, { cbxName, now });
    addUpcomingEpisodes(meta, record, now);
    const posters = extras.seasonPosters || {};
    for (const v of meta.videos || []) if (posters[String(v.season)]) v.seasonPoster = posters[String(v.season)];
  }
  return meta;
}
