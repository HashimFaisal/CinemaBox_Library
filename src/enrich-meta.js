// Merges an enrichment record into a CinemaBox meta (Nuvio / Stremio fields).
// CinemaBox values (id, name, poster, background, description, videos ids...)
// are kept; enrichment only adds fields or fills fields CinemaBox lacks.
// Video ids are never changed, so the CinemaBox plugin (streams) sees exactly
// the same ids as before.

export const UNAVAILABLE = "غير متاح";

const nf = new Intl.NumberFormat("en-US");
const money = (n) => (Number.isFinite(n) ? `$${nf.format(n)}` : UNAVAILABLE);
const list = (items, max = 6) => (items && items.length ? items.slice(0, max).join("، ") : UNAVAILABLE);
const names = (people, max = 6) => list((people || []).map((p) => p.name).filter(Boolean), max);
const rating = (r) => (r && r.value ? `${r.value}/10${r.votes ? ` (${nf.format(r.votes)} صوت)` : ""}` : UNAVAILABLE);

function dateAr(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? UNAVAILABLE : d.toISOString().slice(0, 10);
}

export function enrichmentBlock(record, { titleUrl = "", cbxRating = "" } = {}) {
  if (!record) return "";
  if (record.none) {
    return [
      "— معلومات إضافية —",
      "لم يُعثر على تطابق موثّق لهذا العمل في TMDB، لذلك لا تُعرض معلومات إضافية (الميزانية، الإيرادات، طاقم العمل...) تجنباً لعرض بيانات عمل آخر.",
      `آخر محاولة: ${dateAr(record.updatedAt)}`,
    ].join("\n");
  }
  const m = record.money || {};
  const lines = ["— معلومات إضافية —"];
  if (record.titles?.en && record.titles.en !== record.titles?.ar) lines.push(`الاسم بالإنجليزية: ${record.titles.en}`);
  if (record.titles?.original && record.titles.original !== record.titles?.en) lines.push(`الاسم الأصلي: ${record.titles.original}`);
  if (record.tagline) lines.push(`الشعار: ${record.tagline}`);
  if (record.overview) lines.push(`نبذة TMDB: ${record.overview}`);
  if (record.genres?.length) lines.push(`الأنواع حسب TMDB: ${list(record.genres, 12)}`);
  if (record.runtime) lines.push(`مدة العمل حسب TMDB: ${record.runtime} دقيقة`);
  lines.push(`الحالة: ${record.statusAr || UNAVAILABLE}`);
  lines.push(`تاريخ الإصدار: ${record.released || UNAVAILABLE}`);
  if (record.type === "series") {
    lines.push(`آخر عرض: ${record.lastAirDate || UNAVAILABLE}`);
    lines.push(`عدد المواسم: ${record.numberOfSeasons ?? UNAVAILABLE} — عدد الحلقات: ${record.numberOfEpisodes ?? UNAVAILABLE}`);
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
  const sources = ["TMDB", record.sources?.omdb ? "OMDb (IMDb)" : null].filter(Boolean).join("، ");
  lines.push(`آخر تحديث: ${dateAr(record.updatedAt)} — المصادر: ${sources}`);
  lines.push("يستخدم هذا المنتج واجهة TMDB البرمجية لكنه غير معتمد أو مصدّق من TMDB.");
  return lines.join("\n");
}

const GENERIC = /^الحلقة \d+$/;

// Episode names / air dates from TMDB, only when the season has exactly the
// same number of regular episodes on both sides (otherwise numbering may differ).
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
    if (!Array.isArray(eps) || eps.length !== vids.length) continue;
    const byNumber = new Map(eps.map((e) => [e.e, e]));
    if (!vids.every((v) => byNumber.has(v.episode))) continue;
    for (const v of vids) {
      const e = byNumber.get(v.episode);
      if (e.name && GENERIC.test(v.title)) v.title = e.name;
      if (e.airDate && !v.released) {
        const d = new Date(`${e.airDate}T00:00:00Z`);
        if (!Number.isNaN(d.getTime())) v.released = d.toISOString();
      }
    }
  }
}

