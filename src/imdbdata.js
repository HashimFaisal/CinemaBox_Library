// Official IMDb ratings (3.12.0). scripts/build-ratings.mjs turns IMDb's daily
// dataset title.ratings.tsv.gz (https://datasets.imdbws.com, non-commercial
// use) into static shards, deployed with the site and read here through the
// Pages ASSETS binding: no Worker request, no KV / D1 read, no OMDb quota.
//
//   /imr/{n}.json   { "<tt number>": [rating x10, votes], ... }  n = number % IMR_SHARDS
//   /imr/info.json  { day, rows, minVotes, shards }
//
// Same idea as AIOMetadata's in-memory ratings table, kept as files instead
// of process memory (a Worker isolate has no long-lived process).

export const IMR_SHARDS = 1024;
export const IMR_MIN_VOTES = 5;
const TTL_MS = 60 * 60 * 1000;
const MAX_CACHED = 48;

export const imrShard = (num) => Number(num) % IMR_SHARDS;

// "tt0111161" -> 111161 | null
export function ttNumber(tt) {
  const m = /^tt(\d{5,10})$/.exec(String(tt || ""));
  return m ? Number(m[1]) : null;
}

// One TSV line "tt0111161\t9.3\t2950000" -> [111161, 93, 2950000] | null.
export function parseRatingLine(line, minVotes = IMR_MIN_VOTES) {
  const [tt, avg, votes] = String(line).split("\t");
  const num = ttNumber(tt);
  const r = Number(avg);
  const v = Number(votes);
  if (num === null || !(r > 0 && r <= 10) || !Number.isInteger(v) || v < minVotes) return null;
  return [num, Math.round(r * 10), v];
}

// Entry [93, 2950000] -> { value: 9.3, votes: 2950000 } | null.
export function ratingOf(entry) {
  if (!Array.isArray(entry)) return null;
  const value = Number(entry[0]) / 10;
  const votes = Number(entry[1]);
  if (!(value > 0 && value <= 10) || !(votes > 0)) return null;
  return { value, votes, source: "imdb" };
}

let assets = null;
const cache = new Map();

export function useRatingAssets(binding) {
  if (binding && typeof binding.fetch === "function") assets = binding;
}

export function clearRatingCache() {
  cache.clear();
}

function shard(n, now) {
  const hit = cache.get(n);
  if (hit && now - hit.at < TTL_MS) return hit.data;
  const data = assets
    .fetch(new Request(`https://assets.local/imr/${n}.json`))
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
  cache.set(n, { at: now, data });
  return data;
}

// "tt0111161" -> { value, votes, source } | null (not rated, or no data).
export async function imdbDatasetRating(tt, { now = Date.now() } = {}) {
  const num = ttNumber(tt);
  if (num === null || !assets) return null;
  const table = await shard(imrShard(num), now);
  return table && typeof table === "object" ? ratingOf(table[num]) : null;
}

// The record with its IMDb rating replaced by the dataset's (fresher than an
// OMDb value stored weeks ago). The record itself is not changed.
export function withDatasetRating(record, rating) {
  if (!rating || !record || record.none) return record;
  return { ...record, ratings: { ...(record.ratings || {}), imdb: { value: rating.value, votes: rating.votes } } };
}
