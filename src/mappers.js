// Converts CinemaBox payloads into Nuvio / Stremio addon objects.
// Rules follow the Nuvio Enhanced parsers: scalar fields are always strings
// (or omitted), genres is an array of strings, episodes have integer season/episode.

import { ID_PREFIX, IMAGE_PROXY, IMAGE_WIDTH, IMDB_POSTER_TEMPLATE, imageQuality } from "./config.js";
import { displayTitle, ltr } from "./text.js";

const TYPE_MAP = { MOVIE: "movie", SERIES: "series" };

export function addonType(upstreamType) {
  return TYPE_MAP[String(upstreamType || "").toUpperCase()] || null;
}

export function upstreamType(type) {
  return type === "movie" ? "MOVIE" : type === "series" ? "SERIES" : null;
}

export function cleanText(value) {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function cleanUrl(value) {
  if (typeof value !== "string") return "";
  const url = value.trim();
  if (!url) return "";
  if (url.startsWith("//")) return `https:${url}`;
  if (url.startsWith("http://")) return `https://${url.slice(7)}`;
  return url.startsWith("https://") ? url : "";
}

// Resized WebP copy of a CinemaBox image (see IMAGE_PROXY in config.js).
// Images that are already small (YouTube thumbnails) or already proxied are kept.
export function imageUrl(value, kind = "poster") {
  const url = cleanUrl(value);
  if (!url) return "";
  if (url.startsWith(IMAGE_PROXY) || /(^https:\/\/[^/]*ytimg\.com\/)|(^https:\/\/img\.youtube\.com\/)/.test(url)) return url;
  const width = IMAGE_WIDTH[kind] || IMAGE_WIDTH.poster;
  const encoded = encodeURIComponent(url);
  return `${IMAGE_PROXY}?url=${encoded}&w=${width}&we&output=webp&q=${imageQuality(kind)}&default=${encoded}`;
}

function positiveInt(value) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return Number.isInteger(n) && n > 0 ? n : null;
}

function nonNegativeInt(value) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

// CinemaBox release_date is a millisecond timestamp string. "-2208988800000"
// (1900-01-01) is a placeholder meaning "unknown"; so is "0" (the Unix epoch,
// 1970-01-01T00:00:00Z), which CinemaBox stores for titles without a date and
// which used to be shown as the year 1970 (e.g. Jersey 2019, Wonderstruck 2017).
export function parseReleaseDate(value) {
  if (value === null || value === undefined || value === "") return null;
  let date;
  if (typeof value === "number" || /^-?\d+$/.test(String(value).trim())) {
    date = new Date(Number(value));
  } else {
    date = new Date(String(value));
  }
  const time = date.getTime();
  if (!Number.isFinite(time) || time === 0) return null;
  if (date.getUTCFullYear() <= 1900 || date.getUTCFullYear() > 2100) return null;
  return date;
}

export function stringList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    const text = typeof item === "string" ? item.trim() : typeof item?.title === "string" ? item.title.trim() : "";
    if (text && !seen.has(text)) {
      seen.add(text);
      out.push(text);
    }
  }
  return out;
}

function ratingString(rating) {
  const raw = typeof rating === "object" && rating !== null ? rating.value : rating;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 10 ? String(Math.round(n * 10) / 10) : "";
}

export function contentId(id) {
  return `${ID_PREFIX}${id}`;
}

// Parses "cbx_123" -> 123. Returns null for anything else.
export function parseContentId(id) {
  const match = /^cbx_(\d+)$/.exec(String(id || ""));
  return match ? Number(match[1]) : null;
}

