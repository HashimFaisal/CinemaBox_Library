import { tmdbImage } from "./tmdb.js";
import { Resvg } from "@cf-wasm/resvg";

const IMAGE_TIMEOUT_MS = 6000;
const MAX_IMAGE_BYTES = 2_000_000;
const POSTER_FALLBACK_HOSTS = new Set(["wsrv.nl", "image.tmdb.org", "m.media-amazon.com", "btttr.cc", "albox.co"]);

function safeFallbackUrl(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (!POSTER_FALLBACK_HOSTS.has(host) && !host.endsWith(".albox.co")) return null;
    return url.href;
  } catch {
    return null;
  }
}

function xml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
  })[c]);
}

function base64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function imageData(url, fetchImpl) {
  if (!url) return null;
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
      headers: { Accept: "image/avif,image/webp,image/png,image/jpeg" },
    });
    if (!response.ok) return null;
    const type = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp"].includes(type)) return null;
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;
    return `data:${type};base64,${base64(bytes)}`;
  } catch {
    return null;
  }
}

export function svgPoster({ poster, logo, company, rating, votes }) {
  const ratingText = Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : "";
  const voteText = Number.isFinite(votes) && votes > 0 ? `${Math.round(votes).toLocaleString("en-US")} votes` : "";
  const rawCompany = company || "Company details unavailable";
  const companyLine1 = xml(rawCompany.slice(0, 38));
  const companyLine2 = xml(rawCompany.slice(38, 76));
  const ratingMarkup = ratingText
    ? `<g transform="translate(18 18)"><rect width="104" height="42" rx="12" fill="#10141dcc" stroke="#ffffff55"/><path d="M18 12l3.1 6.3 7 .9-5.1 4.9 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5.1-4.9 7-.9z" fill="#fbbf24"/><text x="39" y="28" fill="#fff" font-family="Arial,sans-serif" font-size="20" font-weight="700">${ratingText}</text></g>`
    : "";
  const votesMarkup = voteText
    ? `<text x="18" y="78" fill="#ffffffd9" font-family="Arial,sans-serif" font-size="10">${xml(voteText)}</text>`
    : "";
  const logoMarkup = logo
    ? `<image href="${logo}" xlink:href="${logo}" x="18" y="438" width="112" height="48" preserveAspectRatio="xMidYMid meet"/>`
    : "";
  const nameX = logo ? 142 : 18;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="342" height="513" viewBox="0 0 342 513">
    <defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#080b12" stop-opacity=".18"/><stop offset=".68" stop-color="#080b12" stop-opacity="0"/><stop offset="1" stop-color="#080b12" stop-opacity=".96"/></linearGradient></defs>
    <image href="${poster}" xlink:href="${poster}" width="342" height="513" preserveAspectRatio="xMidYMid slice"/>
    <rect width="342" height="513" fill="url(#shade)"/>
    ${ratingMarkup}${votesMarkup}
    <rect x="0" y="414" width="342" height="99" fill="#080b12" fill-opacity=".78"/>
    <text x="18" y="432" fill="#fbbf24" font-family="Arial,sans-serif" font-size="9" font-weight="700" letter-spacing="1.2">PRODUCTION COMPANY</text>
    ${logoMarkup}
    <text x="${nameX}" y="470" fill="#fff" font-family="Arial,sans-serif" font-size="13" font-weight="700">
      <tspan x="${nameX}" dy="0">${companyLine1}</tspan>
      ${companyLine2 ? `<tspan x="${nameX}" dy="17">${companyLine2}</tspan>` : ""}
    </text>
  </svg>`;
}

async function findTmdbId(tmdb, type, scheme, id) {
  if (scheme === "tmdb") return Number(id);
  const found = await tmdb.findImdb(id, "en-US");
  const rows = type === "movie" ? found?.movie_results : found?.tv_results;
  const candidate = Array.isArray(rows) ? rows[0] : null;
  return Number.isSafeInteger(candidate?.id) ? candidate.id : null;
}

// Generates a single image file with the rating at the top and production
// company identity embedded into the artwork. The title ID must be verified.
export async function renderPosterImage({ tmdb, type, scheme, id, fallbackUrl = null, fallbackRating = null, fetchImpl = globalThis.fetch }) {
  if (!tmdb || !["movie", "series"].includes(type) ||
      !["tmdb", "imdb"].includes(scheme) ||
      (scheme === "tmdb" && !/^\d{1,12}$/.test(id)) ||
      (scheme === "imdb" && !/^tt\d{5,12}$/.test(id))) return null;

  const safeFallback = safeFallbackUrl(fallbackUrl);
  const safeRating = Number(fallbackRating);
  const tmdbId = await findTmdbId(tmdb, type, scheme, id).catch(() => null);
  let details = {};
  if (Number.isSafeInteger(tmdbId) && tmdbId > 0 && tmdb) {
    details = await (type === "movie" ? tmdb.movie(tmdbId, "en-US") : tmdb.tv(tmdbId, "en-US")).catch(() => ({})) || {};
  }

  const companies = Array.isArray(details.production_companies) ? details.production_companies : [];
  const company = companies.find((item) => item?.name) || null;
  const logoUrl = company?.logo_path ? tmdbImage(company.logo_path, "w185") : null;
  const posterUrl = details.poster_path ? tmdbImage(details.poster_path, "w500") : null;
  const [tmdbPoster, logo] = await Promise.all([
    imageData(posterUrl, fetchImpl),
    imageData(logoUrl, fetchImpl),
  ]);
  const poster = tmdbPoster || await imageData(safeFallback, fetchImpl);
  if (!poster) return null;

  const tmdbRating = Number(details.vote_average);
  const svg = svgPoster({
    poster,
    logo,
    company: company?.name || "",
    rating: Number.isFinite(tmdbRating) && tmdbRating > 0 ? tmdbRating : safeRating,
    votes: Number(details.vote_count),
  });
  const renderer = await Resvg.async(svg, { fitTo: { mode: "width", value: 342 } });
  const png = renderer.render().asPng();
  return new Response(png, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
