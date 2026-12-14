// Metadata enrichment record of a CinemaBox title from the two enrichment
// sources, TMDB and OMDb (IMDb): verified link, titles, overview, images,
// financial data, ratings, credits, seasons and episodes.
//
//   enrichTitle()     runs in the internal invocation /_cbx/enrich/{type}/{id}.json
//                     (own subrequest budget), stores the record.
//   loadEnrichment()  used by the meta handler: stored record, or the internal
//                     invocation with a deadline (ENRICH.waitMs). Never throws.
//
// Store keys:
//   x1:{type}:{cbxId}      enrichment record ({ none: true } when not linked)
// The verified link of the record is published to the identity registry
// (registry.js), which decides which universal ids the title owns.
//
// Values that the sources do not have stay null; they are never estimated,
// except `profit`, which is labelled as an estimate (worldwide gross minus
// budget) and only computed when both numbers exist.

import { ENRICH } from "./config.js";
import { storeParts } from "./store.js";
import { copyRank } from "./ids.js";
import { LINKER_VERSION, cbxFacts, linkOmdb, linkTitle, sameWork } from "./linker.js";
import { omdbFacts, parseOmdbDate, parseRating } from "./omdb.js";
import { linkOf } from "./registry.js";
import { tmdbImage } from "./tmdb.js";
import { tmdbCertification, tmdbKeywords } from "./highlights.js";
import { localRelease, officialPages, watchProviders } from "./watch.js";

// 3: OMDb as a source of its own (titles TMDB does not have), logos, episode
// overviews / stills, Rotten Tomatoes / Metacritic, age rating.
export const RECORD_VERSION = 3;
export const enrichKey = (type, cbxId) => `x1:${type}:${cbxId}`;

const STATUS_AR = {
  Released: "صدر",
  "Post Production": "ما بعد الإنتاج",
  "In Production": "قيد الإنتاج",
  Planned: "مخطط له",
  Rumored: "غير مؤكد",
  Canceled: "ملغى",
  "Returning Series": "مستمر",
  Ended: "منتهي",
  Pilot: "حلقة تجريبية",
};

let regionNames = null;
let languageNames = null;
function displayName(kind, code) {
  if (!code) return null;
  try {
    if (kind === "region") return (regionNames ||= new Intl.DisplayNames(["ar"], { type: "region" })).of(code) || code;
    return (languageNames ||= new Intl.DisplayNames(["ar"], { type: "language" })).of(code) || code;
  } catch {
    return code;
  }
}

const positive = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null);
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

function translation(details, lang) {
  const list = details?.translations?.translations;
  const t = Array.isArray(list) ? list.find((x) => x?.iso_639_1 === lang) : null;
  return str(t?.data?.title) || str(t?.data?.name);
}

function person(p, extra = {}) {
  return { id: p.id, name: p.name, ...(p.profile_path ? { photo: tmdbImage(p.profile_path, "w185") } : {}), ...extra };
}

