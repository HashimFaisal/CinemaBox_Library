const API_BASES = ["https://pucinema.albox.co/api/v4", "https://cinema.albox.co/api/v4"];
const CINEMETA = "https://v3-cinemeta.strem.io";
const PAGE_SIZE = 20;
const SOURCE_PAGE_SIZE = 25;
const SOURCE_PAGES_PER_REQUEST = 2;
const GENRE_OPTIONS = ["Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary", "Drama", "Family", "Fantasy", "History", "Horror", "Mystery", "Romance", "Science Fiction", "Thriller", "War", "Western"];
const HOME_CATALOGS = [
  { id: "cinemabox-movies-new", type: "movie", name: "🎬 أحدث الأفلام", source: "home", sectionNames: ["Movies", "Latest Movies", "New Movies", "أفلام", "الأفلام", "أحدث الأفلام"] },
  { id: "cinemabox-series-new", type: "series", name: "📺 أحدث المسلسلات", source: "home", sectionNames: ["Series", "Latest Series", "New Series", "مسلسلات", "المسلسلات", "أحدث المسلسلات"] },
  { id: "cinemabox-featured-movies", type: "movie", name: "⭐ أفلام مميزة", source: "home", sectionNames: ["Featured", "Featured Movies", "مميز", "مميزة", "مختارات"] },
  { id: "cinemabox-trending-series", type: "series", name: "🔥 مسلسلات رائجة", source: "home", sectionNames: ["Trend Series", "Trending Series", "مسلسلات رائجة", "ترند المسلسلات"] },
  { id: "cinemabox-movies-must-see", type: "movie", name: "🎞️ أفلام ننصح بها", source: "home", sectionNames: ["Movies Must See", "Must See Movies", "أفلام ننصح بها"] },
  { id: "cinemabox-shows-must-watch", type: "series", name: "📺 مسلسلات مختارة", source: "home", sectionNames: ["Shows You Must Watch", "Must Watch Shows", "مسلسلات مختارة", "مسلسلات ننصح بها"] },
  { id: "cinemabox-anime", type: "series", name: "🎌 مسلسلات الأنمي", source: "home", sectionNames: ["Anime", "أنمي", "الأنمي"] },
  { id: "cinemabox-top-anime", type: "series", name: "🏆 أفضل مسلسلات الأنمي", source: "home", sectionNames: ["Top Anime", "Best Anime", "أفضل الأنمي", "انمي مميز"] },
  { id: "cinemabox-tv-shows", type: "series", name: "📡 برامج التلفزيون", source: "home", sectionNames: ["TV Shows", "TV-SHOW", "برامج تلفزيونية", "برامج التلفزيون"] },
  { id: "cinemabox-cartoon", type: "series", name: "🎨 مسلسلات الكرتون", source: "home", sectionNames: ["Cartoon", "Carton", "كرتون", "الكرتون"] }
];
const CURATED_CATALOGS = [
  { id: "latest-movies", type: "movie", name: "أحدث الأفلام", sort: "release_date", categoryId: "18" },
  { id: "latest-series", type: "series", name: "أحدث المسلسلات", sort: "release_date", categoryId: "20" },
  { id: "movies-2026", type: "movie", name: "أفلام 2026", filter: "year", year: "2026", sort: "release_date", categoryId: "18" },
  { id: "series-2026", type: "series", name: "مسلسلات 2026", filter: "year", year: "2026", sort: "release_date", categoryId: "20" },
  { id: "most-viewed-movies", type: "movie", name: "الأكثر مشاهدة - أفلام", sort: "views", categoryId: "18" },
  { id: "most-viewed-series", type: "series", name: "الأكثر مشاهدة - مسلسلات", sort: "views", categoryId: "20" },
  ...[
    { brand: "Apple TV", movieId: null, seriesId: null },
    { brand: "Netflix", movieId: null, seriesId: 27 },
    { brand: "HBO", movieId: null, seriesId: 32 },
    { brand: "Marvel", movieId: 6, seriesId: null },
    { brand: "Disney", movieId: 25, seriesId: null }
  ].flatMap(({ brand, movieId, seriesId }) => [
    { id: brand === "Apple TV" ? "apple-tv-movies" : brand.toLowerCase() + "-movies", type: "movie", name: brand + " أفلام", source: "collection", collectionId: movieId },
    { id: brand === "Apple TV" ? "apple-tv-series" : brand.toLowerCase() + "-series", type: "series", name: brand + " مسلسلات", source: "collection", collectionId: seriesId }
  ]),
  ...[
    { id: "action", name: "أكشن", genreId: 3 },
    { id: "adventure", name: "مغامرة", genreId: 4 },
    { id: "fantasy", name: "فانتازيا", genreId: 5 },
    { id: "sci-fi", name: "خيال علمي", genreId: 6 },
    { id: "drama", name: "دراما", genreId: 7 },
    { id: "romance", name: "رومانسي", genreId: 8 },
    { id: "crime", name: "جريمة", genreId: 13 },
    { id: "mystery", name: "غموض", genreId: 15 },
    { id: "horror", name: "رعب", genreId: 16 },
    { id: "war", name: "حرب", genreId: 18 },
    { id: "magic", name: "سحر", genreId: 39 },
    { id: "suspense", name: "تشويق", genreId: 118 }
  ].flatMap(({ id, name, genreId }) => [
    {
      id: id === "horror" ? "horror-movies" : id + "-movies",
      type: "movie", name: name + " - أفلام", source: "genre", genreId
    },
    {
      id: id === "horror" ? "horror-series" : id + "-series",
      type: "series", name: name + " - مسلسلات", source: "genre", genreId
    }
  ])
];
const VERIFIED_SOURCE_CATALOGS = [
  ...[
    { id: 18, slug: "movies", name: "كل الأفلام", types: ["movie"] },
    { id: 20, slug: "series", name: "كل المسلسلات", types: ["series"] },
    { id: 24, slug: "arabic-movies", name: "أفلام عربية", types: ["movie"] },
    { id: 25, slug: "foreign-movies", name: "أفلام أجنبية", types: ["movie"] },
    { id: 26, slug: "turkish-movies", name: "أفلام تركية", types: ["movie"] },
    { id: 27, slug: "indian-movies", name: "أفلام هندية", types: ["movie"] },
    { id: 28, slug: "asian-movies", name: "أفلام آسيوية", types: ["movie"] },
    { id: 31, slug: "anime-movies", name: "أفلام أنمي", types: ["movie"] },
    { id: 32, slug: "animation-movies", name: "أفلام أنيميشن", types: ["movie"] },
    { id: 33, slug: "foreign-series", name: "مسلسلات أجنبية", types: ["series"] },
    { id: 34, slug: "arabic-series", name: "مسلسلات عربية", types: ["series"] },
    { id: 35, slug: "turkish-series", name: "مسلسلات تركية", types: ["series"] },
    { id: 36, slug: "indian-series", name: "مسلسلات هندية", types: ["series"] },
    { id: 37, slug: "asian-series", name: "مسلسلات آسيوية", types: ["series"] },
    { id: 8, slug: "anime", name: "الأنمي", types: ["series"] },
    { id: 9, slug: "tv-shows", name: "برامج التلفزيون", types: ["series"] },
    { id: 39, slug: "cartoon", name: "الكارتون", types: ["movie", "series"] },
    { id: 40, slug: "entertainment", name: "الترفيه", types: ["series"] },
    { id: 41, slug: "talk-shows", name: "برامج حوارية", types: ["movie", "series"] },
    { id: 42, slug: "game-shows", name: "برامج مسابقات", types: ["movie", "series"] },
    { id: 43, slug: "biography", name: "السيرة الشخصية", types: ["movie", "series"] },
    { id: 44, slug: "documentary", name: "وثائقي", types: ["movie", "series"] },
    { id: 45, slug: "wwe", name: "عروض المصارعة", types: ["movie", "series"] },
    { id: 46, slug: "plays", name: "مسرحيات", types: ["movie", "series"] },
    { id: 47, slug: "dubbed-animation-movies", name: "أفلام أنمي مدبلجة", types: ["movie"] },
    { id: 50, slug: "ramadan", name: "رمضان", types: ["series"] }
  ].flatMap(({ id, slug, name, types }) => types.map(type => ({
    id: "cinemabox-category-" + slug + (types.length > 1 ? "-" + (type === "movie" ? "movies" : "series") : ""),
    type, name: name + (types.length > 1 ? (type === "movie" ? " - أفلام" : " - مسلسلات") : ""),
    source: "category", categoryId: id
  }))),
  { id: "cinemabox-genre-action-series", type: "series", name: "⚡ مسلسلات أكشن", source: "genre", genreId: 3 },
  { id: "cinemabox-genre-horror-movies", type: "movie", name: "👻 أفلام رعب", source: "genre", genreId: 16 },
  { id: "cinemabox-genre-horror-series", type: "series", name: "👻 مسلسلات رعب", source: "genre", genreId: 16 },
  { id: "cinemabox-collection-marvel-movies", type: "movie", name: "🦸 Marvel Studios", source: "collection", collectionId: 6 },
  { id: "cinemabox-collection-top-250-movies", type: "movie", name: "🏆 أفضل 250 فيلماً", source: "collection", collectionId: 19 }
];
function catalogDisplayName(name, type) {
  const mediaWord = type === "movie"
    ? "(?:الأفلام|الافلام|أفلام|افلام|فيلم|فيلماً)"
    : "(?:المسلسلات|مسلسلات|مسلسل)";
  const canonicalMediaWord = type === "movie" ? "أفلام" : "مسلسلات";
  const original = String(name || "").trim();
  const prefix = (original.match(/^[^\p{L}\p{N}]+/u) || [""])[0];
  const body = original.slice(prefix.length).trim();
  const trailingMedia = new RegExp("(?:\\s*[-–—|]\\s*|\\s+)(" + mediaWord + ")\\s*$");
  const match = body.match(trailingMedia);
  let cleaned = body;
  if (body === "أحدث المسلسلات" || body === "أحدث مسلسلات" ||
      body === "الاحدث المسلسلات" || body === "الاحدث مسلسلات") return prefix + "الأحدث";
  if (match && !new RegExp("^" + mediaWord + "(?:\\s|$)").test(body)) {
    cleaned = canonicalMediaWord + " " + body.slice(0, match.index).trim();
  }
  cleaned = cleaned.replace(/\s*[-–—|]\s*/g, " ").replace(/\s+/g, " ").trim();
  if (/^(?:أحدث|الاحدث)$/.test(cleaned)) cleaned = "الأحدث";
  if (/^كل$/.test(cleaned)) cleaned = "الكل";
  return prefix + (cleaned || body);
}
const MANIFEST = {
  id: "tv.hashimfaisal.cinemabox.library",
  version: "1.4.18",
  name: "CinemaBox Library",
  description: "CinemaBox native home sections plus verified movie and series catalogs.",
  types: ["movie", "series"],
  resources: [
    { name: "catalog", types: ["movie", "series"] },
    { name: "meta", types: ["movie", "series"], idPrefixes: ["tt", "tmdb:", "cbx_"] }
  ],
  // Only the ten shelves sourced from CinemaBox's own home screen are public.
  // Curated/platform/genre feeds are intentionally not advertised as top-level catalogs.
  catalogs: [...HOME_CATALOGS, ...VERIFIED_SOURCE_CATALOGS].map(({ id, type, name }) => ({
    id, type, name: catalogDisplayName(name, type), pageSize: PAGE_SIZE,
    extra: [
      { name: "skip", isRequired: false },
      { name: "search", isRequired: false }
    ]
  }))
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, OPTIONS",
    "cache-control": "public, max-age=60, s-maxage=600",
    ...headers
  }});
}
function normalizeTitle(value) {
  return String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[ıİ]/g, "i").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه")
    .replace(/ى/g, "ي").replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .trim().replace(/\s+/g, " ");
}
function yearOf(value) {
  if (value == null || value === "") return "";
  const n = Number(value);
  if (Number.isFinite(n) && n > 1000000000) return String(new Date(n).getUTCFullYear());
  const m = String(value).match(/\b(?:19|20)\d{2}\b/);
  return m ? m[0] : "";
}
function sortByReleaseYearDesc(metas) {
  return metas.map((meta, index) => ({ meta, index })).sort((a, b) => {
    const yearA = Number(yearOf(a.meta?.releaseInfo)) || 0;
    const yearB = Number(yearOf(b.meta?.releaseInfo)) || 0;
    return yearB - yearA || a.index - b.index;
  }).map(entry => entry.meta);
}
function proxyCinemaBoxImage(value, requestUrl) {
  if (typeof value !== "string" || !value) return value;
  try {
    const source = new URL(value);
    const allowedHosts = new Set(["online01.albox.co", "online02.albox.co"]);
    if (source.protocol !== "https:" || !allowedHosts.has(source.hostname) ||
        !/^\/shows\/[A-Za-z0-9-]+\.(?:jpe?g|png|webp)$/i.test(source.pathname)) return value;
    const proxy = new URL("/_image", requestUrl);
    proxy.searchParams.set("url", source.href);
    return proxy.href;
  } catch (_) { return value; }
}
async function fetchJson(url) {
  const origin = new URL(url).origin;
  const response = await fetch(url, { headers: {
    accept: "application/json", "user-agent": "CinemaBox-Library/0.1",
    referer: origin + "/", origin
  }});
  if (!response.ok) throw new Error("Upstream HTTP " + response.status);
  return response.json();
}
async function cinemaBoxSearch(type, term, page, filters = {}) {
  const accepted = type === "movie" ? ["MOVIE", "FILM"] : ["TV", "SERIES", "SHOW"];
  const params = new URLSearchParams({
    page_size: String(SOURCE_PAGE_SIZE), page_number: String(page), term: term || ""
  });
  if (filters.categoryId) params.set("category_id", filters.categoryId);
  if (filters.genre && filters.filter !== "genre-scan") params.set("genre", filters.genre);
  if (filters.sort) params.set("sort", filters.sort);
  const path = "/search?" + params.toString();
  let lastError;
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path);
      const rows = (Array.isArray(data.results) ? data.results : []).filter(item =>
        item && item.id != null && accepted.includes(String(item.type || "").toUpperCase()));
      return { rows, currentPage: Number(data.pagination?.current_page) || page,
        totalPages: Number(data.pagination?.total_pages) || 0 };
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("CinemaBox API unavailable");
}
function mergeCinemaBoxInfo(primary, secondary) {
  const merged = { ...(secondary || {}), ...(primary || {}) };
  for (const [key, value] of Object.entries(secondary || {})) {
    if (merged[key] == null || merged[key] === "" ||
        (Array.isArray(merged[key]) && !merged[key].length)) merged[key] = value;
  }
  return merged;
}
function extractSeriesSections(payload) {
  const sections = Array.isArray(payload?.sections) ? payload.sections :
    Array.isArray(payload?.data?.sections) ? payload.data.sections : [];
  const allRows = sections.flatMap(section =>
    Array.isArray(section?.data) ? section.data :
      Array.isArray(section?.items) ? section.items : []
  );
  const seasonCards = allRows.filter(card =>
    card && card.id != null &&
    String(card.card_type || "").toLowerCase() === "seasonposter"
  );
  const seasonSection = sections.find(section => {
    const marker = (String(section?.section_type || "") + " " +
      String(section?.title || "")).toLowerCase();
    return marker.includes("season") &&
      (Array.isArray(section?.data) || Array.isArray(section?.items));
  });
  const seasons = seasonCards.length ? seasonCards :
    ((seasonSection?.data || seasonSection?.items || []).filter(season =>
      season && season.id != null &&
      (!season.type || String(season.type).toLowerCase() === "season")));
  const directEpisodes = allRows.filter(episode =>
    episode && episode.id != null &&
    (String(episode.card_type || "").toLowerCase() === "episode" ||
      String(episode.type || "").toLowerCase() === "episode")
  );
  return { seasons, directEpisodes };
}
function extractEpisodeRows(payload) {
  if (Array.isArray(payload?.episodes)) return payload.episodes;
  if (Array.isArray(payload?.data?.episodes)) return payload.data.episodes;
  if (Array.isArray(payload?.data)) return payload.data;
  return extractSeriesSections(payload).directEpisodes;
}
async function getDetails(item, type) {
  const path = "/shows/shows/dynamic/" + encodeURIComponent(item.id);
  let merged = null;
  let lastError = null;
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path);
      const info = data?.post_info;
      if (!info || String(info.id) !== String(item.id) || !info.title) continue;
      const kind = String(info.type || "").toUpperCase();
      const valid = type === "movie" ? ["MOVIE", "FILM"].includes(kind) :
        ["TV", "SERIES", "SHOW"].includes(kind);
      if (!valid) continue;
      merged = mergeCinemaBoxInfo(merged, info);
    } catch (error) { lastError = error; }
  }
  if (merged) return merged;
  if (lastError) throw lastError;
  return null;
}

