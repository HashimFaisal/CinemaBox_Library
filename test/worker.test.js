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
    pageSize, sourcePageSize = 25, fetchPage, readShelfState,
    writeShelfStateForNextPage, mapLimit, mapHomeItem, sortByReleaseYearDesc
  } = deps;
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  const sourceKey = catalog.source + ":" + String(
    catalog.categoryId ?? catalog.genreId ?? catalog.collectionId
  );
  let state = await readShelfState(requestUrl, catalog.id, skip);
  const hasMatchingContinuation = state && state.sourceKey === sourceKey;
  if (!hasMatchingContinuation) {
    state = { sourceKey, nextPage: 1, buffer: [], seenSourceIds: [], seenMetaIds: [], done: false };
  }
  state.buffer = Array.isArray(state.buffer) ? state.buffer : [];
  state.seenSourceIds = Array.isArray(state.seenSourceIds) ? state.seenSourceIds : [];
  state.seenMetaIds = Array.isArray(state.seenMetaIds) ? state.seenMetaIds : [];
  const seen = new Set(state.seenSourceIds.map(String));
  const seenMeta = new Set(state.seenMetaIds.map(String));

  const scanNextSourcePage = async () => {
    const page = await fetchPage(catalog, state.nextPage);
    state.nextPage++;
    if (!page.items.length) {
      state.done = true;
      return;
    }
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
    if (page.totalPages > 0
      ? page.currentPage >= page.totalPages
      : page.items.length < sourcePageSize) {
      state.done = true;
    }
  };

  // Nuvio sends skip as the number of metas returned by the previous request.
  // If the edge cache has lost its continuation state, rebuild that exact
  // position from CinemaBox's source pages instead of silently restarting.
  if (!hasMatchingContinuation && skip > 0) {
    let remainingToSkip = skip;
    let reconstructedPages = 0;
    while (remainingToSkip > 0 && !state.done && reconstructedPages < 1000) {
      await scanNextSourcePage();
      reconstructedPages++;
      const consumed = Math.min(remainingToSkip, state.buffer.length);
      if (consumed > 0) {
        state.buffer.splice(0, consumed);
        remainingToSkip -= consumed;
      }
    }
    if (remainingToSkip > 0 && !state.done) {
      throw new Error("CinemaBox catalog pagination cursor could not be reconstructed");
    }
  }

  let scannedPages = 0;
  while (state.buffer.length < pageSize && !state.done && scannedPages < 12) {
    await scanNextSourcePage();
    scannedPages++;
  }
  const metas = state.buffer.splice(0, pageSize);
  state.seenSourceIds = [...seen].slice(-1000);
  state.seenMetaIds = [...seenMeta].slice(-1000);
  await writeShelfStateForNextPage(requestUrl, catalog.id, skip, metas, state);
  return { metas };
}

test("native home shelves preserve CinemaBox source ordering across release years", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const cache = new Map();
  globalThis.caches = { default: {
    match: async request => cache.get(request.url)?.clone() || null,
    put: async (request, response) => { cache.set(request.url, response.clone()); }
  }};
  const sourceItems = [
    { id: "71001", type: "MOVIE", title: "Older First", release_date: "2020-01-01" },
    { id: "71002", type: "MOVIE", title: "Newer Second", release_date: "2025-01-01" },
    { id: "71003", type: "MOVIE", title: "Middle Third", release_date: "2022-01-01" }
  ];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v4/home") return Response.json({ Discover: { sections: [{
      id: "source-order-test", title: "Movies", data: sourceItems
    }] } });
    if (url.pathname === "/api/v4/home/section/source-order-test/more") {
      return Response.json({ results: sourceItems, pagination: { current_page: 1, total_pages: 1 } });
    }
    throw new Error("Unexpected mocked request: " + url.href);
  };
  try {
    const response = await worker.fetch(new Request(
      "https://example.test/catalog/movie/cinemabox-movies-new.json"
    ));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.metas.map(meta => meta.name),
      ["Older First", "Newer Second", "Middle Third"],
      "catalog order should follow CinemaBox's source sequence, not a per-page year sort");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});
