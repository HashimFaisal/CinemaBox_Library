// Title page features of TV Time, Trakt, Bingeclock and Apple TV (3.26.0),
// applied when a page is answered (extras.js presentMeta), from what the page
// already has. No catalog, no request, no rebuild:
//
// - Countdown (TV Time): "الحلقة القادمة: الموسم 3 الحلقة 6 — 2026-12-18
//   (بعد 7 أيام)", and for a film not out yet.
// - Last aired episode and current season progress (Trakt): "آخر حلقة عُرضت:
//   الموسم 3 الحلقة 5 — قبل 3 أيام", "الموسم الحالي: عُرضت 5 من 10 حلقات".
// - Binge plan (Bingeclock): "خطة المشاهدة: حلقة يومياً ← 62 يوماً · 3 حلقات
//   يومياً ← 21 يوماً · متواصلة: يومان و4 ساعات".
// - Film length (Apple TV / Letterboxd): "مدة الفيلم: ساعتان و32 دقيقة — فيلم طويل".

const DAY = 86400e3;
const ENDED = new Set(["منتهي", "ملغى", "Ended", "Canceled"]);

const daysWord = (n) => (n === 1 ? "يوم واحد" : n === 2 ? "يومين" : n <= 10 ? `${n} أيام` : `${n} يوماً`);
const monthsWord = (n) => (n === 1 ? "شهر" : n === 2 ? "شهرين" : n <= 10 ? `${n} أشهر` : `${n} شهراً`);

// Whole days from today (UTC) to a "YYYY-MM-DD" date: future > 0, past < 0.
export function daysUntil(date, now = Date.now()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ""));
  if (!m) return null;
  const today = new Date(now);
  const t0 = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - t0) / DAY);
}

// 0 -> "اليوم", 1 -> "غداً", 9 -> "بعد 9 أيام", 75 -> "بعد نحو شهرين"; past: "أمس", "قبل 3 أيام".
export function whenText(days) {
  if (days === null || days === undefined) return "";
  if (days === 0) return "اليوم";
  if (days === 1) return "غداً";
  if (days === -1) return "أمس";
  const n = Math.abs(days);
  const years = Math.round(n / 365);
  const span = n > 540 ? `نحو ${years === 2 ? "سنتين" : years <= 10 ? `${years} سنوات` : `${years} سنة`}` : n > 60 ? `نحو ${monthsWord(Math.round(n / 30))}` : daysWord(n);
  return days > 0 ? `بعد ${span}` : `قبل ${span}`;
}

