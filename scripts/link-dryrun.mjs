// Read-only: runs the current linker (src/linker.js) on CinemaBox titles and
// prints the facts, the TMDB candidates and the verdict. Nothing is stored.
// Usage: TMDB_API_KEY=... node scripts/link-dryrun.mjs m:31976 s:20431 ...
import { createTmdb, tmdbCredentials } from "../src/tmdb.js";
import { cbxFacts, linkTitle, titlePlan, titleVariants } from "../src/linker.js";
import { castFromDetails } from "../src/enrich.js";

const tmdb = createTmdb({ credentials: tmdbCredentials(process.env), budget: 100000 });
const base = "https://pucinema.albox.co/api/v4";
const ids = process.argv.slice(2).flatMap((a) => a.split(/[\s,]+/)).filter(Boolean);

for (const spec of ids) {
  const [t, n] = spec.split(":");
  const type = t === "m" ? "movie" : "series";
  const kind = type === "movie" ? "movie" : "tv";
  try {
    const details = await (await fetch(`${base}/shows/shows/dynamic/${n}`)).json();
    const facts = cbxFacts(details, type, castFromDetails(details));
    const plan = titlePlan(facts.title);
    const seen = new Map();
    for (const { q, lang } of plan.searches) {
      const r = await tmdb.search(kind, q, lang).catch(() => null);
      for (const x of r?.results || []) if (!seen.has(x.id)) seen.set(x.id, { id: x.id, t: x.title || x.name, o: x.original_title || x.original_name, d: x.release_date || x.first_air_date, m: Boolean(plan.match(new Set([x.title, x.name, x.original_title, x.original_name].flatMap((v) => titleVariants(v))))) });
    }
    const verdict = await linkTitle(tmdb, facts).catch((e) => ({ error: String(e) }));
    console.log(JSON.stringify({
      cbx: spec, title: facts.title, year: facts.year, runtime: facts.runtime, cast: facts.cast.slice(0, 4), castN: facts.cast.length,
      seasons: details?.post_info?.season_number ?? null,
      searches: plan.searches.map((s) => `${s.lang}:${s.q}`),
      candidates: [...seen.values()].slice(0, 6),
      verdict: verdict.none ? verdict.reason : verdict.error || `${verdict.tmdbId} ${verdict.method}`,
    }));
  } catch (e) {
    console.log(JSON.stringify({ cbx: spec, error: String(e) }));
  }
}
