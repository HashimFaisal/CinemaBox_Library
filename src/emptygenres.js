// Genre options with no title at all in that row (live sweep of every
// row and Discover shelf, 3.47.1). They are left out of the genre menu so no
// choice opens an empty list. Keys: catalog id; values: the canonical genre
// (GENRES key for CinemaBox rows, the TMDB label for Nuvio shelves).
export const EMPTY_GENRES = {
  "cbx-anime": ["Reality-TV"],
  "cbx-anime-movies": ["Documentary","Film-Noir","Musical","Western"],
  "cbx-cartoon": ["Biography","Martial Arts","Psychological","Reality-TV"],
  "cbx-movies-animation": ["Documentary","Film-Noir"],
  "cbx-movies-arabic": ["Film-Noir"],
  "cbx-movies-dubbed": ["Biography","Documentary","Film-Noir","Western"],
  "cbx-movies-indian": ["Film-Noir"],
  "cbx-movies-turkish": ["Film-Noir","Sci-Fi","Western"],
  "cbx-new-movies": ["Film-Noir"],
  "cbx-plays": ["Action","Adventure","Animation","Biography","Crime","Documentary","Family","Film-Noir","Horror","Mystery","Romance","Sci-Fi","Sport","Thriller","War","Western"],
  "cbx-ramadan": ["Adventure","Biography","Magic","Martial Arts","Music","Psychological","Sport","Thriller","War"],
  "cbx-series-arabic": ["Magic","Martial Arts","Music","Psychological"],
  "cbx-series-asian": ["Magic"],
  "cbx-series-indian": ["Animation","Documentary","Magic","Martial Arts","Psychological","Sport"],
  "cbx-series-turkish": ["Animation","Magic","Martial Arts","Psychological","Reality-TV"],
  "cbx-tv-shows": ["Magic","Martial Arts","Psychological","Suspense"],
  "documentaries": ["Fantasy","Romance","Science Fiction","Thriller","Western"],
  "documentary-series": ["News","Soap","Western"],
  "family-series": ["News","Talk"],
  "independent-and-festival-picks": ["TV Movie"],
  "limited-series": ["News","Talk"],
};
const sets = new Map(Object.entries(EMPTY_GENRES).map(([id, list]) => [id, new Set(list)]));
export const genreEmpty = (id, genre) => Boolean(sets.get(id)?.has(genre));
