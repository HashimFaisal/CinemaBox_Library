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
  [9717, "مقتبس من قصص مصورة"],
  [13141, "مقتبس من مانغا"],
  [41645, "مقتبس من لعبة فيديو"],
  [15101, "مقتبس من كتاب أطفال"],
  [156866, "مقتبس من قصة قصيرة"],
  [9714, "إعادة إنتاج"],
  [9663, "جزء ثانٍ"],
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
  [33465, "عوالم موازية"],
  [4563, "واقع افتراضي"],
  [161176, "أوبرا فضائية"],
  [234213, "سيف وسحر"],
  [12554, "تنانين"],
  [10541, "لعنة"],
  [1930, "اختطاف"],
  [11800, "وثائقي ساخر"],
  [11322, "بطولة نسائية"],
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

const clean = (title) => String(title || "").replace(/\s*\[(?:جديد|قريباً|فلر|مختلط|ملخص|الأعلى تقييماً|نهاية الموسم|الحلقة الأخيرة|حلقة طويلة)\]/g, "").trim();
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
  // Awards in Arabic (3.24.0): the block line and meta.awards.
  let badge = null;
  if (!ex.awardsAr) {
    const line = /^الجوائز والترشيحات: (.+)$/m.exec(text)?.[1];
    const ar = awardsArabic(meta.awards || (line && line !== "غير متاح" ? line : ""));
    if (ar) {
      if (line) text = text.replace(/^الجوائز والترشيحات: .+$/m, `الجوائز والترشيحات: ${ar.text}`);
      meta.awards = ar.text;
      meta.app_extras = { ...(meta.app_extras || ex), awardsAr: ar.text, ...(ar.badge ? { awardsBadge: ar.badge } : {}) };
      badge = ar.badge;
    }
  } else badge = ex.awardsBadge || null;
  if (!text.startsWith(QUICK_MARK)) {
    const tags = [guide ? guide.label : null, ...themes.slice(0, 3)].filter(Boolean);
    if (ex.postCredits) tags.push(POST_CREDITS_TAG);
    if (warnings.length) tags.push(`تنبيه: ${warnings.join("، ")}`);
    const second = [...(Array.isArray(ex.quickTags) ? ex.quickTags : []), badge, ...criticScores(text)].filter(Boolean);
    // A line with the age alone repeats Nuvio's own badge: only with themes,
    // warnings, an award or a critics score.
    const lines = [themes.length || warnings.length || ex.postCredits ? tags.join(" · ") : null, second.length ? second.join(" · ") : null].filter(Boolean);
    if (lines.length) text = `${QUICK_MARK}${lines.join("\n")}\n\n${text}`;
  }
  meta.description = text;
  return meta;
}

// ---------------------------------------------------------------------------
// Awards in Arabic (3.24.0). OMDb writes them in English: "Won 2 Oscars. 164
// wins & 165 nominations total" -> "فاز بجائزتي أوسكار. 164 جائزة و165
// ترشيحاً في المجموع". A part that is not understood stays as it is.

const BODIES = [
  [/^oscars?$/i, "أوسكار"],
  [/^primetime emmys?$/i, "إيمي"],
  [/^emmys?$/i, "إيمي"],
  [/^golden globes?$/i, "غولدن غلوب"],
  [/^bafta(?: film| tv)? awards?$/i, "بافتا"],
];
const bodyAr = (name) => BODIES.find(([re]) => re.test(name.trim()))?.[1] || null;

// "جائزة أوسكار واحدة", "جائزتي أوسكار", "3 جوائز أوسكار", "11 جائزة أوسكار"
function prizes(n, body) {
  if (n === 1) return `جائزة ${body} واحدة`;
  if (n === 2) return `جائزتي ${body}`;
  if (n >= 3 && n <= 10) return `${n} جوائز ${body}`;
  return `${n} جائزة ${body}`;
}
const winsAr = (n) => (n === 1 ? "جائزة واحدة" : n === 2 ? "جائزتان" : n >= 3 && n <= 10 ? `${n} جوائز` : `${n} جائزة`);
const nomsAr = (n) => (n === 1 ? "ترشيح واحد" : n === 2 ? "ترشيحان" : n >= 3 && n <= 10 ? `${n} ترشيحات` : `${n} ترشيحاً`);

