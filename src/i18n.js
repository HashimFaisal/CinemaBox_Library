// English names of the addon's catalogs (3.30.0): the settings page
// (public/setup.html) lets the user pick the language of the row names in the
// app ("ln": "en" in userconfig.js). Only names change: ids, filters and
// every answer stay the same, so switching language moves nothing.
import { WORLD_SECTIONS, worldRowId } from "./worldsections.js";

// World sections (worldsections.js) carry their English name.
const WORLD_EN = Object.fromEntries(["movie", "series"].flatMap((t) => WORLD_SECTIONS[t].map((s) => [worldRowId(t, s.key), s.en])));

export const LANGS = ["ar", "en"];

export const EN_NAMES = {
  "cbx-tonight": "What to Watch Tonight?",
  "popular-movies": "Popular Movies",
  "popular-series": "Popular Series",
  "cbx-on-netflix": "Netflix Movies",
  "cbx-on-netflix-series": "Netflix Series",
  "cbx-on-shahid": "Shahid Movies",
  "cbx-on-shahid-series": "Shahid Series",
  "cbx-on-osn": "OSN+ Movies",
  "cbx-on-osn-series": "OSN+ Series",
  "cbx-on-disney": "Disney+ Movies",
  "cbx-on-disney-series": "Disney+ Series",
  "cbx-on-prime": "Prime Video Movies",
  "cbx-on-prime-series": "Prime Video Series",
  "cbx-on-apple": "Apple TV+ Movies",
  "cbx-on-apple-series": "Apple TV+ Series",
  "cbx-on-starz": "STARZPLAY Movies",
  "cbx-on-starz-series": "STARZPLAY Series",
  "cbx-trending": "Trending Now",
  "cbx-recently-added": "Recently Added",
  "cbx-new-movies": "Newly Added Movies",
  "cbx-latest-movies": "Latest Movies",
  "cbx-latest-series": "Latest Series",
  "cbx-new-episodes": "New Episodes This Week",
  "cbx-coming-episodes": "Coming Episodes This Week",
  "cbx-series-arabic": "Arabic Series",
  "cbx-ramadan": "Ramadan Drama",
  "cbx-movies-arabic": "Arabic Movies",
  "cbx-arabic-comedy": "Arabic Comedy",
  "cbx-series-turkish": "Turkish Drama",
  "cbx-series-asian": "Korean & Asian Drama",
  "cbx-movies-indian": "Indian Cinema",
  "cbx-movies-turkish": "Turkish Movies",
  "cbx-movies-asian": "Korean & Asian Movies",
  "cbx-series-indian": "Indian Series",
  "cbx-anime-movies": "Anime Movies",
  "cbx-movies-dubbed": "Dubbed Animated Movies",
  "cbx-plays": "Plays",
  ...WORLD_EN,
  "cbx-anime": "Anime",
  "cbx-movies-animation": "Animated Movies",
  "cbx-cartoon": "Kids Cartoons",
  "cbx-col-marvel": "Marvel Universe",
  "cbx-top-imdb-movies": "Top Rated Movies on IMDb",
  "cbx-top-imdb-series": "Top Rated Series on IMDb",
  "cbx-documentaries": "Documentaries",
  "cbx-tv-shows": "TV Shows",
  "cbx-browse-movies": "All Movies",
  "cbx-browse-movies-genre": "Movies by Genre",
  "cbx-browse-movies-origin": "Movies by Origin",
  "cbx-browse-movies-world": "World Movies by Section",
  "cbx-browse-movies-year": "Movies by Year",
  "cbx-browse-movies-collections": "Movie Collections",
  "cbx-browse-movies-shows": "Shows & Documentaries",
  "cbx-browse-series": "All Series",
  "cbx-browse-series-genre": "Series by Genre",
  "cbx-browse-series-origin": "Series by Origin",
  "cbx-browse-series-world": "World Series by Section",
  "cbx-browse-series-year": "Series by Year",
  "cbx-browse-series-collections": "Series Collections",
  "cbx-browse-tv": "TV Programs",
  "cbx-browse-providers": "Streaming Services - Movies",
  "cbx-browse-series-providers": "Streaming Services - Series",
  "cbx-search": "Search Results",
  "movie:cbx-similar": "Similar Movies",
  "series:cbx-similar": "Similar Series",
};

export const EN_DESCRIPTION = "CinemaBox movies and series library for Nuvio: a curated home screen, browsing by genre, origin, year and collections, search, and \"What to Watch Tonight\". Verified titles use IMDb/TMDB ids, so subtitle and other addons work with them; playback stays with the CinemaBox addon.";

export const catalogNameEn = (c) => EN_NAMES[`${c.type}:${c.id}`] || EN_NAMES[c.id] || null;
