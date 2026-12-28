// Exclusive sections (3.49.0): Arabic, Turkish, Indian, anime and cartoon
// titles are shown in their own rows only, never in the general rows
// (latest, newly added, popular, trending, top rated, the foreign genre
// rows, tonight's pick and the Discover genres and years).
//
// The titles of those rows are listed once per deploy by
// scripts/build-exclusive.mjs into public/ex/exclusive.json
// ({ built, keys: ["m123", "s456", ...] }) and read through ASSETS, so the
// rule costs no extra upstream request or external storage read.
//
// Left alone: the exclusive rows themselves (an Arabic cartoon stays in both
// rows), every other CinemaBox category row (documentaries, plays, TV shows),
// the streaming-service rows (Shahid and OSN are mostly Arabic), collections,
// search, similar titles, My List and TMDB lists.
import { discoverOptions, hiddenSources, HOME_CATALOGS, STREAMING_KEYS } from "./config.js";
import { loadAsset } from "./providers.js";

export const EXCLUSIVE_ROWS = new Set([
  "cbx-series-arabic", "cbx-ramadan", "cbx-movies-arabic",
  "cbx-series-turkish", "cbx-movies-turkish",
  "cbx-movies-indian", "cbx-series-indian",
  "cbx-anime", "cbx-anime-movies",
  "cbx-cartoon", "cbx-movies-animation", "cbx-movies-dubbed",
]);
export const EXCLUSIVE_ASSET = "ex/exclusive";

// CinemaBox lists of the exclusive rows: [{ type, params: { categoryId } }].
export function exclusiveSources() {
  const seen = new Set();
  const out = [];
  for (const def of HOME_CATALOGS) {
    if (!EXCLUSIVE_ROWS.has(def.id)) continue;
    for (const s of hiddenSources(def)) {
      if (!s.type || !s.params?.categoryId) continue;
      const k = `${s.type}:${s.params.categoryId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ type: s.type, params: { categoryId: s.params.categoryId } });
    }
  }
  return out;
}

const own = (o) => (o?.kind === "list" && o.params?.categoryId) || o?.kind === "collection" || (o?.kind === "provider" && STREAMING_KEYS.has(o.key));

// Does the rule apply to this catalog request? found: catalogs.js findCatalog.
export function exclusiveApplies(found, extra = {}) {
  if (!found?.def) return false;
  const { kind, def } = found;
  if (String(extra.search || "").trim()) return false;
  if (kind === "home") {
    if (EXCLUSIVE_ROWS.has(def.id)) return false;
    if (def.kind === "mixed") return !(def.sources || []).some((s) => s.params?.categoryId);
    return !own(def);
  }
  if (kind === "discover") {
    if (!extra.genre) return true;
    const option = discoverOptions(def.id).find((o) => o.label === extra.genre);
    return !option || !own(option);
  }
  return false;
}

let memo = null;
const TTL_MS = 10 * 60 * 1000;
// Set of "m123" / "s456", null when the file is missing (rule off).
export async function exclusiveTitles() {
  const now = Date.now();
  if (memo && now - memo.at < TTL_MS) return memo.set;
  const data = await loadAsset(EXCLUSIVE_ASSET).catch(() => null);
  const set = Array.isArray(data?.keys) && data.keys.length ? new Set(data.keys) : null;
  // A failed read keeps the last good copy.
  if (set || !memo) memo = { at: now, set };
  else memo.at = now;
  return memo.set;
}
export function clearExclusiveCache() { memo = null; }

// Both sets without copying them (a copy of thousands of ids per request
// would cost CPU time on every page).
export function unionExclude(a, b) {
  if (!b || !b.size) return a;
  if (!a || !a.size) return b;
  const out = { size: a.size + b.size, has: (k) => a.has(k) || b.has(k) };
  if (a.incomplete) out.incomplete = true;
  return out;
}