// -> { text, badge } | null. badge: the main award won (or nominated for),
// for the quick line.
const spaced = (t) => t.replace(/(بـ|لـ)(\d)/g, "$1 $2");
export function awardsArabic(awards) {
  const src = String(awards || "").trim();
  if (!src || /^n\/a$/i.test(src)) return null;
  let badge = null;
  const parts = src.split(/\.\s*/).map((p) => p.trim()).filter(Boolean).map((p) => {
    let m = /^Won (\d+) (.+)$/i.exec(p);
    if (m && bodyAr(m[2])) {
      const t = spaced(`فاز بـ${prizes(Number(m[1]), bodyAr(m[2]))}`.replace("فاز بـجائز", "فاز بجائز"));
      badge ||= t;
      return t;
    }
    m = /^Nominated for (\d+) (.+)$/i.exec(p);
    if (m && bodyAr(m[2])) {
      const t = spaced(`رُشّح لـ${prizes(Number(m[1]), bodyAr(m[2]))}`.replace("لـجائز", "لجائز"));
      badge ||= t;
      return t;
    }
    m = /^(\d+) wins? & (\d+) nominations?(?: total)?$/i.exec(p);
    if (m) return `${winsAr(Number(m[1]))} و${nomsAr(Number(m[2]))} في المجموع`;
    m = /^(\d+) wins?(?: total)?$/i.exec(p);
    if (m) return `${winsAr(Number(m[1]))} في المجموع`;
    m = /^(\d+) nominations?(?: total)?$/i.exec(p);
    if (m) return `${nomsAr(Number(m[1]))} في المجموع`;
    return p;
  });
  return { text: parts.join(". "), badge };
}

// ---------------------------------------------------------------------------
// Season and series finale (3.24.0, as TMDB's episode types): the last
// episode of a season TMDB counts is "[نهاية الموسم]", and the last episode
// of an ended series "[الحلقة الأخيرة]". From app_extras.seasonsInfo, which
// every series page has (3.21.0), at answer time.

export const SEASON_FINALE = "[نهاية الموسم]";
export const SERIES_FINALE = "[الحلقة الأخيرة]";
const ENDED = new Set(["منتهي", "ملغى", "Ended", "Canceled"]);

export function applyFinales(meta) {
  if (!meta || meta.type !== "series" || !Array.isArray(meta.videos) || meta.app_extras?.finales !== undefined) return meta;
  const seasons = Array.isArray(meta.app_extras?.seasonsInfo) ? meta.app_extras.seasonsInfo : [];
  const counted = seasons.filter((s) => Number.isInteger(s?.season) && s.season >= 1 && Number.isInteger(s.episodes) && s.episodes >= 2);
  if (!counted.length) return meta;
  const ended = ENDED.has(String(meta.status || "")) && !meta.app_extras?.nextSeason;
  const lastSeason = Math.max(...seasons.map((s) => Number(s?.season) || 0));
  // A season where CinemaBox has a higher episode number than TMDB counts
  // has another numbering: no mark.
  const top = new Map();
  for (const v of meta.videos) if (Number(v?.season) >= 1) top.set(Number(v.season), Math.max(top.get(Number(v.season)) || 0, Number(v.episode) || 0));
  const marks = new Map();
  for (const s of counted) {
    if ((top.get(s.season) || 0) > s.episodes) continue;
    marks.set(`${s.season}:${s.episodes}`, ended && s.season === lastSeason ? SERIES_FINALE : SEASON_FINALE);
  }
  let n = 0;
  meta.videos = meta.videos.map((v) => {
    const mark = marks.get(`${v?.season}:${v?.episode}`);
    if (!mark || String(v.title || "").includes(mark)) return v;
    n++;
    return { ...v, title: `${v.title || ""} ${mark}`.trim() };
  });
  meta.app_extras = { ...(meta.app_extras || {}), finales: n };
  return meta;
}

