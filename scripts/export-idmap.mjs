// Pure validation/sharding helpers for verified IMDb/TMDB-to-CinemaBox links.
// Static ID-map publishing is not used by the direct API library.
export const IDMAP_VERSION = 1;
export const SHARDS = 100;

export function shardOf(id) {
  const digits = String(id).replace(/\D/g, "");
  if (!digits) return null;
  return String(Number(digits.slice(-2)) % SHARDS).padStart(2, "0");
}

export function rowsOf(json) {
  if (Array.isArray(json) && json.every((r) => r && Array.isArray(r.results))) return json.flatMap((r) => r.results);
  if (Array.isArray(json)) return json;
  if (json && Array.isArray(json.results)) return json.results;
  throw new Error("unrecognised claims input");
}

export function buildIdMap(rows) {
  const files = new Map();
  const counts = { imdb: 0, "tmdb:movie": 0, "tmdb:tv": 0, skipped: 0 };
  const put = (path, key, value) => {
    if (!files.has(path)) files.set(path, {});
    files.get(path)[key] = value;
  };
  for (const r of rows) {
    const cbx = Number(r.cbx);
    const rank = Number(r.dubbed) || 0;
    const ext = String(r.ext ?? "").trim();
    const type = r.type === "movie" || r.type === "series" ? r.type : null;
    if (!(cbx > 0) || !type || !ext) { counts.skipped++; continue; }
    if (r.scheme === "imdb" && /^tt\d+$/.test(ext)) {
      put(`imdb/${shardOf(ext)}.json`, ext, [cbx, type, rank]);
    } else if ((r.scheme === "tmdb:movie" || r.scheme === "tmdb:tv") && /^\d+$/.test(ext)) {
      if ((r.scheme === "tmdb:movie") !== (type === "movie")) { counts.skipped++; continue; }
      put(`tmdb/${r.scheme.slice(5)}/${shardOf(ext)}.json`, ext, [cbx, rank]);
    } else { counts.skipped++; continue; }
    counts[r.scheme]++;
  }
  for (const dir of ["imdb", "tmdb/movie", "tmdb/tv"]) {
    for (let i = 0; i < SHARDS; i++) {
      const path = `${dir}/${String(i).padStart(2, "0")}.json`;
      if (!files.has(path)) files.set(path, {});
    }
  }
  return { files, counts };
}
