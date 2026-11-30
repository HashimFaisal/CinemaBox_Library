// Static configuration for the CinemaBox Library addon.
// Every section / category / genre / collection id below was verified against the
// public CinemaBox API (https://pucinema.albox.co/api/v4) before being listed here.

export const ADDON_VERSION = "2.5.0";
export const ID_PREFIX = "cbx_";

// Edge-cache key of a response. It carries the addon version so a new release
// never serves responses cached by the previous one (manifest, catalogs, metas).
export function edgeCacheKey(url) {
  const key = new URL(url);
  key.searchParams.set("__cbx_v", ADDON_VERSION);
  return new Request(key.toString(), { method: "GET" });
}

export const API_BASES = [
  "https://pucinema.albox.co/api/v4",
  "https://cinema.albox.co/api/v4",
];

export const UPSTREAM_HEADERS = {
  Accept: "application/json",
  "Accept-Language": "ar",
  "User-Agent": "okhttp/4.12.0",
};

export const UPSTREAM_TIMEOUT_MS = 12000;
// Number of items requested from CinemaBox per page and returned to Nuvio per page.
export const PAGE_SIZE = 50;
// Cloudflare limits subrequests per invocation (50 on the free plan). Every
// invocation keeps its own count below this budget.
export const SUBREQUEST_BUDGET = 44;
export const MAX_COLLECTION_PAGES = 6;
// Titles whose details are loaded by one internal card batch invocation
// (/_cbx/cards/...). A title unknown to one API base is retried on the other,
// so a batch makes at most 2 * CARD_BATCH requests (below SUBREQUEST_BUDGET).
export const CARD_BATCH = 20;

// Season discovery. CinemaBox hides the season list from non-Iraqi IPs, but
// /shows/shows/dynamic/{show}?season_id={id} only answers with that season when the
// id belongs to the show. Season ids of one show are allocated close together, so
// ids around current_season_id are probed outward until SEASON_PROBE_MISSES
// consecutive ids in a direction do not belong to the show.
// Seasons uploaded together sit up to ~17 ids apart (Bab al-Hara seasons 1-9).
export const SEASON_PROBE_MISSES = 24;
export const SEASON_PROBE_WAVE = 8;
export const MAX_SEASONS = 80;
// Number of season player payloads fetched by one internal batch invocation.
export const EPISODE_BATCH = 40;

// Images: CinemaBox serves original-size files (often ~1 MB per poster). They are
// delivered through the wsrv.nl image cache, resized and converted to WebP; on any
// proxy error wsrv redirects to the original image (default=).
export const IMAGE_PROXY = "https://wsrv.nl/";
export const IMAGE_WIDTH = {
  poster: 400,
  background: 1280,
  logo: 500,
  thumbnail: 480,
  photo: 240,
};

// Year filter range for the discover catalogs (newest first).
export const FIRST_YEAR = 1950;
// Upper bound (pages of 100) used when locating a year in the release-date list.
export const YEAR_SEARCH_MAX_PAGE = 512;

// Home shelves. Every shelf declares `skip` so Nuvio shows its "View all"
// button; fixed /home sections return their whole list on the first page.
//  home       -> items embedded in /home section `section` (one page)
//  latest     -> /search?type=&sort=release_date
//  category   -> /search?type=&category_id=&sort=release_date (newest release first)
//  genre      -> /search?type=&genre=<english name>&sort=release_date (newest release first)
//  collection -> /shows/collections/{id}/more, filtered by type, newest year first
const movieRow = (id, name, kind, value) => ({ id, type: "movie", name: `CinemaBox • ${name}`, kind, value });
const seriesRow = (id, name, kind, value) => ({ id, type: "series", name: `CinemaBox • ${name}`, kind, value });