export function applyEnrichment(meta, record, { titleUrl = "" } = {}) {
  if (!meta || !record) return meta;
  const block = enrichmentBlock(record, { titleUrl, cbxRating: meta.imdbRating || "" });
  if (block) meta.description = meta.description ? `${meta.description}\n\n${block}` : block;
  if (record.none) return meta;

  if (record.ids?.imdb) meta.imdb_id = record.ids.imdb;
  if (record.countries?.length) meta.country = record.countries.join("، ");
  if (record.originalLanguage) meta.language = record.originalLanguage;
  if (record.statusAr) meta.status = record.statusAr;
  if (record.awards) meta.awards = record.awards;
  const mergeNames = (existing, added) => [...new Set([...(Array.isArray(existing) ? existing : existing ? [existing] : []), ...(added || [])].filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim()))];
  const directors = (record.directors || []).map((p) => p.name);
  const writers = (record.writers || []).map((p) => p.name);
  if (directors.length) meta.director = mergeNames(meta.director, directors);
  if (writers.length) meta.writer = mergeNames(meta.writer, writers);
  if (!meta.released && record.released) {
    const d = new Date(`${record.released}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) {
      meta.released = d.toISOString();
      meta.releaseInfo = String(d.getUTCFullYear());
    }
  }
  if (record.type === "series" && record.released) {
    const first = record.released.slice(0, 4);
    const last = record.lastAirDate ? record.lastAirDate.slice(0, 4) : "";
    meta.releaseInfo = record.status === "Returning Series" ? `${first}-` : last && last !== first ? `${first}-${last}` : first;
  }
  if (!meta.runtime && record.runtime) meta.runtime = `${record.runtime} min`;
  if (record.ratings?.imdb?.value) meta.imdbRating = String(record.ratings.imdb.value);
  if (record.genres?.length) meta.genres = mergeNames(meta.genres, record.genres);

  const extras = meta.app_extras || {};
  if (record.cast?.length) {
    // Keep every CinemaBox actor while enriching matched people with verified
    // TMDB ids. TMDB credits come first so the app can open their person pages;
    // CinemaBox-only names/photos are retained instead of being discarded.
    const normalizePersonName = (value) => String(value || "")
      .normalize("NFD")
      .replace(/[\\u0300-\\u036f\\u064B-\\u065F\\u0670]/g, "")
      .replace(/[أإآ]/g, "ا")
      .replace(/ى/g, "ي")
      .toLocaleLowerCase("ar")
      .replace(/[^\\p{L}\\p{N}]+/gu, "");
    const enrichedCast = record.cast.map((person) => ({
      name: person.name,
      ...(person.character ? { character: person.character } : {}),
      ...(person.photo ? { photo: person.photo } : {}),
      tmdbId: person.id,
    }));
    const cinemaBoxCast = Array.isArray(extras.cast)
      ? extras.cast
      : (Array.isArray(meta.cast) ? meta.cast.map((name) => ({ name })) : []);
    const mergedCast = [...enrichedCast];
    for (const person of cinemaBoxCast) {
      const name = typeof person === "string" ? person : person?.name;
      if (!name) continue;
      const key = normalizePersonName(name);
      const match = mergedCast.find((item) => (person?.tmdbId && item.tmdbId === person.tmdbId) || (key && normalizePersonName(item.name) === key));
      if (match) {
        if (!match.photo && person?.photo) match.photo = person.photo;
        if (!match.character && person?.character) match.character = person.character;
      } else {
        mergedCast.push({ name, ...(person?.photo ? { photo: person.photo } : {}), ...(person?.character ? { character: person.character } : {}), ...(person?.tmdbId ? { tmdbId: person.tmdbId } : {}) });
      }
    }
    extras.cast = mergedCast;
    meta.cast = mergedCast.map((person) => person.name);
  }
  if (record.directors?.length) extras.directors = record.directors.map((p) => ({ name: p.name, ...(p.photo ? { photo: p.photo } : {}), tmdbId: p.id }));
  if (record.writers?.length) extras.writers = record.writers.map((p) => ({ name: p.name, ...(p.photo ? { photo: p.photo } : {}), tmdbId: p.id }));
  if (record.lastAirDate) extras.lastAirDate = record.lastAirDate;
  meta.app_extras = extras;

  if (meta.type === "series") applyEpisodes(meta.videos, record.episodes);
  return meta;
}
