// World sections (3.39.0): the foreign movies (CinemaBox category 25) and the
// foreign series (category 33) reorganised the way the big streaming
// platforms shelve their catalogues (Netflix, Prime Video, HBO Max, Disney+):
// one shelf per kind of story, and every title on exactly one shelf.
//
// CinemaBox gives a title several genres ("Action, Crime, Thriller"). A title
// is placed on the first section of PRIORITY whose genres it carries, so the
// most telling genre wins (a horror comedy is horror, a family adventure is
// family, a romantic comedy is romance) and drama, the genre almost every
// title carries, comes last. A title with none of the section genres goes to
// the "more" section of its type, so no title of the two categories is lost.
//
// scripts/build-world.mjs reads the genre lists of both categories once a day
// and writes, for every section,
//
//   /ws/{type}-{key}.json   { built, items: [["m"|"s", cbx], ...] }  newest release first
//
// read at request time through the Pages ASSETS binding (providers.js), like
// the streaming rows. This file is data only (no imports): config.js and the
// build script both read it.

export const WORLD_CATEGORY = { movie: 25, series: 33 };

// display order = order of the rows on the home screen.
//   key       file name part and row id part (cbx-world-{type}-{key})
//   genres    CinemaBox genre filter values the section collects
//   rank      priority of the section when a title has several genres (1 first)
export const WORLD_SECTIONS = {
  movie: [
    { key: "action", name: "أفلام أكشن ومغامرات", en: "Action & Adventure Movies", genres: ["Action", "Adventure"], rank: 7 },
    { key: "scifi", name: "خيال علمي وفانتازيا", en: "Sci-Fi & Fantasy Movies", genres: ["Sci-Fi", "Fantasy"], rank: 4 },
    { key: "thriller", name: "أفلام إثارة وتشويق", en: "Thriller Movies", genres: ["Thriller", "Suspense"], rank: 9 },
    { key: "crime", name: "أفلام جريمة وغموض", en: "Crime & Mystery Movies", genres: ["Crime", "Mystery"], rank: 8 },
    { key: "horror", name: "أفلام رعب", en: "Horror Movies", genres: ["Horror"], rank: 2 },
    { key: "comedy", name: "أفلام كوميدية", en: "Comedy Movies", genres: ["Comedy"], rank: 11 },
    { key: "romance", name: "أفلام رومانسية", en: "Romance Movies", genres: ["Romance"], rank: 10 },
    { key: "drama", name: "أفلام دراما", en: "Drama Movies", genres: ["Drama"], rank: 12 },
    { key: "family", name: "أفلام عائلية", en: "Family Movies", genres: ["Family", "Animation"], rank: 3 },
    { key: "history", name: "أفلام حربية وتاريخية", en: "War & History Movies", genres: ["War", "History", "Western"], rank: 5 },
    { key: "true", name: "قصص حقيقية وسير ذاتية", en: "True Stories & Biographies", genres: ["Biography", "Sport", "Music", "Musical"], rank: 6 },
    { key: "docs", name: "أفلام وثائقية عالمية", en: "World Documentaries", genres: ["Documentary"], rank: 1 },
    { key: "more", name: "المزيد من الأفلام العالمية", en: "More World Movies", genres: [], rank: 99 },
  ],
  series: [
    { key: "action", name: "مسلسلات أكشن ومغامرات", en: "Action & Adventure Series", genres: ["Action", "Adventure", "Martial Arts"], rank: 6 },
    { key: "scifi", name: "مسلسلات خيال علمي وفانتازيا", en: "Sci-Fi & Fantasy Series", genres: ["Sci-Fi", "Fantasy", "Magic"], rank: 4 },
    { key: "crime", name: "مسلسلات جريمة وتحقيق", en: "Crime & Investigation Series", genres: ["Crime", "Mystery"], rank: 7 },
    { key: "thriller", name: "مسلسلات إثارة وتشويق", en: "Thriller Series", genres: ["Thriller", "Suspense", "Psychological"], rank: 8 },
    { key: "horror", name: "مسلسلات رعب", en: "Horror Series", genres: ["Horror"], rank: 3 },
    { key: "comedy", name: "مسلسلات كوميدية", en: "Comedy Series", genres: ["Comedy"], rank: 9 },
    { key: "romance", name: "مسلسلات رومانسية", en: "Romance Series", genres: ["Romance"], rank: 11 },
    { key: "drama", name: "مسلسلات دراما", en: "Drama Series", genres: ["Drama"], rank: 12 },
    { key: "history", name: "مسلسلات تاريخية وحربية", en: "History & War Series", genres: ["History", "War", "Western"], rank: 5 },
    { key: "animation", name: "مسلسلات رسوم متحركة وعائلية", en: "Animated & Family Series", genres: ["Animation", "Family"], rank: 2 },
    { key: "docs", name: "مسلسلات وثائقية وواقعية", en: "Docuseries & Reality", genres: ["Documentary", "Reality-TV", "Biography", "Sport", "Music"], rank: 1 },
    { key: "more", name: "المزيد من المسلسلات العالمية", en: "More World Series", genres: [], rank: 99 },
  ],
};

export const WORLD_MORE = "more";
export const worldRowId = (type, key) => `cbx-world-${type}-${key}`;
export const worldAssetKey = (type, key) => `ws/${type}-${key}`;
export const worldGenres = (type) => [...new Set(WORLD_SECTIONS[type].flatMap((s) => s.genres))];

// Sections of a type in priority order (the "more" section last).
export const worldPriority = (type) => [...WORLD_SECTIONS[type]].sort((a, b) => a.rank - b.rank);

// The one section of a title: first section of the priority whose genres the
// title carries, else "more".
export function worldSectionOf(type, genres) {
  const has = new Set(genres || []);
  for (const s of worldPriority(type)) if (s.genres.some((g) => has.has(g))) return s.key;
  return WORLD_MORE;
}

// Builds every section of a type.
//   order    ids of the whole category, newest release first (the order kept)
//   genreIds { genre: Set(ids) } membership of the category's genre lists
// Ids found only in a genre list (not in `order`) are appended in the order
// of that list, so a title the full list missed is still placed.
// -> { key: [ids] } with every id in exactly one section.
export function assignWorld(type, order, genreIds) {
  const all = [];
  const seen = new Set();
  const push = (id) => {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0 || seen.has(n)) return;
    seen.add(n);
    all.push(n);
  };
  for (const id of order || []) push(id);
  for (const g of Object.keys(genreIds || {})) for (const id of genreIds[g]) push(id);
  const genresOf = new Map();
  for (const [g, ids] of Object.entries(genreIds || {})) {
    for (const id of ids) {
      const n = Number(id);
      if (!genresOf.has(n)) genresOf.set(n, []);
      genresOf.get(n).push(g);
    }
  }
  const out = Object.fromEntries(WORLD_SECTIONS[type].map((s) => [s.key, []]));
  for (const id of all) out[worldSectionOf(type, genresOf.get(id))].push(id);
  return out;
}
