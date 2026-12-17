// Minimal TMDB (The Movie Database) API v3 client used by the metadata
// enrichment layer. Every method performs exactly one request. A client is
// created per invocation and counts its requests (Cloudflare subrequest limit).
//
// Authentication (Cloudflare Pages environment variables / secrets):
//   TMDB_API_KEY        v3 API key  (sent as ?api_key=)
//   TMDB_ACCESS_TOKEN   v4 read access token (sent as Authorization: Bearer)
// Without either the enrichment layer is disabled and the addon behaves exactly
// like before.
//
// This product uses the TMDB API but is not endorsed or certified by TMDB.

import { ENRICH } from "./config.js";
import * as sharedBreaker from "./breaker.js";

export const TMDB_BASE = "https://api.themoviedb.org/3";
export const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/";

const IMAGE_LANGUAGES = "ar,en,null";
// Trailers in Arabic or English (and without a language), same request.
const VIDEO_LANGUAGES = "ar,en,null";

export class TmdbError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = "TmdbError";
    this.status = status;
  }
}

export function tmdbCredentials(env = {}) {
  const apiKey = typeof env?.TMDB_API_KEY === "string" ? env.TMDB_API_KEY.trim() : "";
  const token = typeof env?.TMDB_ACCESS_TOKEN === "string" ? env.TMDB_ACCESS_TOKEN.trim() : "";
  if (!apiKey && !token) return null;
  return { apiKey, token };
}

// TMDB image URL (w185 profile, w342 poster, w780 backdrop...). null for empty paths.
export function tmdbImage(path, size = "w342") {
  if (typeof path !== "string" || !path.startsWith("/")) return null;
  return `${TMDB_IMAGE_BASE}${size}${path}`;
}

const RETRY_WAIT_MS = 400;
const RETRY_MAX_WAIT_MS = 1500;

export function createTmdb({ credentials, fetchImpl = globalThis.fetch, timeoutMs = ENRICH.tmdbTimeoutMs, budget = ENRICH.tmdbBudget, breaker = sharedBreaker } = {}) {
  if (!credentials) return null;
  let used = 0;

  // One more try after a rate limit (429) or a passing server error (5xx),
  // never after a client error (400/401/403/404/422), as AIOMetadata does.
  // The wait is short and capped: a Worker invocation has little time.
  async function get(path, params = {}) {
    try {
      return await getOnce(path, params);
    } catch (err) {
      if (!(err instanceof TmdbError) || !err.retryable || used >= budget) throw err;
      await new Promise((r) => setTimeout(r, Math.min(RETRY_MAX_WAIT_MS, err.waitMs || RETRY_WAIT_MS)));
      return getOnce(path, params);
    }
  }

  async function getOnce(path, params = {}) {
    if (used >= budget) throw new TmdbError("tmdb_budget_exhausted", 503);
    if (!breaker.allow("tmdb")) throw new TmdbError("tmdb_circuit_open", 503);
    used++;
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") query.set(k, String(v));
    const headers = { Accept: "application/json" };
    if (credentials.apiKey) query.set("api_key", credentials.apiKey);
    else headers.Authorization = `Bearer ${credentials.token}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${TMDB_BASE}/${path}?${query}`, { headers, signal: controller.signal });
      if (res.status === 404) {
        breaker.success("tmdb");
        return null;
      }
      if (res.status === 401) {
        breaker.success("tmdb");
        throw new TmdbError("tmdb_unauthorized", 401);
      }
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) breaker.failure("tmdb");
        else breaker.success("tmdb");
        const err = new TmdbError(`tmdb_http_${res.status}`);
        if (res.status === 429 || res.status >= 500) {
          err.retryable = true;
          const after = Number(res.headers?.get?.("Retry-After"));
          if (Number.isFinite(after) && after > 0) err.waitMs = after * 1000;
        }
        throw err;
      }
      breaker.success("tmdb");
      try {
        return JSON.parse(await res.text());
      } catch {
        throw new TmdbError("tmdb_invalid_json");
      }
    } catch (err) {
      if (err instanceof TmdbError) throw err;
      breaker.failure("tmdb");
      throw new TmdbError(err?.name === "AbortError" ? "tmdb_timeout" : "tmdb_unreachable");
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    get,
    used: () => used,
    remaining: () => Math.max(0, budget - used),
    // kind: "movie" | "tv"
    search: (kind, query, language, page = 1) => get(`search/${kind}`, { query, language, include_adult: "false", page }),
    // images: logos and backdrops (Arabic, English, textless) in the same request.
    movie: (id, language = "ar") =>
      get(`movie/${id}`, { language, append_to_response: "credits,external_ids,translations,images,videos,keywords,release_dates,watch/providers", include_image_language: IMAGE_LANGUAGES, include_video_language: VIDEO_LANGUAGES }),
    tv: (id, language = "ar") =>
      get(`tv/${id}`, { language, append_to_response: "aggregate_credits,external_ids,translations,images,videos,keywords,content_ratings,watch/providers", include_image_language: IMAGE_LANGUAGES, include_video_language: VIDEO_LANGUAGES }),
    tvSeason: (id, season, language = "ar") => get(`tv/${id}/season/${season}`, { language }),
    person: (id, language = "ar") => get(`person/${id}`, { language, append_to_response: "combined_credits,external_ids,translations" }),
    findImdb: (imdbId, language = "ar") => get(`find/${imdbId}`, { external_source: "imdb_id", language }),
    // kind: "movie" | "tv". Credits in one language (linker: Latin names).
    credits: (kind, id, language = "en-US") => get(kind === "tv" ? `tv/${id}/aggregate_credits` : `movie/${id}/credits`, { language }),
    altTitles: (kind, id) => get(`${kind}/${id}/alternative_titles`),
  };
}
