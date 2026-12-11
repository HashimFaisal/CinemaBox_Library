// "ماذا أشاهد الليلة؟" (3.29.0): the user tells his mood, how much time he
// has and who he watches with; the library answers with ONE title of
// CinemaBox and says why ("لأن عندك ساعتين وتريد أن تضحك، هذا فيلم كوميدي
// مدته ساعة و50 دقيقة...").
//
// The pool is public/pv/tonight.json (scripts/build-tonight.mjs, every
// deploy): the library's well-rated titles with their genres, length, age
// rating and content warnings. Picking is pure and fast (no request): every
// title gets a score of mood + time + company + quality, and one of the best
// is chosen, a different one each day (and with "اقتراح آخر", n + 1).
import { loadAsset } from "./providers.js";

export const TONIGHT_KEY = "tonight";
export const TONIGHT_TOP = 12;

export const MOODS = [
  { id: "happy", label: "أريد أن أضحك", en: "I want to laugh", want: "وتريد أن تضحك", wantEn: "want to laugh", need: ["comedy"],
    weights: { comedy: 3, family: 1, romance: 0.8, music: 0.8, adventure: 0.5 }, avoid: ["horror", "war"], minus: { crime: -1.5, thriller: -1, drama: -0.5 } },
  { id: "sad", label: "مزاجي حزين", en: "Feeling sad", want: "ومزاجك حزين وتحتاج شيئاً دافئاً يرفع معنوياتك", wantEn: "need something warm to lift your mood", need: ["family", "romance", "comedy"],
    weights: { family: 2, romance: 2, comedy: 1.5, drama: 1.2, music: 1 }, avoid: ["horror", "war", "crime"], minus: { thriller: -2 }, calm: true },
  { id: "bored", label: "أشعر بالملل", en: "Feeling bored", want: "وتشعر بالملل وتريد شيئاً يشدّك", wantEn: "want something gripping", need: ["thriller", "mystery", "scifi", "adventure", "crime"],
    weights: { thriller: 2.5, mystery: 2.5, scifi: 2, adventure: 1.5, crime: 1.5, fantasy: 1 }, avoid: [], minus: { romance: -1, documentary: -3 } },
  { id: "action", label: "أريد أكشن", en: "I want action", want: "وتريد أكشن وحماساً", wantEn: "want action and thrills", need: ["action"],
    weights: { action: 3, adventure: 1.5, war: 1, scifi: 1, thriller: 1 }, avoid: [], minus: { documentary: -3 } },
];
// Tonight's pick with no choice (home row): any mood.
export const ANY_MOOD = { id: "any", label: "أي شيء", want: "", need: [], weights: { drama: 0.5, comedy: 0.5, thriller: 0.5, adventure: 0.5 }, avoid: [], minus: { documentary: -2 } };

export const TIMES = [
  { id: "1h", min: 60, label: "ساعة", en: "1 hour", have: "ساعة واحدة" },
  { id: "2h", min: 120, label: "ساعتان", en: "2 hours", have: "ساعتين" },
  { id: "3h", min: 180, label: "3 ساعات", en: "3 hours", have: "3 ساعات" },
];
export const COMPANY = [
  { id: "alone", label: "وحدي", en: "Alone", phrase: "وحدك", phraseEn: "" },
  { id: "family", label: "مع العائلة", en: "With family", phrase: "مع العائلة", phraseEn: "with your family" },
  { id: "friends", label: "مع الأصدقاء", en: "With friends", phrase: "مع أصدقائك", phraseEn: "with your friends" },
];

// TMDB genre names (Arabic first, English for titles without Arabic) -> keys.
const GENRES = [
  ["scifi", /خيال علمي|science fiction|sci-fi/i],
  ["comedy", /كوميد|comedy/i],
  ["animation", /رسوم متحركة|أنمي|animation/i],
  ["family", /عائل|family/i],
  ["kids", /أطفال|kids/i],
  ["romance", /رومان|romance/i],
  ["drama", /دراما|drama/i],
  // "رسوم متحركة" (animation) is not "حركة" (action).
  ["action", /(?<!مت)حركة|أكشن|action/i],
  ["adventure", /مغامر|adventure/i],
  ["thriller", /إثارة|تشويق|thriller|suspense/i],
  ["mystery", /غموض|mystery/i],
  ["crime", /جريمة|crime/i],
  ["horror", /رعب|horror/i],
  ["fantasy", /فانتازيا|fantasy/i],
  ["war", /حرب|war\b|war &/i],
  ["history", /تاريخ|history/i],
  ["music", /موسيق|music/i],
  ["documentary", /وثائق|documentary/i],
];
export function genreKeys(names) {
  const out = [];
  for (const name of Array.isArray(names) ? names : []) {
    const s = String(name || "");
    // "Action & Adventure", "Sci-Fi & Fantasy" (TMDB series genres): both parts.
    for (const [key, re] of GENRES) if (re.test(s) && !out.includes(key)) out.push(key);
  }
  return out;
}

