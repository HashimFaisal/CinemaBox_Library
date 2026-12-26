// Minimal CinemaBox API client. Every method performs exactly one upstream request
// (except collections, which are bounded by MAX_COLLECTION_PAGES).
// A client is created per incoming request and counts its upstream requests so a
// single invocation never exceeds the Cloudflare subrequest limit.

import * as sharedBreaker from "./breaker.js";
import { API_BASES, UPSTREAM_HEADERS, UPSTREAM_TIMEOUT_MS, MAX_COLLECTION_PAGES, SUBREQUEST_BUDGET } from "./config.js";

export class UpstreamError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
  }
}

export class NotFoundError extends Error {
  constructor(message = "not_found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export class BudgetError extends UpstreamError {
  constructor() {
    super("subrequest_budget_exhausted", 503);
    this.name = "BudgetError";
  }
}

export function createClient({
  fetchImpl = globalThis.fetch,
  bases = API_BASES,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  budget = SUBREQUEST_BUDGET,
  state = { preferred: 0 },
  breaker = sharedBreaker,
} = {}) {
  let used = 0;

  async function requestOnce(base, path, extraHeaders = null) {
    if (used >= budget) throw new BudgetError();
    const circuit = `cbx:${base}`;
    if (!breaker.allow(circuit)) throw new UpstreamError("upstream_circuit_open");
    used++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = extraHeaders ? { ...UPSTREAM_HEADERS, ...extraHeaders } : UPSTREAM_HEADERS;
      const res = await fetchImpl(`${base}/${path}`, { headers, signal: controller.signal });
      // CinemaBox answers 400 {"message":"error"} for unknown show ids.
      if (res.status === 404 || res.status === 400) {
        breaker.success(circuit);
        return { notFound: true };
      }
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) breaker.failure(circuit);
        throw new UpstreamError(`upstream_http_${res.status}`);
      }
      breaker.success(circuit);
      const text = await res.text();
      try {
        return { data: JSON.parse(text) };
      } catch {
        throw new UpstreamError("upstream_invalid_json");
      }
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      breaker.failure(circuit);
      throw new UpstreamError(err?.name === "AbortError" ? "upstream_timeout" : "upstream_unreachable");
    } finally {
      clearTimeout(timer);
    }
  }

  // Identical concurrent reads share one upstream request within this client.
  // This is request coalescing, not a cross-user cache: durable shared snapshots
  // are produced by the separate static build pipeline.
  const inFlight = new Map();

  // Try the preferred base first; fall back to the other base only on failure/404.
  async function get(path, extraHeaders = null) {
    const headerKey = extraHeaders ? JSON.stringify(Object.entries(extraHeaders).sort(([a], [b]) => a.localeCompare(b))) : "";
    const key = `${path}\n${headerKey}`;
    const existing = inFlight.get(key);
    if (existing) return existing;

    const pending = (async () => {
      let lastError = null;
      let sawNotFound = false;
      for (let i = 0; i < bases.length; i++) {
        const index = (state.preferred + i) % bases.length;
        try {
          const result = await requestOnce(bases[index], path, extraHeaders);
          if (result.notFound) {
            sawNotFound = true;
            continue;
          }
          state.preferred = index;
          return result.data;
        } catch (err) {
          if (err instanceof BudgetError) throw err;
          lastError = err;
        }
      }
      if (sawNotFound && !lastError) throw new NotFoundError();
      throw lastError || new NotFoundError();
    })();
    inFlight.set(key, pending);
    try {
      return await pending;
    } finally {
      if (inFlight.get(key) === pending) inFlight.delete(key);
    }
  }

  const qs = (params) =>
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join("&");

  return {
    get,
    remaining: () => Math.max(0, budget - used),
    used: () => used,
    home: () => get("home"),
    sectionPage: (sectionId, page, pageSize) =>
      get(`home/section/${sectionId}/more?${qs({ page_size: pageSize, page_number: page })}`),
    search: ({ q = "", type, categoryId, genre, sort, page, pageSize }) =>
      get(`search?${qs({ page_size: pageSize, page_number: page, q, type, category_id: categoryId, genre, sort })}`),
    collectionPage: (id, page, pageSize) =>
      get(`shows/collections/${id}/more?${qs({ page_size: pageSize, page_number: page })}`),
    async collectionAll(id) {
      const first = await get(`shows/collections/${id}/more?${qs({ page_size: 100, page_number: 1 })}`);
      const firstResults = Array.isArray(first?.results) ? first.results : [];
      const all = [...firstResults];
      const total = Number(first?.pagination?.total_pages);
      if (!firstResults.length || (Number.isFinite(total) && total <= 1)) return all;
      if (Number.isFinite(total)) {
        // The first page tells us the bounded page count: fetch the remaining
        // collection pages together instead of serially waiting on each one.
        const lastPage = Math.min(MAX_COLLECTION_PAGES, Math.max(1, total));
        const rest = await Promise.all(Array.from({ length: lastPage - 1 }, (_, i) =>
          get(`shows/collections/${id}/more?${qs({ page_size: 100, page_number: i + 2 })}`),
        ));
        for (const data of rest) {
          const results = Array.isArray(data?.results) ? data.results : [];
          if (!results.length) break;
          all.push(...results);
        }
        return all;
      }
      // Older responses without pagination metadata retain safe sequential
      // stop-on-empty behavior.
      for (let page = 2; page <= MAX_COLLECTION_PAGES; page++) {
        const data = await get(`shows/collections/${id}/more?${qs({ page_size: 100, page_number: page })}`);
        const results = Array.isArray(data?.results) ? data.results : [];
        if (!results.length) break;
        all.push(...results);
      }
      return all;
    },
    details: (showId) => get(`shows/shows/dynamic/${showId}`),
    // CinemaBox caches show responses per primary language code and the cached copy
    // has no cast section; only an uncached response includes it (the content is
    // Arabic for every language). An ISO 639 private-use code (qaa-qtz) gives an
    // uncached response.
    detailsUncached: (showId, random = Math.random) => {
      const letters = "abcdefghijklmnopqrst";
      const code = `q${letters[Math.floor(random() * 20)]}${"abcdefghijklmnopqrstuvwxyz"[Math.floor(random() * 26)]}`;
      return get(`shows/shows/dynamic/${showId}`, { "Accept-Language": `${code}, ar;q=0.9` });
    },
    // Answers with the requested season only when it belongs to the show; any other
    // id falls back to the show's current season.
    detailsSeason: (showId, seasonId) => get(`shows/shows/dynamic/${showId}?${qs({ season_id: seasonId })}`),
    seasonPlayer: (seasonId) => get(`shows/seasons/player/${seasonId}`),
  };
}