// Card details record: the fields of /shows/shows/dynamic/{id} that list
// endpoints (/home sections, collections, search) do not always carry. Raw
// upstream values are kept (URLs are proxied when the card is built).
export function cardFromDetails(details) {
  const info = details?.post_info;
  if (!info || typeof info !== "object") return null;
  const card = {};
  const type = addonType(info.type);
  if (type) card.type = type;
  const title = cleanText(info.title);
  if (title) card.title = title;
  const released = parseReleaseDate(info.release_date);
  if (released) {
    card.year = released.getUTCFullYear();
    card.released = released.getTime();
  }
  const views = Number(info.views);
  if (Number.isFinite(views) && views > 0) card.views = views;
  for (const [key, field] of [["image", "image"], ["background", "background_image"], ["logo", "logo"]]) {
    const url = cleanUrl(info[field]);
    if (url) card[key] = url;
  }
  const description = cleanText(info.description);
  if (description) card.description = description;
  const genres = stringList(info.genres);
  if (genres.length) card.genres = genres;
  const rating = ratingString(info.rating);
  if (rating) card.rating = rating;
  return card;
}

const unique = (list) => [...new Set(list.filter(Boolean))];

// Poster for a card. CinemaBox list images are sometimes missing or point to a
// file that no longer exists, while the details response has a working image
// (or only a background). Every real image of the title is chained through the
// wsrv `default=` fallback: wsrv tries each candidate in order and the last step
// redirects to the original details/list image (hosts reachable only from Iraqi
// networks load directly on the device). Backgrounds are cropped to 2:3.
const MAX_CHAIN = 3;

function proxied(url, params, fallback, quality) {
  const encoded = encodeURIComponent(url);
  return `${IMAGE_PROXY}?url=${encoded}&${params}&output=webp&q=${quality}&default=${encodeURIComponent(fallback)}`;
}

// finalUrl: original image used when every candidate fails (defaults to the
// first uncropped candidate).
export function imageChain(candidates, kind = "poster", finalUrl = "") {
  const list = [];
  const seen = new Set();
  for (const c of candidates) {
    const url = cleanUrl(c?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    list.push({ url, crop: Boolean(c.crop) });
    if (list.length >= MAX_CHAIN) break;
  }
  if (!list.length) return "";
  if (list.length === 1 && !list[0].crop) return imageUrl(list[0].url, kind);
  const width = IMAGE_WIDTH[kind] || IMAGE_WIDTH.poster;
  const height = Math.round(width * 1.5);
  let url = cleanUrl(finalUrl) || (list.find((c) => !c.crop) || list[0]).url;
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i];
    const params = c.crop ? `w=${width}&h=${height}&fit=cover&a=attention` : `w=${width}&we`;
    url = proxied(c.url, params, url, imageQuality(kind));
  }
  return url;
}

const IMDB_ID = /^tt[0-9]{5,}$/;

// Poster URL of a verified IMDb id, or "" (never guessed: malformed ids give "").
// BTTTR renders live trend/rating badges, but Nuvio may cache images by URL.
// A UTC-day token changes the URL once daily, refreshing the poster without
// generating a new image URL on every catalog request.
const POSTER_REFRESH_DAY_MS = 24 * 60 * 60 * 1000;
export function imdbPosterUrl(imdbId, now = Date.now()) {
  const id = typeof imdbId === "string" ? imdbId.trim() : "";
  if (!IMDB_ID.test(id)) return "";
  const base = IMDB_POSTER_TEMPLATE.replace("{imdb_id}", id);
  const day = Math.floor(now / POSTER_REFRESH_DAY_MS);
  return `${base}?t=${day}`;
}

// Central poster source for every catalog card (catalogs.js) and every title
// page (meta.js). A verified IMDb id selects IMDB_POSTER_TEMPLATE, published
// directly (see config.js). Without one nothing is guessed: the title keeps
// its existing poster chain (CinemaBox list/details image, enrichment poster,
// background crop through wsrv). Only poster / posterShape are touched.
export function applyImdbPoster(meta, imdbId) {
  if (!meta) return meta;
  const url = imdbPosterUrl(imdbId);
  if (!url) return meta;
  meta.poster = url;
  meta.posterShape = "poster";
  return meta;
}