export const GENRE_WORD = {
  comedy: "كوميدي", animation: "رسوم متحركة", family: "عائلي", romance: "رومانسي", drama: "درامي",
  action: "أكشن", adventure: "مغامرات", thriller: "إثارة", mystery: "غموض", crime: "جريمة",
  horror: "رعب", scifi: "خيال علمي", fantasy: "فانتازيا", war: "حربي", history: "تاريخي",
  music: "موسيقي", documentary: "وثائقي",
};

// ---- Arabic wording ---------------------------------------------------------

const minutesWord = (m) => (m === 1 ? "دقيقة واحدة" : m === 2 ? "دقيقتان" : m >= 3 && m <= 10 ? `${m} دقائق` : `${m} دقيقة`);
const hoursWord = (h) => (h === 1 ? "ساعة" : h === 2 ? "ساعتان" : h <= 10 ? `${h} ساعات` : `${h} ساعة`);
// 110 -> "ساعة و50 دقيقة", 120 -> "ساعتان", 45 -> "45 دقيقة"
export function duration(minutes) {
  const n = Math.round(Number(minutes) || 0);
  if (n <= 0) return "";
  const h = Math.floor(n / 60);
  const m = n % 60;
  if (!h) return minutesWord(m);
  return m ? `${hoursWord(h)} و${minutesWord(m)}` : hoursWord(h);
}
const episodesWord = (k) => (k === 1 ? "حلقة واحدة" : k === 2 ? "حلقتان" : k <= 10 ? `${k} حلقات` : `${k} حلقة`);
// Object form ("لمشاهدة حلقتين").
const episodesObject = (k) => (k === 1 ? "حلقة واحدة" : k === 2 ? "حلقتين" : k <= 10 ? `${k} حلقات` : `${k} حلقة`);

// ---- Choices ------------------------------------------------------------------

const byId = (list, id, fallback) => list.find((x) => x.id === id) || fallback;

// Query values (?mood=happy&time=2h&with=family) -> choice. Unknown -> default.
export function parseChoice({ mood, time, with: company } = {}) {
  return {
    mood: mood === "any" ? ANY_MOOD : byId(MOODS, String(mood || ""), ANY_MOOD),
    time: byId(TIMES, String(time || ""), TIMES[1]),
    company: byId(COMPANY, String(company || ""), COMPANY[0]),
  };
}

// The catalog filter of Nuvio: one option per choice ("أريد أن أضحك · ساعتان · مع العائلة").
export const SEP = " · ";
export function choiceLabel(c, lang = "ar") {
  const k = lang === "en" ? "en" : "label";
  return [c.mood[k], c.time[k], c.company[k]].join(SEP);
}
const allChoices = () => MOODS.flatMap((mood) => TIMES.flatMap((time) => COMPANY.map((company) => ({ mood, time, company }))));
export const TONIGHT_OPTIONS = allChoices().map((c) => choiceLabel(c));
// English names of the rows (settings "ln": "en", i18n.js).
export const TONIGHT_OPTIONS_EN = allChoices().map((c) => choiceLabel(c, "en"));
export function choiceOfLabel(label) {
  const parts = String(label || "").split(SEP).map((s) => s.trim());
  if (parts.length !== 3) return null;
  const is = (x, p) => x.label === p || x.en === p;
  const mood = MOODS.find((m) => is(m, parts[0]));
  const time = TIMES.find((t) => is(t, parts[1]));
  const company = COMPANY.find((c) => is(c, parts[2]));
  return mood && time && company ? { mood, time, company } : null;
}

// ---- Scoring ------------------------------------------------------------------

