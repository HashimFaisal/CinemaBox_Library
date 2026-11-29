export function extractHomeSections(payload) {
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

export function extractSectionItems(section) {
  const candidates = [section?.data, section?.items, section?.results, section?.shows];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
    if (Array.isArray(candidate?.data)) return candidate.data;
    if (Array.isArray(candidate?.results)) return candidate.results;
  }
  return [];
}

export function matchesHomeSection(section, catalog, normalizeTitle) {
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

export function normalizeMediaType(item) {
  const raw = item?.type ?? item?.show_type ?? item?.showType ??
    item?.media_type ?? item?.mediaType ?? item?.content_type ??
    item?.contentType ?? item?.post_type ?? item?.item_type ?? item?.kind;
  const kind = String(raw ?? "").trim().toUpperCase().replace(/[\\s-]+/g, "_");
  if (["MOVIE", "FILM", "FEATURE", "FEATURE_FILM"].includes(kind)) return "movie";
  if (["TV", "SERIES", "SHOW", "TV_SHOW", "TELEVISION", "ANIME_SERIES"].includes(kind)) return "series";
  return "";
}

export function matchesMediaType(item, type, allowMissing = false) {
  const kind = normalizeMediaType(item);
  if (!kind) return allowMissing;
  return kind === type;
}
