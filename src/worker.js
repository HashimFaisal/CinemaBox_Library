const API_BASES = ["https://pucinema.albox.co/api/v4", "https://cinema.albox.co/api/v4"];
const CINEMETA = "https://v3-cinemeta.strem.io";
const PAGE_SIZE = 20;
const SOURCE_PAGE_SIZE = 10;
const SOURCE_PAGES_PER_REQUEST = 2;
const MANIFEST = {
  id: "tv.hashimfaisal.cinemabox.library",
  version: "0.1.1",
  name: "CinemaBox Library",
  description: "Catalog of titles listed by CinemaBox, matched to IMDb IDs.",
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  resources: [
    { name: "catalog", types: ["movie", "series"], idPrefixes: ["tt"] },
    { name: "meta", types: ["movie", "series"], idPrefixes: ["tt"] }
  ],
  catalogs: [
    { type: "movie", id: "cinemabox-movies", name: "CinemaBox Movies", pageSize: PAGE_SIZE,
      extra: [{ name: "search" }, { name: "skip" }] },
    { type: "series", id: "cinemabox-series", name: "CinemaBox Series", pageSize: PAGE_SIZE,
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
  const accepted = type === "movie" ? ["MOVIE", "FILM"] : ["TV", "SERIES", "SHOW"];
  const sourceType = type === "movie" ? "MOVIE" : "SERIES";
  const path = "/search?page_size=" + SOURCE_PAGE_SIZE + "&page_number=" + page + "&term=" + encodeURIComponent(term) + "&type=" + sourceType;
  let lastError;
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path);
      return (Array.isArray(data.results) ? data.results : []).filter(item =>
        item && item.id != null && accepted.includes(String(item.type || "").toUpperCase()));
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
    const rows = await cinemaBoxSearch(type, term, nextPage);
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
    if (rows.length < SOURCE_PAGE_SIZE) done = true;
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
      const expected = type === "movie" ? "cinemabox-movies" : "cinemabox-series";
      if (!["movie", "series"].includes(type) || id !== expected) return json({ metas: [] });
      const extras = parseExtras(parts.slice(3).join("/").replace(/\.json$/i, ""));
      return cachedResponse(request, async () => {
        try { return json(await buildCatalog(request.url, type, extras)); }
        catch (_) { return json({ metas: [] }, 200, { "cache-control": "no-store" }); }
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