// Pool item: { t: "m"|"s", c: cbx, n: name, en, y: year, g: [genre keys],
//   l: original language (TMDB code), r: runtime (episode runtime for series), e: episodes, a: age | null,
//   w: 1 when it has content warnings, i: IMDb rating, v: votes,
//   q: weighted rating, p: poster }
const has = (it, key) => Array.isArray(it.g) && it.g.includes(key);

function timeFit(it, T, relaxed) {
  const r = Number(it.r) || 0;
  if (!r) return null;
  if (it.t === "m") {
    if (r > T + (relaxed ? 15 : 5)) return null;
    if (!relaxed && r < T * 0.55) return null;
    // Closer to the time the user has = better (a 1h50 film for 2 hours).
    return { score: 2.5 * Math.min(1, r / T) + (T >= 120 ? 0.6 : 0), whole: true, total: r };
  }
  if (r > T || r < 15) return null;
  const e = Number(it.e) || 0;
  const total = e ? r * e : 0;
  if (total && total <= T) return { score: 3.2, whole: true, total, episodes: e };
  const k = Math.floor(T / r);
  return { score: 1.6 + (T === 60 ? 1.2 : 0) - (T === 180 ? 0.4 : 0), whole: false, episodes: k };
}

function companyFit(it, company) {
  const age = it.a === null || it.a === undefined ? null : Number(it.a);
  if (company.id === "family") {
    if (it.w || has(it, "horror")) return null;
    if (age !== null ? age > 12 : !has(it, "family")) return null;
    return (has(it, "family") ? 1.5 : 0) + (age !== null && age <= 12 ? 0.5 : 0);
  }
  if (company.id === "friends") {
    const pop = Math.log10(Math.max(1, Number(it.v) || 1));
    return (has(it, "comedy") ? 1 : 0) + (has(it, "action") ? 0.8 : 0) + (has(it, "horror") ? 0.6 : 0) + Math.max(0, pop - 4.5);
  }
  return has(it, "drama") || has(it, "thriller") || has(it, "mystery") ? 0.4 : 0;
}

// Foreign titles only (American / European): no Arabic, Asian, Turkish or
// Indian titles, no anime, cartoons or animation. By the original language of
// the title (TMDB) and its genres; a title of unknown language is left out.
export const WESTERN_LANGUAGES = new Set([
  "en", "fr", "de", "es", "it", "pt", "nl", "sv", "da", "no", "nb", "nn", "fi", "is", "ga", "cy",
  "pl", "cs", "sk", "hu", "ro", "el", "ru", "uk", "hr", "sr", "bs", "sl", "bg", "et", "lv", "lt", "ca", "eu", "gl",
]);
export function allowedTitle(it) {
  if (!it || !WESTERN_LANGUAGES.has(String(it.l || "").toLowerCase())) return false;
  return !has(it, "animation") && !has(it, "kids");
}

export function scoreTitle(it, choice, relaxed = false) {
  if (!it || !Array.isArray(it.g) || !allowedTitle(it)) return null;
  const { mood, time, company } = choice;
  if (mood.need.length && !mood.need.some((k) => has(it, k))) return null;
  if (mood.avoid.some((k) => has(it, k))) return null;
  if (mood.calm && it.w) return null;
  if (has(it, "documentary") && mood.id !== "any") return null;
  const fit = timeFit(it, time.min, relaxed);
  if (!fit) return null;
  const comp = companyFit(it, company);
  if (comp === null) return null;
  let moodScore = 0;
  for (const [k, w] of Object.entries(mood.weights)) if (has(it, k)) moodScore += w;
  for (const [k, w] of Object.entries(mood.minus || {})) if (has(it, k)) moodScore += w;
  const quality = ((Number(it.q) || Number(it.i) || 6.5) - 7) * 3 + Math.min(1, Math.log10(Math.max(1, Number(it.v) || 1)) / 6);
  return { score: Math.min(moodScore, 5) + fit.score + comp + quality, fit };
}

// The genre the reason names: the strongest one of the mood the title has.
function mainGenre(it, mood) {
  const ranked = Object.entries(mood.weights).filter(([k]) => has(it, k)).sort((a, b) => b[1] - a[1]);
  const key = ranked[0]?.[0] || it.g.find((k) => GENRE_WORD[k]);
  return key ? GENRE_WORD[key] : "";
}

