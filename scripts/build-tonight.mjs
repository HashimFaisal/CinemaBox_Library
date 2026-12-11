// Builds public/pv/tonight.json (3.29.0, src/tonight.js): the pool of
// "ماذا أشاهد الليلة؟". The library's best-rated titles on IMDb (public/imr/,
// weighted as scripts/build-toprated.mjs, with fewer votes so more titles
// fit), each with what picking needs from its enrichment record: Arabic name,
// genres, length, episodes, age rating, content warnings, poster.
//
// D1 queries through the Cloudflare API (no Worker request): the IMDb claims,
// then the records in batches. Runs after "Top rated rows" in deploy.yml.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ratingAge, warningTags } from "../src/highlights.js";
import { unpackRecord } from "../src/records.js";
import { allowedTitle, genreKeys, TONIGHT_KEY } from "../src/tonight.js";
import { cf, DB_NAME } from "./build-providers.mjs";
import { ratingsReader, weighted } from "./build-toprated.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "pv");

export const POOL_MIN_VOTES = { movie: 5000, series: 3000 };
export const POOL_MAX = { movie: 2500, series: 1200 };
const BATCH = 40;
const TMDB_IMG = "https://image.tmdb.org/t/p/w500";

// claims + ratings -> best titles of each type [{ type, cbx, score, rating }]
export function poolCandidates(claims, ratingFor) {
  const out = [];
  for (const type of ["movie", "series"]) {
    const m = POOL_MIN_VOTES[type];
    const best = new Map();
    for (const c of claims) {
      if (c.type !== type) continue;
      const r = ratingFor(c.ext);
      const cbx = Number(c.cbx);
      if (!r || r.votes < m || !(cbx > 0)) continue;
      const score = weighted(r.value, r.votes, m);
      if (!best.has(cbx) || best.get(cbx).score < score) best.set(cbx, { type, cbx, score, rating: r });
    }
    out.push(...[...best.values()].sort((a, b) => b.score - a.score || a.cbx - b.cbx).slice(0, POOL_MAX[type]));
  }
  return out;
}

// enrichment record + candidate -> pool item (tonight.js) | null
export function poolItem(rec, cand) {
  if (!rec || rec.none) return null;
  const g = genreKeys(rec.genres);
  const r = Number(rec.runtime) || 0;
  if (!g.length || !r) return null;
  const poster = typeof rec.poster === "string" ? rec.poster : null;
  const item = {
    t: cand.type === "series" ? "s" : "m",
    c: cand.cbx,
    n: rec.titles?.ar || rec.titles?.en || null,
    en: rec.titles?.en && rec.titles.en !== rec.titles?.ar ? rec.titles.en : undefined,
    y: rec.year || undefined,
    g,
    l: rec.originalLanguageCode ? String(rec.originalLanguageCode).toLowerCase() : undefined,
    r,
    e: cand.type === "series" ? Number(rec.numberOfEpisodes) || undefined : undefined,
    a: ratingAge(rec.certification),
    w: warningTags(rec.keywords).length ? 1 : 0,
    i: cand.rating.value,
    v: cand.rating.votes,
    q: Math.round(cand.score * 100) / 100,
    p: poster && poster.startsWith(TMDB_IMG) ? poster.slice(TMDB_IMG.length) : poster || undefined,
  };
  // Foreign titles only (tonight.js allowedTitle): the pool stays small.
  if (!item.n || !allowedTitle(item)) return null;
  return item;
}

async function main() {
  const dbs = await cf(`/d1/database?name=${DB_NAME}`);
  const db = (dbs || []).find((d) => d.name === DB_NAME);
  if (!db) throw new Error("D1 registry not found");
  const query = async (sql) => (await cf(`/d1/database/${db.uuid}/query`, { method: "POST", body: JSON.stringify({ sql }) }))?.[0]?.results || [];
  const claims = await query("SELECT ext, cbx, type FROM claims WHERE scheme = 'imdb'");
  const cands = poolCandidates(claims, ratingsReader());
  const items = [];
  for (const type of ["movie", "series"]) {
    const list = cands.filter((c) => c.type === type);
    for (let i = 0; i < list.length; i += BATCH) {
      const part = list.slice(i, i + BATCH);
      const byCbx = new Map(part.map((c) => [c.cbx, c]));
      const ids = part.map((c) => Number(c.cbx)).filter((n) => Number.isInteger(n) && n > 0).join(",");
      let rows = [];
      try {
        rows = await query(`SELECT cbx, data FROM enrich_records WHERE type = '${type}' AND none = 0 AND cbx IN (${ids})`);
      } catch (e) {
        console.warn(`tonight: batch skipped (${e.message})`);
        continue;
      }
      for (const row of rows) {
        const it = poolItem(await unpackRecord(row.data), byCbx.get(Number(row.cbx)));
        if (it) items.push(it);
      }
    }
  }
  if (items.length < 100) throw new Error(`only ${items.length} titles`);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${TONIGHT_KEY}.json`), JSON.stringify({ built: new Date().toISOString(), items }));
  const movies = items.filter((x) => x.t === "m").length;
  console.log(`tonight: ${cands.length} candidates; ${movies} movies, ${items.length - movies} series`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => console.warn(`tonight skipped: ${e.message}`));
}