// Countdown after the dates of the next season / next episode lines (block
// and headline). A date already past says nothing (the page is older).
const NEXT_LINE = /^(الموسم القادم: |الحلقة القادمة|الموسم \d+ قادم: )(.*?)(\d{4}-\d{2}-\d{2})(.*)$/;
export function applyCountdown(meta, now = Date.now()) {
  if (!meta || meta.app_extras?.countdown !== undefined) return meta;
  const rows = String(meta.description || "").split("\n");
  let first = null;
  const out = rows.map((l) => {
    const m = NEXT_LINE.exec(l);
    if (!m || /\((?:بعد|اليوم|غداً)/.test(l)) return l;
    const d = daysUntil(m[3], now);
    if (d === null || d < 0) return l;
    if (first === null || d < first) first = d;
    return `${m[1]}${m[2]}${m[3]} (${whenText(d)})${m[4]}`;
  });
  // A film not out yet.
  if (meta.type === "movie") {
    const d = daysUntil(meta.released, now);
    if (d !== null && d > 0) {
      const at = out.findIndex((l) => l.startsWith("تاريخ الإصدار:"));
      if (at >= 0 && !out[at].includes("(بعد")) out[at] = `${out[at]} (يُعرض ${whenText(d)})`;
      first = d;
    }
  }
  if (first === null) return meta;
  meta.description = out.join("\n");
  meta.app_extras = { ...(meta.app_extras || {}), countdown: first };
  return meta;
}

// Aired episodes of the regular seasons.
const aired = (videos, now) =>
  (Array.isArray(videos) ? videos : []).filter((v) => {
    const at = Date.parse(v?.released || "");
    return v && !v.upcoming && v.available !== false && Number(v.season) >= 1 && Number.isFinite(at) && at <= now;
  });

// Last aired episode and the current season of a running series. Many
// episodes of CinemaBox have no date: the date is TMDB's last air date
// (app_extras.lastAirDate), the episode the one before TMDB's next episode,
// else the last dated one.
export function airing(meta, now = Date.now()) {
  if (meta?.type !== "series" || !meta.status || ENDED.has(String(meta.status))) return null;
  const ex = meta.app_extras || {};
  const list = aired(meta.videos, now);
  const dated = list.length
    ? list.reduce((a, b) => (Date.parse(b.released) > Date.parse(a.released) || (b.released === a.released && b.season * 1e4 + b.episode > a.season * 1e4 + a.episode) ? b : a))
    : null;
  const lastDate = /^\d{4}-\d{2}-\d{2}/.test(String(ex.lastAirDate || "")) && daysUntil(ex.lastAirDate, now) <= 0 ? String(ex.lastAirDate).slice(0, 10) : dated ? String(dated.released).slice(0, 10) : null;
  if (!lastDate) return null;
  let last = null;
  const ne = ex.nextEpisode;
  if (ne?.season >= 1 && ne.episode > 1) last = { season: Number(ne.season), episode: Number(ne.episode) - 1 };
  else if (dated && String(dated.released).slice(0, 10) === lastDate) last = { season: Number(dated.season), episode: Number(dated.episode) };
  const days = daysUntil(lastDate, now);
  let progress = null;
  if (last) {
    const info = (Array.isArray(ex.seasonsInfo) ? ex.seasonsInfo : []).find((s) => s?.season === last.season);
    if (info?.episodes > last.episode) progress = { season: last.season, aired: last.episode, total: info.episodes };
  }
  return { last: { ...(last || {}), date: lastDate, days }, progress };
}
const countEp = (n) => (n === 1 ? "حلقة واحدة" : n === 2 ? "حلقتان" : n <= 10 ? `${n} حلقات` : `${n} حلقة`);
export function airingLines(a) {
  if (!a) return [];
  const which = a.last.season ? `الموسم ${a.last.season} الحلقة ${a.last.episode} — ` : "";
  const lines = [`آخر حلقة عُرضت: ${which}${a.last.date} (${whenText(a.last.days)})`];
  if (a.progress) lines.push(`الموسم الحالي (${a.progress.season}): عُرض ${a.progress.aired} من ${countEp(a.progress.total)}، وبقي ${countEp(a.progress.total - a.progress.aired)}`);
  return lines;
}

// Binge plan from the watch time (extras.js watchTime).
const hoursWord = (n) => (n === 1 ? "ساعة" : n === 2 ? "ساعتان" : n <= 10 ? `${n} ساعات` : `${n} ساعة`);
const daysCount = (n) => (n === 1 ? "يوم واحد" : n === 2 ? "يومان" : n <= 10 ? `${n} أيام` : `${n} يوماً`);
export function nonstop(minutes) {
  const h = Math.round(minutes / 60);
  if (h < 24) return h <= 1 ? `${minutes} دقيقة` : hoursWord(h);
  const d = Math.floor(h / 24);
  const r = h % 24;
  return r ? `${daysCount(d)} و${hoursWord(r)}` : daysCount(d);
}
export function bingePlan(w) {
  if (!w || !(w.episodes >= 4) || !(w.minutes > 0)) return null;
  const per = w.minutes / w.episodes;
  const plan = [];
  plan.push(`حلقة يومياً ← ${daysCount(w.episodes)}`);
  if (w.episodes >= 9) plan.push(`3 حلقات يومياً ← ${daysCount(Math.ceil(w.episodes / 3))}`);
  plan.push(`متواصلة: ${nonstop(w.minutes)}`);
  const evening = w.minutes <= 300 ? (w.minutes <= 180 ? "يُشاهد كاملاً في سهرة واحدة" : "يُشاهد كاملاً في سهرتين") : null;
  return { text: `خطة المشاهدة: ${plan.join(" · ")}`, evening, perEpisode: Math.round(per) };
}
export function applyBingePlan(meta) {
  if (!meta || meta.type !== "series" || meta.app_extras?.bingePlan !== undefined) return meta;
  const p = bingePlan(meta.app_extras?.watchTime);
  if (!p) return meta;
  const rows = String(meta.description || "").split("\n");
  const at = rows.findIndex((l) => l.startsWith("مدة المشاهدة الكاملة:"));
  if (at < 0) return meta;
  rows.splice(at + 1, 0, p.evening ? `${p.text} — ${p.evening}` : p.text);
  meta.description = rows.join("\n");
  meta.app_extras = { ...meta.app_extras, bingePlan: p.text, ...(p.evening ? { quickWatch: true } : {}) };
  return meta;
}

export function applyAiring(meta, now = Date.now()) {
  if (!meta || meta.type !== "series" || meta.app_extras?.lastAired !== undefined) return meta;
  const a = airing(meta, now);
  if (!a) return meta;
  const rows = String(meta.description || "").split("\n");
  let at = rows.findIndex((l) => l.startsWith("الحلقات في كل موسم:"));
  if (at < 0) at = rows.findIndex((l) => l.startsWith("بلد الإنتاج:"));
  if (at < 0) return meta;
  rows.splice(at, 0, ...airingLines(a));
  meta.description = rows.join("\n");
  meta.app_extras = { ...meta.app_extras, lastAired: a.last, ...(a.progress ? { seasonProgress: a.progress } : {}) };
  return meta;
}

// Film length: "152 min" -> "ساعتان و32 دقيقة — فيلم طويل".
const minutesWord = (n) => (n === 1 ? "دقيقة واحدة" : n === 2 ? "دقيقتان" : n <= 10 ? `${n} دقائق` : `${n} دقيقة`);
export function runtimeText(runtime) {
  const m = parseInt(String(runtime || ""), 10);
  if (!(m > 0 && m < 1000)) return null;
  const h = Math.floor(m / 60);
  const r = m % 60;
  const hours = h === 0 ? "" : h === 1 ? "ساعة" : h === 2 ? "ساعتان" : `${h} ساعات`;
  const span = [hours, r ? minutesWord(r) : ""].filter(Boolean).join(" و");
  const kind = m < 80 ? "فيلم قصير" : m >= 150 ? "فيلم طويل" : "";
  return { minutes: m, text: kind ? `${span} — ${kind}` : span, kind };
}
export function applyRuntime(meta) {
  if (!meta || meta.type !== "movie" || meta.app_extras?.runtimeText !== undefined) return meta;
  const t = runtimeText(meta.runtime);
  if (!t) return meta;
  const rows = String(meta.description || "").split("\n");
  const at = rows.findIndex((l) => l.startsWith("تاريخ الإصدار:"));
  if (at < 0 || rows.some((l) => l.startsWith("مدة الفيلم:"))) return meta;
  rows.splice(at + 1, 0, `مدة الفيلم: ${t.text}`);
  meta.description = rows.join("\n");
  meta.app_extras = { ...meta.app_extras, runtimeText: t.text };
  return meta;
}

// ---------------------------------------------------------------------------
// 3.28.0

// Calendar reminder (TV Time / Trakt calendar): a Google Calendar link for
// the next episode, the next season or a film not out yet (all-day event).
export const REMINDER_CATEGORY = "تذكير";
const compact = (date) => date.replace(/-/g, "");
const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
export function reminder(meta, now = Date.now()) {
  const ex = meta?.app_extras || {};
  const name = String(meta?.name || "").trim();
  if (!name) return null;
  const candidates = [];
  if (meta.type === "series") {
    if (ex.nextEpisode?.airDate) candidates.push({ date: ex.nextEpisode.airDate, what: `${name} — الموسم ${ex.nextEpisode.season} الحلقة ${ex.nextEpisode.episode}` });
    if (ex.nextSeason?.airDate) candidates.push({ date: ex.nextSeason.airDate, what: `${name} — بداية الموسم ${ex.nextSeason.season}` });
  } else if (meta.type === "movie" && meta.released) {
    candidates.push({ date: String(meta.released).slice(0, 10), what: `${name} — موعد العرض` });
  }
  const next = candidates
    .filter((c) => /^\d{4}-\d{2}-\d{2}$/.test(String(c.date).slice(0, 10)) && daysUntil(c.date, now) >= 0)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  if (!next) return null;
  const date = String(next.date).slice(0, 10);
  const q = new URLSearchParams({ action: "TEMPLATE", text: next.what, dates: `${compact(date)}/${compact(nextDay(date))}`, details: "تذكير من سينما بوكس" });
  return { date, text: next.what, url: `https://calendar.google.com/calendar/render?${q.toString()}` };
}
export function applyReminder(meta, now = Date.now()) {
  if (!meta || (Array.isArray(meta.links) && meta.links.some((l) => l?.category === REMINDER_CATEGORY))) return meta;
  const r = reminder(meta, now);
  if (!r) return meta;
  meta.links = [...(Array.isArray(meta.links) ? meta.links : []), { name: `أضف إلى التقويم (${r.date})`, category: REMINDER_CATEGORY, url: r.url }];
  meta.app_extras = { ...(meta.app_extras || {}), reminder: { date: r.date, text: r.text } };
  return meta;
}

// Watch time of every season (Bingeclock), after its line in "الحلقات في
// كل موسم": "• الموسم 1: 7 حلقات — متوفرة كلها — نحو 5 ساعات".
export function seasonMinutes(meta) {
  const usual = parseInt(String(meta?.runtime || ""), 10);
  const per = new Map();
  for (const v of Array.isArray(meta?.videos) ? meta.videos : []) {
    if (!v || v.upcoming || v.available === false || !(Number(v.season) >= 1)) continue;
    const m = Number(v.runtime) > 0 ? Number(v.runtime) : usual > 0 ? usual : 0;
    if (!m) continue;
    per.set(Number(v.season), (per.get(Number(v.season)) || 0) + m);
  }
  return per;
}
const spanText = (minutes) => {
  // After "نحو": "ساعتين", not "ساعتان".
  if (minutes < 120) return `${minutes} دقيقة`;
  const h = Math.round(minutes / 60);
  return h === 2 ? "ساعتين" : h <= 10 ? `${h} ساعات` : `${h} ساعة`;
};
export function applySeasonTimes(meta) {
  if (!meta || meta.type !== "series" || meta.app_extras?.seasonMinutes !== undefined) return meta;
  const per = seasonMinutes(meta);
  if (per.size < 2) return meta;
  let changed = 0;
  const rows = String(meta.description || "").split("\n").map((l) => {
    const m = /^• الموسم (\d+): /.exec(l);
    if (!m || !per.has(Number(m[1])) || l.includes(" — نحو ")) return l;
    changed++;
    return `${l} — نحو ${spanText(per.get(Number(m[1])))}`;
  });
  if (!changed) return meta;
  meta.description = rows.join("\n");
  meta.app_extras = { ...meta.app_extras, seasonMinutes: Object.fromEntries(per) };
  return meta;
}
