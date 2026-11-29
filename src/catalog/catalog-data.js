import { matchesMediaType, normalizeMediaType } from "./catalog-parser.js";

function mergeHostItems(itemLists) {
  const merged = [];
  const indexesById = new Map();
  // Both CinemaBox hosts use several equivalent labels (MOVIE/FILM and
  // SERIES/TV_SHOW). Normalize before comparing IDs so richer duplicate
  // records can fill missing fields instead of being discarded downstream.
  const mediaKind = item => normalizeMediaType(item) || String(
    item?.type || item?.show_type || item?.showType || item?.media_type ||
    item?.mediaType || item?.content_type || item?.contentType ||
    item?.post_type || item?.item_type || item?.itemType || item?.kind || ""
  ).trim().toUpperCase().replace(/[\s-]+/g, "_");

  const fillMissing = (target, source) => {
    for (const [key, value] of Object.entries(source || {})) {
      const current = target[key];
      const missing = current == null || current === "" ||
        (Array.isArray(current) && current.length === 0) ||
        (typeof current === "object" && !Array.isArray(current) && Object.keys(current).length === 0);
      if (missing && value != null && value !== "" &&
          !(Array.isArray(value) && value.length === 0)) {
        target[key] = value;
      }
    }
    return target;
  };

  for (const items of itemLists) {
    for (const item of items) {
      if (!item || item.id == null) {
        merged.push(item);
        continue;
      }
      const id = String(item.id);
      const kind = mediaKind(item);
      const candidates = indexesById.get(id) || [];
      const matchingIndex = candidates.find(index => {
        const existingKind = mediaKind(merged[index]);
        return !kind || !existingKind || kind === existingKind;
      });
      if (matchingIndex != null) {
        fillMissing(merged[matchingIndex], item);
        continue;
      }
      const index = merged.push({ ...item }) - 1;
      indexesById.set(id, [...candidates, index]);
    }
  }
  return merged;
}

export async function fetchHomeSectionPage(sectionId, pageNumber, deps) {
  const { apiBases, fetchJson, pageSize, extractSectionItems } = deps;
  const path = "/home/section/" + encodeURIComponent(sectionId) +
    "/more?page_size=" + pageSize + "&page_number=" + pageNumber;
  let lastError;
  const pages = [];
  for (const base of apiBases) {
    try {
      const data = await fetchJson(base + path);
      pages.push({
        items: extractSectionItems(data),
        currentPage: Number(data.pagination?.current_page) || pageNumber,
        totalPages: Number(data.pagination?.total_pages) || 0,
        pageSize: Number(data.pagination?.page_size || data.pagination?.per_page || data.pagination?.limit) || extractSectionItems(data).length
      });
    } catch (error) { lastError = error; }
  }
  if (!pages.length) throw lastError || new Error("CinemaBox home section pagination unavailable");
  return {
    items: mergeHostItems(pages.map(page => page.items)),
    currentPage: Math.max(...pages.map(page => page.currentPage)),
    // A host with unknown pagination may still have later pages. Do not let
    // another host's smaller total_pages prematurely terminate the merged feed.
    totalPages: pages.every(page => page.totalPages > 0)
      ? Math.max(...pages.map(page => page.totalPages)) : 0,
    pageSize: Math.max(0, ...pages.map(page => page.pageSize || page.items.length))
  };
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
  const pages = [];
  for (const base of apiBases) {
    try {
      const data = await fetchJson(base + path);
      pages.push({
        items: Array.isArray(data.results) ? data.results : [],
        currentPage: Number(data.pagination?.current_page) || pageNumber,
        totalPages: Number(data.pagination?.total_pages) || 0,
        pageSize: Number(data.pagination?.page_size || data.pagination?.per_page || data.pagination?.limit) || (Array.isArray(data.results) ? data.results.length : 0),
        info: data.info || null
      });
    } catch (error) { lastError = error; }
  }
  if (!pages.length) throw lastError || new Error("CinemaBox source catalog unavailable");
  return {
    items: mergeHostItems(pages.map(page => page.items)),
    currentPage: Math.max(...pages.map(page => page.currentPage)),
    // Only trust total_pages when both hosts provide it. Otherwise keep
    // scanning until the merged response is empty or pagination is confirmed.
    totalPages: pages.every(page => page.totalPages > 0)
      ? Math.max(...pages.map(page => page.totalPages)) : 0,
    pageSize: Math.max(0, ...pages.map(page => page.pageSize || page.items.length)),
    info: pages.find(page => page.info)?.info || null
  };
}

