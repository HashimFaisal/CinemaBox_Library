const API_BASES = ["https://pucinema.albox.co/api/v4", "https://cinema.albox.co/api/v4"];
const CINEMETA = "https://v3-cinemeta.strem.io";
const PAGE_SIZE = 20;
const SOURCE_PAGE_SIZE = 25;
const SOURCE_PAGES_PER_REQUEST = 2;
const HOME_CATALOGS = [
  // Match the live /home section titles, never undocumented numeric section IDs.
  { id: "cinemabox-movies-new", type: "movie", name: "🎬 أحدث الأفلام", sectionNames: ["Movies", "Latest Movies", "New Movies", "أفلام", "الأفلام", "أحدث الأفلام"] },
  { id: "cinemabox-series-new", type: "series", name: "📺 أحدث المسلسلات", sectionNames: ["Series", "Latest Series", "New Series", "مسلسلات", "المسلسلات", "أحدث المسلسلات"] },
  { id: "cinemabox-featured-movies", type: "movie", name: "⭐ أفلام مميزة", sectionNames: ["Featured", "Featured Movies", "مميز", "مميزة", "مختارات"] },
  { id: "cinemabox-trending-series", type: "series", name: "🔥 مسلسلات رائجة", sectionNames: ["Trend Series", "Trending Series", "مسلسلات رائجة", "ترند المسلسلات"] },
  { id: "cinemabox-movies-must-see", type: "movie", name: "🎞️ أفلام ننصح بها", sectionNames: ["Movies Must See", "Must See Movies", "أفلام ننصح بها"] },
  { id: "cinemabox-shows-must-watch", type: "series", name: "📺 مسلسلات مختارة", sectionNames: ["Shows You Must Watch", "Must Watch Shows", "مسلسلات مختارة", "مسلسلات ننصح بها"] },
  { id: "cinemabox-anime", type: "series", name: "🎌 الأنمي", sectionNames: ["Anime", "أنمي", "الأنمي"] },
  { id: "cinemabox-top-anime", type: "series", name: "🏆 أفضل الأنمي", sectionNames: ["Top Anime", "Best Anime", "أفضل الأنمي", "انمي مميز"] },
  { id: "cinemabox-tv-shows", type: "series", name: "📡 برامج التلفزيون", sectionNames: ["TV Shows", "TV-SHOW", "برامج تلفزيونية", "برامج التلفزيون"] },
  { id: "cinemabox-cartoon", type: "series", name: "🎨 الكرتون", sectionNames: ["Cartoon", "Carton", "كرتون", "الكرتون"] },
  { id: "cinemabox-movies-2026", type: "movie", name: "أفلام 2026", filter: "year" },
  { id: "cinemabox-series-2026", type: "series", name: "مسلسلات 2026", filter: "year" },
  { id: "cinemabox-horror-movies-2026", type: "movie", name: "أفلام الرعب 2026", filter: "horror-2026" },
  { id: "cinemabox-horror-series-2026", type: "series", name: "مسلسلات الرعب 2026", filter: "horror-2026" },
  { id: "cinemabox-arabic-series", type: "series", name: "المسلسلات العربية", filter: "arabic-series" },
  { id: "cinemabox-iraq-trending", type: "movie", name: "الأكثر رواجاً في العراق 🇮🇶", filter: "iraq-trending" },
  ...[
    ["netflix", "إنتاج Netflix", "Netflix"],
    ["apple-tv-plus", "إنتاج Apple TV+", "Apple TV+"],
    ["prime-video", "إنتاج Amazon Prime Video", "Amazon Prime Video"],
    ["disney-plus", "إنتاج Disney+", "Disney+"],
    ["hbo", "إنتاج HBO", "HBO"],
    ["paramount-plus", "إنتاج Paramount+", "Paramount+"],
    ["hulu", "إنتاج Hulu", "Hulu"]
  ].flatMap(([id, name, value]) => [
    { id: "cinemabox-" + id + "-movies", type: "movie", name, filter: "platform", match: value },
    { id: "cinemabox-" + id + "-series", type: "series", name, filter: "platform", match: value }
  ]),
  ...[
    ["warner-bros", "أفلام Warner Bros.", "Warner Bros."],
    ["universal-pictures", "أفلام Universal Pictures", "Universal Pictures"],
    ["sony-pictures", "أفلام Sony Pictures", "Sony Pictures"],
    ["lionsgate", "أفلام Lionsgate", "Lionsgate"],
    ["20th-century-studios", "أفلام 20th Century Studios", "20th Century Studios"],
    ["mgm", "أفلام MGM", "MGM"]
  ].map(([id, name, match]) => ({
    id: "cinemabox-" + id, type: "movie", name, filter: "company", match
  }))
];
const MANIFEST = {
  id: "tv.hashimfaisal.cinemabox.library",
  version: "0.6.0",
  name: "CinemaBox Library",
  description: "CinemaBox native home shelves plus curated catalogs for 2026 releases, horror, Arabic series, streaming platforms and major studios. Iraq popularity is shown only when regional metrics are available.",
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  resources: [
    { name: "catalog", types: ["movie", "series"], idPrefixes: ["tt"] },
    { name: "meta", types: ["movie", "series"], idPrefixes: ["tt"] }
  ],
  catalogs: [
    ...HOME_CATALOGS.map(catalog => ({
      type: catalog.type, id: catalog.id, name: catalog.name, pageSize: PAGE_SIZE,
      extra: [{ name: "skip" }]
    })),
    { type: "movie", id: "cinemabox-movies", name: "All CinemaBox Movies", pageSize: PAGE_SIZE,
      extra: [{ name: "search" }, { name: "skip" }] },
    { type: "series", id: "cinemabox-series", name: "All CinemaBox Series", pageSize: PAGE_SIZE,
      extra: [{ name: "search" }, { name: "skip" }] }
  ]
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
async function fetchJson(url) {
  const origin = new URL(url).origin;
  const response = await fetch(url, { headers: {
    accept: "application/json", "user-agent": "CinemaBox-Library/0.1",
    referer: origin + "/", origin
  }});
  if (!response.ok) throw new Error("Upstream HTTP " + response.status);
  return response.json();
}
async function cinemaBoxSearch(type, term, page) {
  // The official Android client sends page_size, page_number and term, then
  // appends only the dynamic filters selected by the user. It does not send
  // a hard-coded movie/series type parameter.
  const accepted = type === "movie" ? ["MOVIE", "FILM"] : ["TV", "SERIES", "SHOW"];
  const path = "/search?page_size=" + SOURCE_PAGE_SIZE + "&page_number=" + page + "&term=" + encodeURIComponent(term);
  let lastError;
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path);
      const rows = (Array.isArray(data.results) ? data.results : []).filter(item =>
        item && item.id != null && accepted.includes(String(item.type || "").toUpperCase()));
      return {
        rows,
        currentPage: Number(data.pagination?.current_page) || page,
        totalPages: Number(data.pagination?.total_pages) || 0
      };
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("CinemaBox API unavailable");
}
async function getDetails(item, type) {
  const path = "/shows/shows/dynamic/" + encodeURIComponent(item.id);
  let lastError;
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path);
      const info = data && data.post_info;
      if (!info || String(info.id) !== String(item.id) || !info.title) return null;
      const kind = String(info.type || "").toUpperCase();
      const valid = type === "movie" ? ["MOVIE", "FILM"].includes(kind) :
        ["TV", "SERIES", "SHOW"].includes(kind);
      return valid ? info : null;
    } catch (error) { lastError = error; }
  }
  if (lastError) throw lastError;
  return null;
}
function titleCandidates(value) {
  const full = String(value || "").trim();
  const parts = full.split(/\s+[-–—|/]\s+/).map(part => part.trim()).filter(part => part.length > 2);
  return [...new Set([full, ...parts])];
}
async function findImdbMeta(type, title, year) {
  if (!title) return null;
  for (const candidate of titleCandidates(title)) {
    const url = CINEMETA + "/catalog/" + type + "/top/search=" + encodeURIComponent(candidate) + ".json";
    let data;
    try { data = await fetchJson(url); } catch (_) { continue; }
    const wanted = normalizeTitle(candidate);
    const matches = (Array.isArray(data.metas) ? data.metas : []).filter(meta =>
      meta && meta.type === type && /^tt\d+$/i.test(String(meta.id || "")) &&
      normalizeTitle(meta.name) === wanted);
    if (!matches.length) continue;
    // Prefer the supplied year, but keep exact-title matches when provider years differ.
    matches.sort((a, b) => Number(year && yearOf(b.releaseInfo) === year) -
      Number(year && yearOf(a.releaseInfo) === year));
    return matches[0];
  }
  return null;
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
async function readCatalogState(requestUrl, type, term) {
  if (typeof caches === "undefined" || !caches.default) return { metas: [], nextPage: 1, done: false };
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/catalog-state/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + encodeURIComponent(term));
  const response = await caches.default.match(key);
  if (!response) return { metas: [], nextPage: 1, done: false };
  try { return await response.json(); }
  catch (_) { return { metas: [], nextPage: 1, done: false }; }
}
async function writeCatalogState(requestUrl, type, term, state) {
  if (typeof caches === "undefined" || !caches.default) return;
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/catalog-state/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + encodeURIComponent(term));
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
function collectMetadataValues(value, acceptedKeys, out = []) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const entry of value) collectMetadataValues(entry, acceptedKeys, out);
    return out;
  }
  for (const [key, child] of Object.entries(value)) {
    if (acceptedKeys.has(key.toLowerCase())) {
      if (typeof child === "string" || typeof child === "number") out.push(String(child));
      else if (Array.isArray(child)) {
        for (const entry of child) {
          if (typeof entry === "string" || typeof entry === "number") out.push(String(entry));
          else if (entry && typeof entry === "object") {
            for (const [nestedKey, nestedValue] of Object.entries(entry)) {
              if (["name", "title", "company", "provider"].includes(nestedKey.toLowerCase()) &&
                  (typeof nestedValue === "string" || typeof nestedValue === "number")) out.push(String(nestedValue));
            }
          }
        }
      } else if (child && typeof child === "object") {
        for (const [nestedKey, nestedValue] of Object.entries(child)) {
          if (["name", "title", "company", "provider"].includes(nestedKey.toLowerCase()) &&
              (typeof nestedValue === "string" || typeof nestedValue === "number")) out.push(String(nestedValue));
        }
      }
    }
    if (child && typeof child === "object") collectMetadataValues(child, acceptedKeys, out);
  }
  return out;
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
function hasArabicLanguageMetadata(info, item) {
  const accepted = new Set(["ar", "ara", "arabic", "العربية", "عربي"]);
  const languageKeys = new Set([
    "original_language", "originallanguage", "language", "languages",
    "spoken_languages", "spokenlanguages", "iso_639_1", "iso6391",
    "lang", "country", "origin_country", "origincountry"
  ]);
  const visit = (value, key = "") => {
    if (value == null) return false;
    if (Array.isArray(value)) return value.some(entry => visit(entry, key));
    if (typeof value === "string" || typeof value === "number") {
      const normalized = normalizeTitle(value);
      return languageKeys.has(key.toLowerCase()) && accepted.has(normalized);
    }
    if (typeof value === "object") {
      return Object.entries(value).some(([childKey, child]) => visit(child, childKey));
    }
    return false;
  };
  return visit(info) || visit(item);
}
function matchesCuratedCatalog(catalog, info, item) {
  if (catalog.filter === "arabic-series") return hasArabicLanguageMetadata(info, item);
  if (catalog.filter === "year" || catalog.filter === "horror-2026") {
    const year = yearOf(info?.release_date || info?.releaseDate || info?.year ||
      item?.release_date || item?.releaseDate || item?.year);
    if (year !== "2026") return false;
    if (catalog.filter === "horror-2026") {
      return metadataGenres(info, item).some(genre => genre === "horror" || genre.includes("horror"));
    }
    return true;
  }
  if (catalog.filter === "platform" || catalog.filter === "company") {
    const keys = new Set([
      "production_companies", "productioncompanies", "production_company", "productioncompany",
      "networks", "network", "studios", "studio", "production_house", "productionhouse",
      "distributors", "distributor"
    ]);
    const needle = normalizeTitle(catalog.match);
    return collectMetadataValues(info, keys).concat(collectMetadataValues(item, keys))
      .some(value => normalizeTitle(value).includes(needle));
  }
  return false;
}
async function fetchHomeSectionPage(sectionId, pageNumber) {
  const path = "/home/section/" + encodeURIComponent(sectionId) +
    "/more?page_size=" + PAGE_SIZE + "&page_number=" + pageNumber;
  let lastError;
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path);
      return extractSectionItems(data);
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("CinemaBox home section pagination unavailable");
}
async function buildHomeCatalog(requestUrl, catalog, extras) {
  // The upstream API currently exposes global home collections, not Iraq-specific viewing metrics.
  if (catalog.filter === "iraq-trending") return { metas: [] };
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  const home = await fetchCinemaBoxHome();
  const sections = extractHomeSections(home);
  const isNativeSection = Array.isArray(catalog.sectionNames) && catalog.sectionNames.length > 0;
  const candidates = [];
  const seenSourceIds = new Set();
  let nativeOffset = 0;
  if (isNativeSection) {
    const wantedNames = new Set(catalog.sectionNames.map(normalizeTitle));
    const section = sections.find(entry => wantedNames.has(normalizeTitle(entry?.title || entry?.name || "")));
    if (!section || section.id == null) return { metas: [] };
    // /home contains the first shelf page. The Android client loads subsequent
    // pages from /home/section/{id}/more?page_size=20&page_number=N.
    const pageNumber = Math.floor(skip / PAGE_SIZE) + 1;
    nativeOffset = skip % PAGE_SIZE;
    const sourceItems = pageNumber === 1
      ? extractSectionItems(section)
      : await fetchHomeSectionPage(section.id, pageNumber);
    for (const item of sourceItems) {
      if (!item || item.id == null || seenSourceIds.has(String(item.id))) continue;
      const kind = String(item.type || item.show_type || "").toUpperCase();
      const validType = catalog.type === "movie"
        ? (!kind || ["MOVIE", "FILM"].includes(kind))
        : (!kind || ["SERIES", "TV", "SHOW"].includes(kind));
      if (!validType) continue;
      seenSourceIds.add(String(item.id));
      candidates.push(item);
    }
  } else {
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
  }
  // Native shelves use the source's own page endpoint; curated shelves still
  // scan a bounded cross-section sample before applying metadata filters.
  const page = isNativeSection
    ? candidates.slice(nativeOffset, nativeOffset + PAGE_SIZE)
    : candidates.slice(0, 180);
  const mapped = await mapLimit(page, 6, async item => {
    const info = await getDetails(item, catalog.type).catch(() => null);
    if (!info) return null;
    if (!isNativeSection && !matchesCuratedCatalog(catalog, info, item)) return null;
    const title = String(info.title || item.title || item.name || "").trim();
    if (!title) return null;
    const year = yearOf(info.release_date || info.releaseDate || info.year || item.year);
    const directImdb = String(info.imdb_id || info.imdb || item.imdb_id || item.imdb || "").trim();
    const matched = /^tt\d+$/i.test(directImdb)
      ? { id: directImdb, name: title }
      : await findImdbMeta(catalog.type, title, year);
    if (!matched) return null;
    const image = info.image || item.image || item.poster || item.style?.image;
    const background = info.background_image || item.background_image || item.style?.background;
    const rating = info.rating?.value ?? item.rating?.value ?? item.rating;
    return {
      id: matched.id, type: catalog.type, name: matched.name || title,
      poster: matched.poster || image || undefined,
      background: matched.background || background || undefined,
      description: info.description || item.description || undefined,
      releaseInfo: matched.releaseInfo || year || undefined,
      genres: Array.isArray(info.genres) ? info.genres : (Array.isArray(item.genres) ? item.genres : undefined),
      imdbRating: rating == null ? undefined : String(rating)
    };
  });
  const unique = new Set();
  const metas = mapped.filter(meta => meta && !unique.has(meta.id) && unique.add(meta.id));
  return { metas: isNativeSection ? metas.slice(0, PAGE_SIZE) : metas.slice(skip, skip + PAGE_SIZE) };
}
async function buildCatalog(requestUrl, type, extras) {
  const term = String(extras.search || "").trim();
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  const wantedCount = skip + PAGE_SIZE;
  const state = await readCatalogState(requestUrl, type, term);
  const collected = Array.isArray(state.metas) ? state.metas : [];
  const seen = new Set(collected.map(meta => meta.id));
  let nextPage = Math.max(1, Number(state.nextPage) || 1);
  let done = Boolean(state.done);

  // Keep each Worker invocation under conservative subrequest limits.
  for (let batch = 0; batch < SOURCE_PAGES_PER_REQUEST && !done &&
      collected.length < wantedCount; batch++, nextPage++) {
    const sourcePage = await cinemaBoxSearch(type, term, nextPage);
    const rows = sourcePage.rows;
    if (!rows.length) { done = true; break; }
    const pageMetas = await mapLimit(rows, 10, async item => {
      const info = await getDetails(item, type);
      if (!info) return null;
      const matched = await findImdbMeta(type, String(info.title || item.title || "").trim(),
        yearOf(info.release_date || item.year));
      if (!matched) return null;
      return {
        id: matched.id, type, name: matched.name,
        poster: matched.poster || info.image || item.style?.image || undefined,
        background: matched.background || info.background_image || undefined,
        description: info.description || undefined,
        releaseInfo: matched.releaseInfo || yearOf(info.release_date) || undefined,
        genres: Array.isArray(info.genres) ? info.genres : undefined,
        imdbRating: info.rating?.value == null ? undefined : String(info.rating.value)
      };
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

  await writeCatalogState(requestUrl, type, term, { metas: collected, nextPage, done });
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
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "catalog" && parts.length >= 3) {
      const type = decodeURIComponent(parts[1]);
      const id = decodeURIComponent(parts[2]).replace(/\.json$/i, "");
      if (!["movie", "series"].includes(type)) return json({ metas: [] });
      const homeCatalog = HOME_CATALOGS.find(catalog => catalog.id === id && catalog.type === type);
      const searchCatalog = id === (type === "movie" ? "cinemabox-movies" : "cinemabox-series");
      if (!homeCatalog && !searchCatalog) return json({ metas: [] });
      const extras = parseExtras(parts.slice(3).join("/").replace(/\.json$/i, ""));
      return cachedResponse(request, async () => {
        try {
          const result = homeCatalog
            ? await buildHomeCatalog(request.url, homeCatalog, extras)
            : await buildCatalog(request.url, type, extras);
          return json(result);
        } catch (_) { return json({ metas: [] }, 200, { "cache-control": "no-store" }); }
      });
    }
    if (parts[0] === "meta" && parts.length >= 3) {
      const type = decodeURIComponent(parts[1]);
      const id = decodeURIComponent(parts[2]).replace(/\.json$/i, "");
      if (!["movie", "series"].includes(type) || !/^tt\d+$/i.test(id)) return json({ meta: null });
      try { return json(await fetchJson(CINEMETA + "/meta/" + type + "/" + encodeURIComponent(id) + ".json")); }
      catch (_) { return json({ meta: null }); }
    }
    return json({ error: "Not found" }, 404);
  }
};