// Catalog card (home section items, search results, collection results).
// `card` is the optional details record (cardFromDetails) of the same title.
export function toCatalogItem(item, card = null, options = {}) {
  if (!item || typeof item !== "object") return null;
  const type = addonType(item.type);
  const id = positiveInt(item.id);
  // Titles CinemaBox reports as gone open to nothing: not listed.
  if (card?.gone) return null;
  const extra = card && typeof card === "object" && (!card.type || card.type === type) ? card : {};
  // Indexed catalog entries carry only id/type/year: the name comes from the details.
  const rawName = cleanText(item.title) || extra.title || "";
  if (!type || !id || !rawName) return null;
  const listYearEarly = positiveInt(item.year);
  const name = displayTitle(rawName, listYearEarly && listYearEarly > 1900 && listYearEarly !== 1970 ? listYearEarly : extra.year);
  const style = item.style && typeof item.style === "object" ? item.style : {};
  const directImages = options.directImages === true;
  const meta = { id: contentId(id), type, name };

  const listImage = cleanUrl(style.image || item.image);
  const listBackground = cleanUrl(style.background_image || item.background_image);
  // List image, then details image, then the background cropped to a poster.
  // The final direct fallback is the details image (what CinemaBox shows on the
  // title page) when there is one.
  const poster = directImages
    ? (listImage || extra.image || listBackground || extra.background)
    : imageChain(
      [{ url: listImage }, { url: extra.image }, { url: listBackground || extra.background, crop: true }],
      "poster",
      extra.image || listImage,
    );
  if (poster) {
    meta.poster = poster;
    meta.posterShape = "poster";
  }
  const background = directImages
    ? (listBackground || extra.background || "")
    : imageChain(unique([listBackground, extra.background]).map((url) => ({ url })), "background");
  if (background) {
    meta.background = background;
    // Nuvio: wide artwork for landscape rows.
    meta.landscapePoster = background;
  }
  const logo = directImages
    ? (cleanUrl(style.logo || item.logo) || extra.logo || "")
    : imageChain(unique([cleanUrl(style.logo || item.logo), extra.logo]).map((url) => ({ url })), "logo");
  if (logo) meta.logo = logo;
  const description = cleanText(item.description) || extra.description || "";
  if (description) meta.description = ltr(description);
  const listYear = positiveInt(item.year);
  // 1970 in a list is usually the epoch (no date in CinemaBox): the details
  // decide (a real 1970 release has a non-zero date there).
  const year = listYear && listYear > 1900 && listYear !== 1970 ? listYear : extra.year;
  if (year) meta.releaseInfo = String(year);
  const listGenres = stringList(item.genres);
  const genres = listGenres.length ? listGenres : Array.isArray(extra.genres) ? extra.genres : [];
  if (genres.length) meta.genres = genres;
  const rating = ratingString(item.rating) || extra.rating || "";
  if (rating) meta.imdbRating = rating;
  return meta;
}

// cards: optional Map/object id -> details record.
export function toCatalogItems(list, cards = null, options = {}) {
  const out = [];
  const seen = new Set();
  const cardOf = (raw) => {
    if (!cards) return null;
    const key = Number(raw?.id);
    return cards instanceof Map ? cards.get(key) || null : cards[key] || null;
  };
  for (const raw of Array.isArray(list) ? list : []) {
    const meta = toCatalogItem(raw, cardOf(raw), options);
    if (meta && !seen.has(meta.id)) {
      seen.add(meta.id);
      out.push(meta);
    }
  }
  return out;
}

function youtubeId(url) {
  if (typeof url !== "string") return "";
  const match = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(url);
  return match ? match[1] : "";
}

function sectionsOf(details) {
  return Array.isArray(details?.sections) ? details.sections : [];
}

function extractTrailers(details) {
  const out = [];
  const seen = new Set();
  for (const section of sectionsOf(details)) {
    for (const card of Array.isArray(section?.data) ? section.data : []) {
      const isTrailer = String(card?.card_type || card?.type || "").toLowerCase() === "trailer" ||
        String(section?.section_type || "").toLowerCase() === "trailer";
      if (!isTrailer) continue;
      const source = youtubeId(card?.url);
      if (source && !seen.has(source)) {
        seen.add(source);
        const trailer = { source, type: "Trailer" };
        const name = cleanText(card?.title).replace(/\s*\|\s*$/, "");
        if (name) trailer.name = name;
        out.push(trailer);
      }
    }
  }
  return out;
}