export const HOME_CATALOGS = [
  movieRow("cbx-featured", "مميز", "home", 144),
  seriesRow("cbx-featured-series", "مسلسلات مميزة", "home", 98),
  movieRow("cbx-latest-movies", "أحدث الأفلام", "latest"),
  seriesRow("cbx-latest-series", "أحدث المسلسلات", "latest"),
  seriesRow("cbx-ramadan", "مسلسلات رمضان", "category", 50),
  movieRow("cbx-must-watch-movies", "أفلام يجب مشاهدتها", "home", 112),
  seriesRow("cbx-must-watch-series", "مسلسلات يجب مشاهدتها", "home", 101),
  movieRow("cbx-movies-foreign", "أفلام أجنبية", "category", 25),
  movieRow("cbx-movies-arabic", "أفلام عربية", "category", 24),
  movieRow("cbx-movies-turkish", "أفلام تركية", "category", 26),
  movieRow("cbx-movies-indian", "أفلام هندية", "category", 27),
  movieRow("cbx-movies-asian", "أفلام آسيوية", "category", 28),
  movieRow("cbx-movies-animation", "أفلام أنميشن", "category", 32),
  movieRow("cbx-movies-anime", "أفلام أنمي", "category", 31),
  movieRow("cbx-movies-dubbed", "أفلام مدبلجة", "category", 47),
  movieRow("cbx-movies-horror", "أفلام رعب", "genre", "Horror"),
  seriesRow("cbx-series-foreign", "مسلسلات أجنبية", "category", 33),
  seriesRow("cbx-series-arabic", "مسلسلات عربية", "category", 34),
  seriesRow("cbx-series-turkish", "مسلسلات تركية", "category", 35),
  seriesRow("cbx-series-indian", "مسلسلات هندية", "category", 36),
  seriesRow("cbx-series-asian", "مسلسلات آسيوية", "category", 37),
  seriesRow("cbx-series-horror", "مسلسلات رعب", "genre", "Horror"),
  seriesRow("cbx-anime", "أنمي", "category", 8),
  seriesRow("cbx-top-anime", "أفضل الأنميات", "home", 118),
  seriesRow("cbx-cartoon", "كارتون", "category", 39),
  seriesRow("cbx-tv-shows", "البرامج التلفزيونية", "category", 9),
  seriesRow("cbx-tv-entertainment", "برامج ترفيه", "category", 40),
  seriesRow("cbx-tv-talk", "برامج حوارية", "category", 41),
  seriesRow("cbx-tv-quiz", "مسابقات", "category", 42),
  seriesRow("cbx-tv-documentary", "وثائقي", "category", 44),
  movieRow("cbx-movies-documentary", "أفلام وثائقية", "category", 44),
  movieRow("cbx-plays", "مسرحيات", "category", 46),
  movieRow("cbx-col-marvel", "Marvel", "collection", 6),
  movieRow("cbx-col-dc", "DC", "collection", 11),
  movieRow("cbx-col-top250", "أفضل 250 فيلم", "collection", 19),
  movieRow("cbx-col-pixar", "Pixar", "collection", 23),
  movieRow("cbx-col-disney", "Disney", "collection", 25),
  movieRow("cbx-col-ghibli", "Ghibli", "collection", 38),
  seriesRow("cbx-col-hbo", "HBO", "collection", 32),
  seriesRow("cbx-col-netflix", "Netflix", "collection", 27),
].map((c) => ({ ...c, paged: true }));

// Discover filters. kind:
//  sort       -> /search?type=&sort=
//  category   -> /search?type=&category_id=&sort=release_date
//  genre      -> /search?type=&genre=<english name>&sort=release_date
//  collection -> /shows/collections/{id}/more (all pages, filtered by type)
//  year       -> release-date list restricted to one release year
const COMMON_GENRES = [
  ["أكشن", "Action"],
  ["مغامرة", "Adventure"],
  ["خيالي", "Fantasy"],
  ["خيال علمي", "Sci-Fi"],
  ["دراما", "Drama"],
  ["رومانسي", "Romance"],
  ["جريمة", "Crime"],
  ["غموض", "Mystery"],
  ["رعب", "Horror"],
  ["حرب", "War"],
  ["تشويق", "Suspense"],
  ["سحر", "Magic"],
];

// Built per request: Cloudflare Workers report 1970 as the time at global scope.
const MIN_LAST_YEAR = 2026;
const yearOptions = (now = new Date()) => {
  const out = [];
  const last = Math.max(MIN_LAST_YEAR, now.getUTCFullYear());
  for (let y = last; y >= FIRST_YEAR; y--) out.push({ label: `سنة: ${y}`, kind: "year", value: y });
  return out;
};

const genreOptions = () => COMMON_GENRES.map(([label, value]) => ({ label: `تصنيف: ${label}`, kind: "genre", value }));

