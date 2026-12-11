// Title page features of the big streaming platforms (3.23.0). No new catalog
// and no new request at answer time:
//
// - Age guide (Netflix / Disney+ maturity rating): every age rating
//   ("PG-13", "TV-MA", "R15", "16+"...) read as an age with a short Arabic
//   explanation, "+13 — غير مناسب لمن هم دون 13 سنة", and a family mark.
//   The rating comes from OMDb (US) and, from 3.23.0, from TMDB with the
//   Gulf rating first (Saudi Arabia, the UAE), then the US / UK one.
// - Themes (Netflix "This title is..."): TMDB keywords of the title turned
//   into Arabic tags, "مبني على قصة حقيقية · سفر عبر الزمن · انتقام", and
//   content warnings ("مشاهد دموية"). Read in the same TMDB details request.
// - Quick line on top of the story (Apple TV / Netflix): "+13 · مبني على قصة
//   حقيقية · انتقام", seen without scrolling.
// - Best episodes (IMDb / SeriesGraph): the three best rated episodes of the
//   series marked "[الأعلى تقييماً]" in the episode list and listed in the
//   page, and the average rating of every season, from the episode ratings
//   the page already has (videos[].rating).
//
// The age guide, the quick line and the best episodes are applied when a page
// is answered (extras.js presentMeta), so stored pages get them at once.

// ---------------------------------------------------------------------------
// Age guide

// Ratings that are not a number. Value: age from which the title is meant.
const NAMED_AGES = {
  G: 0, "TV-G": 0, "TV-Y": 0, U: 0, AL: 0, "ALL": 0, "TOUS PUBLICS": 0, "TP": 0,
  "TV-Y7": 7, "TV-Y7-FV": 7, PG: 7, "TV-PG": 7, UC: 7,
  "PG-13": 13, "TV-14": 14, M: 15, "MA15+": 15,
  R: 17, "TV-MA": 18, "NC-17": 18, "R18+": 18, X: 18, "X18+": 18, "18A": 18, "R16": 16,
};
const IGNORED = /^(?:nr|not rated|unrated|approved|passed|tbc|tbd|n\/a|-|e10\+?)$/i;

// "PG-13" -> 13, "R15" -> 15, "16+" -> 16, "TV-MA" -> 18, "G" -> 0, junk -> null.
export function ratingAge(certification) {
  const c = String(certification || "").trim().toUpperCase();
  if (!c || IGNORED.test(c)) return null;
  if (Object.prototype.hasOwnProperty.call(NAMED_AGES, c)) return NAMED_AGES[c];
  const n = /(\d{1,2})/.exec(c);
  if (n) {
    const age = Number(n[1]);
    return age >= 0 && age <= 21 ? age : null;
  }
  return null;
}

// -> { certification, age, label, note, family } | null
export function ageGuide(certification) {
  const age = ratingAge(certification);
  if (age === null) return null;
  const cert = String(certification).trim();
  let note;
  if (age === 0) note = "مناسب لكل الأعمار";
  else if (age <= 7) note = "مناسب للأطفال بإشراف الأهل";
  else if (age <= 12) note = `يُنصح بإشراف الأهل لمن هم دون ${age} سنة`;
  else if (age <= 16) note = `غير مناسب لمن هم دون ${age} سنة`;
  else note = "للكبار فقط";
  const label = age === 0 ? "لكل الأعمار" : `+${age}`;
  return { certification: cert, age, label, note, family: age <= 7 };
}

export const ageText = (g) => (g ? `${g.certification} — ${g.label === "لكل الأعمار" ? g.note : `${g.label}: ${g.note}`}` : "");

// TMDB age rating of a title, Gulf first. details: TMDB movie/tv details with
// release_dates (movies) or content_ratings (series) appended.
export const RATING_REGIONS = ["SA", "AE", "US", "GB"];
export function tmdbCertification(details, kind) {
  if (!details) return null;
  const by = new Map();
  if (kind === "movie") {
    for (const r of details.release_dates?.results || []) {
      // Theatrical and digital releases first (types 3, 4), then any.
      const dates = Array.isArray(r?.release_dates) ? r.release_dates : [];
      const ordered = [...dates].sort((a, b) => rank(a?.type) - rank(b?.type));
      const found = ordered.map((d) => String(d?.certification || "").trim()).find((c) => ratingAge(c) !== null);
      if (found && r?.iso_3166_1) by.set(r.iso_3166_1, found);
    }
  } else {
    for (const r of details.content_ratings?.results || []) {
      const c = String(r?.rating || "").trim();
      if (r?.iso_3166_1 && ratingAge(c) !== null) by.set(r.iso_3166_1, c);
    }
  }
  for (const region of RATING_REGIONS) if (by.has(region)) return { value: by.get(region), region };
  return null;
}
const rank = (type) => ({ 3: 0, 4: 1, 2: 2, 5: 3, 6: 4, 1: 5 })[Number(type)] ?? 9;