// Merge metadata and season discovery across every available CinemaBox API host.
// Playback retrieval is best-effort per season, with the alternate host and the
// season-scoped dynamic endpoint used when the player endpoint is unavailable.
async function getSeriesDetails(item) {
  const sourceId = String(item.id);
  const path = "/shows/shows/dynamic/" + encodeURIComponent(sourceId);
  const payloads = [];
  let info = null;
  let lastError = null;
  for (const base of API_BASES) {
    try {
      const payload = await fetchJson(base + path);
      const candidate = payload?.post_info;
      if (!candidate || String(candidate.id) !== sourceId || !candidate.title ||
          !["TV", "SERIES", "SHOW"].includes(String(candidate.type || "").toUpperCase())) continue;
      info = mergeCinemaBoxInfo(info, candidate);
      payloads.push({ base, payload });
    } catch (error) { lastError = error; }
  }
  if (!info) {
    if (lastError) throw lastError;
    return null;
  }

  const seasonMap = new Map();
  const directEpisodes = [];
  for (const { payload } of payloads) {
    const extracted = extractSeriesSections(payload);
    directEpisodes.push(...extracted.directEpisodes);
    for (const season of extracted.seasons) {
      const id = String(season.id);
      const previous = seasonMap.get(id) || {};
      seasonMap.set(id, mergeCinemaBoxInfo(season, previous));
    }
  }
  const hasPublishedSeasonList = seasonMap.size > 0;
  if (!seasonMap.size && (directEpisodes.length || info.current_season_id != null)) {
    const id = info.current_season_id == null ? null : String(info.current_season_id);
    seasonMap.set(id || "current", {
      id,
      season_number: Number(info.season_number) || 1,
      directEpisodes
    });
  }

  const seasons = [...seasonMap.values()];
  const collected = [];
  const seen = new Set();
  let everySeasonResolved = seasons.length > 0 && hasPublishedSeasonList;
  for (let index = 0; index < seasons.length; index++) {
    const season = seasons[index];
    const seasonId = season.id == null ? null : String(season.id);
    const seasonNumber = Number(
      season.season_number ?? season.seasonNumber ?? season.number ??
      String(season.title || season.name || "").match(/\d+/)?.[0]
    ) || index + 1;
    let rows = [];
    let seasonResolved = false;

    if (seasonId != null) {
      for (const base of API_BASES) {
        try {
          const player = await fetchJson(base + "/shows/seasons/player/" + encodeURIComponent(seasonId));
          rows = extractEpisodeRows(player);
          seasonResolved = true;
          if (rows.length) break;
        } catch (error) { lastError = error; }
      }
      if (!rows.length) {
        for (const base of API_BASES) {
          try {
            const detailUrl = base + path + "?season_id=" + encodeURIComponent(seasonId);
            const seasonPayload = await fetchJson(detailUrl);
            const seasonInfo = seasonPayload?.post_info;
            if (seasonInfo && String(seasonInfo.id) === sourceId) {
              info = mergeCinemaBoxInfo(info, seasonInfo);
            }
            rows = extractEpisodeRows(seasonPayload);
            seasonResolved = true;
            if (rows.length) break;
          } catch (error) { lastError = error; }
        }
      }
    }
    if (!rows.length && Array.isArray(season.directEpisodes) && season.directEpisodes.length) {
      rows = season.directEpisodes;
      seasonResolved = true;
    }
    if (!seasonResolved) everySeasonResolved = false;

    for (let episodeIndex = 0; episodeIndex < rows.length; episodeIndex++) {
      const episode = rows[episodeIndex];
      const title = String(episode?.title || "");
      const titleNumber = title.match(/episode\s*0*(\d+)/i)?.[1];
      const episodeNumber = Number(
        episode?.episode_number ?? episode?.episodeNumber ?? episode?.number ?? titleNumber
      ) || episodeIndex + 1;
      const unique = seasonNumber + ":" + episodeNumber;
      if (seen.has(unique)) continue;
      seen.add(unique);
      collected.push({
        season: seasonNumber,
        episode: episodeNumber,
        title: title || ("Episode " + String(episodeNumber).padStart(2, "0")),
        thumbnail: episode?.image || episode?.thumbnail || undefined,
        overview: episode?.description || episode?.overview || undefined,
        released: episode?.release_date || episode?.released || undefined
      });
    }
  }
  collected.sort((a, b) => a.season - b.season || a.episode - b.episode);
  return { info, episodes: collected, complete: everySeasonResolved };
}
function buildSourceMeta(id, type, info, requestUrl, episodes = null) {
  const meta = {
    id, type, name: String(info.title || ""),
    poster: proxyCinemaBoxImage(info.image || info.poster, requestUrl) || undefined,
    background: proxyCinemaBoxImage(info.background_image, requestUrl) || undefined,
    description: info.description || undefined,
    releaseInfo: yearOf(info.release_date || info.releaseDate || info.year) || undefined,
    genres: genreNames(info, info),
    imdbRating: info.rating?.value == null ? undefined : String(info.rating.value)
  };
  if (type === "series" && Array.isArray(episodes) && episodes.length) {
    meta.videos = episodes.map(video => ({
      id: id + ":" + video.season + ":" + video.episode,
      title: video.title,
      season: video.season,
      episode: video.episode,
      thumbnail: video.thumbnail,
      overview: video.overview,
      released: video.released
    }));
  }
  return meta;
}
function titleCandidates(value) {
  const full = String(value || "").trim();
  const parts = full.split(/\s+[-–—|/]\s+/).map(part => part.trim()).filter(part => part.length > 2);
  return [...new Set([full, ...parts])];
}
function titleSimilarity(left, right) {
  const a = normalizeTitle(left);
  const b = normalizeTitle(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const aWords = new Set(a.split(" "));
  const bWords = new Set(b.split(" "));
  const overlap = [...aWords].filter(word => bWords.has(word)).length;
  const tokenScore = overlap / Math.max(aWords.size, bWords.size);
  const containment = a.includes(b) || b.includes(a)
    ? Math.min(a.length, b.length) / Math.max(a.length, b.length) : 0;
  return Math.max(tokenScore, containment);
}
async function findImdbMeta(type, title, year) {
  if (!title) return null;
  let best = null;
  let bestScore = 0;
  for (const candidate of titleCandidates(title)) {
    const url = CINEMETA + "/catalog/" + type + "/top/search=" + encodeURIComponent(candidate) + ".json";
    let data;
    try { data = await fetchJson(url); } catch (_) { continue; }
    const matches = (Array.isArray(data.metas) ? data.metas : []).filter(meta =>
      meta && meta.type === type && /^tt\d{7,10}$/i.test(String(meta.id || "")));
    for (const meta of matches) {
      const score = titleSimilarity(title, meta.name);
      const yearMatch = Boolean(year && yearOf(meta.releaseInfo) === year);
      const rankedScore = score + (yearMatch ? 0.08 : 0);
      if (score === 1) return meta;
      if (rankedScore > bestScore) {
        best = meta;
        bestScore = rankedScore;
      }
    }
  }
  // Allow strong alternate-title/punctuation matches without accepting unrelated records.
  return best && bestScore >= 0.68 ? best : null;
}
async function mapLimit(items, limit, mapper) {
  const out = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      try { out[i] = await mapper(items[i]); } catch (_) { out[i] = null; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}
function parseExtras(raw) {
  const out = {};
  for (const part of String(raw || "").split("&")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    try { out[decodeURIComponent(part.slice(0, i))] = decodeURIComponent(part.slice(i + 1)); }
    catch (_) {}
  }
  return out;
}
async function readCatalogState(requestUrl, type, term, genre) {
  if (typeof caches === "undefined" || !caches.default) return { metas: [], nextPage: 1, done: false };
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/catalog-state/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + encodeURIComponent(term) + "/" + encodeURIComponent(genre || ""));
  const response = await caches.default.match(key);
  if (!response) return { metas: [], nextPage: 1, done: false };
  try { return await response.json(); }
  catch (_) { return { metas: [], nextPage: 1, done: false }; }
}
async function writeCatalogState(requestUrl, type, term, genre, state) {
  if (typeof caches === "undefined" || !caches.default) return;
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/catalog-state/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + encodeURIComponent(term) + "/" + encodeURIComponent(genre || ""));
  await caches.default.put(key, json(state, 200, { "cache-control": "public, max-age=3600" }));
}
async function fetchCinemaBoxHome() {
  let lastError;
  for (const base of API_BASES) {
    try { return await fetchJson(base + "/home"); }
    catch (error) { lastError = error; }
  }
  throw lastError || new Error("CinemaBox home API unavailable");
}
function extractHomeSections(payload) {
  // The official CinemaBox Android app exposes shelves under Discover.sections.
  // Keep the older shapes as fallbacks for API variants and cached responses.
  const candidates = [
    payload?.Discover?.sections, payload?.discover?.sections,
    payload?.data?.Discover?.sections, payload?.data?.discover?.sections,
    payload, payload?.data, payload?.sections, payload?.result,
    payload?.data?.sections, payload?.result?.sections
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}
function extractSectionItems(section) {
  const candidates = [section?.data, section?.items, section?.results, section?.shows];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
    if (Array.isArray(candidate?.data)) return candidate.data;
    if (Array.isArray(candidate?.results)) return candidate.results;
  }
  return [];
}
function metadataGenres(info, item) {
  const values = [];
  for (const source of [info?.genres, info?.genre, item?.genres, item?.genre]) {
    if (Array.isArray(source)) values.push(...source.map(value =>
      typeof value === "string" ? value : String(value?.name || value?.title || "")));
    else if (typeof source === "string") values.push(...source.split(/[,|]/));
  }
  return values.map(normalizeTitle).filter(Boolean);
}
function canonicalGenre(value) {
  const normalized = normalizeTitle(value);
  const aliases = {
    "sci fi": "science fiction", "scifi": "science fiction",
    "science fiction": "science fiction", "suspense": "thriller",
    "cartoon": "animation", "cartoons": "animation",
    "tv show": "television", "tv shows": "television", "television": "television"
  };
  return aliases[normalized] || normalized;
}
function matchesCuratedCatalog(catalog, info, item) {
  if (catalog.filter === "year") {
    const year = yearOf(info?.release_date || info?.releaseDate || info?.year || item?.release_date || item?.releaseDate || item?.year);
    return year === catalog.year;
  }
  if (catalog.filter === "genre" || catalog.filter === "genre-scan") {
    const wanted = canonicalGenre(catalog.genre);
    return metadataGenres(info, item).some(genre => canonicalGenre(genre) === wanted);
  }
  return true;
}
async function fetchHomeSectionPage(sectionId, pageNumber) {
  const path = "/home/section/" + encodeURIComponent(sectionId) +
    "/more?page_size=" + PAGE_SIZE + "&page_number=" + pageNumber;
  let lastError;
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path);
      return {
        items: extractSectionItems(data),
        currentPage: Number(data.pagination?.current_page) || pageNumber,
        totalPages: Number(data.pagination?.total_pages) || 0
      };
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("CinemaBox home section pagination unavailable");
}
async function readShelfState(requestUrl, catalogId, skip) {
  if (typeof caches === "undefined" || !caches.default) return null;
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/shelf-state/" + MANIFEST.version + "/" +
    encodeURIComponent(catalogId) + "/" + skip);
  const response = await caches.default.match(key);
  if (!response) return null;
  try { return await response.json(); } catch (_) { return null; }
}
async function writeShelfState(requestUrl, catalogId, nextSkip, state) {
  if (typeof caches === "undefined" || !caches.default) return;
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/shelf-state/" + MANIFEST.version + "/" +
    encodeURIComponent(catalogId) + "/" + nextSkip);
  await caches.default.put(key, json(state, 200, { "cache-control": "public, max-age=3600" }));
}
async function readSourceMeta(type, sourceId, requestUrl) {
  if (typeof caches === "undefined" || !caches.default) return null;
  const key = new Request(new URL("/__internal/source-meta/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + encodeURIComponent(sourceId), requestUrl).toString());
  const response = await caches.default.match(key);
  if (!response) return null;
  try { return await response.json(); } catch (_) { return null; }
}
async function writeSourceMeta(type, sourceId, info, requestUrl, isFullDetails = false, seriesEpisodes = null, seriesComplete = true) {
  if (typeof caches === "undefined" || !caches.default || sourceId == null || !info) return;
  const key = new Request(new URL("/__internal/source-meta/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + encodeURIComponent(sourceId), requestUrl).toString());
  // Series completeness is separate from basic post_info completeness.
  // Cache normalized episode metadata only; upstream playback URLs are never stored.
  const record = {
    ...info,
    _cinemaboxDetails: isFullDetails,
    _cinemaboxSeriesVideos: seriesComplete && Array.isArray(seriesEpisodes) && seriesEpisodes.length > 0,
    ...(Array.isArray(seriesEpisodes) ? { _cinemaboxEpisodes: seriesEpisodes } : {}),
    _cinemaboxSourceId: String(sourceId)
  };
  await caches.default.put(key, json(record, 200, { "cache-control": "public, max-age=3600" }));
  const directTmdb = String(info.tmdb_id || info.tmdbId || info.tmdb?.id || "");
  if (/^\d+$/.test(directTmdb)) {
    const externalKey = new Request(new URL("/__internal/external-meta/" + MANIFEST.version + "/" +
      encodeURIComponent(type) + "/tmdb%3A" + encodeURIComponent(directTmdb), requestUrl).toString());
    await caches.default.put(externalKey, json(record, 200, { "cache-control": "public, max-age=3600" }));
  }
}
async function writeShelfStateForNextPage(requestUrl, catalogId, skip, metas, state) {
  // Nuvio clients differ: some advance skip by returned items, others by pageSize.
  // Save the continuation cursor for both offsets so pagination never restarts at page one.
  const offsets = new Set([skip + metas.length, skip + PAGE_SIZE]);
  await Promise.all([...offsets].map(offset =>
    writeShelfState(requestUrl, catalogId, offset, state)));
}
function genreNames(info, item) {
  const values = [];
  for (const source of [info?.genres, info?.genre, item?.genres, item?.genre]) {
    if (Array.isArray(source)) {
      for (const entry of source) {
        if (typeof entry === "string") values.push(entry);
        else if (entry && typeof entry === "object") {
          const name = entry.name || entry.title || entry.label;
          if (name) values.push(String(name));
        }
      }
    } else if (typeof source === "string") values.push(...source.split(/[,|]/));
  }
  return [...new Set(values.map(value => String(value).trim()).filter(Boolean))];
}
function matchesGenre(info, item, selectedGenre) {
  if (!selectedGenre) return true;
  const wanted = canonicalGenre(selectedGenre);
  return genreNames(info, item).some(value => canonicalGenre(value) === wanted);
}
async function getHomeReleaseYear(item, type, requestUrl) {
  if (item?.id == null) return "";
  const sourceId = String(item.id);
  const cacheKey = new Request(new URL("/__internal/release-year/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + encodeURIComponent(sourceId), requestUrl).toString());
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      try { return String((await hit.json()).year || ""); } catch (_) {}
    }
  }

  let year = "";
  const path = "/shows/shows/dynamic/" + encodeURIComponent(sourceId);
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path);
      const info = data?.post_info;
      if (!info || String(info.id) !== sourceId || !info.title) continue;
      const kind = String(info.type || "").toUpperCase();
      const valid = type === "movie" ? ["MOVIE", "FILM"].includes(kind) :
        ["TV", "SERIES", "SHOW"].includes(kind);
      if (!valid) continue;
      year = yearOf(info.release_date || info.releaseDate || info.release_year ||
        info.releaseYear || info.first_air_date || info.premiered || info.year);
      if (year) break;
    } catch (_) {}
  }
  if (cache) {
    const ttl = year ? 3600 : 600;
    await cache.put(cacheKey, json({ year }, 200, {
      "cache-control": "public, max-age=" + ttl
    }));
  }
  return year;
}
async function mapHomeItem(item, catalog, selectedGenre, providedInfo = null, requestUrl, resolveImdb = false) {
  // Match Nuvio's catalog flow: catalog requests return preview metadata only.
  // Full CinemaBox post_info and series videos are resolved by the /meta resource
  // when the user opens an item, so one unavailable detail endpoint cannot hide a shelf.
  const info = providedInfo || item;
  if (!matchesGenre(info, item, selectedGenre)) return null;
  const title = String(info.title || item.title || item.name || "").trim();
  if (!title) return null;
  let year = yearOf(
    info.release_date || info.releaseDate || info.release_year || info.releaseYear ||
    info.first_air_date || info.premiered || info.year ||
    item.release_date || item.releaseDate || item.release_year || item.releaseYear ||
    item.first_air_date || item.premiered || item.year
  );
  // Home previews omit release dates for many items. Resolve only missing years,
  // with the caller's bounded mapLimit concurrency, and cache the small result.
  if (!year && item.id != null) {
    year = await getHomeReleaseYear(item, catalog.type, requestUrl);
  }
  const directImdb = String(info.imdb_id || info.imdb || item.imdb_id || item.imdb || "").trim();
  const directTmdb = String(
    info.tmdb_id || info.tmdbId || info.tmdb?.id ||
    item.tmdb_id || item.tmdbId || item.tmdb?.id || ""
  ).trim();
  const matched = /^tt\d{7,10}$/i.test(directImdb)
    ? { id: directImdb, name: title }
    : /^\d+$/.test(directTmdb)
      ? { id: "tmdb:" + directTmdb, name: title }
      : resolveImdb ? await findImdbMeta(catalog.type, title, year) : null;
  // Prefer public IMDb/TMDB IDs, but never drop a valid CinemaBox shelf item
  // just because external title matching failed. The cbx_ prefix is declared
  // by this catalog's meta resource and resolves through the source-meta route.
  const outputId = matched?.id || (item.id != null ? "cbx_" + String(item.id) : "");
  if (!outputId) return null;
  const image = info.image || info.poster || item.image || item.poster || item.style?.image;
  const background = info.background_image || item.background_image || item.style?.background;
  const rating = info.rating?.value ?? info.rating ?? info.imdbRating ??
    item.rating?.value ?? item.rating ?? item.imdbRating;
  const sourceMeta = { ...info, tmdb_id: info.tmdb_id || info.tmdbId || info.tmdb?.id || item.tmdb_id || item.tmdbId || item.tmdb?.id };
  // Only TMDB IDs need a source-to-TMDB lookup record. cbx_ IDs resolve their
  // full source metadata lazily in /meta, avoiding one cache write per catalog card.
  if (String(outputId).startsWith("tmdb:")) {
    await writeSourceMeta(catalog.type, item.id, sourceMeta, requestUrl, false);
  }
  return {
    id: outputId, type: catalog.type, name: matched?.name || title,
    poster: proxyCinemaBoxImage(matched?.poster || image, requestUrl) || undefined,
    background: proxyCinemaBoxImage(matched?.background || background, requestUrl) || undefined,
    description: info.description || item.description || undefined,
    releaseInfo: year || yearOf(matched?.releaseInfo) || undefined,
    genres: genreNames(info, item),
    imdbRating: rating == null ? undefined : String(rating)
  };
}
function matchesHomeSection(section, catalog) {
  const title = normalizeTitle(section?.title || section?.name || "");
  const exactNames = Array.isArray(catalog.sectionNames)
    ? catalog.sectionNames.map(normalizeTitle) : [];
  const keyword = normalizeTitle(catalog.sectionKeyword || "");
  if (!exactNames.includes(title) && !(keyword && title.includes(keyword))) return false;
  const words = new Set(title.split(" "));
  const movieLabel = ["movie", "movies", "film", "films", "افلام"].some(word => words.has(word));
  const seriesLabel = ["series", "show", "shows", "مسلسل", "مسلسلات"].some(word => words.has(word));
  if (movieLabel && catalog.type !== "movie") return false;
  if (seriesLabel && catalog.type !== "series") return false;
  return true;
}
async function fetchPagedSourcePage(catalog, pageNumber) {
  let path;
  if (catalog.source === "category") {
    path = "/categories/" + encodeURIComponent(catalog.categoryId) +
      "/shows/more?page_size=" + PAGE_SIZE + "&page_number=" + pageNumber;
  } else if (catalog.source === "genre") {
    path = "/shows/genres/" + encodeURIComponent(catalog.genreId) +
      "/shows/more?page_size=" + PAGE_SIZE + "&page_number=" + pageNumber;
  } else {
    path = "/shows/collections/" + encodeURIComponent(catalog.collectionId) +
      "/more?page_size=" + PAGE_SIZE + "&page_number=" + pageNumber;
  }
  let lastError;
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path);
      return {
        items: Array.isArray(data.results) ? data.results : [],
        currentPage: Number(data.pagination?.current_page) || pageNumber,
        totalPages: Number(data.pagination?.total_pages) || 0,
        info: data.info || null
      };
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("CinemaBox source catalog unavailable");
}
async function buildPagedSourceCatalog(requestUrl, catalog, extras) {
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  let state = await readShelfState(requestUrl, catalog.id, skip);
  const sourceKey = catalog.source + ":" + String(
    catalog.categoryId ?? catalog.genreId ?? catalog.collectionId
  );
  if (!state || state.sourceKey !== sourceKey) {
    state = { sourceKey, nextPage: 1, buffer: [], seenSourceIds: [], done: false };
  }
  state.buffer = Array.isArray(state.buffer) ? state.buffer : [];
  state.seenSourceIds = Array.isArray(state.seenSourceIds) ? state.seenSourceIds : [];
  const seen = new Set(state.seenSourceIds.map(String));
  let scannedPages = 0;
  while (state.buffer.length < PAGE_SIZE && !state.done && scannedPages < 5) {
    const page = await fetchPagedSourcePage(catalog, state.nextPage);
    state.nextPage++;
    scannedPages++;
    if (!page.items.length) { state.done = true; break; }
    const candidates = page.items.filter(item => {
      if (!item || item.id == null || seen.has(String(item.id))) return false;
      const kind = String(item.type || item.show_type || "").toUpperCase();
      const valid = catalog.type === "movie"
        ? ["MOVIE", "FILM"].includes(kind)
        : ["SERIES", "TV", "SHOW"].includes(kind);
      if (valid) seen.add(String(item.id));
      return valid;
    });
    const mapped = await mapLimit(candidates, 6, item =>
      mapHomeItem(item, catalog, "", item, requestUrl));
    state.buffer.push(...sortByReleaseYearDesc(mapped.filter(Boolean)));
    if (page.totalPages > 0 ? page.currentPage >= page.totalPages : page.items.length < PAGE_SIZE) {
      state.done = true;
    }
  }
  const metas = state.buffer.splice(0, PAGE_SIZE);
  state.seenSourceIds = [...seen].slice(-1000);
  await writeShelfStateForNextPage(requestUrl, catalog.id, skip, metas, state);
  return { metas };
}
async function buildHomeCatalog(requestUrl, catalog, extras) {
  // The home Cartoon shelf is only a small preview. Use the verified native
  // category feed so Nuvio receives the full paginated cartoon series catalog.
  if (catalog.id === "cinemabox-cartoon") {
    return buildPagedSourceCatalog(requestUrl, {
      ...catalog, source: "category", categoryId: 39
    }, extras);
  }
  if (catalog.filter === "iraq-trending") return { metas: [] };
  if (String(extras.search || "").trim()) return buildCatalog(requestUrl, catalog.type, extras, catalog);
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  const selectedGenre = String(extras.genre || "").trim();
  const isNativeSection = catalog.source === "home" || (Array.isArray(catalog.sectionNames) && catalog.sectionNames.length > 0);
  if (isNativeSection) {
    let state = await readShelfState(requestUrl, catalog.id, skip);
    let home = null;
    let section = null;
    if (!state || !state.sectionId) {
      home = await fetchCinemaBoxHome();
      const sections = extractHomeSections(home);
      section = sections.find(entry => matchesHomeSection(entry, catalog));
      if (!section || section.id == null) return { metas: [] };
      state = {
        sectionId: String(section.id),
        pageId: String(section.id),
        nextPage: 1, buffer: [], seenSourceIds: [], done: false
      };
    }
    state.buffer = Array.isArray(state.buffer) ? state.buffer : [];
    state.seenSourceIds = Array.isArray(state.seenSourceIds) ? state.seenSourceIds : [];
    const seen = new Set(state.seenSourceIds.map(String));
    let scannedPages = 0;
    while (state.buffer.length < PAGE_SIZE && !state.done && scannedPages < 5) {
      let sourcePage = { items: [], currentPage: state.nextPage, totalPages: 0 };
      if (state.nextPage === 1) {
        if (!home) home = await fetchCinemaBoxHome();
        const sections = extractHomeSections(home);
        section = sections.find(entry => String(entry?.id) === state.sectionId) ||
          sections.find(entry => matchesHomeSection(entry, catalog));
        if (!section) { state.done = true; break; }
        // Home shelves often expose only a small preview in /home. Try the
        // real paginated page 1 for every native shelf, not just its later pages.
        // Some curated shelves reject /more entirely, so preserve their preview
        // as a safe fallback rather than failing or returning an empty catalog.
        try {
          sourcePage = await fetchHomeSectionPage(state.pageId || state.sectionId, 1);
          if (!sourcePage.items.length) {
            sourcePage = {
              items: extractSectionItems(section),
              currentPage: 1,
              totalPages: Number(section.pagination?.total_pages) || 0
            };
          }
        } catch (_) {
          sourcePage = {
            items: extractSectionItems(section),
            currentPage: 1,
            totalPages: Number(section.pagination?.total_pages) || 0
          };
        }
      } else {
        try {
          sourcePage = await fetchHomeSectionPage(state.pageId || state.sectionId, state.nextPage);
        } catch (error) {
          // Some native home shelves expose only their preview items and reject
          // the paginated route. Keep the valid preview instead of failing the
          // entire catalog; still surface the error when no items were mapped.
          if (state.buffer.length > 0) {
            state.done = true;
            break;
          }
          throw error;
        }
      }
      const currentPage = state.nextPage++;
      const sourceItems = sourcePage.items;
      scannedPages++;
      if (!sourceItems.length) { state.done = true; break; }
      const candidates = sourceItems.filter(item => {
        if (!item || item.id == null || seen.has(String(item.id))) return false;
        const kind = String(item.type || item.show_type || "").toUpperCase();
        const validType = catalog.type === "movie"
          ? (!kind || ["MOVIE", "FILM"].includes(kind))
          : (!kind || ["SERIES", "TV", "SHOW"].includes(kind));
        if (validType) seen.add(String(item.id));
        return validType;
      });
      const mapped = await mapLimit(candidates, 6, item => mapHomeItem(item, catalog, selectedGenre, item, requestUrl));
      state.buffer.push(...sortByReleaseYearDesc(mapped.filter(Boolean)));
      if (sourcePage.totalPages > 0) {
        if (sourcePage.currentPage >= sourcePage.totalPages) state.done = true;
      } else if (currentPage > 1 && sourceItems.length < PAGE_SIZE) {
        // The first home response is only a preview shelf (often 3–12 items),
        // not proof that the paginated section has ended. Only infer the end
        // from a short response after requesting the section pagination route.
        state.done = true;
      }
      if (currentPage >= 100) { state.done = true; break; }
    }
    const metas = state.buffer.splice(0, PAGE_SIZE);
    state.seenSourceIds = [...seen].slice(-1000);
    await writeShelfStateForNextPage(requestUrl, catalog.id, skip, metas, state);
    return { metas };
  }

  const home = await fetchCinemaBoxHome();
  const sections = extractHomeSections(home);
  const candidates = [];
  const seenSourceIds = new Set();
  for (const section of sections) {
    for (const item of extractSectionItems(section)) {
      if (!item || item.id == null || seenSourceIds.has(String(item.id))) continue;
      const kind = String(item.type || item.show_type || "").toUpperCase();
      const validType = catalog.type === "movie"
        ? (!kind || ["MOVIE", "FILM"].includes(kind))
        : (!kind || ["SERIES", "TV", "SHOW"].includes(kind));
      if (!validType) continue;
      seenSourceIds.add(String(item.id));
      candidates.push(item);
    }
  }
  const mapped = await mapLimit(candidates.slice(0, 180), 6, async item => {
    const info = await getDetails(item, catalog.type).catch(() => null);
    if (!info || !matchesCuratedCatalog(catalog, info, item) ||
        !matchesGenre(info, item, selectedGenre)) return null;
    return mapHomeItem(item, catalog, selectedGenre, info);
  });
  const unique = new Set();
  const metas = mapped.filter(meta => meta && !unique.has(meta.id) && unique.add(meta.id));
  return { metas: metas.slice(skip, skip + PAGE_SIZE) };
}
async function buildCatalog(requestUrl, type, extras, catalog) {
  const term = String(extras.search || "").trim();
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  const wantedCount = skip + PAGE_SIZE;
  const genre = catalog.id;
  const state = await readCatalogState(requestUrl, type, term, genre);
  const collected = Array.isArray(state.metas) ? state.metas : [];
  const seen = new Set(collected.map(meta => meta.id));
  let nextPage = Math.max(1, Number(state.nextPage) || 1);
  let done = Boolean(state.done);

  // Keep each Worker invocation under conservative subrequest limits.
  for (let batch = 0; batch < SOURCE_PAGES_PER_REQUEST && !done &&
      collected.length < wantedCount; batch++, nextPage++) {
    const sourcePage = await cinemaBoxSearch(type, term, nextPage, catalog);
    const rows = sourcePage.rows;
    if (!rows.length) { done = true; break; }
    const pageMetas = await mapLimit(rows, 10, async item => {
      const info = await getDetails(item, type).catch(() => null) || item;
      const kind = String(info.type || item.type || "").toUpperCase();
      const validType = type === "movie"
        ? ["MOVIE", "FILM"].includes(kind)
        : ["TV", "SERIES", "SHOW"].includes(kind);
      if (!validType || !matchesCuratedCatalog(catalog, info, item) ||
          !matchesGenre(info, item, extras.genre)) return null;
      return mapHomeItem(item, { type }, extras.genre || "", info, requestUrl);
    });
    for (const meta of pageMetas) {
      if (!meta || seen.has(meta.id)) continue;
      seen.add(meta.id);
      collected.push(meta);
    }
    if (sourcePage.totalPages > 0) {
      done = sourcePage.currentPage >= sourcePage.totalPages;
    } else if (rows.length < SOURCE_PAGE_SIZE) {
      done = true;
    }
  }

  await writeCatalogState(requestUrl, type, term, genre, { metas: collected, nextPage, done });
  return { metas: collected.slice(skip, skip + PAGE_SIZE) };
}
async function cachedResponse(request, loader) {
  if (typeof caches === "undefined" || !caches.default) return loader();
  const cache = caches.default;
  const keyUrl = new URL(request.url);
  keyUrl.searchParams.set("__catalog_version", MANIFEST.version);
  const key = new Request(keyUrl.toString(), request);
  const hit = await cache.match(key);
  if (hit) return hit;
  const response = await loader();
  if (response.ok && !String(response.headers.get("cache-control") || "").includes("no-store")) await cache.put(key, response.clone());
  return response;
}
export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: {
      "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "content-type"
    }});
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    const url = new URL(request.url);
    if (url.pathname === "/manifest.json") return json(MANIFEST, 200,
      { "cache-control": "public, max-age=300, s-maxage=3600" });
    if (url.pathname === "/health") return json({ ok: true, service: "CinemaBox Library", version: MANIFEST.version });
    // Temporary, fixed-scope upstream diagnostic for series 17950.
    if (url.pathname === "/__debug/series/17950") {
      const checks = [];
      for (const base of API_BASES) {
        const result = { host: new URL(base).hostname, requests: [] };
        for (const apiPath of [
          "/shows/shows/dynamic/17950",
          "/shows/seasons/player/6138",
          "/shows/seasons/player/6139"
        ]) {
          try {
            const origin = new URL(base).origin;
            const response = await fetch(base + apiPath, { headers: {
              accept: "application/json", "user-agent": "CinemaBox-Library/0.1",
              referer: origin + "/", origin
            }});
            const entry = {
              path: apiPath, status: response.status,
              contentType: response.headers.get("content-type") || ""
            };
            if (response.ok) {
              const payload = await response.json();
              if (apiPath.includes("/dynamic/")) {
                entry.title = payload?.post_info?.title || null;
                entry.type = payload?.post_info?.type || null;
                const section = (payload?.sections || []).find(item =>
                  String(item?.title || "").toLowerCase().includes("season"));
                entry.seasonIds = Array.isArray(section?.data)
                  ? section.data.map(item => item?.id).filter(id => id != null) : [];
              } else {
                const rows = Array.isArray(payload?.episodes) ? payload.episodes :
                  Array.isArray(payload?.data?.episodes) ? payload.data.episodes :
                  Array.isArray(payload?.data) ? payload.data : [];
                entry.episodes = rows.length;
              }
            } else {
              entry.body = (await response.text()).slice(0, 180);
            }
            result.requests.push(entry);
          } catch (error) {
            result.requests.push({ path: apiPath, error: String(error?.message || error).slice(0, 180) });
          }
        }
        checks.push(result);
      }
      return json({ diagnostic: "temporary-series-17950", version: MANIFEST.version, checks },
        200, { "cache-control": "no-store" });
    }
    if (url.pathname === "/_image") {
      const rawImageUrl = url.searchParams.get("url") || "";
      let imageUrl;
      try { imageUrl = new URL(rawImageUrl); } catch (_) {
        return json({ error: "Invalid image URL" }, 400, { "cache-control": "no-store" });
      }
      const allowedHosts = new Set(["online01.albox.co", "online02.albox.co"]);
      if (imageUrl.protocol !== "https:" || !allowedHosts.has(imageUrl.hostname) ||
          !/^\/shows\/[A-Za-z0-9-]+\.(?:jpe?g|png|webp)$/i.test(imageUrl.pathname)) {
        return json({ error: "Image host or path not allowed" }, 403, { "cache-control": "no-store" });
      }
      const cacheKeyUrl = new URL("/__image_cache/" + encodeURIComponent(imageUrl.href), url.origin);
      const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });
      const cache = typeof caches !== "undefined" ? caches.default : null;
      try {
        const cached = cache ? await cache.match(cacheKey) : null;
        if (cached) return cached;
        const upstream = await fetch(imageUrl.href, { headers: { accept: "image/avif,image/webp,image/*" } });
        if (!upstream.ok) return new Response("Image upstream unavailable", {
          status: upstream.status, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" }
        });
        const contentType = upstream.headers.get("content-type") || "";
        if (!contentType.toLowerCase().startsWith("image/")) {
          return new Response("Upstream did not return an image", {
            status: 502, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" }
          });
        }
        const headers = new Headers(upstream.headers);
        headers.set("content-type", contentType);
        headers.set("cache-control", "public, max-age=2592000, s-maxage=2592000");
        headers.set("access-control-allow-origin", "*");
        headers.delete("set-cookie");
        const response = new Response(upstream.body, { status: 200, headers });
        if (cache) await cache.put(cacheKey, response.clone());
        return response;
      } catch (_) {
        return new Response("Image proxy unavailable", {
          status: 502, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" }
        });
      }
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "catalog" && parts.length >= 3) {
      const type = decodeURIComponent(parts[1]);
      const rawId = decodeURIComponent(parts[2]);
      const id = rawId.toLowerCase().endsWith(".json") ? rawId.slice(0, -5) : rawId;
      if (!["movie", "series"].includes(type)) return json({ error: "Unsupported catalog type" }, 404);
      const nativeCatalog = HOME_CATALOGS.find(catalog => catalog.id === id && catalog.type === type) ||
        VERIFIED_SOURCE_CATALOGS.find(catalog => catalog.id === id && catalog.type === type) ||
        CURATED_CATALOGS.find(catalog => catalog.id === id && catalog.type === type && ["home", "collection", "genre"].includes(catalog.source));
      const curatedCatalog = CURATED_CATALOGS.find(catalog => catalog.id === id && catalog.type === type);
      // Curated feeds remain callable by catalog URL, but are not advertised in the manifest.
      // This keeps them available without adding extra shelves to Nuvio home.
      if (!nativeCatalog && !curatedCatalog) return json({ error: "Catalog not found" }, 404);
      const extras = { ...parseExtras(parts.slice(3).join("/").replace(/\.json$/i, "")), ...Object.fromEntries(url.searchParams.entries()) };
      return cachedResponse(request, async () => {
        try {
          const result = nativeCatalog
            ? ["collection", "category", "genre"].includes(nativeCatalog.source)
              ? await buildPagedSourceCatalog(request.url, nativeCatalog, extras)
              : await buildHomeCatalog(request.url, nativeCatalog, extras)
            : await buildCatalog(request.url, type, extras, curatedCatalog || { id, type });
          return json(result, 200, { "cache-control": result.metas.length ? "public, max-age=600, s-maxage=3600" : "no-store" });
        } catch (error) {
          return json({
            error: "upstream_unavailable",
            message: String(error?.message || "CinemaBox catalog source unavailable").slice(0, 240)
          }, 502, { "cache-control": "no-store" });
        }
      });
    }
    if (parts[0] === "meta" && parts.length >= 3) {
      const type = decodeURIComponent(parts[1]);
      const rawId = decodeURIComponent(parts[2]);
      const id = rawId.toLowerCase().endsWith(".json") ? rawId.slice(0, -5) : rawId;
      if (!["movie", "series"].includes(type)) return json({ meta: null });
      if (/^cbx_/.test(id)) {
        const sourceId = id.slice(4);
        try {
          let info = await readSourceMeta(type, sourceId, request.url);
          let episodes = info?._cinemaboxSeriesVideos ? info._cinemaboxEpisodes : null;
          if (type === "series" && !episodes) {
            const resolved = await getSeriesDetails({ id: sourceId });
            if (resolved) {
              info = resolved.info;
              episodes = resolved.episodes;
              await writeSourceMeta(type, sourceId, info, request.url, true, episodes, resolved.complete);
            }
          } else if (type === "movie" && !info?._cinemaboxDetails) {
            const details = await getDetails({ id: sourceId }, type).catch(() => null);
            if (details) {
              info = details;
              await writeSourceMeta(type, sourceId, details, request.url, true);
            }
          }
          if (!info) return json({ meta: null, error: "source_meta_missing", sourceId });
          const kind = String(info.type || "").toUpperCase();
          const valid = type === "movie" ? ["MOVIE", "FILM"].includes(kind) :
            ["TV", "SERIES", "SHOW"].includes(kind);
          if (!valid) return json({ meta: null, error: "source_type_mismatch", sourceType: kind });
          return json({ meta: buildSourceMeta(id, type, info, request.url, episodes) });
        } catch (error) { return json({ meta: null, error: String(error?.message || error) }); }
      }
      if (/^tmdb:\d+$/i.test(id)) {
        const externalKey = new Request(new URL("/__internal/external-meta/" + MANIFEST.version + "/" +
          encodeURIComponent(type) + "/" + encodeURIComponent(id.toLowerCase()), request.url).toString());
        try {
          const cached = await caches?.default?.match(externalKey);
          if (!cached) return json({ meta: null, error: "tmdb_meta_missing" });
          let info = await cached.json();
          let episodes = info?._cinemaboxSeriesVideos ? info._cinemaboxEpisodes : null;
          const sourceId = info?._cinemaboxSourceId;
          if (type === "series" && sourceId && !episodes) {
            const resolved = await getSeriesDetails({ id: sourceId });
            if (resolved) {
              info = resolved.info;
              episodes = resolved.episodes;
              await writeSourceMeta(type, sourceId, info, request.url, true, episodes, resolved.complete);
            }
          } else if (type === "movie" && !info?._cinemaboxDetails && sourceId) {
            const details = await getDetails({ id: sourceId }, type).catch(() => null);
            if (details) {
              info = { ...details, _cinemaboxDetails: true, _cinemaboxSourceId: sourceId };
              await caches.default.put(externalKey, json(info, 200, { "cache-control": "public, max-age=3600" }));
            }
          }
          const kind = String(info?.type || "").toUpperCase();
          const valid = type === "movie" ? ["MOVIE", "FILM"].includes(kind) : ["TV", "SERIES", "SHOW"].includes(kind);
          if (!valid) return json({ meta: null, error: "source_type_mismatch" });
          return json({ meta: buildSourceMeta(id, type, info, request.url, episodes) });
        } catch (error) { return json({ meta: null, error: String(error?.message || error) }); }
      }
      if (!/^tt\d{7,10}$/i.test(id)) return json({ meta: null });
      try { return json(await fetchJson(CINEMETA + "/meta/" + type + "/" + encodeURIComponent(id) + ".json")); }
      catch (_) { return json({ meta: null }); }
    }
    return json({ error: "Not found" }, 404);
  }
};