export function extractCast(details) {
  const out = [];
  const seen = new Set();
  for (const section of sectionsOf(details)) {
    for (const card of Array.isArray(section?.data) ? section.data : []) {
      const isCast = String(card?.card_type || "").toLowerCase() === "cast" || String(card?.type || "").toUpperCase() === "ACTOR";
      if (!isCast) continue;
      const name = cleanText(card?.title);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const member = { name };
      const photo = imageUrl(card?.style?.image, "photo");
      if (photo) member.photo = photo;
      out.push(member);
    }
  }
  return out;
}

// Season references for a series: season cards (if CinemaBox exposes them)
// plus the current season from post_info.
export function extractSeasons(details) {
  const info = details?.post_info || {};
  const seasons = [];
  const byId = new Map();
  const add = (id, number, poster) => {
    const seasonId = positiveInt(id);
    if (!seasonId || byId.has(seasonId)) return;
    const entry = { id: seasonId, number, poster: imageUrl(poster, "poster") };
    byId.set(seasonId, entry);
    seasons.push(entry);
  };

  for (const section of sectionsOf(details)) {
    const sectionIsSeasons = /season/i.test(String(section?.section_type || ""));
    for (const card of Array.isArray(section?.data) ? section.data : []) {
      const cardIsSeason = /season/i.test(String(card?.card_type || "")) || String(card?.type || "").toUpperCase() === "SEASON";
      if (!sectionIsSeasons && !cardIsSeason) continue;
      const title = cleanText(card?.title);
      let number = nonNegativeInt(card?.season_number);
      if (number === null && /special/i.test(title)) number = 0;
      if (number === null) {
        const digits = /(\d+)/.exec(title);
        number = digits ? Number(digits[1]) : null;
      }
      if (number === null) continue;
      add(card?.id, number, card?.style?.image);
    }
  }

  const currentId = positiveInt(info.current_season_id);
  if (currentId && !byId.has(currentId)) {
    let number = nonNegativeInt(info.season_number);
    // CinemaBox exposes a single (current) season with season_number; when the
    // number is missing and no other season is known it is the only season.
    if (number === null && seasons.length === 0) number = 1;
    if (number !== null) add(currentId, number, info.image);
  }

  return seasons.sort((a, b) => a.number - b.number);
}

const GENERIC_EPISODE_TITLE = /^(?:episode|ep|الحلقة)\s*0*(\d+)(?:\.\w{2,4})?$/i;

// Episode titles that only carry the number, in the forms CinemaBox uses
// ("episode 3", "حلقة 3", "3", "E03", "S01E03", "Ep.3", "3. Bölüm",
// "episode 13 end", "الحلقة 13 والأخيرة"...). They are all shown the same way:
// "الحلقة N", and "الحلقة N (الأخيرة)" when the title marks the last episode.
// Real episode titles are kept as they are.
const EP_WORD = "(?:episodes?|episodio|epis[oó]dio|epi|eps?|e|cap[ií]tulo|cap|b[oö]l[uü]m|الحلقة|الحلقه|حلقة|حلقه|ح)";
const EP_FINAL = "(?:end|final|finale|last|the\\s+end|الأخيرة|الاخيرة|الأخيره|الاخيره|والأخيرة|والاخيرة|والأخيره|والاخيره|النهائية|final\\s+b[oö]l[uü]m)";
const GENERIC_EPISODE = new RegExp(
  `^(?:s(?:eason)?\\s*\\d+\\s*[-_.:]?\\s*)?(?:${EP_WORD}\\s*[-_.:#]?\\s*)?0*(\\d{1,4})\\s*[-_.:)]?\\s*(?:${EP_WORD})?\\s*[-_.:(]?\\s*(${EP_FINAL})?\\s*\\)?$`,
  "i",
);