// ---------------------------------------------------------------------------
// Themes and content warnings (TMDB keyword ids, checked on themoviedb.org)

export const THEMES = [
  [9672, "مبني على قصة حقيقية"],
  [5565, "سيرة ذاتية"],
  [818, "مقتبس من رواية"],
  [9715, "أبطال خارقون"],
  [180734, "أبطال خارقون"],
  [33637, "قوى خارقة"],
  [4379, "سفر عبر الزمن"],
  [10051, "عمليات سرقة"],
  [470, "جاسوسية"],
  [10391, "مافيا وعصابات"],
  [10714, "قاتل متسلسل"],
  [703, "تحقيق بوليسي"],
  [12565, "تشويق نفسي"],
  [9748, "انتقام"],
  [10349, "صراع من أجل البقاء"],
  [1562, "رهائن"],
  [378, "سجون"],
  [4565, "عالم ديستوبي"],
  [4458, "ما بعد نهاية العالم"],
  [12377, "زومبي"],
  [3133, "مصاصو دماء"],
  [162846, "أشباح"],
  [3358, "منزل مسكون"],
  [310, "ذكاء اصطناعي"],
  [14544, "روبوتات"],
  [9882, "الفضاء"],
  [9951, "كائنات فضائية"],
  [2343, "سحر"],
  [779, "فنون قتالية"],
  [1956, "الحرب العالمية الثانية"],
  [15060, "دراما تاريخية"],
  [9799, "كوميديا رومانسية"],
  [10123, "كوميديا سوداء"],
  [10683, "قصة نضوج"],
  [6270, "حياة المدرسة"],
  [6075, "رياضة"],
  [4344, "استعراضي غنائي"],
  [11612, "مستشفيات وأطباء"],
  [6054, "صداقة"],
  [207317, "عيد الميلاد"],
];
export const WARNINGS = [
  [10292, "مشاهد دموية"],
  [236, "انتحار"],
  [10776, "مخدرات"],
  [155477, "مشاهد جنسية"],
];
export const THEMES_MAX = 5;

const pick = (ids, table, max) => {
  const have = new Set((Array.isArray(ids) ? ids : []).map(Number));
  const out = [];
  for (const [id, label] of table) if (have.has(id) && !out.includes(label)) out.push(label);
  return out.slice(0, max);
};
export const themeTags = (keywords) => pick(keywords, THEMES, THEMES_MAX);
export const warningTags = (keywords) => pick(keywords, WARNINGS, WARNINGS.length);

