// Read-only TMDB evidence for linker rules: credit names, alternative titles,
// runtimes and Arabic spelling variants. Usage: node scripts/link-debug.mjs
import { createTmdb, tmdbCredentials } from "../src/tmdb.js";
import { castFromDetails } from "../src/enrich.js";
const tmdb = createTmdb({ credentials: tmdbCredentials(process.env), budget: 100000 });
const base = "https://pucinema.albox.co/api/v4";
const cbx = async (n) => (await fetch(`${base}/shows/shows/dynamic/${n}`)).json();
const out = (o) => console.log(JSON.stringify(o));
// 1. cast names: CinemaBox vs TMDB (ar and en)
for (const [n, kind, id] of [[17948, "tv", 63926], [1305, "movie", 616251], [2353, "movie", 568012], [18475, "tv", 70672]]) {
  const d = await cbx(n);
  const ar = await (kind === "tv" ? tmdb.tv(id) : tmdb.movie(id)).catch((e) => ({ e: String(e) }));
  const list = kind === "tv" ? ar?.aggregate_credits?.cast : ar?.credits?.cast;
  out({ test: "cast", n, cbxCast: castFromDetails(d).slice(0, 6), tmdbAr: (list || []).slice(0, 6).map((c) => [c.name, c.original_name]) });
}
// 2. alternative titles of the TMDB work CinemaBox names differently
for (const [kind, id] of [["movie", 1084244], ["movie", 830784], ["movie", 21712], ["tv", 58474], ["movie", 1050035], ["movie", 776305]]) {
  const r = await tmdb.get(`${kind}/${id}/alternative_titles`).catch((e) => ({ e: String(e) }));
  out({ test: "alt", kind, id, titles: (r.titles || r.results || []).map((t) => t.title).slice(0, 15) });
}
// 3. Arabic spelling variants in search
for (const q of ["عمر الازرق", "عمر الأزرق", "مفيش غير كده", "مفيش غير كدة", "تحمل يا قلبي", "رغم الاحزان", "رغم الأحزان", "وقعت بالحب", "اجعلني اصدق", "اجعلني أصدق", "رجل مهذب حقا", "رجل مهذب حقاً"]) {
  for (const kind of ["movie", "tv"]) {
    const r = await tmdb.search(kind, q, "ar").catch(() => null);
    out({ test: "search", q, kind, hits: (r?.results || []).slice(0, 3).map((x) => [x.id, x.title || x.name, x.original_title || x.original_name, (x.release_date || x.first_air_date || "").slice(0, 4)]) });
  }
}
// 4. runtimes of tied / ±1 candidates
for (const q of ["Soul Mates", "Matriarch", "Sew Torn", "Ted K", "Her", "Familia", "Limbo", "Bubble"]) {
  const r = await tmdb.search("movie", q, "en-US").catch(() => null);
  const top = (r?.results || []).slice(0, 5);
  const rt = await Promise.all(top.map((x) => tmdb.movie(x.id).then((m) => m.runtime).catch(() => null)));
  out({ test: "runtime", q, c: top.map((x, i) => [x.id, x.title, x.original_title, (x.release_date || "").slice(0, 4), rt[i]]) });
}
