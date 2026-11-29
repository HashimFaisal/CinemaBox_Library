import { matchesMediaType } from "./catalog-parser.js";
export async function fetchHomeSectionPage(sectionId, pageNumber, deps) {
  const { apiBases, fetchJson, pageSize, extractSectionItems } = deps;
  const path = "/home/section/" + encodeURIComponent(sectionId) +
    "/more?page_size=" + pageSize + "&page_number=" + pageNumber;
  let lastError;
  for (const base of apiBases) {
    try {
      const data = await fetchJson(base + path);
      return {
        items: extractSectionItems(data),
        currentPage: Number(data.pagination?.current_page) || pageNumber,
        totalPages: Number(data.pagination?.total_pages) || 0
      };
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("CinemaBox home section pagination unavailable");
}

export async function fetchPagedSourcePage(catalog, pageNumber, deps) {
  const { apiBases, fetchJson, pageSize } = deps;
  let path;
  if (catalog.source === "category") {
    path = "/categories/" + encodeURIComponent(catalog.categoryId) +
      "/shows/more?page_size=" + pageSize + "&page_number=" + pageNumber;
  } else if (catalog.source === "genre") {
    path = "/shows/genres/" + encodeURIComponent(catalog.genreId) +
      "/shows/more?page_size=" + pageSize + "&page_number=" + pageNumber;
  } else {
    path = "/shows/collections/" + encodeURIComponent(catalog.collectionId) +
      "/more?page_size=" + pageSize + "&page_number=" + pageNumber;
  }
  let lastError;
  for (const base of apiBases) {
    try {
      const data = await fetchJson(base + path);
      return {
        items: Array.isArray(data.results) ? data.results : [],
        currentPage: Number(data.pagination?.current_page) || pageNumber,
        totalPages: Number(data.pagination?.total_pages) || 0,
        info: data.info || null
      };
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("CinemaBox source catalog unavailable");
}

export async function buildPagedSourceCatalog(requestUrl, catalog, extras, deps) {
  const {
    pageSize, fetchPage, readShelfState, writeShelfStateForNextPage,
    mapLimit, mapHomeItem, sortByReleaseYearDesc
  } = deps;
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  let state = await readShelfState(requestUrl, catalog.id, skip);
  const sourceKey = catalog.source + ":" + String(
    catalog.categoryId ?? catalog.genreId ?? catalog.collectionId
  );
  if (!state || state.sourceKey !== sourceKey) {
    state = { sourceKey, nextPage: 1, buffer: [], seenSourceIds: [], done: false };
  }
  state.buffer = Array.isArray(state.buffer) ? state.buffer : [];
  state.seenSourceIds = Array.isArray(state.seenSourceIds) ? state.seenSourceIds : [];
  state.seenMetaIds = Array.isArray(state.seenMetaIds) ? state.seenMetaIds : [];
  const seen = new Set(state.seenSourceIds.map(String));
  const seenMeta = new Set(state.seenMetaIds.map(String));
  let scannedPages = 0;
  while (state.buffer.length < pageSize && !state.done && scannedPages < 12) {
    const page = await fetchPage(catalog, state.nextPage);
    state.nextPage++;
    scannedPages++;
    if (!page.items.length) { state.done = true; break; }
    const candidates = page.items.filter(item => {
      if (!item || item.id == null || seen.has(String(item.id))) return false;
      const valid = matchesMediaType(item, catalog.type);
      if (valid) seen.add(String(item.id));
      return valid;
    });
    const mapped = await mapLimit(candidates, 6, item =>
      mapHomeItem(item, catalog, "", item, requestUrl));
    const uniqueMapped = mapped.filter(meta => {
      if (!meta || !meta.id || seenMeta.has(String(meta.id))) return false;
      seenMeta.add(String(meta.id));
      return true;
    });
    state.buffer.push(...sortByReleaseYearDesc(uniqueMapped));
    if (page.totalPages > 0 ? page.currentPage >= page.totalPages : page.items.length < pageSize) {
      state.done = true;
    }
  }
  const metas = state.buffer.splice(0, pageSize);
  state.seenSourceIds = [...seen].slice(-1000);
  state.seenMetaIds = [...seenMeta].slice(-1000);
  await writeShelfStateForNextPage(requestUrl, catalog.id, skip, metas, state);
  return { metas };
}