const EPISODE_PREFIX = new RegExp(`^(?:s(?:eason)?\\s*\\d+\\s*)?${EP_WORD}\\s*[-_.:#]?\\s*\\d{1,4}\\s*[-:–—|]\\s*(.+)$`, "i");

export function episodeTitle(raw, episodeNumber) {
  const text = cleanText(raw).replace(/\.(?:mp4|mkv|avi|m4v|mov|ts|webm)$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return `الحلقة ${episodeNumber}`;
  const m = GENERIC_EPISODE.exec(text);
  if (!m) {
    // "Episode 3: The Return" / "الحلقة 3 - العودة": the real title only.
    const named = EPISODE_PREFIX.exec(text);
    return named && named[1].trim() ? named[1].trim() : text;
  }
  // A bare four-digit number that is not the episode number is a real title ("1984").
  if (/^\d{4}$/.test(text) && Number(text) !== Number(episodeNumber)) return text;
  return m[2] ? `الحلقة ${episodeNumber} (الأخيرة)` : `الحلقة ${episodeNumber}`;
}

const TITLE_NUMBER_PREFIX = /^(?:s(?:eason)?\s*\d+\s*[-_.:]?\s*)?(?:episodes?|ep|e|الحلقة|الحلقه|حلقة|حلقه)\s*[-_.:#]?\s*0*(\d{1,4})(?:\s|$|[-_.:)(])/i;

// Number written in a generic episode title ("episode 13", "الحلقة 13 والأخيرة"), or null.
export function titleEpisodeNumber(raw) {
  const text = cleanText(raw).replace(/\.(?:mp4|mkv|avi|m4v|mov|ts|webm)$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text || /^\d{4}$/.test(text)) return null;
  // Generic title, or a numbered prefix before a real title ("Episode 13 - The Return").
  // The prefix pattern is the one CinemaBox2 uses, so both pick the same number.
  const m = GENERIC_EPISODE.exec(text) || TITLE_NUMBER_PREFIX.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// Episode number of every entry of one season player payload. CinemaBox
// sometimes gives two episodes the same episode_number (season 41297:
// "episode 13" is sent as episode_number 12, next to the real "episode 12"),
// so one of them was dropped as a duplicate and the other one played under the
// wrong number. When an episode_number is used more than once, an entry whose
// title names another, unused number takes that number. Entries with a unique
// episode_number keep it, so existing episode ids never change.
// Same rule as the CinemaBox stream addon (CinemaBox2 index.js).
export function episodeNumbers(episodes) {
  const raw = episodes.map((ep) => {
    const n = nonNegativeInt(ep?.episode_number);
    if (n !== null) return n;
    const match = GENERIC_EPISODE_TITLE.exec(cleanText(ep?.title));
    return match ? Number(match[1]) : null;
  });
  const count = new Map();
  for (const n of raw) if (n !== null) count.set(n, (count.get(n) || 0) + 1);
  const taken = new Set(raw.filter((n) => n !== null));
  return raw.map((n, i) => {
    if (n === null || n === 0 || count.get(n) < 2) return n;
    const fromTitle = titleEpisodeNumber(episodes[i]?.title);
    if (fromTitle === null || fromTitle === n || taken.has(fromTitle)) return n;
    taken.add(fromTitle);
    count.set(n, count.get(n) - 1);
    return fromTitle;
  });
}

// Builds Nuvio videos from season player payloads.
// seasonEpisodes: [{ season: {id, number, poster}, episodes: [...] }]
export function buildVideos(metaId, seasonEpisodes) {
  const videos = [];
  const usedKeys = new Set();
  const specials = [];

  const push = (season, episodeNumber, ep, seasonPoster) => {
    const key = `${season}:${episodeNumber}`;
    if (usedKeys.has(key)) return;
    usedKeys.add(key);
    const title = episodeTitle(ep?.title, episodeNumber);
    const video = { id: `${metaId}:${season}:${episodeNumber}`, title, season, episode: episodeNumber };
    const thumbnail = imageUrl(ep?.image, "thumbnail");
    if (thumbnail) video.thumbnail = thumbnail;
    const seconds = Number(ep?.length);
    if (Number.isFinite(seconds) && seconds >= 60) video.runtime = Math.round(seconds / 60);
    const description = cleanText(ep?.description);
    if (description) video.overview = ltr(description);
    if (seasonPoster) video.seasonPoster = seasonPoster;
    videos.push(video);
  };

  for (const { season, episodes } of seasonEpisodes) {
    const list = Array.isArray(episodes) ? episodes : [];
    const numbers = episodeNumbers(list);
    for (let i = 0; i < list.length; i++) {
      const ep = list[i];
      const number = numbers[i];
      if (number === null) continue;
      if (number === 0 && season.number !== 0) {
        specials.push(ep);
        continue;
      }
      push(season.number, number, ep, season.poster);
    }
  }

  // Episode 0 entries inside regular seasons become sequential specials (season 0).
  let next = 1;
  for (const ep of specials) {
    while (usedKeys.has(`0:${next}`)) next++;
    push(0, next, ep, "");
    next++;
  }

  return videos.sort((a, b) => a.season - b.season || a.episode - b.episode);
}

function normalizeStoredCast(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const member of list) {
    const name = cleanText(member?.name);
    if (!name) continue;
    const entry = { name };
    const photo = imageUrl(member?.photo, "photo");
    if (photo) entry.photo = photo;
    out.push(entry);
  }
  return out;
}

// Full meta object from /shows/shows/dynamic/{id}.
// storedCast: cast remembered from an earlier CinemaBox response (CinemaBox only
// includes the cast section in some responses).
export function toMeta(details, requestedType, videos = null, seasons = [], storedCast = null) {
  const info = details?.post_info;
  if (!info || typeof info !== "object") return null;
  const type = addonType(info.type);
  const id = positiveInt(info.id);
  const rawName = cleanText(info.title);
  if (!type || !id || !rawName || type !== requestedType) return null;
  const name = displayTitle(rawName, parseReleaseDate(info.release_date)?.getUTCFullYear());

  const meta = { id: contentId(id), type, name };
  const poster = imageUrl(info.image, "poster");
  if (poster) {
    meta.poster = poster;
    meta.posterShape = "poster";
  }
  const background = imageUrl(info.background_image, "background");
  if (background) meta.background = background;
  const logo = imageUrl(info.logo, "logo");
  if (logo) meta.logo = logo;
  const description = cleanText(info.description);
  if (description) meta.description = ltr(description);
  const genres = stringList(info.genres);
  if (genres.length) meta.genres = genres;

  const released = parseReleaseDate(info.release_date);
  if (released) {
    meta.released = released.toISOString();
    meta.releaseInfo = String(released.getUTCFullYear());
  }

  if (type === "movie") {
    const seconds = Number(info.length);
    if (Number.isFinite(seconds) && seconds >= 60) meta.runtime = `${Math.round(seconds / 60)} min`;
  }

  const rating = ratingString(info.rating);
  if (rating) meta.imdbRating = rating;

  const liveCast = extractCast(details);
  const cast = liveCast.length ? liveCast : normalizeStoredCast(storedCast);
  if (cast.length) meta.cast = cast.map((c) => c.name);

  const trailers = extractTrailers(details);
  if (trailers.length) meta.trailers = trailers;

  const appExtras = {};
  const age = cleanText(info?.rating?.age);
  if (age) appExtras.certification = age;
  if (cast.length) appExtras.cast = cast;
  const seasonPosters = {};
  for (const season of seasons) if (season.poster) seasonPosters[String(season.number)] = season.poster;
  if (Object.keys(seasonPosters).length) appExtras.seasonPosters = seasonPosters;
  if (Object.keys(appExtras).length) meta.app_extras = appExtras;

  if (type === "series") {
    meta.videos = Array.isArray(videos) ? videos : [];
  } else {
    meta.behaviorHints = { defaultVideoId: meta.id };
  }
  return meta;
}