// Rotten Tomatoes / Metacritic of the information block, for the quick line.
export function criticScores(description) {
  const text = String(description || "");
  const rt = /^تقييم Rotten Tomatoes: (\d{1,3}%)$/m.exec(text)?.[1];
  const mc = /^تقييم Metacritic: (\d{1,3})\/100$/m.exec(text)?.[1];
  return [rt ? `Rotten Tomatoes ${rt}` : null, mc ? `Metacritic ${mc}` : null].filter(Boolean);
}

// ---------------------------------------------------------------------------
// 3.25.0: features of IMDb, Letterboxd, Box Office Mojo, Trakt and the
// "after credits" apps, all at answer time or from data already stored.

// Post-credits scenes (TMDB keywords "duringcreditsstinger" 179431 and
// "aftercreditsstinger" 179430, checked on themoviedb.org), as the
// "After Credits" apps: tells the viewer to wait for the end of the credits.
export const STINGERS = { during: 179431, after: 179430 };
export function postCredits(keywords) {
  const have = new Set((Array.isArray(keywords) ? keywords : []).map(Number));
  const during = have.has(STINGERS.during);
  const after = have.has(STINGERS.after);
  return during || after ? { during, after } : null;
}
export function postCreditsText(p) {
  if (!p) return "";
  if (p.during && p.after) return "نعم — مشهد أثناء التترات وآخر بعد نهايتها";
  return p.after ? "نعم — مشهد بعد نهاية التترات" : "نعم — مشهد أثناء التترات";
}
export const POST_CREDITS_TAG = "انتظر مشهد ما بعد التترات";

// Box office verdict (Box Office Mojo / The Numbers): worldwide gross over
// budget. A film needs about 2.5 times its budget to cover marketing and the
// cinemas' share, the usual rule of the trade press.
export const BOX_OFFICE = { breakEven: 2.5, hit: 5, minBudget: 1e6 };
const dollars = (s) => {
  const m = /^\$([\d,]+)$/.exec(String(s || "").trim());
  return m ? Number(m[1].replace(/,/g, "")) : null;
};
export function boxOffice(budget, revenue) {
  const b = Number(budget);
  const r = Number(revenue);
  if (!(b >= BOX_OFFICE.minBudget) || !(r > 0)) return null;
  const ratio = Math.round((r / b) * 10) / 10;
  let verdict;
  if (ratio >= BOX_OFFICE.hit) verdict = "نجاح ساحق";
  else if (ratio >= BOX_OFFICE.breakEven) verdict = "نجاح تجاري";
  else if (ratio >= 1) verdict = "دون نقطة التعادل التقديرية";
  else verdict = "خسارة في شباك التذاكر";
  return { ratio, verdict, hit: ratio >= BOX_OFFICE.breakEven };
}
const times = (x) => (x >= 3 && x <= 10 && Number.isInteger(x) ? `${x} أضعاف` : x === 2 ? "ضعفي" : `${x} ضعف`);
export const boxOfficeText = (o) => (o ? `حصيلة شباك التذاكر: ${o.verdict} — الإيرادات ${times(o.ratio)} الميزانية (التعادل نحو ${BOX_OFFICE.breakEven} ضعف)` : "");

export function applyBoxOffice(meta) {
  if (!meta || meta.type !== "movie" || meta.app_extras?.boxOffice !== undefined) return meta;
  const text = String(meta.description || "");
  const budget = dollars(/^الميزانية: (.+)$/m.exec(text)?.[1]);
  const revenue = dollars(/^الإيرادات العالمية \(الإجمالي\): (.+)$/m.exec(text)?.[1]);
  const o = boxOffice(budget, revenue);
  if (!o) return meta;
  const rows = text.split("\n");
  const at = rows.findIndex((l) => l.startsWith("الربح التقديري:"));
  const after = at >= 0 ? at : rows.findIndex((l) => l.startsWith("الإيرادات العالمية (الإجمالي):"));
  rows.splice(after + 1, 0, boxOfficeText(o));
  meta.description = rows.join("\n");
  meta.app_extras = { ...(meta.app_extras || {}), boxOffice: o };
  return meta;
}