export function reasonOf(it, choice, fit) {
  const { mood, time, company } = choice;
  const head = ["لأن عندك", time.have, mood.want, company.id === "alone" ? "" : company.phrase].filter(Boolean).join(" ");
  const g = mainGenre(it, mood);
  let what;
  if (it.t === "m") what = `هذا فيلم${g ? ` ${g}` : ""} مدته ${duration(it.r)}`;
  else if (fit.whole) what = `هذا مسلسل قصير${g ? ` ${g}` : ""} تشاهده كاملاً الليلة (${episodesWord(fit.episodes)}، ${duration(fit.total)})`;
  else what = `هذا مسلسل${g ? ` ${g}` : ""} مدة حلقته ${minutesWord(Math.round(it.r))}، ويكفي وقتك لمشاهدة ${episodesObject(Math.max(1, fit.episodes))} الليلة`;
  const extra = [];
  if (company.id === "family") extra.push(it.a !== null && it.a !== undefined ? `ومناسب للعائلة (${Number(it.a) === 0 ? "لكل الأعمار" : `+${it.a}`})` : "ومناسب للعائلة");
  if (company.id === "friends" && Number(it.v) >= 200000) extra.push("ومن أشهر الأعمال لتشاهدوه معاً");
  const rating = Number(it.i) ? ` تقييمه ${Number(it.i).toFixed(1)} على IMDb.` : "";
  return `${head}، ${what}${extra.length ? `، ${extra.join("، ")}` : ""}.${rating}`;
}

// English reason of the website (3.30.0): the same facts as reasonOf.
const GENRE_EN = { comedy: "comedy", animation: "animated", family: "family", romance: "romance", drama: "drama", action: "action", adventure: "adventure", thriller: "thriller", mystery: "mystery", crime: "crime", horror: "horror", scifi: "sci-fi", fantasy: "fantasy", war: "war", history: "history", music: "music", documentary: "documentary" };
export function durationEn(minutes) {
  const n = Math.round(Number(minutes) || 0);
  if (n <= 0) return "";
  const h = Math.floor(n / 60);
  const m = n % 60;
  return [h ? `${h}h` : "", m ? `${m}m` : ""].filter(Boolean).join(" ");
}
export function reasonOfEn(it, choice, fit) {
  const { mood, time, company } = choice;
  const ranked = Object.entries(mood.weights).filter(([k]) => has(it, k)).sort((a, b) => b[1] - a[1]);
  const key = ranked[0]?.[0] || it.g.find((k) => GENRE_EN[k]);
  const g = key ? GENRE_EN[key] : "";
  const head = `You have ${time.en.toLowerCase()}${mood.wantEn ? ` and ${mood.wantEn}` : ""}${company.phraseEn ? ` ${company.phraseEn}` : ""}`;
  const eps = (k) => (k === 1 ? "1 episode" : `${k} episodes`);
  let what;
  if (it.t === "m") what = `this is a${/^[aeiou]/.test(g) ? "n" : ""} ${g ? `${g} ` : ""}movie that runs ${durationEn(it.r)}`;
  else if (fit.whole) what = `this is a short ${g ? `${g} ` : ""}series you can finish tonight (${eps(fit.episodes)}, ${durationEn(fit.total)})`;
  else what = `this is a${/^[aeiou]/.test(g) ? "n" : ""} ${g ? `${g} ` : ""}series with ${Math.round(it.r)}-minute episodes, so you can watch ${eps(Math.max(1, fit.episodes))} tonight`;
  const extra = [];
  if (company.id === "family") extra.push(it.a !== null && it.a !== undefined ? `and it is family-friendly (${Number(it.a) === 0 ? "all ages" : `${it.a}+`})` : "and it is family-friendly");
  if (company.id === "friends" && Number(it.v) >= 200000) extra.push("and it is one of the most popular picks to watch together");
  const rating = Number(it.i) ? ` Rated ${Number(it.i).toFixed(1)} on IMDb.` : "";
  return `${head}, so ${what}${extra.length ? `, ${extra.join(", ")}` : ""}.${rating}`;
}

// ---- Picking ------------------------------------------------------------------

