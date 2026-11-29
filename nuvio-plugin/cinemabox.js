const API_BASES = [
  "https://pucinema.albox.co/api/v4",
  "https://cinema.albox.co/api/v4"
];
const PAGE_SIZE = 25;

function headers(base) {
  const origin = new URL(base).origin;
  return {
    accept: "application/json",
    "accept-language": "ar",
    "user-agent": "okhttp/4.12.0",
    "app-version": "4.6.12",
    "device-store": "Cinema Box",
    referer: origin + "/",
    origin
  };
}

async function fetchJson(url) {
  const base = API_BASES.find(value => url.startsWith(value)) || API_BASES[0];
  const response = await fetch(url, { headers: headers(base) });
  if (!response.ok) throw new Error("CinemaBox API HTTP " + response.status);
  return response.json();
}

function normalizeType(item) {
  const value = String(
    item?.type || item?.show_type || item?.showType || item?.media_type ||
    item?.mediaType || item?.content_type || item?.contentType || item?.kind || ""
  ).trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (["MOVIE", "FILM", "FEATURE", "FEATURE_FILM"].includes(value)) return "movie";
  if (["TV", "SERIES", "SHOW", "TV_SHOW", "TELEVISION", "ANIME_SERIES"].includes(value)) return "series";
  return "";
}

function firstText(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return undefined;
}

function mapPreview(item, type) {
  if (!item || item.id == null) return null;
  const name = firstText(item.title, item.name, item.original_title, item.original_name);
  if (!name) return null;
  const rawYear = firstText(
    item.release_date, item.releaseDate, item.release_year, item.releaseYear,
    item.first_air_date, item.firstAirDate, item.year, item.release_info, item.releaseInfo
  );
  const year = rawYear?.match(/(?:19|20)\d{2}/)?.[0];
  const rating = item.rating?.value ?? item.rating?.score ??
    (typeof item.rating === "object" ? undefined : item.rating) ??
    item.imdbRating ?? item.imdb_rating ?? item.vote_average;
  return {
    id: "cbx_" + String(item.id),
    type,
    name,
    poster: firstText(
      item.image, item.poster, item.image_url, item.poster_url, item.poster_path,
      item.thumbnail, item.thumb, item.cover, item.cover_image
    ),
    background: firstText(
      item.background_image, item.backgroundImage, item.background, item.banner,
      item.backdrop, item.cover_landscape, item.landscape
    ),
    logo: firstText(item.logo, item.logo_url),
    description: firstText(item.description, item.overview, item.plot, item.synopsis),
    releaseInfo: year || rawYear,
    released: firstText(item.released, item.release_date, item.first_air_date),
    runtime: item.runtime == null ? undefined : String(item.runtime),
    status: firstText(item.status),
    imdbRating: rating == null ? undefined : String(rating),
    genres: Array.isArray(item.genres)
      ? item.genres.map(value => typeof value === "string" ? value : value?.name).filter(Boolean)
      : []
  };
}

async function fetchSearchHost(base, type, page, catalogId) {
  const params = new URLSearchParams({
    page_size: String(PAGE_SIZE),
    page_number: String(page),
    term: ""
  });
  if (catalogId.startsWith("most-viewed-")) params.set("sort", "views");
  else params.set("sort", "release_date");
  if (catalogId.startsWith("action-")) params.set("genre", "Action");
  const data = await fetchJson(base + "/search?" + params.toString());
  if (!Array.isArray(data?.results)) throw new Error("CinemaBox search returned invalid results");
  return data.results.filter(item => item?.id != null && normalizeType(item) === type);
}

async function getCatalog({ catalogId, type, skip = 0 }) {
  const normalizedType = type === "tv" ? "series" : type;
  if (!["movie", "series"].includes(normalizedType)) return { metas: [] };
  const page = Math.floor(Math.max(0, Number(skip) || 0) / PAGE_SIZE) + 1;
  const results = await Promise.allSettled(
    API_BASES.map(base => fetchSearchHost(base, normalizedType, page, String(catalogId || "")))
  );
  const merged = new Map();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const item of result.value) {
      const key = String(item.id);
      if (!merged.has(key)) merged.set(key, item);
      else {
        const current = merged.get(key);
        for (const [field, value] of Object.entries(item)) {
          if ((current[field] == null || current[field] === "") && value != null && value !== "") {
            current[field] = value;
          }
        }
      }
    }
  }
  if (!merged.size && results.every(result => result.status === "rejected")) {
    throw results[0].reason || new Error("CinemaBox API unavailable");
  }
  return {
    metas: [...merged.values()]
      .map(item => mapPreview(item, normalizedType))
      .filter(Boolean)
  };
}

function arraysFrom(payload) {
  const arrays = [];
  const add = value => { if (Array.isArray(value)) arrays.push(...value); };
  add(payload?.episodes);
  add(payload?.data?.episodes);
  add(payload?.results);
  add(payload?.data?.results);
  add(payload?.items);
  add(payload?.data?.items);
  for (const section of payload?.sections || payload?.data?.sections || []) {
    add(section?.data);
    add(section?.items);
    add(section?.results);
  }
  return arrays;
}