// Long episodes (Trakt / Plex runtimes): an episode much longer than the
// usual one of the series, often a double episode or a special finale.
export const LONG_MARK = "[حلقة طويلة]";
export const LONG = { minEpisodes: 6, factor: 1.4, extra: 15 };
export function applyLongEpisodes(meta) {
  if (!meta || meta.type !== "series" || !Array.isArray(meta.videos) || meta.app_extras?.longEpisodes !== undefined) return meta;
  const timed = meta.videos.filter((v) => Number(v?.season) >= 1 && Number(v?.runtime) > 0);
  if (timed.length < LONG.minEpisodes) return meta;
  const sorted = timed.map((v) => Number(v.runtime)).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const limit = Math.max(median * LONG.factor, median + LONG.extra);
  let n = 0;
  meta.videos = meta.videos.map((v) => {
    if (!(Number(v?.season) >= 1) || !(Number(v?.runtime) >= limit) || String(v.title || "").includes(LONG_MARK)) return v;
    n++;
    return { ...v, title: `${v.title || ""} ${LONG_MARK}`.trim() };
  });
  meta.app_extras = { ...(meta.app_extras || {}), longEpisodes: n, usualRuntime: median };
  return meta;
}

// Pages of the title on the big libraries (Stremio / Nuvio links): IMDb,
// IMDb's parents guide, Letterboxd (films) and Trakt, from the IMDb id.
export const LINKS_CATEGORY = "صفحات العمل";
export function externalLinks(meta) {
  const tt = [meta?.imdb_id, meta?.id].map((x) => String(x || "").split(":")[0]).find((x) => /^tt\d{5,10}$/.test(x));
  if (!tt) return [];
  const links = [
    { name: "IMDb", category: LINKS_CATEGORY, url: `https://www.imdb.com/title/${tt}/` },
    { name: "دليل الأهل (IMDb)", category: LINKS_CATEGORY, url: `https://www.imdb.com/title/${tt}/parentalguide` },
  ];
  if (meta.type === "movie") links.push({ name: "Letterboxd", category: LINKS_CATEGORY, url: `https://letterboxd.com/imdb/${tt}/` });
  links.push({ name: "Trakt", category: LINKS_CATEGORY, url: `https://trakt.tv/search/imdb/${tt}?id_type=${meta.type === "movie" ? "movie" : "show"}` });
  return links;
}
export function applyExternalLinks(meta) {
  if (!meta) return meta;
  const own = Array.isArray(meta.links) ? meta.links : [];
  if (own.some((l) => l?.category === LINKS_CATEGORY)) return meta;
  const add = externalLinks(meta);
  if (add.length) meta.links = [...own, ...add];
  return meta;
}

// ---------------------------------------------------------------------------
// 3.25.0 (second part): scores and badges of MDBList, Rotten Tomatoes,
// Letterboxd, SeriesGraph and Netflix, from the ratings and dates the page
// already shows. At answer time, no request.

// Ratings of the information block -> { imdb, imdbVotes, tmdb, rt, mc } (0-10 / 0-100).
export function pageRatings(description) {
  const text = String(description || "");
  const num = (s) => (s === undefined ? null : Number(String(s).replace(/,/g, "")));
  const imdb = /^تقييم IMDb: (\d+(?:\.\d+)?)\/10(?: \(([\d,]+) صوت\))?/m.exec(text);
  const tmdb = /^تقييم TMDB: (\d+(?:\.\d+)?)\/10(?: \(([\d,]+) صوت\))?/m.exec(text);
  const rt = /^تقييم Rotten Tomatoes: (\d{1,3})%$/m.exec(text);
  const mc = /^تقييم Metacritic: (\d{1,3})\/100$/m.exec(text);
  return {
    imdb: imdb ? Number(imdb[1]) : null,
    imdbVotes: imdb ? num(imdb[2]) : null,
    tmdb: tmdb ? Number(tmdb[1]) : null,
    tmdbVotes: tmdb ? num(tmdb[2]) : null,
    rt: rt ? Number(rt[1]) : null,
    mc: mc ? Number(mc[1]) : null,
  };
}

