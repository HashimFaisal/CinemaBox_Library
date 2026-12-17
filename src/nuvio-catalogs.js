// Nuvio TMDB catalog definitions used by the manifest and the static catalog builder.
// Catalog IDs and visible names mirror the official Nuvio Catalog Addon (v1.2.0).
// Results are restricted to titles with a verified CinemaBox identity-registry link.

const MOVIE_GENRES = [
  ["Action", 28], ["Adventure", 12], ["Animation", 16], ["Comedy", 35], ["Crime", 80],
  ["Documentary", 99], ["Drama", 18], ["Family", 10751], ["Fantasy", 14], ["History", 36],
  ["Horror", 27], ["Music", 10402], ["Mystery", 9648], ["Romance", 10749],
  ["Science Fiction", 878], ["TV Movie", 10770], ["Thriller", 53], ["War", 10752], ["Western", 37],
];
const SERIES_GENRES = [
  ["Action & Adventure", 10759], ["Animation", 16], ["Comedy", 35], ["Crime", 80],
  ["Documentary", 99], ["Drama", 18], ["Family", 10751], ["Kids", 10762], ["Mystery", 9648],
  ["News", 10763], ["Reality", 10764], ["Sci-Fi & Fantasy", 10765], ["Soap", 10766],
  ["Talk", 10767], ["War & Politics", 10768], ["Western", 37],
];
export const NUVIO_REGIONS = [
  ["United States", "US"], ["Iraq", "IQ"], ["United Kingdom", "GB"],
  ["Saudi Arabia", "SA"], ["United Arab Emirates", "AE"], ["Turkey", "TR"],
];
// Match the official Nuvio catalog default: US. Users may still select another region.
export const DEFAULT_NUVIO_REGION = "US";
const LANGUAGES = [
  ["English", "en"], ["Spanish", "es"], ["French", "fr"], ["German", "de"],
  ["Italian", "it"], ["Portuguese", "pt"], ["Korean", "ko"], ["Japanese", "ja"],
  ["Chinese", "zh"], ["Hindi", "hi"], ["Arabic", "ar"], ["Turkish", "tr"],
  ["Russian", "ru"], ["Polish", "pl"], ["Dutch", "nl"],
];

const catalog = (id, type, name, options = null, extra = {}) => ({
  id, type, name, key: `pv/nuvio/${id}`, nuvio: true, paged: true, options, ...extra,
});

export const NUVIO_CATALOGS = [
  catalog("christmas-is-here-movies", "movie", "Christmas Is Here"),
  catalog("christmas-is-here-series", "series", "Christmas Is Here"),
  catalog("trending-movies", "movie", "Trending Movies", "movieGenres"),
  catalog("trending-series", "series", "Trending Series", "seriesGenres"),
  catalog("popular-movies", "movie", "Popular Movies", "movieGenres", { search: true }),
  catalog("popular-series", "series", "Popular Series", "seriesGenres", { search: true }),
  catalog("airing-today-series", "series", "Airing Today"),
  catalog("critically-acclaimed-movies", "movie", "Critically Acclaimed Movies", "movieGenres"),
  catalog("critically-acclaimed-series", "series", "Critically Acclaimed Series", "seriesGenres"),
  catalog("new-and-upcoming-movies", "movie", "New and Upcoming Movies", "movieGenres"),
  catalog("new-and-returning-series", "series", "New and Returning Series", "seriesGenres"),
  catalog("movies-by-year", "movie", "Movies by Year", "years"),
  catalog("series-by-year", "series", "Series by Year", "years"),
  catalog("movies-by-language", "movie", "Movies by Language", "languages"),
  catalog("series-by-language", "series", "Series by Language", "languages"),
  catalog("netflix-movies", "movie", "Netflix Movies", "movieGenres", { regionScoped: true }),
  catalog("netflix-series", "series", "Netflix Series", "seriesGenres", { regionScoped: true }),
  catalog("disney-plus-movies", "movie", "Disney+ Movies", "movieGenres", { regionScoped: true }),
  catalog("disney-plus-series", "series", "Disney+ Series", "seriesGenres", { regionScoped: true }),
  catalog("prime-video-movies", "movie", "Prime Video Movies", "movieGenres", { regionScoped: true }),
  catalog("prime-video-series", "series", "Prime Video Series", "seriesGenres", { regionScoped: true }),
  catalog("international-cinema", "movie", "International Cinema", "movieGenres"),
  catalog("international-series", "series", "International Series", "seriesGenres"),
  catalog("independent-and-festival-picks", "movie", "Independent & Festival Picks", "movieGenres"),
  catalog("limited-series", "series", "Limited Series", "seriesGenres"),
  catalog("documentaries", "movie", "Documentaries", "movieGenres"),
  catalog("documentary-series", "series", "Documentary Series", "seriesGenres"),
  catalog("family-movies", "movie", "Family Movies", "movieGenres"),
  catalog("family-series", "series", "Family Series", "seriesGenres"),
];

const byId = new Map(NUVIO_CATALOGS.map((c) => [c.id, c]));

export function nuvioOptions(id, now = new Date()) {
  const def = byId.get(id);
  if (!def?.options) return [];
  if (def.options === "movieGenres") {
    return MOVIE_GENRES.map(([label, genreId]) => ({ label, kind: "provider", key: def.key, filter: { genreId } }));
  }
  if (def.options === "seriesGenres") {
    return SERIES_GENRES.map(([label, genreId]) => ({ label, kind: "provider", key: def.key, filter: { genreId } }));
  }
  if (def.options === "years") {
    const year = Math.max(1990, now.getUTCFullYear());
    return Array.from({ length: year - 1989 }, (_, i) => year - i)
      .map((value) => ({ label: String(value), kind: "provider", key: def.key, filter: { year: value } }));
  }
  if (def.options === "languages") {
    return LANGUAGES.map(([label, language]) => ({ label, kind: "provider", key: def.key, filter: { language } }));
  }
  return [];
}

// Static catalog rows: [type, CinemaBox id, TMDB genre ids, release year, original language].
export function filterNuvioItems(items, filter = {}) {
  return (Array.isArray(items) ? items : []).filter((item) => {
    if (!Array.isArray(item)) return false;
    if (filter.genreId && !(Array.isArray(item[2]) && item[2].includes(Number(filter.genreId)))) return false;
    if (filter.year && Number(item[3]) !== Number(filter.year)) return false;
    if (filter.language && String(item[4] || "") !== String(filter.language)) return false;
    return true;
  });
}

export const NUVIO_MOVIE_GENRES = MOVIE_GENRES;
export const NUVIO_SERIES_GENRES = SERIES_GENRES;
export const NUVIO_LANGUAGES = LANGUAGES;