export async function buildPagedSourceCatalog(requestUrl, catalog, extras, deps) {
  const {
    pageSize, sourcePageSize = 25, fetchPage, readShelfState, writeShelfStateForNextPage,
    mapLimit, mapHomeItem, sortByReleaseYearDesc
  } = deps;
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  const selectedSearch = String(extras.search || "").trim();
  const normalizedSearch = selectedSearch.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const cacheCatalogId = catalog.id + ":" + normalizedSearch + ":" +
    String(extras.genre || "").trim().toLowerCase();
  // These shelves need cross-page reconciliation (mixed types or duplicate enrichment).
  const continuationCategoryIds = new Set(["39", "41", "42", "43", "44", "45", "46", "47"]);
  const canUseStatelessOffset = catalog.source === "search" ||
    (catalog.source === "category" && !continuationCategoryIds.has(String(catalog.categoryId)));
  const sourceKey = catalog.source + ":" + String(
    catalog.categoryId ?? catalog.genreId ?? catalog.collectionId
  );
  // Type-specific source feeds can translate Nuvio's numeric skip directly
  // into CinemaBox page numbers. This path does not depend on Cloudflare cache.
  // Mixed categories stay on the continuation path because CinemaBox paginates
  // both media types together before this addon filters the requested type.
  if (canUseStatelessOffset) {
    const directResult = await (async () => {
    let firstPage = null;
    let nextPage = 1;
    let remainingSkip = skip;
    if (skip > 0) {
      firstPage = await fetchPage(catalog, 1, extras);
      if (!firstPage.items.length) return { metas: [] };
      const effectivePageSize = Number(firstPage.pageSize) ||
        firstPage.items.length || sourcePageSize;
      if (Number.isInteger(effectivePageSize) && effectivePageSize > 0 &&
          skip % effectivePageSize === 0 &&
          !firstPage.items.some(item => !matchesMediaType(item, catalog.type))) {
        const probeMetas = await mapLimit(firstPage.items, 6, item =>
          mapHomeItem(item, catalog, "", item, requestUrl));
        if (!probeMetas.some(meta => !meta)) {
          nextPage = Math.floor(skip / effectivePageSize) + 1;
          firstPage = null;
          remainingSkip = 0;
        }
      }
    }
    const directMetas = [];
    const seenSource = new Set();
    const seenMeta = new Set();
    let scanned = 0;
    let done = false;
    while (directMetas.length < pageSize && !done && scanned < 20) {
      const page = firstPage || await fetchPage(catalog, nextPage, extras);
      firstPage = null;
      nextPage++;
      scanned++;
      if (!page.items.length) { done = true; break; }
      if (page.items.some(item => !matchesMediaType(item, catalog.type))) return null;
      const candidates = page.items.filter(item => {
        if (!item || item.id == null || seenSource.has(String(item.id))) return false;
        seenSource.add(String(item.id));
        if (catalog.source !== "search" && normalizedSearch) {
          const searchable = [item.title, item.name, item.original_title, item.original_name]
            .filter(Boolean).join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ");
          if (!searchable.includes(normalizedSearch)) return false;
        }
        return true;
      });
      const mapped = await mapLimit(candidates, 6, item =>
        mapHomeItem(item, catalog, "", item, requestUrl));
      if (mapped.some(meta => !meta)) return null;
      for (const meta of mapped) {
        if (!meta || !meta.id || seenMeta.has(String(meta.id))) continue;
        seenMeta.add(String(meta.id));
        directMetas.push(meta);
      }
      if (remainingSkip > 0) {
        const consumed = Math.min(remainingSkip, directMetas.length);
        if (consumed > 0) {
          directMetas.splice(0, consumed);
          remainingSkip -= consumed;
        }
      }
      if (page.totalPages > 0 && page.currentPage >= page.totalPages) done = true;
    }
    if (remainingSkip > 0) return null;
    return { metas: directMetas.slice(0, pageSize) };
    })();
    if (directResult) return directResult;
  }

  // Nuvio's skip remains the public cursor. Edge cache is only an optimization:
  // if it is evicted, reconstruct from the canonical skip offset below.
  let state = await readShelfState(requestUrl, cacheCatalogId, skip);
  const hasMatchingContinuation = Boolean(state && state.sourceKey === sourceKey);
  if (!hasMatchingContinuation) {
    state = { sourceKey, nextPage: 1, buffer: [], seenSourceIds: [], seenMetaIds: [], done: false };
  }
  state.buffer = Array.isArray(state.buffer) ? state.buffer : [];
  state.bufferSourceIds = Array.isArray(state.bufferSourceIds) ? state.bufferSourceIds : [];
  while (state.bufferSourceIds.length < state.buffer.length) state.bufferSourceIds.push(null);
  state.seenSourceIds = Array.isArray(state.seenSourceIds) ? state.seenSourceIds : [];
  state.seenMetaIds = Array.isArray(state.seenMetaIds) ? state.seenMetaIds : [];
  const seen = new Set(state.seenSourceIds.map(String));
  const seenMeta = new Set(state.seenMetaIds.map(String));

  const scanNextSourcePage = async () => {
    const page = await fetchPage(catalog, state.nextPage, extras);
    state.nextPage++;
    if (!page.items.length) {
      state.done = true;
      return;
    }
    const candidates = [];
    const bufferedIndexes = new Map();
    for (let index = 0; index < state.bufferSourceIds.length; index++) {
      const sourceId = state.bufferSourceIds[index];
      if (sourceId != null) bufferedIndexes.set(String(sourceId), index);
    }
    const enrichments = [];
    for (const item of page.items) {
      if (!item || item.id == null || !matchesMediaType(item, catalog.type)) continue;
      if (normalizedSearch && catalog.source !== "search") {
        const searchable = [item.title, item.name, item.original_title, item.original_name]
          .filter(Boolean).join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ");
        if (!searchable.includes(normalizedSearch)) continue;
      }
      const sourceId = String(item.id);
      if (seen.has(sourceId)) {
        const bufferedIndex = bufferedIndexes.get(sourceId);
        if (bufferedIndex != null) enrichments.push({ item, sourceId, bufferedIndex });
        continue;
      }
      seen.add(sourceId);
      candidates.push({ item, sourceId });
    }
    // CinemaBox's native search endpoint has already applied the selected
    // genre. Catalog cards omit genre metadata, so do not filter them locally.
    const mappedCandidates = await mapLimit(candidates, 6, entry =>
      mapHomeItem(entry.item, catalog, "", entry.item, requestUrl));
    const fillMissingMeta = (target, source) => {
      for (const [key, value] of Object.entries(source || {})) {
        if (target[key] == null || target[key] === "" ||
            (Array.isArray(target[key]) && target[key].length === 0)) {
          if (value != null && value !== "" &&
              !(Array.isArray(value) && value.length === 0)) target[key] = value;
        }
      }
      return target;
    };
    const mappedEnrichments = await mapLimit(enrichments, 6, entry =>
      mapHomeItem(entry.item, catalog, "", entry.item, requestUrl));
    for (let index = 0; index < mappedEnrichments.length; index++) {
      const meta = mappedEnrichments[index];
      const target = state.buffer[enrichments[index].bufferedIndex];
      if (meta && target && meta.id === target.id) fillMissingMeta(target, meta);
    }
    for (let index = 0; index < mappedCandidates.length; index++) {
      const meta = mappedCandidates[index];
      const sourceId = candidates[index].sourceId;
      if (!meta || !meta.id || seenMeta.has(String(meta.id))) continue;
      seenMeta.add(String(meta.id));
      state.buffer.push(meta);
      state.bufferSourceIds.push(sourceId);
    }
    // Match Nuvio's skip pagination: a short page is not necessarily the end.
    // CinemaBox may cap page_size below the requested value; only an empty page
    // (handled above) or an explicit total_pages value can end this source.
    if (page.totalPages > 0 && page.currentPage >= page.totalPages) {
      state.done = true;
    }
  };

  // Nuvio sends skip as the number of metas returned by the previous request.
  // Reconstruct only when the optional edge continuation is unavailable.
  let scannedPages = 0;
  if (!hasMatchingContinuation && skip > 0) {
    let remainingToSkip = skip;
    while (remainingToSkip > 0 && !state.done && scannedPages < 20) {
      await scanNextSourcePage();
      scannedPages++;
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

  while (state.buffer.length < pageSize && !state.done && scannedPages < 20) {
    await scanNextSourcePage();
    scannedPages++;
  }
  // A sparse mixed category may need more source pages than one Worker
  // invocation can safely scan. Return the available matching metas and save
  // the continuation; Nuvio advances skip by the actual metas.length.
  const metas = state.buffer.splice(0, pageSize);
  state.bufferSourceIds.splice(0, metas.length);
  state.seenSourceIds = [...seen].slice(-1000);
  state.seenMetaIds = [...seenMeta].slice(-1000);
  await writeShelfStateForNextPage(requestUrl, cacheCatalogId, skip, metas, state);
  return { metas };
}
