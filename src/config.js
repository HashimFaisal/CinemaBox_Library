// Static configuration for the CinemaBox Library addon.
// Every section / category / genre / collection id below was verified against the
// public CinemaBox API (https://pucinema.albox.co/api/v4) before being listed here.

import { WORLD_SECTIONS, worldAssetKey, worldRowId } from "./worldsections.js";
import { NUVIO_CATALOGS, nuvioOptions } from "./nuvio-catalogs.js";
import { genreEmpty } from "./emptygenres.js";

export const ADDON_VERSION = "3.47.10";
// (3.45.1 keeps DATA_VERSION: changed rows got new ids instead.)
// Version of what the addon answers (catalog pages, title pages, stored meta
// records). Edge copies and the global meta store are keyed by it, not by
// ADDON_VERSION: a release that only changes scheduling, quota handling or the
// status page keeps every cached page, so a deploy no longer rebuilds the
// whole library (each rebuild costs Worker requests from the daily quota).
// Bump DATA_VERSION whenever a change alters a catalog or a meta answer.
export const DATA_VERSION = "3.20.0";
// Series title pages only (3.21.0: seasons, next season and next episode):
// bumping it rebuilds series pages as they are opened, catalogs and movie
// pages keep their cached copies.
export const SERIES_META_VERSION = "3.37.0";
// Film pages built before 3.22.0 have no franchise: rebuilt after the answer.
export const MOVIE_META_VERSION = "3.22.4";
export const metaVersion = (type) => (type === "series" ? `${DATA_VERSION}+s${SERIES_META_VERSION}` : `${DATA_VERSION}+m${MOVIE_META_VERSION}`);
export const ID_PREFIX = "cbx_";