// Baghdad / Gulf day (UTC+3): the pick changes at local midnight.
export function dayKey(now = new Date()) {
  return new Date(now.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}
export function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// The best titles for a choice, best first: [{ it, score, fit }].
export function rankTitles(items, choice, top = TONIGHT_TOP) {
  for (const relaxed of [false, true]) {
    const ranked = [];
    for (const it of items || []) {
      const s = scoreTitle(it, choice, relaxed);
      if (s) ranked.push({ it, ...s });
    }
    if (ranked.length) return ranked.sort((a, b) => b.score - a.score || (b.it.v || 0) - (a.it.v || 0) || a.it.c - b.it.c).slice(0, top);
  }
  return [];
}

// ONE title for the choice: one of the best, a different one each day; n
// ("اقتراح آخر") moves to the next one.
export function pickTonight(items, choice, { n = 0, now = new Date() } = {}) {
  const ranked = rankTitles(items, choice);
  if (!ranked.length) return null;
  const key = `${dayKey(now)}|${choice.mood.id}|${choice.time.id}|${choice.company.id}`;
  const step = Number.isInteger(Number(n)) && Number(n) > 0 ? Number(n) : 0;
  const { it, fit } = ranked[(hash(key) + step) % ranked.length];
  return { item: it, reason: reasonOf(it, choice, fit), reasonEn: reasonOfEn(it, choice, fit), choice, options: ranked.length };
}

// Hidden sections (3.32.0): titles of a row the user turned off ("m123" /
// "s456" keys, catalogs.js hiddenTitles) are never picked.
export function withoutHidden(items, exclude) {
  if (!items || !exclude || !exclude.size) return items;
  return items.filter((it) => !exclude.has(`${it.t === "s" ? "s" : "m"}${Number(it.c)}`));
}

export async function loadTonight() {
  const data = await loadAsset(TONIGHT_KEY);
  return Array.isArray(data?.items) ? data.items : null;
}

// Home row: tonight's pick (no choice) and one for every mood, each with its
// reason. With a choice (the row's filter): ONE title.
// -> raw CinemaBox items [{ id, type, reason }]
export async function tonightSlice(label, skip = 0, now = new Date(), exclude = null) {
  if (skip > 0) return [];
  const items = withoutHidden(await loadTonight(), exclude);
  if (!items) {
    const raw = [];
    raw.provisional = true;
    return raw;
  }
  const chosen = choiceOfLabel(label);
  const choices = chosen ? [chosen] : [ANY_MOOD, ...MOODS].map((mood) => ({ mood, time: TIMES[1], company: COMPANY[0] }));
  const out = [];
  const seen = new Set();
  for (const choice of choices) {
    // A title already shown for another mood: the next one.
    let got = null;
    for (let n = 0; n < TONIGHT_TOP; n++) {
      got = pickTonight(items, choice, { n, now });
      if (!got || !seen.has(`${got.item.t}${got.item.c}`)) break;
    }
    if (!got || seen.has(`${got.item.t}${got.item.c}`)) continue;
    seen.add(`${got.item.t}${got.item.c}`);
    out.push({ id: Number(got.item.c), type: got.item.t === "s" ? "SERIES" : "MOVIE", reason: got.reason });
  }
  return out;
}

// /api/tonight.json answer.
export function tonightAnswer(items, query, now = new Date()) {
  const choice = parseChoice(query);
  const got = pickTonight(items, choice, { n: Number(query.n) || 0, now });
  const asked = { mood: choice.mood.id, time: choice.time.id, with: choice.company.id };
  if (!got) return { choice: asked, pick: null };
  const it = got.item;
  const type = it.t === "s" ? "series" : "movie";
  const id = `cbx_${it.c}`;
  return {
    choice: asked,
    day: dayKey(now),
    options: got.options,
    pick: {
      id, type, name: it.n, en: it.en || null, year: it.y || null,
      poster: it.p ? (String(it.p).startsWith("http") ? it.p : `https://image.tmdb.org/t/p/w500${it.p}`) : null,
      runtime: it.r || null, episodes: it.e || null, age: it.a ?? null,
      genres: (it.g || []).map((k) => GENRE_WORD[k]).filter(Boolean),
      genresEn: (it.g || []).map((k) => GENRE_EN[k]).filter(Boolean).map((g) => g[0].toUpperCase() + g.slice(1)),
      imdb: it.i || null, votes: it.v || null,
      reason: got.reason,
      reasonEn: got.reasonEn,
      page: `/title.html?type=${type}&id=${id}`,
      // Nuvio deep link (nuvio.tv/docs/deep-links); stremio:// for Stremio.
      app: `nuvio://detail/${type}/${id}`,
      stremio: `stremio:///detail/${type}/${id}`,
    },
  };
}