// TMDB keywords of the details (movies: keywords.keywords, series:
// keywords.results) -> ids.
export function tmdbKeywords(details) {
  const k = details?.keywords;
  const list = Array.isArray(k?.keywords) ? k.keywords : Array.isArray(k?.results) ? k.results : [];
  return [...new Set(list.map((x) => Number(x?.id)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 80);
}

// ---------------------------------------------------------------------------
// Best episodes and season ratings

export const BEST_MARK = "[الأعلى تقييماً]";
export const BEST = { count: 3, minRated: 6, minSeason: 3, minVotes: 5 };

// Episodes the page can rank: aired, regular seasons, a real rating. TMDB
// averages of one or two votes (10.0 from a single vote) are left out when the
// vote count is known; without it an exact 10 is left out.
function rated(videos) {
  return (Array.isArray(videos) ? videos : []).filter((v) => {
    if (!v || v.upcoming || v.available === false || !(Number(v.season) >= 1) || !(Number(v.episode) >= 1)) return false;
    const r = Number(v.rating);
    if (!(r > 0 && r <= 10)) return false;
    if (v.votes !== undefined && v.votes !== null) return Number(v.votes) >= BEST.minVotes;
    return r < 10;
  });
}

const clean = (title) => String(title || "").replace(/\s*\[(?:جديد|قريباً|فلر|مختلط|ملخص|الأعلى تقييماً)\]/g, "").trim();
const round1 = (n) => Math.round(n * 10) / 10;

// -> { best: [{ season, episode, title, rating, id }], seasons: [{ season, average, rated }] } | null
export function episodeHighlights(videos) {
  const list = rated(videos);
  if (list.length < BEST.minRated) return null;
  const values = list.map((v) => Number(v.rating));
  // Every episode with the same rating says nothing about the best ones.
  if (Math.max(...values) === Math.min(...values)) return null;
  const best = [...list]
    .sort((a, b) => Number(b.rating) - Number(a.rating) || a.season - b.season || a.episode - b.episode)
    .slice(0, BEST.count)
    .map((v) => ({ id: v.id, season: Number(v.season), episode: Number(v.episode), title: clean(v.title), rating: Number(v.rating) }));
  const per = new Map();
  for (const v of list) {
    const s = Number(v.season);
    if (!per.has(s)) per.set(s, []);
    per.get(s).push(Number(v.rating));
  }
  const seasons = [...per]
    .filter(([, r]) => r.length >= BEST.minSeason)
    .sort((a, b) => a[0] - b[0])
    .map(([season, r]) => ({ season, average: round1(r.reduce((x, y) => x + y, 0) / r.length), rated: r.length }));
  return { best, seasons };
}

export function highlightLines(h) {
  if (!h) return [];
  const lines = ["أفضل الحلقات تقييماً:"];
  for (const b of h.best) lines.push(`• الموسم ${b.season} الحلقة ${b.episode}${b.title && !/^الحلقة \d+$/.test(b.title) ? `: ${b.title}` : ""} — ${b.rating}/10`);
  if (h.seasons.length >= 2) {
    const top = h.seasons.reduce((a, b) => (b.average > a.average ? b : a));
    lines.push(`متوسط تقييم المواسم: ${h.seasons.map((s) => `الموسم ${s.season}: ${s.average}`).join(" · ")}`);
    lines.push(`أفضل موسم: الموسم ${top.season} (${top.average}/10)`);
  }
  return lines;
}

// Insert lines into the information block, before the production country
// (or at its end).
function insertLines(description, lines) {
  if (!lines.length) return description;
  const rows = String(description || "").split("\n");
  const at = rows.findIndex((l) => l.startsWith("بلد الإنتاج:"));
  if (at >= 0) rows.splice(at, 0, ...lines);
  else rows.push("", ...lines);
  return rows.join("\n").replace(/^\n+/, "");
}

export function applyEpisodeHighlights(meta) {
  if (!meta || meta.type !== "series" || meta.app_extras?.bestEpisodes) return meta;
  const h = episodeHighlights(meta.videos);
  if (!h) return meta;
  const ids = new Set(h.best.map((b) => b.id));
  meta.videos = meta.videos.map((v) => (ids.has(v.id) && !String(v.title || "").includes(BEST_MARK) ? { ...v, title: `${v.title || ""} ${BEST_MARK}`.trim() } : v));
  meta.description = insertLines(meta.description, highlightLines(h));
  meta.app_extras = { ...(meta.app_extras || {}), bestEpisodes: h.best, seasonRatings: h.seasons };
  return meta;
}

// ---------------------------------------------------------------------------
// Age guide and quick line, at answer time

const QUICK_MARK = "\u2060"; // marks the quick line (invisible), so it is added once

export function applyAgeAndThemes(meta) {
  if (!meta) return meta;
  const ex = meta.app_extras || {};
  const guide = ex.ageGuide || ageGuide(ex.certification);
  let text = String(meta.description || "");
  if (guide && !ex.ageGuide) {
    // The block line "التصنيف العمري: PG-13" gets its explanation.
    text = text.replace(/^التصنيف العمري: ([^\n—]+)$/m, (_, c) => `التصنيف العمري: ${ageText(ageGuide(c.trim()) || guide)}`);
    meta.app_extras = { ...ex, ageGuide: guide, ...(guide.family ? { familyFriendly: true } : {}) };
  }
  const themes = Array.isArray(ex.themes) ? ex.themes : [];
  const warnings = Array.isArray(ex.warnings) ? ex.warnings : [];
  if (!text.startsWith(QUICK_MARK)) {
    const parts = [guide ? guide.label : null, ...themes.slice(0, 3)].filter(Boolean);
    if (warnings.length) parts.push(`تنبيه: ${warnings.join("، ")}`);
    // A line with the age alone repeats Nuvio's own badge: only with themes
    // or warnings.
    if (themes.length || warnings.length) text = `${QUICK_MARK}${parts.join(" · ")}\n\n${text}`;
  }
  meta.description = text;
  return meta;
}