function uniqueBy(list, key) {
  const seen = new Set();
  return list.filter((x) => {
    const k = key(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const WRITER_JOBS = new Set(["Screenplay", "Writer", "Story", "Novel", "Teleplay", "Author", "Characters", "Original Story"]);
const PRODUCER_JOBS = new Set(["Producer", "Executive Producer", "Co-Producer"]);

// Movie credits -> directors / writers / producers / cast.
function movieCredits(details) {
  const crew = Array.isArray(details?.credits?.crew) ? details.credits.crew : [];
  const cast = Array.isArray(details?.credits?.cast) ? details.credits.cast : [];
  return {
    directors: uniqueBy(crew.filter((c) => c.job === "Director"), (c) => c.id).map((c) => person(c)),
    writers: uniqueBy(crew.filter((c) => WRITER_JOBS.has(c.job)), (c) => c.id).map((c) => person(c, { job: c.job })),
    producers: uniqueBy(crew.filter((c) => PRODUCER_JOBS.has(c.job)), (c) => c.id).slice(0, 12).map((c) => person(c, { job: c.job })),
    cast: cast
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      .slice(0, ENRICH.castLimit)
      .map((c) => person(c, { character: str(c.character) })),
  };
}

// TV aggregate credits (characters and jobs over every season).
function tvCredits(details) {
  const agg = details?.aggregate_credits || {};
  const crew = Array.isArray(agg.crew) ? agg.crew : [];
  const cast = Array.isArray(agg.cast) ? agg.cast : [];
  const withJob = (set) =>
    crew
      .map((c) => ({ c, job: (c.jobs || []).filter((j) => set.has(j.job)).sort((a, b) => (b.episode_count || 0) - (a.episode_count || 0))[0] }))
      .filter((x) => x.job)
      .sort((a, b) => (b.job.episode_count || 0) - (a.job.episode_count || 0));
  const directors = withJob(new Set(["Director"])).slice(0, 8).map(({ c, job }) => person(c, { episodes: job.episode_count || null }));
  const writers = withJob(WRITER_JOBS).slice(0, 8).map(({ c, job }) => person(c, { job: job.job, episodes: job.episode_count || null }));
  const producers = withJob(PRODUCER_JOBS).slice(0, 12).map(({ c, job }) => person(c, { job: job.job }));
  const creators = (Array.isArray(details?.created_by) ? details.created_by : []).map((c) => person(c, { job: "Creator" }));
  return {
    directors,
    writers: uniqueBy([...creators, ...writers], (p) => p.id),
    producers,
    cast: cast
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      .slice(0, ENRICH.castLimit)
      .map((c) => {
        const role = (c.roles || []).sort((a, b) => (b.episode_count || 0) - (a.episode_count || 0))[0];
        return person(c, { character: str(role?.character), episodes: c.total_episode_count || role?.episode_count || null });
      }),
  };
}

const GENERIC_EPISODE = /^(?:الحلقة|episode|ep\.?)\s*#?\s*[\d.]+$/i;
const goodName = (v) => (str(v) && !GENERIC_EPISODE.test(str(v)) ? str(v) : null);
const nameOnly = (names) => (names || []).map((name) => ({ id: null, name }));
// First non-empty list (one source per field: never two copies of the same
// person written differently by two sources).
const firstList = (...lists) => lists.find((l) => Array.isArray(l) && l.length) || [];

function translationField(details, lang, field) {
  const list = details?.translations?.translations;
  const t = Array.isArray(list) ? list.find((x) => x?.iso_639_1 === lang) : null;
  return str(t?.data?.[field]);
}

// Logo of the title (TMDB images): Arabic, then English, then textless; PNG
// only (SVG logos are not shown by every player).
function pickLogo(details) {
  const logos = Array.isArray(details?.images?.logos) ? details.images.logos : [];
  const png = logos.filter((l) => typeof l?.file_path === "string" && /\.png$/i.test(l.file_path));
  for (const lang of ["ar", "en", null]) {
    const best = png.filter((l) => (l.iso_639_1 ?? null) === lang).sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0))[0];
    if (best) return tmdbImage(best.file_path, "w500");
  }
  return null;
}

// YouTube trailers and teasers of the title (TMDB videos): official first,
// trailers before teasers, Arabic before English, newest first. At most
// ENRICH.trailerLimit; each one is { key, name, type, official, publishedAt, lang }.
const VIDEO_TYPES = { Trailer: 0, Teaser: 1 };
const LANG_ORDER = { ar: 0, en: 1 };
export function pickTrailers(details) {
  const list = Array.isArray(details?.videos?.results) ? details.videos.results : [];
  const seen = new Set();
  return list
    .filter((v) => v?.site === "YouTube" && /^[A-Za-z0-9_-]{11}$/.test(String(v?.key || "")) && v.type in VIDEO_TYPES)
    .filter((v) => (seen.has(v.key) ? false : seen.add(v.key)))
    .sort(
      (a, b) =>
        Number(Boolean(b.official)) - Number(Boolean(a.official)) ||
        VIDEO_TYPES[a.type] - VIDEO_TYPES[b.type] ||
        (LANG_ORDER[a.iso_639_1] ?? 2) - (LANG_ORDER[b.iso_639_1] ?? 2) ||
        String(b.published_at || "").localeCompare(String(a.published_at || "")),
    )
    .slice(0, ENRICH.trailerLimit)
    .map((v) => ({
      key: v.key,
      name: str(v.name),
      type: v.type,
      official: Boolean(v.official),
      publishedAt: str(v.published_at),
      lang: str(v.iso_639_1),
    }));
}

// Builds the stored record of a title from its enrichment sources.
//   link  verified TMDB link ({ tmdbId, kind, details, method, evidence }) or null
//   omdb  OMDb record of the same work (by the IMDb id of the TMDB link, or
//         linked on OMDb itself: omdbLink) or null
// At least one of them is given. Each field comes from one source, in this
// order: TMDB (Arabic, then English), then OMDb. CinemaBox values are used by
// the meta only for fields no enrichment source has (enrich-meta.js).
export function buildRecord({ cbxId, type, link = null, omdb = null, omdbLink = null, omdbChecked = false, seasonEpisodes = null, cbxRuntime = null, now = Date.now() }) {
  const d = link?.details || null;
  const kind = type === "movie" ? "movie" : "tv";
  const o = omdbFacts(omdb);
  const credits = d ? (kind === "movie" ? movieCredits(d) : tvCredits(d)) : { directors: [], writers: [], producers: [], cast: [] };
  const tmdbImdb = d && /^tt\d+$/.test(String(d?.external_ids?.imdb_id || d?.imdb_id || "")) ? String(d.external_ids?.imdb_id || d.imdb_id) : null;
  const imdbId = tmdbImdb || o?.imdbId || null;
  const tmdbId = link?.tmdbId ?? null;
  const tmdbCountries = d
    ? uniqueBy([...(d.production_countries || []).map((c) => c.iso_3166_1), ...(d.origin_country || [])].filter(Boolean), (c) => c).map((c) => displayName("region", c))
    : [];
  const spoken = d ? (d.spoken_languages || []).map((l) => l.iso_639_1).filter(Boolean) : [];
  const budget = d && kind === "movie" ? positive(d.budget) : null;
  const revenue = d && kind === "movie" ? positive(d.revenue) : null;
  const overviewAr = d ? str(d.overview) : null;
  const overviewEn = d ? translationField(d, "en", "overview") : null;
  let tmdbRuntime = d ? (kind === "movie" ? positive(d.runtime) : seriesRuntime(d, seasonEpisodes)) : null;
  // A film whose TMDB runtime is far from the length of the CinemaBox file
  // (Catch Me If You Can: 195 min in the Arabic TMDB data, the film and its
  // file 141): the file is what is played, so its length is shown.
  const file = kind === "movie" ? positive(cbxRuntime) : null;
  if (file && tmdbRuntime && Math.abs(file - tmdbRuntime) > Math.max(15, Math.round(Math.max(file, tmdbRuntime) * 0.12))) tmdbRuntime = file;
  const omdbLinked = Boolean(omdbLink && !omdbLink.none);

  const record = {
    v: RECORD_VERSION,
    cbxId,
    type,
    updatedAt: new Date(now).toISOString(),
    link: {
      tmdbId,
      imdbId,
      kind,
      method: link?.method || omdbLink?.method || null,
      evidence: link?.evidence || omdbLink?.evidence || null,
      source: d ? "tmdb" : "omdb",
    },
    ids: { tmdb: tmdbId, imdb: imdbId },
    titles: {
      ar: d ? translation(d, "ar") || (kind === "movie" ? str(d.title) : str(d.name)) : null,
      en: (d ? translation(d, "en") : null) || o?.title || null,
      original: d ? str(d.original_title) || str(d.original_name) : null,
    },
    overview: overviewAr || overviewEn || o?.plot || null,
    overviewLang: overviewAr ? "ar" : overviewEn || o?.plot ? "en" : null,
    tagline: d ? str(d.tagline) : null,
    // Film franchise (3.22.0, extras.js): null when TMDB lists none.
    ...(kind === "movie" && d ? { collection: d.belongs_to_collection?.id ? { id: Number(d.belongs_to_collection.id), name: str(d.belongs_to_collection.name) } : null } : {}),
    status: d ? str(d.status) : null,
    statusAr: d ? STATUS_AR[d.status] || str(d.status) : null,
    released: (d ? str(d.release_date) || str(d.first_air_date) : null) || o?.released || null,
    lastAirDate: kind === "tv" && d ? str(d.last_air_date) : null,
    // Next episode on TMDB: the stored page of the series is refreshed once it
    // has aired (metastore.js, as AIOMetadata's air window).
    nextAirDate: kind === "tv" && d ? str(d.next_episode_to_air?.air_date) : null,
    // The episode itself (3.21.0): "الحلقة القادمة" / "الموسم القادم" lines.
    nextEpisode: kind === "tv" && d?.next_episode_to_air ? nextEpisodeOf(d.next_episode_to_air) : null,
    year: null,
    yearEnd: kind === "tv" ? (o?.yearEnd ?? null) : null,
    runtime: tmdbRuntime || o?.runtime || null,
    countries: tmdbCountries.length ? tmdbCountries : o?.countries || [],
    originalLanguage: (d ? displayName("language", d.original_language) : null) || o?.languages?.[0] || null,
    originalLanguageCode: (d ? str(d.original_language) : null) || o?.languageCode || null,
    languages: spoken.length ? spoken.map((l) => displayName("language", l)) : o?.languages || [],
    genres: d && (d.genres || []).length ? d.genres.map((g) => g.name).filter(Boolean) : o?.genres || [],
    poster: (d ? tmdbImage(d.poster_path, "w500") : null) || o?.poster || null,
    backdrop: d ? tmdbImage(d.backdrop_path, "w1280") : null,
    logo: d ? pickLogo(d) : null,
    trailers: d ? pickTrailers(d) : [],
    // Age rating (3.23.0, highlights.js): the Gulf rating of TMDB first, then
    // OMDb's (US), then TMDB's US / UK one.
    ...certificationOf(d, kind, o),
    // TMDB keywords (3.23.0): themes and content warnings of the page.
    keywords: d ? tmdbKeywords(d) : [],
    // Where to watch in the Gulf, Gulf cinema release, official pages (3.27.0, watch.js).
    watch: d ? watchProviders(d) : null,
    localRelease: d && kind === "movie" ? localRelease(d) : null,
    pages: d ? officialPages(d) : null,
    money: {
      budget,
      revenue,
      domestic: kind === "movie" ? o?.domestic ?? null : null,
      profit: budget && revenue ? revenue - budget : null,
      currency: "USD",
    },
    ratings: {
      imdb: o?.imdbRating ? { value: o.imdbRating, votes: o.imdbVotes } : null,
      tmdb: d && positive(d.vote_average) ? { value: Math.round(d.vote_average * 10) / 10, votes: positive(d.vote_count) } : null,
      rottenTomatoes: o?.rottenTomatoes || null,
      metacritic: o?.metacritic ?? null,
    },
    awards: o?.awards || null,
    companies: d && (d.production_companies || []).length
      ? d.production_companies.map((c) => ({ id: c.id, name: c.name, country: c.origin_country || null }))
      : o?.production ? [{ id: null, name: o.production, country: null }] : [],
    networks: d ? (d.networks || []).map((n) => ({ id: n.id, name: n.name })) : [],
    distributors: null, // not published by TMDB / OMDb
    directors: firstList(credits.directors, nameOnly(o?.directors)),
    writers: firstList(credits.writers, nameOnly(o?.writers)),
    producers: credits.producers,
    cast: firstList(credits.cast, nameOnly(o?.actors).slice(0, ENRICH.castLimit)),
    sources: {
      tmdb: tmdbId ? `https://www.themoviedb.org/${kind}/${tmdbId}` : null,
      imdb: imdbId ? `https://www.imdb.com/title/${imdbId}/` : null,
      omdb: Boolean(omdb),
      primary: d ? "tmdb" : "omdb",
      omdbLinked,
    },
    // OMDb was configured when this record was built (records built without it
    // are refreshed once OMDB_API_KEY is added).
    omdbChecked: Boolean(omdbChecked || omdb),
  };
  record.year = record.released ? Number(record.released.slice(0, 4)) || null : o?.year ?? null;

  if (kind === "tv") {
    record.numberOfSeasons = (d ? positive(d.number_of_seasons) : null) || o?.totalSeasons || null;
    record.numberOfEpisodes = d ? positive(d.number_of_episodes) : null;
    if (d) {
      record.seasons = (d.seasons || []).map((s) => ({
        number: s.season_number,
        name: str(s.name),
        airDate: str(s.air_date),
        episodeCount: Number.isInteger(s.episode_count) ? s.episode_count : null,
        overview: str(s.overview),
        poster: tmdbImage(s.poster_path, "w342"),
      }));
    } else {
      record.seasons = Object.entries(seasonEpisodes || {})
        .map(([n, eps]) => ({ number: Number(n), name: null, airDate: eps.find((e) => e.airDate)?.airDate || null, episodeCount: eps.length, overview: null, poster: null }))
        .sort((a, b) => a.number - b.number);
      if (!record.numberOfEpisodes && record.seasons.length && record.seasons.length === record.numberOfSeasons) {
        record.numberOfEpisodes = record.seasons.reduce((n, s) => n + s.episodeCount, 0) || null;
      }
    }
    if (seasonEpisodes) record.episodes = seasonEpisodes;
  }
  return record;
}

function certificationOf(d, kind, o) {
  const tmdb = tmdbCertification(d, kind);
  const local = tmdb && (tmdb.region === "SA" || tmdb.region === "AE") ? tmdb : null;
  if (local) return { certification: local.value, certificationRegion: local.region };
  if (o?.certification) return { certification: o.certification, certificationRegion: "US" };
  if (tmdb) return { certification: tmdb.value, certificationRegion: tmdb.region };
  return { certification: null };
}

function nextEpisodeOf(e) {
  const season = Number(e?.season_number);
  const episode = Number(e?.episode_number);
  if (!Number.isInteger(season) || !Number.isInteger(episode) || season < 0 || episode < 1) return null;
  return { season, episode, airDate: str(e.air_date), name: str(e.name) };
}

// Episode length of a series. TMDB has mostly stopped filling
// episode_run_time, so the runtime of the episodes themselves is read: the
// median of the loaded episodes, then the last / next episode.
export function seriesRuntime(d, seasonEpisodes = null) {
  const listed = positive((d?.episode_run_time || [])[0]);
  if (listed) return listed;
  const minutes = Object.values(seasonEpisodes || {}).flat().map((e) => positive(e?.runtime)).filter(Boolean).sort((a, b) => a - b);
  if (minutes.length) return minutes[Math.floor((minutes.length - 1) / 2)];
  return positive(d?.last_episode_to_air?.runtime) || positive(d?.next_episode_to_air?.runtime) || null;
}

const tmdbEpisode = (e) => ({
  e: e.episode_number,
  name: str(e.name),
  airDate: str(e.air_date),
  overview: str(e.overview),
  still: tmdbImage(e.still_path, "w300"),
  runtime: positive(e.runtime),
  rating: positive(e.vote_average) ? Math.round(e.vote_average * 10) / 10 : null,
  votes: Number.isInteger(e.vote_count) ? e.vote_count : null,
  id: e.id,
});

// Episode names, overviews, stills and air dates of the regular seasons
// (bounded). Arabic first; seasons whose Arabic page lacks names or overviews
// are read again in English while the request budget allows it.
async function loadSeasonEpisodes(tmdb, tvId, details) {
  const numbers = (details?.seasons || [])
    .map((s) => s.season_number)
    .filter((n) => Number.isInteger(n) && n >= 1)
    .slice(0, ENRICH.maxSeasons);
  const out = {};
  const results = await Promise.allSettled(numbers.map((n) => tmdb.tvSeason(tvId, n)));
  results.forEach((r, i) => {
    if (r.status !== "fulfilled" || !Array.isArray(r.value?.episodes)) return;
    out[numbers[i]] = r.value.episodes.filter((e) => Number.isInteger(e?.episode_number)).map(tmdbEpisode);
  });
  const missing = Object.keys(out)
    .map(Number)
    .filter((n) => out[n].some((e) => !e.overview || !goodName(e.name)))
    .slice(0, Math.max(0, (tmdb.remaining?.() ?? 0) - 1));
  const english = await Promise.allSettled(missing.map((n) => tmdb.tvSeason(tvId, n, "en-US")));
  english.forEach((r, i) => {
    if (r.status !== "fulfilled" || !Array.isArray(r.value?.episodes)) return;
    const byNumber = new Map(r.value.episodes.map((e) => [e.episode_number, e]));
    for (const ep of out[missing[i]]) {
      const en = byNumber.get(ep.e);
      if (!en) continue;
      if (!goodName(ep.name) && goodName(en.name)) ep.name = str(en.name);
      if (!ep.overview && str(en.overview)) ep.overview = str(en.overview);
      if (!ep.still && en.still_path) ep.still = tmdbImage(en.still_path, "w300");
    }
  });
  return out;
}

// Episodes of a series found on OMDb only (bounded by ENRICH.omdbMaxSeasons
// and the OMDb request budget).
async function loadOmdbEpisodes(omdb, imdbId, totalSeasons) {
  const count = Math.min(Number(totalSeasons) || 0, ENRICH.omdbMaxSeasons, omdb.remaining?.() ?? 0);
  const numbers = Array.from({ length: count }, (_, i) => i + 1);
  const out = {};
  const results = await Promise.all(numbers.map((n) => omdb.season(imdbId, n)));
  results.forEach((r, i) => {
    const eps = (Array.isArray(r?.Episodes) ? r.Episodes : [])
      .map((e) => ({ e: Number(e.Episode), name: goodName(e.Title) && !/^Episode #/i.test(e.Title) ? str(e.Title) : null, airDate: parseOmdbDate(e.Released), rating: parseRating(e.imdbRating), imdb: /^tt\d+$/.test(String(e.imdbID || "")) ? e.imdbID : null }))
      .filter((e) => Number.isInteger(e.e) && e.e > 0);
    if (eps.length) out[numbers[i]] = eps;
  });
  return out;
}

// The same work on TMDB, from the IMDb id of an OMDb link.
async function tmdbByImdb(tmdb, imdbId, kind, method, evidence) {
  if (!tmdb) return null;
  const found = await tmdb.findImdb(imdbId).catch(() => null);
  const hit = (kind === "movie" ? found?.movie_results : found?.tv_results)?.[0];
  if (!Number.isInteger(hit?.id)) return null;
  const details = await (kind === "movie" ? tmdb.movie(hit.id) : tmdb.tv(hit.id)).catch(() => null);
  return details ? { tmdbId: hit.id, kind, details, method: `${method}+tmdb-find`, evidence } : null;
}

// Internal invocation: link on both sources, build and store the record.
//   1. TMDB (linker.js linkTitle). Its IMDb id gives the OMDb record; without
//      one the title is searched on OMDb and kept only if it is the same work.
//   2. No TMDB match: OMDb (linkOmdb). Its IMDb id is then looked up on TMDB
//      (find), so a title TMDB lists under another name gets both sources.
//   3. Neither: { none: true } (the meta shows CinemaBox only).
// Returns { record } or throws on source failure (TMDB down: nothing stored).
export async function enrichTitle({ client, tmdb, omdb, store, registry, type, cbxId, details: given = null, castNames = null }) {
  const details = given || (await client.details(cbxId));
  const names = castNames || castFromDetails(details);
  const facts = cbxFacts(details, type, names);
  const kind = type === "movie" ? "movie" : "tv";
  const key = enrichKey(type, cbxId);
  let link = tmdb ? await linkTitle(tmdb, facts) : { none: true, reason: "tmdb_disabled" };
  let omdbRecord = null;
  let omdbLink = null;
  let omdbReason = omdb ? null : "omdb_disabled";

  if (!link.none) {
    const imdbId = link.details?.external_ids?.imdb_id;
    if (omdb && imdbId) omdbRecord = await omdb.byImdb(imdbId);
    else if (omdb) {
      const found = await linkOmdb(omdb, facts);
      if (!found.none && sameWork(found.record, link.details, kind)) [omdbRecord, omdbLink] = [found.record, found];
    }
  } else if (omdb) {
    const found = await linkOmdb(omdb, facts);
    if (found.none) omdbReason = found.reason;
    else {
      [omdbRecord, omdbLink] = [found.record, found];
      link = (await tmdbByImdb(tmdb, found.imdbId, kind, found.method, found.evidence)) || { none: true, reason: link.reason };
    }
  }

  if (link.none && !omdbRecord) {
    const record = {
      v: RECORD_VERSION, none: true, reason: link.reason, omdbReason, linker: LINKER_VERSION, cbxId, type,
      omdbChecked: omdbAnswered(omdb), updatedAt: new Date().toISOString(),
    };
    await Promise.all([store.put(key, record, ENRICH.ttl.none), publishLink(registry, type, cbxId, record, details?.post_info?.title)]);
    return { record };
  }
  const tmdbLink = link.none ? null : link;
  let seasonEpisodes = null;
  if (kind === "tv" && tmdbLink) seasonEpisodes = await loadSeasonEpisodes(tmdb, tmdbLink.tmdbId, tmdbLink.details);
  else if (kind === "tv" && omdbRecord) seasonEpisodes = await loadOmdbEpisodes(omdb, omdbRecord.imdbID, omdbRecord.totalSeasons);
  const record = buildRecord({ cbxId, type, link: tmdbLink, omdb: omdbRecord, omdbLink, omdbChecked: omdbAnswered(omdb), seasonEpisodes, cbxRuntime: facts.runtime });
  record.linker = LINKER_VERSION;
  await store.put(key, record, ENRICH.ttl.linked);
  await publishLink(registry, type, cbxId, record, details?.post_info?.title);
  return { record };
}

// Publishes the verified link of a record to the identity registry, which
// claims its external ids and returns the universal ids the title owns. A copy
// whose IMDb id belongs to another title publishes none (Nuvio turns a TMDB id
// into the same IMDb id). The copy rank (ids.js copyRank) decides which
// CinemaBox title of the same work owns its ids: the original title, then an
// Arabic-only title of a non-Arabic work, then a dubbed copy.
export async function publishLink(registry, type, cbxId, record, title = "") {
  return registry.publish(type, cbxId, linkOf(record), { rank: copyRank(title, record?.none ? null : record?.originalLanguageCode) });
}

export function castFromDetails(details) {
  const out = [];
  for (const section of Array.isArray(details?.sections) ? details.sections : []) {
    for (const card of Array.isArray(section?.data) ? section.data : []) {
      const isCast = String(card?.card_type || "").toLowerCase() === "cast" || String(card?.type || "").toUpperCase() === "ACTOR";
      if (isCast && typeof card?.title === "string" && card.title.trim()) out.push(card.title.trim());
    }
  }
  return out;
}

function withDeadline(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]).finally(() => clearTimeout(timer));
}

// Meta handler side. Returns { record, pending } and never throws:
//   record  stored/fresh record (may be { none: true }) or null
//   pending true when the record is not ready yet (meta gets a short cache)
// A stored record is current unless OMDb was added after it was built.
// A stored record is current unless it was built without OMDb (backfill, or
// before OMDB_API_KEY was added) while OMDb is enabled: OMDb may have the
// title (unlinked records) or its IMDb data (linked records).
export function isCurrent(record, omdbEnabled = false) {
  if (!record || record.v !== RECORD_VERSION) return false;
  if (omdbEnabled && !record.omdbChecked) return false;
  // Not linked under older rules: tried again once with the current ones.
  if (record.none && (record.linker || 0) < LINKER_VERSION) return false;
  // An IMDb id without its IMDb rating (new title, or an OMDb failure counted
  // as an answer before 3.10.10): OMDb is asked again every few days.
  if (omdbEnabled && !record.none && record.ids?.imdb && !record.ratings?.imdb) {
    const age = Date.now() - Date.parse(record.updatedAt || 0);
    if (!(age < IMDB_RECHECK_MS)) return false;
  }
  return true;
}

const IMDB_RECHECK_MS = 3 * 86400 * 1000;

// OMDb was asked and answered every request (found or "not found"). A quota
// or network failure leaves the record unchecked, so OMDb is asked again.
export const omdbAnswered = (omdb) => Boolean(omdb) && !(omdb.failed?.() > 0);

// Background OMDb completion of a backfill record: once per title per 12 h.
const OMDB_REFRESH_TTL = 12 * 3600;

export async function loadEnrichment({ store, type, cbxId, enabled, omdbEnabled = false, fanout = null, inline = null, waitMs = ENRICH.waitMs, background = null }) {
  if (!enabled) return { record: null, pending: false };
  let stale = null;
  try {
    const stored = await store.get(enrichKey(type, cbxId));
    if (isCurrent(stored, omdbEnabled)) return { record: stored, pending: false };
    // Built without OMDb (backfill): TMDB cast, crew and person ids are all
    // there, so the record is used at once; the OMDb part (IMDb rating,
    // awards) is added in the background, at most once per OMDB_REFRESH_TTL.
    if (isCurrent(stored, false) && fanout && background) {
      const { edge } = storeParts(store);
      const lock = `x1omdb:${type}:${cbxId}`;
      if (!(await edge.get(lock).catch(() => null))) {
        await edge.put(lock, 1, OMDB_REFRESH_TTL).catch(() => {});
        background(fanout(`/_cbx/enrich/${type}/${cbxId}.json`).catch(() => null));
      }
      return { record: stored, pending: false };
    }
    // Older records (previous version) stay on screen while the new one is built.
    if (stored && Number(stored.v) >= 2 && !stored.none) stale = stored;
  } catch {
    // store unavailable: compute below
  }
  let work;
  if (fanout) {
    work = fanout(`/_cbx/enrich/${type}/${cbxId}.json`)
      .then((res) => (res && res.ok ? res.json() : null))
      .then((body) => body?.record || null)
      .catch(() => null);
  } else if (inline) {
    work = inline().then((r) => r?.record || null).catch(() => null);
  } else {
    return { record: null, pending: false };
  }
  if (background) background(work);
  const record = await withDeadline(work, waitMs);
  // Refresh in progress: keep showing the previous TMDB record meanwhile.
  if (record === undefined) return { record: stale, pending: true };
  if (!record && stale) return { record: stale, pending: true };
  return { record, pending: !record };
}