const STATIC_OPTIONS = {
  movie: [
    { label: "الأحدث", kind: "sort", value: "release_date" },
    { label: "الأكثر مشاهدة", kind: "sort", value: "views" },
    { label: "أفلام عربية", kind: "category", value: 24 },
    { label: "أفلام أجنبية", kind: "category", value: 25 },
    { label: "أفلام تركية", kind: "category", value: 26 },
    { label: "أفلام هندية", kind: "category", value: 27 },
    { label: "أفلام آسيوية", kind: "category", value: 28 },
    { label: "أفلام أنمي", kind: "category", value: 31 },
    { label: "أفلام أنميشن", kind: "category", value: 32 },
    { label: "أفلام مدبلجة", kind: "category", value: 47 },
    { label: "كارتون", kind: "category", value: 39 },
    { label: "برامج تلفزيونية", kind: "category", value: 9 },
    { label: "وثائقي", kind: "category", value: 44 },
    { label: "عروض مصارعة", kind: "category", value: 45 },
    { label: "مسرحيات", kind: "category", value: 46 },
    ...genreOptions(),
    { label: "مجموعة: Marvel", kind: "collection", value: 6 },
    { label: "مجموعة: DC", kind: "collection", value: 11 },
    { label: "مجموعة: أفضل 250 فيلم", kind: "collection", value: 19 },
    { label: "مجموعة: Pixar", kind: "collection", value: 23 },
    { label: "مجموعة: Disney", kind: "collection", value: 25 },
    { label: "مجموعة: Ghibli", kind: "collection", value: 38 },
  ],
  series: [
    { label: "الأحدث", kind: "sort", value: "release_date" },
    { label: "الأكثر مشاهدة", kind: "sort", value: "views" },
    { label: "مسلسلات أجنبية", kind: "category", value: 33 },
    { label: "مسلسلات عربية", kind: "category", value: 34 },
    { label: "مسلسلات تركية", kind: "category", value: 35 },
    { label: "مسلسلات هندية", kind: "category", value: 36 },
    { label: "مسلسلات آسيوية", kind: "category", value: 37 },
    { label: "أنمي", kind: "category", value: 8 },
    { label: "كارتون", kind: "category", value: 39 },
    { label: "برامج تلفزيونية", kind: "category", value: 9 },
    { label: "ترفيه", kind: "category", value: 40 },
    { label: "برامج حوارية", kind: "category", value: 41 },
    { label: "مسابقات", kind: "category", value: 42 },
    { label: "سيرة شخصية", kind: "category", value: 43 },
    { label: "وثائقي", kind: "category", value: 44 },
    { label: "عروض مصارعة", kind: "category", value: 45 },
    { label: "مسرحيات", kind: "category", value: 46 },
    ...genreOptions(),
    { label: "مجموعة: HBO", kind: "collection", value: 32 },
    { label: "مجموعة: Netflix", kind: "collection", value: 27 },
    { label: "مسلسلات رمضان", kind: "category", value: 50 },
  ],
};

export function discoverOptions(type, now = new Date()) {
  const base = STATIC_OPTIONS[type];
  return base ? [...base, ...yearOptions(now)] : [];
}

// Snapshot for tests / tooling.
export const DISCOVER_OPTIONS = { movie: discoverOptions("movie"), series: discoverOptions("series") };

export const DISCOVER_CATALOGS = [
  { id: "cbx-discover-movies", type: "movie", name: "CinemaBox • استكشاف الأفلام" },
  { id: "cbx-discover-series", type: "series", name: "CinemaBox • استكشاف المسلسلات" },
];

export const SEARCH_CATALOGS = [
  { id: "cbx-search-movies", type: "movie", name: "CinemaBox • بحث الأفلام" },
  { id: "cbx-search-series", type: "series", name: "CinemaBox • بحث المسلسلات" },
];

export const CACHE = {
  manifest: 3600,
  catalog: 1800,
  search: 600,
  meta: 3600,
  metaPartial: 120,
  // Apps (Nuvio) keep a series page only briefly, so seasons sent by the
  // plugin show up soon. The edge copy is purged on every report.
  metaClient: 300,
  // Catalog page whose cards could not all be completed (retried soon).
  catalogPartial: 120,
  // Card batches (details of up to CARD_BATCH titles).
  cards: 24 * 3600,
  // Persistent store (KV or edge cache) TTLs, seconds.
  seasons: 6 * 3600,
  // Seasons reported by the plugin are verified; keep them longer.
  reportedSeasons: 30 * 24 * 3600,
  cast: 30 * 24 * 3600,
  castNone: 24 * 3600,
  yearIndex: 12 * 3600,
};

// Metadata enrichment (TMDB / OMDb). Runs in its own invocation
// (/_cbx/enrich/...) and is stored, so it never delays catalogs, the CinemaBox
// part of a meta response, or playback (the CinemaBox plugin never calls it).
export const ENRICH = {
  // How long a meta response waits for an enrichment that is not stored yet.
  // After that the meta is returned without it (short cache) and the
  // enrichment finishes in the background for the next open.
  waitMs: 2500,
  // Same, for /meta/{type}/tt... requests (title opened from a TMDB/IMDb page).
  imdbLookupWaitMs: 2000,
  tmdbTimeoutMs: 6000,
  omdbTimeoutMs: 4000,
  tmdbBudget: 40,
  // TMDB search candidates whose details/credits are compared.
  maxCandidates: 3,
  // Season pages (episode names / air dates) fetched per enrichment.
  maxSeasons: 15,
  castLimit: 30,
  // People pages: credits looked up in the CinemaBox cross-reference.
  personCreditLookup: 150,
  ttl: {
    linked: 7 * 24 * 3600,
    none: 3 * 24 * 3600,
    xref: 60 * 24 * 3600,
    person: 7 * 24 * 3600,
    // Edge cache of the internal /_cbx/enrich response.
    edge: 6 * 3600,
  },
};
