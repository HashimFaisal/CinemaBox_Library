export const PAGE_SIZE = 100;
export const MOVIE_GENRE_OPTIONS = ["Drama", "Comedy", "Thriller", "Romance", "Action", "Adventure", "Crime", "Mystery", "Fantasy", "Family", "Sci-Fi", "History", "Music", "Sport", "Supernatural", "Western", "War", "Documentary"];
export const SERIES_GENRE_OPTIONS = ["Drama", "Comedy", "Thriller", "Romance", "Action", "Adventure", "Crime", "Mystery", "Fantasy", "Family", "Sci-Fi", "History", "Music", "Sport", "Supernatural", "Western", "War", "Documentary"];
const SEARCHABLE_CATALOG_IDS = new Set([
  "cinemabox-category-movies",
  "cinemabox-category-series"
]);
export const HOME_CATALOGS = [
  { id: "cinemabox-movies-new", type: "movie", name: "🎬 أحدث الأفلام", source: "home", sectionId: 104, sectionNames: ["Movies", "Latest Movies", "New Movies", "أفلام", "الأفلام", "أحدث الأفلام"] },
  { id: "cinemabox-series-new", type: "series", name: "📺 أحدث المسلسلات", source: "home", sectionId: 105, sectionNames: ["Series", "Latest Series", "New Series", "مسلسلات", "المسلسلات", "أحدث المسلسلات"] },
  { id: "cinemabox-featured-movies", type: "movie", name: "⭐ أفلام مميزة", source: "home", sectionId: 144, sectionNames: ["Featured", "Featured Movies", "مميز", "مميزة", "مختارات"] },
  { id: "cinemabox-trending-series", type: "series", name: "🔥 مسلسلات رائجة", source: "home", sectionId: 98, sectionNames: ["Trend Series", "Trending Series", "مسلسلات رائجة", "ترند المسلسلات", "مسلسلات مميزة"] },
  { id: "cinemabox-movies-must-see", type: "movie", name: "🎞️ أفلام ننصح بها", source: "home", sectionId: 112, sectionNames: ["Movies Must See", "Must See Movies", "أفلام ننصح بها", "أفلام يجب مشاهدتها"] },
  { id: "cinemabox-shows-must-watch", type: "series", name: "📺 مسلسلات مختارة", source: "home", sectionId: 101, sectionNames: ["Shows You Must Watch", "Must Watch Shows", "مسلسلات مختارة", "مسلسلات ننصح بها", "مسلسلات يجب مشاهدتها"] },
  { id: "cinemabox-anime", type: "series", name: "🎌 مسلسلات الأنمي", source: "home", sectionId: 106, sectionNames: ["Anime", "أنمي", "الأنمي"] },
  { id: "cinemabox-top-anime", type: "series", name: "🏆 أفضل مسلسلات الأنمي", source: "home", sectionId: 118, sectionNames: ["Top Anime", "Best Anime", "أفضل الأنمي", "انمي مميز", "افضل الانميات"] },
  { id: "cinemabox-tv-shows", type: "series", name: "📡 برامج التلفزيون", source: "home", sectionId: 107, sectionNames: ["TV Shows", "TV-SHOW", "برامج تلفزيونية", "برامج التلفزيون", "البرامج التلفزيونية"] },
  { id: "cinemabox-cartoon", type: "series", name: "🎨 كارتون مميز - مسلسلات", source: "home", sectionId: 108, sectionNames: ["كارتون", "Carton", "Cartoon", "Cartoons"] },
  { id: "cinemabox-cartoon-movies", type: "movie", name: "🎨 أفلام أنمي مدبلجة", source: "category", categoryId: 47 },
  { id: "cinemabox-home-cartoon-movies", type: "movie", name: "🎨 كارتون مميز - أفلام", source: "home", sectionId: 108, sectionNames: ["كارتون", "Carton", "Cartoon", "Cartoons"] }
];
const GENRE_CATALOG_IDS = new Set([
  // CinemaBox exposes genre filtering on its native search endpoint only.
  "cinemabox-category-movies",
  "cinemabox-category-series"
]);
export const CURATED_CATALOGS = [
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
export const VERIFIED_SOURCE_CATALOGS = [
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
    source: id === 18 || id === 20 ? "search" : "category", categoryId: id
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
export const MANIFEST = {
  id: "tv.hashimfaisal.cinemabox.library",
  version: "1.4.56",
  name: "CinemaBox Library",
  description: "Metadata-only CinemaBox catalog for Nuvio; playback is provided by other addons.",
  types: ["movie", "series"],
  resources: [
    "catalog",
    { name: "meta", types: ["movie", "series"], idPrefixes: ["tt", "tmdb:", "cbx_"] }
  ],
  // Only the native home shelves and verified source catalogs are public.
  // Curated/platform/genre feeds are intentionally not advertised as top-level catalogs.
  catalogs: [...HOME_CATALOGS, ...VERIFIED_SOURCE_CATALOGS].map(({ id, type, name }) => {
    const extra = [];
    // Keep the same extra ordering as Nuvio: search (when supported), skip,
    // then genre. Do not advertise a feature on a catalog that cannot serve it.
    if (SEARCHABLE_CATALOG_IDS.has(id)) {
      extra.push({ name: "search", isRequired: false });
    }
    extra.push({ name: "skip", isRequired: false });
    // Native home shelves and the complete movie/series feeds expose genre
    // metadata and can apply the same single-selection filter as Nuvio.
    if (GENRE_CATALOG_IDS.has(id)) {
      extra.push({
        name: "genre",
        isRequired: false,
        options: type === "movie" ? MOVIE_GENRE_OPTIONS : SERIES_GENRE_OPTIONS,
        optionsLimit: 1
      });
    }
    return { id, type, name: catalogDisplayName(name, type), extra };
  }),
  config: [
    { key: "language", type: "text", title: "Language locale", default: "ar", required: true },
    { key: "region", type: "text", title: "Region", default: "US", required: true }
  ],
  behaviorHints: { configurable: true, adult: false, p2p: false }
};