// Edge-cache key of a response. It carries the addon version so a new release
// never serves responses cached by the previous one (manifest, catalogs, metas).
export function edgeCacheKey(url) {
  const key = new URL(url);
  // Search cache identity is independent of letter case and repeated whitespace.
  // Keep the catalog, media type and pagination offset in the key.
  const pathParts = key.pathname.split("/");
  const searchIndex = pathParts.findIndex((part) => {
    try { return /^search=/i.test(decodeURIComponent(part)); } catch { return /^search=/i.test(part); }
  });
  const querySearch = key.searchParams.get("search");
  if (searchIndex >= 0 || querySearch !== null) {
    const raw = querySearch !== null
      ? querySearch
      : decodeURIComponent(pathParts[searchIndex].slice(pathParts[searchIndex].indexOf("=") + 1).replace(/\.json$/i, ""));
    const normalized = String(raw).normalize("NFKC").trim().replace(/\\s+/g, " ").toLocaleLowerCase();
    if (searchIndex >= 0) pathParts[searchIndex] = "search=__cbx_shared__" + (pathParts[searchIndex].toLowerCase().endsWith(".json") ? ".json" : "");
    key.pathname = pathParts.join("/");
    key.searchParams.set("__cbx_search", normalized);
    key.searchParams.delete("search");
  }
  // Catalog and meta answers depend on the user's settings only through the
  // hidden sections (below); the rest only changes the manifest (userconfig.js).
  const cfg = /^\/cfg_[A-Za-z0-9_-]+(\/.*)$/.exec(key.pathname);
  // Hidden sections (3.32.0) change the answers: one copy per set of them.
  if (cfg && !/\/manifest\.json$/.test(cfg[1])) {
    const marker = hiddenMarker(key.pathname.split("/")[1]);
    key.pathname = cfg[1];
    if (marker) key.searchParams.set("__cbx_x", marker);
  }
  // Card batches hold CinemaBox details only (mappers.js cardFromDetails), not
  // anything of the addon's own: they survive a new version, so a deploy does
  // not read the details of every title again (index builds by release date
  // need thousands of them). Bump CARD_FORMAT when cardFromDetails changes.
  // The manifest carries the addon version itself: a settings URL
  // ("cfg_.../manifest.json") must never be answered by a copy of the previous
  // release (it is cheap to build, so it follows ADDON_VERSION).
  if (/\/manifest\.json$/.test(key.pathname)) {
    key.searchParams.set("__cbx_v", `m${ADDON_VERSION}`);
    return new Request(key.toString(), { method: "GET" });
  }
  key.searchParams.set("__cbx_v", key.pathname.startsWith("/_cbx/cards/") ? `card${CARD_FORMAT}` : /\/meta\/series\//.test(key.pathname) ? metaVersion("series") : /\/meta\/movie\//.test(key.pathname) ? metaVersion("movie") : DATA_VERSION);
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
// Global card store (cardstore.js, D1). A card younger than freshS is answered
// as it is; an older one is answered too and read again after the answer.
// A removed title is checked again after goneFreshS.
export const CARD_STORE = { freshS: 3 * 24 * 3600, goneFreshS: 24 * 3600 };
// Format of the card records (edge cache of /_cbx/cards, see edgeCacheKey).
export const CARD_FORMAT = 1;
// Search waits at most this long for the cards (details) of its results; after
// that it answers with what CinemaBox search returned (title, poster, year).
export const SEARCH_CARDS_WAIT_MS = 1000;
// Catalog titles whose universal ids (ids.js) are read by one internal
// /_cbx/links invocation (one store read each).
export const LINK_BATCH = 25;
// Catalog titles without a stored link whose enrichment is started in the
// background per catalog request (the link is used from the next refresh on).
export const LINK_ENRICH_PER_PAGE = 4;

// Catalog index (catindex.js). Every paged category / genre / "latest" list is
// read completely from CinemaBox (all pages, until an empty page), cleaned
// (type filter, duplicates, titles CinemaBox reports as gone), ordered by
// release year newest first (unknown years last) and stored in segments. Pages
// are then served from the index: exact offsets, no duplicates between pages,
// no short pages, and the year on the card is the year used for the order.
// CinemaBox's genre filter (/search?genre=) stopped tagging the titles added
// after about id 39430 (checked for Horror, Action, Comedy, Drama, Thriller,
// movies and series: from that id down the genre list matches the details
// genres exactly; above it almost no title is listed although the details carry
// the genre). Every genre list is therefore completed with the recently added
// titles above fromId whose details genres include the genre.
export const GENRE_GAP = {
  // Recently added titles with an id above this are checked (margin below 39430).
  fromId: 39000,
  // Upstream pages (INDEX.pageSize) of the recently added list read per round,
  // and the hard stop.
  pagesPerRound: 30,
  maxPages: 150,
};

export const INDEX = {
  // Upstream page size used while reading a list.
  pageSize: 100,
  // Upstream pages read by one internal /_cbx/ixpages invocation.
  pagesPerChild: 30,
  // Parallel upstream requests inside one /_cbx/ixpages invocation.
  pageConcurrency: 6,
  // Parallel child invocations started by one index build.
  childConcurrency: 10,
  // Titles whose year is read from the details by one /_cbx/ixyears invocation
  // (CARD_BATCH ids per /_cbx/cards batch).
  idsPerYearChild: 800,
  // Release-date order (catindex.js orderByDate): titles whose release date is
  // read from the details (cached card batches) by one build, newest years
  // first. Years that do not fit keep CinemaBox's order.
  maxDateIds: 16000,
  // Mixed rows (movies + series) are merged by release date; a block (one year,
  // or the whole ranked row) larger than this is spread evenly instead.
  mixMergeMax: 8000,
  // Hard stop (pages of pageSize) for a list that never ends.
  maxPages: 1500,
  // Entries per stored segment.
  segmentSize: 2500,
  // Index older than this is rebuilt in the background (still served meanwhile).
  ttl: 6 * 3600,
  // How long an index is kept at the edge at all.
  staleTtl: 48 * 3600,
  // Incomplete index (a child failed): retried soon.
  partialTtl: 300,
  // KV copy (global fallback). Off: segments would use most of the daily KV
  // write allowance of the free plan; the edge copy is refreshed in background.
  useKv: false,
  // KV copy is refreshed at most this often (KV write limits).
  kvRefresh: 20 * 3600,
  kvTtl: 7 * 24 * 3600,
  // How long a catalog request waits for an index that is being built.
  waitMs: 25000,
  lockTtl: 90,
  // Minimum time between two rebuilds triggered by titles found gone.
  dirtyRebuildAfter: 600,
  // Stable pages (3.6.0): pages are served from the build that was current at
  // the start of the hour (UTC), and catalog pages are cached until the end of
  // that hour, so page 1 and page 2 of a row always come from the same build
  // (no title repeated or skipped between pages after a rebuild). A new build
  // is served from the next hour on.
  epoch: 3600,
  // Builds kept per list (the served one and the newer ones).
  keepBuilds: 3,
  // Global copy in D1 (ixglobal.js): written at most this often per list,
  // kept this long.
  globalRefresh: 5 * 3600,
  globalTtl: 7 * 24 * 3600,
};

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
// Posters are 342 px wide (the width of TMDB's w342 card posters) at quality 75:
// about a third fewer bytes than 400 px / q80, sharp at card size on phones and TVs.
export const IMAGE_WIDTH = {
  poster: 342,
  background: 1280,
  logo: 500,
  thumbnail: 480,
  photo: 240,
};
export const IMAGE_QUALITY = { poster: 75 };
// IMDb poster source: the single place used by every catalog card and every
// title page (applyImdbPoster in mappers.js). {imdb_id} is replaced with a
// verified IMDb id (tt...). The URL is published as is, not through
// IMAGE_PROXY: wsrv.nl rejects btttr.cc ("Domain or TLD blocked by policy"),
// so a proxied BTTTR poster would never reach Nuvio. Titles without a
// verified IMDb id keep the library's own poster chain (CinemaBox / TMDB).
export const IMDB_POSTER_TEMPLATE = "https://btttr.cc/poster-q/imdb/poster-default/{imdb_id}.jpg";
// BTTTR has no image for some (mostly brand-new) titles: it redirects to
// metahub, which answers 404, and Nuvio would show an empty card. Each IMDb
// id is checked once (HEAD, no redirect followed) and the result is kept in
// the identity registry (posters.js): only ids with an image get the BTTTR
// URL, the others keep the library poster. An id not checked in time keeps
// the library poster for now and its page is cached briefly.
export const POSTER_CHECK = {
  timeoutMs: 2500,
  // Checks per invocation (a link batch has at most LINK_BATCH titles).
  maxChecks: 25,
  okTtl: 7 * 24 * 3600,
  missingTtl: 24 * 3600,
};
export const DEFAULT_IMAGE_QUALITY = 80;
export const imageQuality = (kind) => IMAGE_QUALITY[kind] || DEFAULT_IMAGE_QUALITY;

// ---- library taxonomy ------------------------------------------------------------
// Designed from a full count of the CinemaBox library (24k movies, 17k series):
// every row and every filter below maps to a CinemaBox list that holds enough
// titles to stay full; lists of a handful of titles (movie cartoons, magic,
// suspense movies, fixed /home sections of ~10 titles) are left out.
//
// List parameters (catindex.js indexes every list they describe):
//   categoryId  CinemaBox category (region / format)
//   genre       CinemaBox genre (English name); combinable with categoryId
//   sort        "release_date" (default: newest release date first),
//               "views" (most viewed) or "created_at" (most recently added);
//               the two last keep CinemaBox's order
//   pages       read only the first N pages of 100 (ranked lists)
//   years       keep only titles released in the last N years
//   newest      ranked lists only: the selected titles (most viewed, last
//               added) shown newest release date first

// Year filter range (newest first).
export const FIRST_YEAR = 1950;
// Upper bound (pages of 100) used when locating a year in the release-date list.
export const YEAR_SEARCH_MAX_PAGE = 512;

// Ranked lists.
// Trending row: the most viewed titles of the last years, shown
// newest release date first.
const TRENDING = { sort: "views", pages: 10, years: 2, newest: true };
// Recently added titles (the 300 last added), shown newest release first.
const ADDED = { sort: "created_at", pages: 3, newest: true };
const MOST_VIEWED = { sort: "views", pages: 20 };
const RECENTLY_ADDED = { sort: "created_at", pages: 10 };
// Newly added movies (home row): the 500 movies added last, newest release first.
const NEW_MOVIES = { sort: "created_at", pages: 5, newest: true };

// CinemaBox genres (English value) with their Arabic label.
const GENRE_AR = {
  Action: "أكشن",
  Comedy: "كوميديا",
  Drama: "دراما",
  Thriller: "إثارة",
  Horror: "رعب",
  Romance: "رومانسية",
  Crime: "جريمة",
  Mystery: "غموض",
  Adventure: "مغامرة",
  "Sci-Fi": "خيال علمي",
  Fantasy: "فانتازيا",
  Animation: "رسوم متحركة",
  Family: "عائلي",
  Biography: "سيرة ذاتية",
  History: "تاريخي",
  War: "حرب",
  Documentary: "وثائقي",
  Music: "موسيقى",
  Musical: "استعراضي",
  Sport: "رياضة",
  Western: "غرب أمريكي",
  "Film-Noir": "فيلم نوار",
  Suspense: "تشويق",
  Psychological: "نفسي",
  Magic: "سحر",
  "Reality-TV": "تلفزيون الواقع",
  "Martial Arts": "فنون قتالية",
};

// Names CinemaBox writes in the details genres (post_info.genres) for each
// genre filter value. Verified on the titles where the genre list and the
// details still agree (ids 35857-39398): for every genre the label below is
// carried by 97-100% of the list's titles and almost only by them. They are
// not the display labels (GENRE_AR): CinemaBox writes "اثارة" for Action and
// "ترقب" for Thriller. The English value is written by some titles too.
// Musical, Film-Noir, Magic, Martial Arts: no verified label (English only).
const GENRE_DETAILS = {
  Action: ["اثارة"],
  Comedy: ["كوميدي"],
  Drama: ["دراما"],
  Thriller: ["ترقب"],
  Horror: ["رعب"],
  Romance: ["رومانسي"],
  Crime: ["جريمة"],
  Mystery: ["غموض"],
  Adventure: ["مغامرة"],
  "Sci-Fi": ["خيال علمي", "Science Fiction"],
  Fantasy: ["خيالي"],
  Animation: ["انيميشن"],
  Family: ["عائلي"],
  Biography: ["سيرة ذاتية"],
  History: ["تاريخي"],
  War: ["حرب"],
  Documentary: ["وثائقي"],
  Music: ["موسيقى"],
  Sport: ["رياضة"],
  Western: ["غربي"],
  Suspense: ["تشويق"],
};

// A card carries the genre in its details genres (English value or the
// verified CinemaBox label above). Used by strict lists and by the genre gap.
export function cardHasGenre(card, genre) {
  const names = new Set([String(genre), ...(GENRE_DETAILS[genre] || [])].map((n) => n.toLowerCase()));
  return Array.isArray(card?.genres) && card.genres.some((g) => names.has(String(g).trim().toLowerCase()));
}

// Genres offered per type: only genres with at least ~50 titles of that type.
const GENRES = {
  movie: ["Action", "Comedy", "Drama", "Thriller", "Horror", "Romance", "Crime", "Mystery", "Adventure", "Sci-Fi", "Fantasy", "Animation", "Family", "Biography", "History", "War", "Documentary", "Music", "Musical", "Sport", "Western", "Film-Noir"],
  series: ["Action", "Comedy", "Drama", "Thriller", "Horror", "Romance", "Crime", "Mystery", "Adventure", "Sci-Fi", "Fantasy", "Animation", "Family", "Biography", "History", "War", "Documentary", "Music", "Sport", "Suspense", "Psychological", "Magic", "Reality-TV", "Martial Arts"],
};

// Home rows. kind:
//   list       -> one indexed CinemaBox list (params above)
//   collection -> /shows/collections/{id}/more, filtered by type; newest
//                 release year first, or CinemaBox's own order (order: "source")
//   mixed      -> two indexed lists (movies + series) in one row; every item
//                 keeps its own type. mode "rank": both lists spread evenly in
//                 their own order; mode "year": newest release year first.
// Rows that existed before keep their id, so a row the user moved or hid in
// Nuvio stays where it was.
const row = (id, type, name, kind, more = {}) => ({ id, type, name, kind, paged: true, ...more });
const movies = (id, name, params) => row(id, "movie", name, "list", { params });
const series = (id, name, params) => row(id, "series", name, "list", { params });
const collection = (id, type, name, value, order = "year") => row(id, type, name, "collection", { value, order });
// provider -> titles a streaming service offers that CinemaBox has
//             (providers.js, static data built once a day).
const provider = (id, name, key) => row(id, "movie", name, "provider", { key });
// world section -> one daily file of public/ws (worldsections.js), read like
//                  a streaming row.
const WORLD_ROWS = (type) => WORLD_SECTIONS[type].map((s) => row(worldRowId(type, s.key), type, s.name, "provider", { key: worldAssetKey(type, s.key), world: true }));
const mixed = (id, name, mode, params) =>
  row(id, "movie", name, "mixed", { mode, sources: [{ type: "movie", params }, { type: "series", params }] });

// Home rows (3.45.0): rebuilt from the whole CinemaBox library, not from
// TMDB lists. The Nuvio TMDB shelves (nuvio-catalogs.js) only list titles that
// TMDB ranks AND that the identity registry has linked, so most of the library
// was missing from them; they stay in Discover only.
//
// Layout follows the big platforms (Netflix, Shahid, Prime Video): what is new
// first, then horror, then one block per origin, then the foreign movies and
// series split by kind of story, then family and TV. CinemaBox gives every
// title exactly one category (checked on the whole library: 24,382 movies,
// 17,087 series, no title in two categories except the TV parent 9), so every
// title has one home section here:
//   Arabic 24/34/50, Turkish 26/35, Asian 28/37, Indian 27/36, world 25/33
//   (one world section each, worldsections.js), anime 31/8, animation 32/47,
//   cartoon 39, documentaries 44, TV 9 (40-43, 45, 46).
// On top of that: newly added movies, latest movies / series, foreign horror
// (the world horror sections, shown right after the new rows), popular
// movies and one row per streaming service.
// Every list row is newest release date first (catindex.js).
const WORLD_HOME = (type) => WORLD_ROWS(type).filter((r) => !r.id.endsWith("-horror"));

const STREAMING = [
  ["Netflix", "netflix"], ["شاهد", "shahid"], ["OSN+", "osn"], ["Disney+", "disney"],
  ["Prime Video", "prime"], ["Apple TV+", "apple"], ["STARZPLAY", "starz"],
];
const NUVIO_BY_ID = new Map(NUVIO_CATALOGS.map((c) => [c.id, c]));
const NUVIO_HOME = new Set(["popular-movies"]);

export const HOME_CATALOGS = [
  // New.
  movies("cbx-new-movies", "أفلام أُضيفت حديثاً", NEW_MOVIES),
  movies("cbx-latest-movies", "أحدث الأفلام", {}),
  series("cbx-latest-series", "أحدث المسلسلات", {}),
  // Horror: foreign horror only (world sections, categories 25 / 33). Arabic,
  // Indian, Turkish and Asian horror stay in their own origin rows. These are
  // the world "horror" sections under their own name, so every foreign title
  // still has exactly one section.
  // (Their row ids are the world horror ids: the short-lived 3.45.0 ids
  // cbx-horror-* listed every origin and their cached pages would linger.)
  ...WORLD_ROWS("movie").filter((r) => r.id.endsWith("-horror")),
  ...WORLD_ROWS("series").filter((r) => r.id.endsWith("-horror")),
  // Popular movies (Nuvio TMDB shelf) and the streaming services, after the
  // new rows (3.45.1).
  // Arabic name on the home screen (3.46.0); English with the "en" setting.
  { ...NUVIO_BY_ID.get("popular-movies"), name: "أفلام شائعة" },
  ...STREAMING.map(([label, key]) => provider(`cbx-on-${key}`, `على ${label}`, key)),
  // Arabic.
  series("cbx-series-arabic", "مسلسلات عربية", { categoryId: 34 }),
  series("cbx-ramadan", "دراما رمضان", { categoryId: 50 }),
  movies("cbx-movies-arabic", "أفلام عربية", { categoryId: 24 }),
  // Turkish, Asian, Indian.
  series("cbx-series-turkish", "مسلسلات تركية", { categoryId: 35 }),
  movies("cbx-movies-turkish", "أفلام تركية", { categoryId: 26 }),
  series("cbx-series-asian", "مسلسلات كورية وآسيوية", { categoryId: 37 }),
  movies("cbx-movies-asian", "أفلام كورية وآسيوية", { categoryId: 28 }),
  movies("cbx-movies-indian", "أفلام هندية", { categoryId: 27 }),
  series("cbx-series-indian", "مسلسلات هندية", { categoryId: 36 }),
  // Foreign movies and series, one section per kind of story.
  ...WORLD_HOME("movie"),
  ...WORLD_HOME("series"),
  // Anime, animation and kids.
  series("cbx-anime", "أنمي", { categoryId: 8 }),
  movies("cbx-anime-movies", "أفلام أنمي", { categoryId: 31 }),
  movies("cbx-movies-animation", "أفلام أنيميشن", { categoryId: 32 }),
  movies("cbx-movies-dubbed", "أفلام أنيميشن مدبلجة", { categoryId: 47 }),
  series("cbx-cartoon", "كرتون للأطفال", { categoryId: 39 }),
  // Documentaries and TV.
  mixed("cbx-documentaries", "وثائقيات", "year", { categoryId: 44 }),
  series("cbx-tv-shows", "برامج تلفزيونية", { categoryId: 9 }),
  movies("cbx-plays", "مسرحيات", { categoryId: 46 }),
];

// Browse catalogs (Nuvio Discover). One dimension per catalog, chosen with the
// required "genre" filter. Option kinds:
//   list       -> indexed CinemaBox list (params)
//   collection -> CinemaBox collection
//   year       -> titles of one release year (from the release-date index)
const listOption = (label, params) => ({ label, kind: "list", params });
const collectionOption = (label, value, order = "year") => ({ label, kind: "collection", value, order });
const genreOptions = (type) => GENRES[type].map((g) => listOption(GENRE_AR[g], { genre: g }));

// Optional genre filter of the home rows (catalogs.js rowGenreSlice): list
// rows that are not a genre row themselves.
export const ROW_ALL = "الكل";
// Genre inside a home row: longest wait for the two indexes (catalogs.js).
export const ROW_GENRE_WAIT_MS = 6000;
export const rowHasGenreFilter = (def) => !def?.nuvio && def?.kind === "list" && !def.params?.genre;
// id (3.47.1): leaves out the genres with no title in that row (emptygenres.js).
// rowGenre still accepts them, so older manifests keep working.
export const rowGenreLabels = (type, lang = "ar", id = "") => GENRES[type]
  .filter((g) => !genreEmpty(id, g)).map((g) => (lang === "en" ? g : GENRE_AR[g]));
// "All" of a row in English settings (i18n.js); rowGenre reads any unknown label as the whole row.
export const ROW_ALL_EN = "All";
export function rowGenre(type, label) {
  if (!label || label === ROW_ALL || label === ROW_ALL_EN) return null;
  return GENRES[type]?.find((g) => GENRE_AR[g] === label || g === label) || null;
}

// Built per request: Cloudflare Workers report 1970 as the time at global scope.
const MIN_LAST_YEAR = 2026;
// Oldest year with its own option per type. Older titles share one "before"
// option: CinemaBox has only a few series before 1970 (most years of 1950-1969
// were empty options) and movies from 1915-1949 had no option at all.
export const FIRST_OPTION_YEAR = { movie: FIRST_YEAR, series: 1970 };
export const beforeLabel = (year) => `قبل ${year}`;
export function yearOptions(now = new Date(), type = "movie") {
  const out = [];
  const last = Math.max(MIN_LAST_YEAR, now.getUTCFullYear());
  const first = FIRST_OPTION_YEAR[type] || FIRST_YEAR;
  for (let y = last; y >= first; y--) out.push({ label: String(y), kind: "year", value: y });
  out.push({ label: beforeLabel(first), kind: "year", value: { before: first } });
  return out;
}


const BROWSE = [
  {
    id: "cbx-browse-movies",
    type: "movie",
    name: "كل الأفلام",
    options: () => [
      listOption("الأحدث إصداراً", {}),
      listOption("أُضيف حديثاً", RECENTLY_ADDED),
      listOption("الأكثر مشاهدة", MOST_VIEWED),
    ],
  },
  { id: "cbx-browse-movies-genre", type: "movie", name: "الأفلام حسب النوع", options: () => genreOptions("movie") },
  {
    id: "cbx-browse-movies-origin",
    type: "movie",
    name: "الأفلام حسب المنشأ",
    options: () => [
      listOption("عربية", { categoryId: 24 }),
      listOption("عالمية", { categoryId: 25 }),
      listOption("تركية", { categoryId: 26 }),
      listOption("هندية", { categoryId: 27 }),
      listOption("كورية وآسيوية", { categoryId: 28 }),
      listOption("أنيميشن", { categoryId: 32 }),
      listOption("أنيميشن مدبلجة", { categoryId: 47 }),
      listOption("أنمي", { categoryId: 31 }),
    ],
  },
  {
    id: "cbx-browse-movies-world",
    type: "movie",
    name: "الأفلام العالمية حسب القسم",
    options: () => WORLD_SECTIONS.movie.map((s) => ({ label: s.name, kind: "provider", key: worldAssetKey("movie", s.key) })),
  },
  { id: "cbx-browse-movies-year", type: "movie", name: "الأفلام حسب السنة", options: (now) => yearOptions(now, "movie") },
  {
    id: "cbx-browse-movies-collections",
    type: "movie",
    name: "مجموعات الأفلام",
    options: () => [
      collectionOption("عالم مارفل", 6),
      collectionOption("عالم DC", 11),
      collectionOption("أفضل 250 فيلماً", 19, "source"),
      collectionOption("ديزني", 25),
      collectionOption("بيكسار", 23),
      collectionOption("استوديو جيبلي", 38),
    ],
  },
  {
    id: "cbx-browse-movies-shows",
    type: "movie",
    name: "عروض ووثائقيات",
    options: () => [
      listOption("أفلام وثائقية", { categoryId: 44 }),
      listOption("عروض تلفزيونية", { categoryId: 9 }),
      listOption("مسرحيات", { categoryId: 46 }),
      listOption("عروض المصارعة", { categoryId: 45 }),
    ],
  },
  {
    id: "cbx-browse-series",
    type: "series",
    name: "كل المسلسلات",
    options: () => [
      listOption("الأحدث إصداراً", {}),
      listOption("أُضيف حديثاً", RECENTLY_ADDED),
      listOption("الأكثر مشاهدة", MOST_VIEWED),
    ],
  },
  { id: "cbx-browse-series-genre", type: "series", name: "المسلسلات حسب النوع", options: () => genreOptions("series") },
  {
    id: "cbx-browse-series-origin",
    type: "series",
    name: "المسلسلات حسب المنشأ",
    options: () => [
      listOption("عربية", { categoryId: 34 }),
      listOption("دراما رمضان", { categoryId: 50 }),
      listOption("تركية", { categoryId: 35 }),
      listOption("كورية وآسيوية", { categoryId: 37 }),
      listOption("عالمية", { categoryId: 33 }),
      listOption("هندية", { categoryId: 36 }),
      listOption("أنمي", { categoryId: 8 }),
      listOption("كرتون للأطفال", { categoryId: 39 }),
    ],
  },
  {
    id: "cbx-browse-series-world",
    type: "series",
    name: "المسلسلات العالمية حسب القسم",
    options: () => WORLD_SECTIONS.series.map((s) => ({ label: s.name, kind: "provider", key: worldAssetKey("series", s.key) })),
  },
  { id: "cbx-browse-series-year", type: "series", name: "المسلسلات حسب السنة", options: (now) => yearOptions(now, "series") },
  {
    id: "cbx-browse-series-collections",
    type: "series",
    name: "مجموعات المسلسلات",
    options: () => [collectionOption("إنتاجات HBO", 32), collectionOption("إنتاجات Netflix", 27)],
  },
  {
    id: "cbx-browse-tv",
    type: "series",
    name: "البرامج التلفزيونية",
    options: () => [
      listOption("كل البرامج", { categoryId: 9 }),
      listOption("ترفيه", { categoryId: 40 }),
      listOption("حوارية", { categoryId: 41 }),
      listOption("مسابقات", { categoryId: 42 }),
      listOption("وثائقيات", { categoryId: 44 }),
      listOption("سير ذاتية", { categoryId: 43 }),
      listOption("مسرحيات", { categoryId: 46 }),
      listOption("عروض المصارعة", { categoryId: 45 }),
    ],
  },
  {
    // Streaming services (providers.js): movies and series of each service
    // that CinemaBox has, most popular first.
    id: "cbx-browse-providers",
    type: "movie",
    name: "منصات البث",
    options: () => STREAMING.map(([label, key]) => ({ label, kind: "provider", key })),
  },
];

// Discover: the CinemaBox browse catalogs, then the Nuvio TMDB shelves
// (titles TMDB ranks that CinemaBox has). Those shelves are kept off the
// home screen (showInHome: false): the home rows above list the whole library.
export const DISCOVER_CATALOGS = [
  ...BROWSE.map(({ id, type, name }) => ({ id, type, name })),
  ...NUVIO_CATALOGS.map((c) => (NUVIO_HOME.has(c.id) ? c : { ...c, showInHome: false })),
];

const browseById = new Map(BROWSE.map((c) => [c.id, c]));
const nuvioById = new Set(NUVIO_CATALOGS.map((c) => c.id));
export function discoverOptions(id, now = new Date()) {
  if (nuvioById.has(id)) return nuvioOptions(id, now);
  const def = browseById.get(id);
  return def ? def.options(now) : [];
}

// Snapshot for tests / tooling: catalog id -> options.
export const DISCOVER_OPTIONS = Object.fromEntries(DISCOVER_CATALOGS.map((c) => [c.id, discoverOptions(c.id)]));

// Hidden sections (3.32.0): a row turned off in the settings is gone from the
// whole library, not only from the home screen. Rows that define a kind of
// content (an origin, a genre, a streaming service, a collection) also take
// their titles out of every other row, Discover, search and tonight's pick;
// listing rows (latest, trending, top rated, episodes of the week) only
// disappear themselves (hiding "latest movies" must not hide every movie).
//   -> [{ type, params } | { provider } | { type, collection }]
const SERVICE_KEYS = new Set(STREAMING.map(([, k]) => k));
// The same content under another CinemaBox category (movies of the series row).
const HIDE_ALSO = {
  "cbx-anime": [{ type: "movie", params: { categoryId: 31 } }],
  "cbx-movies-animation": [{ type: "movie", params: { categoryId: 47 } }],
};
export function hiddenSources(def) {
  if (!def) return [];
  const out = [];
  if (def.kind === "list") {
    const p = def.params || {};
    if (p.categoryId) out.push({ type: def.type, params: p.genre ? { categoryId: p.categoryId, genre: p.genre } : { categoryId: p.categoryId } });
    else if (p.genre) out.push({ type: def.type, params: { genre: p.genre } });
  } else if (def.kind === "mixed") {
    for (const s of def.sources || []) if (s.params?.categoryId) out.push({ type: s.type, params: { categoryId: s.params.categoryId } });
  } else if (def.kind === "provider" && SERVICE_KEYS.has(def.key)) out.push({ provider: def.key });
  else if (def.kind === "collection") out.push({ type: def.type, collection: def.value });
  return [...out, ...(HIDE_ALSO[def.id] || [])];
}

const SHORT_ID = (id) => String(id).replace(/^cbx-/, "");
// Hidden rows (short ids) -> the home rows whose titles are hidden everywhere.
export function hidingRows(hidden = []) {
  const set = new Set((hidden || []).map(SHORT_ID));
  return HOME_CATALOGS.filter((c) => set.has(SHORT_ID(c.id)) && hiddenSources(c).length);
}

// A Discover option showing the same content as a hidden row (Arabic movies
// in "movies by origin", Shahid in "streaming services") is left out too.
export function optionHidden(option, type, sources) {
  for (const s of sources) {
    if (s.provider) { if (option.kind === "provider" && option.key === s.provider) return true; continue; }
    if (s.collection !== undefined) { if (option.kind === "collection" && option.value === s.collection) return true; continue; }
    if (option.kind !== "list" || s.type !== type) continue;
    const a = option.params || {};
    const b = s.params || {};
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    if (keys.size && [...keys].every((k) => a[k] === b[k])) return true;
  }
  return false;
}

// Cache marker of the hidden content of a "cfg_..." segment (edgeCacheKey):
// sorted short ids of the rows that hide titles, "" when none.
export function hiddenMarker(segment) {
  const body = String(segment || "").replace(/^cfg_/, "");
  try {
    const b64 = body.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((body.length + 3) % 4);
    const bin = atob(b64);
    const raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    return hidingRows(Array.isArray(raw?.h) ? raw.h : []).map((c) => SHORT_ID(c.id)).sort().join(",");
  } catch {
    return "";
  }
}

// Rows the website still reads but the app no longer lists (3.46.0): the
// release calendar (new and coming episodes), "Surprise me" and the website
// home (IMDb top rated). Answered at /catalog/{type}/{id}.json, never in the
// manifest, so the app home stays as it is.
export const SITE_CATALOGS = [
  provider("cbx-new-episodes", "حلقات جديدة هذا الأسبوع", "week"),
  provider("cbx-coming-episodes", "حلقات قادمة هذا الأسبوع", "soon"),
  provider("cbx-top-imdb-movies", "أفلام الأعلى تقييماً على IMDb", "top-movies"),
  provider("cbx-top-imdb-series", "مسلسلات الأعلى تقييماً على IMDb", "top-series"),
];

export const SEARCH_CATALOGS = [
  // The search screen shows one flat list (smartsearch.js unifiedSearch):
  // movies and series together, exact titles first, then "starts with",
  // "contains" and the close matches (typos, transliterations, works of an
  // actor / director).
  { id: "cbx-search", type: "movie", name: "نتائج البحث", unified: true },
  // Before 3.9.0 the search screen had one row per type and per person.
  // Still answered for apps holding the older manifest; no longer listed.
  { id: "cbx-search-movies", type: "movie", name: "بحث الأفلام", legacy: true },
  { id: "cbx-search-series", type: "series", name: "بحث المسلسلات", legacy: true },
  { id: "cbx-people-movies", type: "movie", name: "أفلام الممثل أو المخرج", people: true, legacy: true },
  { id: "cbx-people-series", type: "series", name: "مسلسلات الممثل أو المخرج", people: true, legacy: true },
];

// Smart search (smartsearch.js): TMDB results turned back into CinemaBox titles.
export const SMART_SEARCH = {
  tmdbHits: 12, // TMDB title results considered
  bridge: 4, // unlinked TMDB results looked up in CinemaBox by title
  personWorks: 60, // works of a person looked up in the registry
  arabicPersonPopularity: 8, // Arabic name query: top TMDB person accepted from this popularity
  cbxPages: 2, // CinemaBox search pages (50 titles each)
  max: 150, // results kept per query
  soundAlike: 40, // titles that sound like the query (searchdata.js)
  tmdbWaitMs: 2500, // longest wait for TMDB title results; then CinemaBox's results alone
  personWaitMs: 900, // optional person-name side path in title search; people catalogs keep the full wait
  backgroundWaitMs: 12000, // a late search finished after the response (smartSearchPage)
  ttl: 600,
};

// Search inside a home row (optional "search" extra of every home catalog;
// Nuvio's search screen shows one row of results per matching section).
// Candidates come from CinemaBox search with the row's own category / genre
// filter (all pages up to `pages`); ranked rows, mixed rows and collections
// keep only titles of the row itself (its complete index / collection).
export const SECTION_SEARCH = {
  pages: 5,
  pageSize: 100,
  // Candidate lists are shared by the rows of one query (edge store).
  ttl: 600,
};

export const CACHE = {
  manifest: 3600,
  // Apps keep the manifest only briefly, so a new version (and new rows)
  // shows up within minutes instead of an hour.
  manifestClient: 300,
  catalog: 1800,
  // Complete search answers: the same words are searched again and again.
  search: 1800,
  searchPartial: 15,
  meta: 3600,
  metaPartial: 120,
  // Title pages of ids CinemaBox does not have (fallback.js), and of ids
  // still being looked up (asked again soon).
  fallback: 6 * 3600,
  fallbackPending: 30,
  // Apps (Nuvio) keep a series page only briefly, so seasons sent by the
  // plugin show up soon. The edge copy is purged on every report.
  metaClient: 300,
  // Movies get no reported seasons: the app may keep their page for an hour.
  metaClientMovie: 3600,
  // Catalog page whose cards could not all be completed (retried soon).
  catalogPartial: 120,
  // Empty partial page (CinemaBox unavailable): retried within seconds (3.47.1).
  catalogEmptyRetry: 10,
  // "Similar titles" (similar.js): TMDB recommendations change slowly.
  similar: 86400,
  // Custom TMDB list rows (tmdblists.js).
  tmdbList: 21600,
  // Catalog page with titles whose universal id (tt) is being linked now: the
  // card id changes from cbx_ to tt within minutes (subtitle addons need tt).
  catalogLinking: 300,
  // Card batches (details of up to CARD_BATCH titles). Release dates, genres
  // and images rarely change, and index builds read thousands of them: 3 days.
  cards: 3 * 24 * 3600,
  // Card batch answered partly from old stored cards (being read again).
  cardsStale: 3600,
  // Movie details read by a card batch, kept at the edge (same data center) so a
  // movie opened from a row is answered without waiting for CinemaBox. Same
  // lifetime as the card batch that read them.
  movieDetails: 3 * 24 * 3600,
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
  // OMDb requests per enrichment (free key: 1000 per day). Title search when
  // TMDB has no match (at most 6), the record, and episode lists of a series
  // found on OMDb only.
  omdbBudget: 14,
  // Seasons whose episode list is read from OMDb (series found on OMDb only).
  omdbMaxSeasons: 6,
  // TMDB search candidates whose details/credits are compared.
  maxCandidates: 3,
  // TMDB results whose alternative titles are compared (linker.js).
  altTitleCandidates: 3,
  // Season pages (episode names / air dates) fetched per enrichment.
  maxSeasons: 15,
  castLimit: 30,
  // TMDB trailers kept per title (used when CinemaBox has none).
  trailerLimit: 4,
  // People pages: credits looked up in the CinemaBox cross-reference.
  personCreditLookup: 150,
  ttl: {
    linked: 40 * 24 * 3600,
    none: 3 * 24 * 3600,
    xref: 60 * 24 * 3600,
    person: 7 * 24 * 3600,
    // Edge cache of the internal /_cbx/enrich response.
    edge: 6 * 3600,
  },
};

// Daily request quota of the Workers Free plan (Pages Functions count toward
// it, static files do not) and the saver mode (quota.js). The usage is read
// from the Cloudflare GraphQL Analytics API by .github/workflows/quota.yml and
// stored in registry_state; the Worker only reads it (cached per isolate).
export const QUOTA = {
  daily: 100000,
  // Share of the day's quota from which background work is held back.
  saverAt: 0.8,
  // Shares from which quota.yml opens a warning issue.
  warnAt: [0.7, 0.9],
  // How long an isolate keeps the stored usage before reading D1 again.
  memoMs: 5 * 60 * 1000,
  // A reading older than this is ignored (the workflow stopped running).
  staleMs: 3 * 3600 * 1000,
};
