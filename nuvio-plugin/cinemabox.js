const API_BASES = [
  "https://pucinema.albox.co/api/v4",
  "https://cinema.albox.co/api/v4"
];
const PAGE_SIZE = 25;

function headers(base) {
  const origin = base.replace(/\/api\/v4$/, "");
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
  const params = [
    "page_size=" + PAGE_SIZE,
    "page_number=" + page,
    "term=",
    "sort=" + encodeURIComponent(catalogId.startsWith("most-viewed-") ? "views" : "release_date")
  ];
  if (catalogId.startsWith("action-")) params.push("genre=Action");
  const data = await fetchJson(base + "/search?" + params.join("&"));
  if (!Array.isArray(data?.results)) throw new Error("CinemaBox search returned invalid results");
  return {
    items: data.results.filter(item => item?.id != null && normalizeType(item) === type),
    currentPage: Number(data.pagination?.current_page) || page,
    totalPages: Number(data.pagination?.total_pages) || 0
  };
}

async function getCatalog({ catalogId, type, skip = 0 }) {
  const normalizedType = type === "tv" ? "series" : type;
  if (!["movie", "series"].includes(normalizedType)) return { metas: [] };
  const offset = Math.max(0, Number(skip) || 0);
  const catalogKey = String(catalogId || "");
  const merged = new Map();
  let page = 1;
  let sawSuccessfulPage = false;
  let reachedEnd = false;

  // Rebuild the requested offset from source pages. This keeps Nuvio's skip
  // value based on returned metas even when CinemaBox mixes media types.
  while (merged.size < offset + PAGE_SIZE && page <= 100) {
    const results = await Promise.allSettled(
      API_BASES.map(base => fetchSearchHost(base, normalizedType, page, catalogKey))
    );
    const successful = results
      .filter(result => result.status === "fulfilled")
      .map(result => result.value);
    if (!successful.length) {
      if (!sawSuccessfulPage) {
        throw results.find(result => result.status === "rejected")?.reason ||
          new Error("CinemaBox API unavailable");
      }
      break;
    }
    sawSuccessfulPage = true;
    let sourceRowCount = 0;
    for (const source of successful) {
      sourceRowCount += source.items.length;
      for (const item of source.items) {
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
    const knownEnds = successful
      .filter(source => source.totalPages > 0)
      .map(source => source.totalPages);
    if (knownEnds.length === successful.length && page >= Math.max(...knownEnds)) {
      reachedEnd = true;
      break;
    }
    if (sourceRowCount === 0) {
      reachedEnd = true;
      break;
    }
    page++;
  }

  const metas = [...merged.values()]
    .map(item => mapPreview(item, normalizedType))
    .filter(Boolean);
  return {
    metas: metas.slice(offset, offset + PAGE_SIZE),
    hasMore: !reachedEnd && metas.length > offset + PAGE_SIZE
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

    const appendEpisodes = (rows, seasonNumber, poster) => {
      const seen = new Set(videos.map(video => video.id));
      let fallbackEpisode = 0;
      for (const episode of rows) {
        if (!episode || episode.id == null) continue;
        const episodeId = String(episode.id);
        if (seen.has(episodeId)) continue;
        seen.add(episodeId);
        fallbackEpisode++;
        videos.push({
          id: episodeId,
          title: firstText(episode.title, episode.name, episode.episode_title, episode.original_title) ||
            ("Episode " + fallbackEpisode),
          released: firstText(episode.release_date, episode.released, episode.air_date),
          season: seasonNumber,
          episode: Number(episode.episode_number ?? episode.episodeNumber ?? episode.number) || fallbackEpisode,
          overview: firstText(episode.description, episode.overview, episode.plot),
          thumbnail: firstText(episode.image, episode.poster, episode.thumbnail, episode.image_url),
          seasonPoster: poster
        });
      }
    };

    for (let index = 0; index < seasons.length; index++) {
      const season = seasons[index];
      const seasonNumber = Number(
        season.season_number ?? season.seasonNumber ?? season.number ??
        String(season.title || season.name || "").match(/\d+/)?.[0]
      ) || index + 1;
      const poster = firstText(season.poster, season.image, season.image_url, season.cover);
      if (poster) seasonPosters[seasonNumber] = poster;
      let rows = [];
      const playerResults = await Promise.allSettled(API_BASES.map(base =>
        fetchJson(base + "/shows/seasons/player/" + encodeURIComponent(String(season.id)))
      ));
      for (const result of playerResults) {
        if (result.status === "fulfilled") rows.push(...arraysFrom(result.value));
      }

      if (!rows.length) {
        const detailResults = await Promise.allSettled(API_BASES.map(base =>
          fetchJson(base + path + "?season_id=" + encodeURIComponent(String(season.id)))
        ));
        for (const result of detailResults) {
          if (result.status === "fulfilled") rows.push(...arraysFrom(result.value));
        }
      }
      if (!rows.length) {
        rows = [
          ...(Array.isArray(season.episodes) ? season.episodes : []),
          ...(Array.isArray(season.items) ? season.items : [])
        ];
      }
      appendEpisodes(rows, seasonNumber, poster);
    }

    if (!videos.length) {
      const directRows = payloads.flatMap(arraysFrom).filter(episode =>
        episode && episode.id != null &&
        (episode.episode_number != null || episode.episodeNumber != null ||
          String(episode.card_type || episode.cardType || episode.type || "").toLowerCase().includes("episode"))
      );
      if (directRows.length) {
        appendEpisodes(directRows, Number(info.season_number) || 1, undefined);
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