// Combined score out of 100 (MDBList): the mean of every rating the page has,
// with at least two of them. TMDB counts only with 50 votes or more.
export function combinedScore(r) {
  const parts = [];
  if (r.imdb > 0) parts.push(r.imdb * 10);
  if (r.tmdb > 0 && !(r.tmdbVotes !== null && r.tmdbVotes < 50)) parts.push(r.tmdb * 10);
  if (r.rt !== null) parts.push(r.rt);
  if (r.mc !== null) parts.push(r.mc);
  if (parts.length < 2) return null;
  return { score: Math.round(parts.reduce((a, b) => a + b, 0) / parts.length), sources: parts.length };
}

// Critics against the audience (Rotten Tomatoes' Tomatometer / Popcornmeter):
// Metacritic (or Rotten Tomatoes) against IMDb, 15 points apart or more.
export function criticsVsAudience(r) {
  if (!(r.imdb > 0)) return null;
  const critics = r.mc ?? r.rt;
  if (critics === null || critics === undefined) return null;
  const gap = critics - r.imdb * 10;
  if (gap >= 15) return { gap, text: "النقاد أحبّوه أكثر من الجمهور" };
  if (gap <= -15) return { gap, text: "الجمهور أحبّه أكثر من النقاد" };
  return { gap, text: "النقاد والجمهور متفقون" };
}

// Badges (Letterboxd / Reddit "hidden gem", Plex / Criterion "classic").
export function titleBadges(r, released, now = Date.now()) {
  const year = Number(String(released || "").slice(0, 4));
  const age = year > 1880 ? new Date(now).getUTCFullYear() - year : null;
  const badges = [];
  if (r.imdb >= 8 && r.imdbVotes >= 100000 && age !== null && age >= 25) badges.push("من الكلاسيكيات");
  else if (r.imdb >= 7.5 && r.imdbVotes >= 1000 && r.imdbVotes < 25000) badges.push("جوهرة مخفية");
  if (r.imdb >= 8.5 && r.imdbVotes >= 250000 && !badges.includes("من الكلاسيكيات")) badges.push("من الأعلى تقييماً عالمياً");
  return badges;
}

// Release anniversary (Letterboxd): within 7 days of the date, in any year.
const yearsAr = (n) => (n === 1 ? "عام واحد" : n === 2 ? "عامان" : n <= 10 ? `${n} أعوام` : `${n} عاماً`);
export function anniversary(released, now = Date.now()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(released || ""));
  if (!m) return null;
  const today = new Date(now);
  const y = today.getUTCFullYear();
  for (const year of [y - 1, y, y + 1]) {
    const at = Date.UTC(year, Number(m[2]) - 1, Number(m[3]));
    const years = year - Number(m[1]);
    if (years >= 1 && Math.abs(at - now) <= 7 * 86400e3) return { years, date: `${m[1]}-${m[2]}-${m[3]}`, today: Math.abs(at - now) < 86400e3 };
  }
  return null;
}

// Limited series (Netflix "Limited Series"): an ended series of one season
// of at most 10 episodes.
export function limitedSeries(meta) {
  if (meta?.type !== "series" || !ENDED.has(String(meta.status || ""))) return null;
  const seasons = (Array.isArray(meta.app_extras?.seasonsInfo) ? meta.app_extras.seasonsInfo : []).filter((s) => Number(s?.season) >= 1);
  if (seasons.length !== 1 || !(seasons[0].episodes >= 1 && seasons[0].episodes <= 10)) return null;
  return { episodes: seasons[0].episodes };
}
const episodesAr = (n) => (n === 1 ? "حلقة واحدة" : n === 2 ? "حلقتين" : `${n} حلقات`);

