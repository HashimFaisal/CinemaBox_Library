// Converts CinemaBox payloads into Nuvio / Stremio addon objects.
// Rules follow the Nuvio Enhanced parsers: scalar fields are always strings
// (or omitted), genres is an array of strings, episodes have integer season/episode.

import { ID_PREFIX, IMAGE_PROXY, IMAGE_WIDTH } from "./config.js";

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
  return `${IMAGE_PROXY}?url=${encoded}&w=${width}&we&output=webp&q=80&default=${encoded}`;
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
// (1900-01-01) is a placeholder meaning "unknown".
export function parseReleaseDate(value) {
  if (value === null || value === undefined || value === "") return null;
  let date;
  if (typeof value === "number" || /^-?\d+$/.test(String(value).trim())) {
    date = new Date(Number(value));
  } else {
    date = new Date(String(value));
  }
  const time = date.getTime();
  if (!Number.isFinite(time)) return null;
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

// Catalog card (home section items, search results, collection results).
export function toCatalogItem(item) {
  if (!item || typeof item !== "object") return null;
  const type = addonType(item.type);
  const id = positiveInt(item.id);
  const name = cleanText(item.title);
  if (!type || !id || !name) return null;
  const style = item.style && typeof item.style === "object" ? item.style : {};
  const meta = { id: contentId(id), type, name };
  const poster = imageUrl(style.image || item.image, "poster");
  if (poster) {
    meta.poster = poster;
    meta.posterShape = "poster";
  }
  const background = imageUrl(style.background_image || item.background_image, "background");
  if (background) meta.background = background;
  const logo = imageUrl(style.logo || item.logo, "logo");
  if (logo) meta.logo = logo;
  const description = cleanText(item.description);
  if (description) meta.description = description;
  const year = positiveInt(item.year);
  if (year && year > 1900) meta.releaseInfo = String(year);
  const genres = stringList(item.genres);
  if (genres.length) meta.genres = genres;
  const rating = ratingString(item.rating);
  if (rating) meta.imdbRating = rating;
  return meta;
}

export function toCatalogItems(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const meta = toCatalogItem(raw);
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
    const rawTitle = cleanText(ep?.title).replace(/\.(?:mp4|mkv|avi|m4v|mov|ts)$/i, "").trim();
    const title = !rawTitle || GENERIC_EPISODE_TITLE.test(rawTitle) ? `الحلقة ${episodeNumber}` : rawTitle;
    const video = { id: `${metaId}:${season}:${episodeNumber}`, title, season, episode: episodeNumber };
    const thumbnail = imageUrl(ep?.image, "thumbnail");
    if (thumbnail) video.thumbnail = thumbnail;
    const seconds = Number(ep?.length);
    if (Number.isFinite(seconds) && seconds >= 60) video.runtime = Math.round(seconds / 60);
    const description = cleanText(ep?.description);
    if (description) video.overview = description;
    if (seasonPoster) video.seasonPoster = seasonPoster;
    videos.push(video);
  };

  for (const { season, episodes } of seasonEpisodes) {
    for (const ep of Array.isArray(episodes) ? episodes : []) {
      let number = nonNegativeInt(ep?.episode_number);
      if (number === null) {
        const match = GENERIC_EPISODE_TITLE.exec(cleanText(ep?.title));
        number = match ? Number(match[1]) : null;
      }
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
  const name = cleanText(info.title);
  if (!type || !id || !name || type !== requestedType) return null;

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
  if (description) meta.description = description;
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
