// Catalog resolution. Each catalog request performs a single upstream request
// (collections: at most MAX_COLLECTION_PAGES small requests).

import { HOME_CATALOGS, DISCOVER_CATALOGS, DISCOVER_OPTIONS, SEARCH_CATALOGS, PAGE_SIZE } from "./config.js";
import { toCatalogItems, upstreamType } from "./mappers.js";

const homeById = new Map(HOME_CATALOGS.map((c) => [c.id, c]));
const discoverById = new Map(DISCOVER_CATALOGS.map((c) => [c.id, c]));
const searchById = new Map(SEARCH_CATALOGS.map((c) => [c.id, c]));

export function findCatalog(type, id) {
  for (const [kind, map] of [["home", homeById], ["discover", discoverById], ["search", searchById]]) {
    const def = map.get(id);
    if (def && def.type === type) return { kind, def };
  }
  return null;
}

export function parseSkip(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

// Fetch one upstream page that contains `skip` and return the items from `skip` on.
async function pagedSlice(skip, fetchPage) {
  const page = Math.floor(skip / PAGE_SIZE) + 1;
  const offset = skip % PAGE_SIZE;
  const data = await fetchPage(page, PAGE_SIZE);
  const total = Number(data?.pagination?.total_pages);
  if (Number.isFinite(total) && total === 0) return [];
  const results = Array.isArray(data?.results) ? data.results : [];
  return toCatalogItems(results.slice(offset));
}

async function homeCatalog(client, def, skip) {
  if (def.paged) {
    return pagedSlice(skip, (page, size) => client.sectionPage(def.section, page, size));
  }
  if (skip > 0) return [];
  const home = await client.home();
  const sections = Array.isArray(home?.sections) ? home.sections : [];
  const section = sections.find((s) => Number(s?.id) === def.section);
  return toCatalogItems(section?.data);
}

async function discoverCatalog(client, def, genre, skip) {
  const options = DISCOVER_OPTIONS[def.type];
  // Nuvio sends the first option when the user has not chosen one.
  const option = genre ? options.find((o) => o.label === genre) : options[0];
  if (!option) return [];
  const type = upstreamType(def.type);

  if (option.kind === "collection") {
    const all = toCatalogItems(await client.collectionAll(option.value)).filter((m) => m.type === def.type);
    return all.slice(skip, skip + PAGE_SIZE);
  }

  const params = { type, sort: "release_date" };
  if (option.kind === "sort") params.sort = option.value;
  if (option.kind === "category") params.categoryId = option.value;
  if (option.kind === "genre") params.genre = option.value;
  const items = await pagedSlice(skip, (page, pageSize) => client.search({ ...params, page, pageSize }));
  return items.filter((m) => m.type === def.type);
}

async function searchCatalog(client, def, query, skip) {
  const q = String(query || "").trim();
  if (!q) return [];
  const type = upstreamType(def.type);
  const items = await pagedSlice(skip, (page, pageSize) => client.search({ q, type, page, pageSize }));
  return items.filter((m) => m.type === def.type);
}

export async function resolveCatalog(client, type, id, extra = {}) {
  const found = findCatalog(type, id);
  if (!found) return null;
  const skip = parseSkip(extra.skip);
  const { kind, def } = found;
  let metas;
  if (kind === "home") metas = await homeCatalog(client, def, skip);
  else if (kind === "discover") metas = await discoverCatalog(client, def, extra.genre, skip);
  else metas = await searchCatalog(client, def, extra.search, skip);
  return { kind, metas };
}