export function applyScores(meta, now = Date.now()) {
  if (!meta || meta.app_extras?.combinedScore !== undefined) return meta;
  const r = pageRatings(meta.description);
  const combined = combinedScore(r);
  const versus = r.rt !== null || r.mc !== null ? criticsVsAudience(r) : null;
  const badges = titleBadges(r, meta.released, now);
  const ann = anniversary(meta.released, now);
  const limited = limitedSeries(meta);
  const lines = [];
  if (combined) lines.push(`التقييم المجمّع: ${combined.score}/100 (متوسط ${combined.sources} مصادر تقييم)`.replace("متوسط 2 مصادر", "متوسط مصدرين"));
  if (versus) lines.push(`رأي النقاد مقابل الجمهور: ${versus.text}`);
  if (badges.length) lines.push(`أوسمة العمل: ${badges.join(" · ")}`);
  if (ann) lines.push(`ذكرى الإصدار: ${ann.today ? "اليوم" : "هذا الأسبوع"} يكمل ${yearsAr(ann.years)} على صدوره (${ann.date})`);
  if (limited) lines.push(`نوع المسلسل: مسلسل قصير مكتمل — موسم واحد من ${episodesAr(limited.episodes)}`);
  if (!lines.length) return meta;
  const extras = { ...(meta.app_extras || {}), combinedScore: combined ? combined.score : null };
  if (versus) extras.criticsVsAudience = versus.text;
  if (badges.length) extras.badges = badges;
  if (ann) extras.anniversary = ann;
  if (limited) extras.limitedSeries = true;
  const tags = [...badges, limited ? "مسلسل قصير" : null, ann ? `الذكرى ${ann.years} لصدوره` : null].filter(Boolean);
  if (tags.length) extras.quickTags = tags;
  meta.app_extras = extras;
  const rows = String(meta.description || "").split("\n");
  let at = -1;
  rows.forEach((l, i) => { if (/^تقييم (IMDb|TMDB|Rotten Tomatoes|Metacritic):/.test(l)) at = i; });
  if (at >= 0) rows.splice(at + 1, 0, ...lines);
  else rows.push("", ...lines);
  meta.description = rows.join("\n");
  return meta;
}

// Season trend (SeriesGraph): from the season averages of applyEpisodeHighlights.
export function seasonTrend(seasons) {
  const s = Array.isArray(seasons) ? seasons.filter((x) => Number(x?.average) > 0) : [];
  if (s.length < 3) return null;
  const first = s[0].average;
  const last = s[s.length - 1].average;
  const top = s.reduce((a, b) => (b.average > a.average ? b : a));
  if (last - first >= 0.4) return `يتحسن مع المواسم (من ${first} إلى ${last})`;
  if (first - last >= 0.4) return `يتراجع في المواسم الأخيرة (من ${first} إلى ${last})`;
  if (top.season !== s[0].season && top.season !== s[s.length - 1].season && top.average - Math.max(first, last) >= 0.4) return `يبلغ ذروته في الموسم ${top.season} (${top.average})`;
  return "مستوى ثابت في كل المواسم";
}
export function applySeasonTrend(meta) {
  if (!meta || meta.type !== "series" || meta.app_extras?.seasonTrend !== undefined) return meta;
  const t = seasonTrend(meta.app_extras?.seasonRatings);
  if (!t) return meta;
  const rows = String(meta.description || "").split("\n");
  const at = rows.findIndex((l) => l.startsWith("أفضل موسم:"));
  if (at >= 0) rows.splice(at + 1, 0, `مسار المسلسل: ${t}`);
  else return meta;
  meta.description = rows.join("\n");
  meta.app_extras = { ...meta.app_extras, seasonTrend: t };
  return meta;
}