function seasonCards(payload) {
  const sections = payload?.sections || payload?.data?.sections || [];
  const candidates = [
    ...(Array.isArray(payload?.seasons) ? payload.seasons : []),
    ...(Array.isArray(payload?.data?.seasons) ? payload.data.seasons : [])
  ];
  for (const section of sections) {
    const label = String(section?.section_type || section?.sectionType || section?.title || section?.name || "").toLowerCase();
    if (label.includes("season")) {
      for (const value of [section?.data, section?.items, section?.results]) {
        if (Array.isArray(value)) candidates.push(...value);
      }
    }
  }
  const seen = new Set();
  return candidates.filter(item => {
    if (!item || item.id == null) return false;
    const marker = String(item.card_type || item.cardType || item.item_type || item.itemType || item.type || "").toLowerCase();
    if (marker && !marker.includes("season")) return false;
    const id = String(item.id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

async function getMeta({ id, type }) {
  const sourceId = String(id || "").replace(/^cbx_/, "");
  const normalizedType = type === "tv" ? "series" : type;
  if (!sourceId || !["movie", "series"].includes(normalizedType)) {
    throw new Error("Invalid CinemaBox metadata request");
  }
  const path = "/shows/shows/dynamic/" + encodeURIComponent(sourceId);
  const details = await Promise.allSettled(API_BASES.map(base => fetchJson(base + path)));
  let info = null;
  const payloads = [];
  for (const result of details) {
    if (result.status !== "fulfilled") continue;
    const payload = result.value;
    const candidate = payload?.post_info;
    if (!candidate || String(candidate.id) !== sourceId) continue;
    if (normalizeType(candidate) !== normalizedType) continue;
    info = info || {};
    for (const [key, value] of Object.entries(candidate)) {
      if ((info[key] == null || info[key] === "") && value != null && value !== "") info[key] = value;
    }
    payloads.push(payload);
  }
  if (!info) {
    const failed = details.find(result => result.status === "rejected");
    throw failed?.reason || new Error("CinemaBox metadata not found");
  }

  const videos = [];
  const seasonPosters = {};
  if (normalizedType === "series") {
    const seasons = [];
    const seenSeasons = new Set();
    for (const payload of payloads) {
      for (const season of seasonCards(payload)) {
        const seasonId = String(season.id);
        if (seenSeasons.has(seasonId)) continue;
        seenSeasons.add(seasonId);
        seasons.push(season);
      }
    }
    for (let index = 0; index < seasons.length; index++) {
      const season = seasons[index];
      const seasonNumber = Number(
        season.season_number ?? season.seasonNumber ?? season.number ??
        String(season.title || season.name || "").match(/\d+/)?.[0]
      ) || index + 1;
      const poster = firstText(season.poster, season.image, season.image_url, season.cover);
      if (poster) seasonPosters[seasonNumber] = poster;
      const playerResults = await Promise.allSettled(API_BASES.map(base =>
        fetchJson(base + "/shows/seasons/player/" + encodeURIComponent(String(season.id)))
      ));
      const episodeMap = new Map();
      for (const result of playerResults) {
        if (result.status !== "fulfilled") continue;
        for (const episode of arraysFrom(result.value)) {
          if (!episode || episode.id == null) continue;
          const key = String(episode.id);
          if (!episodeMap.has(key)) episodeMap.set(key, episode);
          else {
            const current = episodeMap.get(key);
            for (const [field, value] of Object.entries(episode)) {
              if ((current[field] == null || current[field] === "") && value != null && value !== "") current[field] = value;
            }
          }
        }
      }
      let episodeIndex = 0;
      for (const episode of episodeMap.values()) {
        episodeIndex++;
        videos.push({
          id: String(episode.id),
          title: firstText(episode.title, episode.name, episode.episode_title, episode.original_title) || ("Episode " + episodeIndex),
          released: firstText(episode.release_date, episode.released, episode.air_date),
          season: seasonNumber,
          episode: Number(episode.episode_number ?? episode.episodeNumber ?? episode.number) || episodeIndex,
          overview: firstText(episode.description, episode.overview, episode.plot),
          thumbnail: firstText(episode.image, episode.poster, episode.thumbnail, episode.image_url),
          seasonPoster: poster
        });
      }
    }
  }

  const mapped = mapPreview({ ...info, id: sourceId }, normalizedType) || {};
  return {
    meta: {
      ...mapped,
      id: "cbx_" + sourceId,
      name: firstText(info.title, info.name) || mapped.name,
      imdb_id: firstText(info.imdb_id, info.imdbId, info.imdbID),
      tvdb_id: firstText(info.tvdb_id, info.tvdbId),
      country: firstText(info.country, Array.isArray(info.countries) ? info.countries.join(", ") : info.countries),
      language: firstText(info.language, Array.isArray(info.languages) ? info.languages.join(", ") : info.languages),
      director: Array.isArray(info.director) ? info.director : info.director ? [String(info.director)] : [],
      writer: Array.isArray(info.writer) ? info.writer : info.writer ? [String(info.writer)] : [],
      cast: Array.isArray(info.cast) ? info.cast : Array.isArray(info.actors) ? info.actors : [],
      ageRating: firstText(info.age_rating, info.ageRating, info.certification, info.content_rating),
      lastAirDate: firstText(info.last_air_date, info.lastAirDate),
      seasonPosters,
      videos
    }
  };
}

module.exports = { getCatalog, getMeta };
