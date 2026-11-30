// Optional OMDb client (https://www.omdbapi.com). OMDb republishes IMDb data
// under its own license (free key: 1000 requests/day). It is used only for what
// TMDB does not provide: IMDb vote count, domestic (US & Canada) box office and
// the awards summary. Enabled with the OMDB_API_KEY environment variable.

import { ENRICH } from "./config.js";

export function createOmdb({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = ENRICH.omdbTimeoutMs } = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key) return null;
  return {
    async byImdb(imdbId) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(`https://www.omdbapi.com/?i=${encodeURIComponent(imdbId)}&apikey=${encodeURIComponent(key)}`, {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const data = await res.json();
        return data && data.Response === "True" ? data : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

// "$858,373,000" -> 858373000 ; "N/A" -> null
export function parseMoney(value) {
  if (typeof value !== "string") return null;
  const digits = value.replace(/[^0-9]/g, "");
  if (!digits || !/\d/.test(value) || /N\/A/i.test(value)) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// "1,234,567" -> 1234567
export function parseCount(value) {
  if (typeof value !== "string" || /N\/A/i.test(value)) return null;
  const n = Number(value.replace(/[^0-9]/g, ""));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function parseRating(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= 10 ? n : null;
}

// Fields taken from an OMDb record. Values missing on OMDb stay null.
export function omdbFacts(record) {
  if (!record) return null;
  const awards = typeof record.Awards === "string" && !/^N\/A$/i.test(record.Awards.trim()) ? record.Awards.trim() : null;
  return {
    imdbRating: parseRating(record.imdbRating),
    imdbVotes: parseCount(record.imdbVotes),
    domestic: parseMoney(record.BoxOffice),
    awards,
  };
}
