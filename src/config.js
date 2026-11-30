// Static configuration for the CinemaBox Library addon.
// Every section / category / genre / collection id below was verified against the
// public CinemaBox API (https://pucinema.albox.co/api/v4) before being listed here.

export const ADDON_VERSION = "2.0.0";
export const ID_PREFIX = "cbx_";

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
// Cloudflare limits subrequests per invocation (50 on the free plan). Keep a margin.
export const MAX_SEASON_REQUESTS = 40;
export const MAX_COLLECTION_PAGES = 6;

// Home shelves. `section` is the CinemaBox /home section id.
// paged: section has a "more" endpoint (/home/section/{id}/more) and supports skip.
// fixed: section only exposes the items embedded in /home (no skip extra).
export const HOME_CATALOGS = [
  { id: "cbx-featured", type: "movie", name: "CinemaBox • مميز", section: 144, paged: false },
  { id: "cbx-featured-series", type: "series", name: "CinemaBox • مسلسلات مميزة", section: 98, paged: false },
  { id: "cbx-must-watch-movies", type: "movie", name: "CinemaBox • أفلام يجب مشاهدتها", section: 112, paged: false },
  { id: "cbx-movies", type: "movie", name: "CinemaBox • أفلام", section: 104, paged: true },
  { id: "cbx-series", type: "series", name: "CinemaBox • مسلسلات", section: 105, paged: true },
  { id: "cbx-must-watch-series", type: "series", name: "CinemaBox • مسلسلات يجب مشاهدتها", section: 101, paged: false },
  { id: "cbx-anime", type: "series", name: "CinemaBox • أنمي", section: 106, paged: true },
  { id: "cbx-top-anime", type: "series", name: "CinemaBox • أفضل الأنميات", section: 118, paged: false },
  { id: "cbx-tv-shows", type: "series", name: "CinemaBox • البرامج التلفزيونية", section: 107, paged: true },
  { id: "cbx-cartoon", type: "series", name: "CinemaBox • كارتون", section: 108, paged: true },
];

// Discover filters. kind:
//  sort       -> /search?type=&sort=
//  category   -> /search?type=&category_id=&sort=release_date
//  genre      -> /search?type=&genre=<english name>&sort=release_date
//  collection -> /shows/collections/{id}/more (all pages, filtered by type)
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

const genreOptions = () => COMMON_GENRES.map(([label, value]) => ({ label: `تصنيف: ${label}`, kind: "genre", value }));

export const DISCOVER_OPTIONS = {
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
  ],
};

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
};
