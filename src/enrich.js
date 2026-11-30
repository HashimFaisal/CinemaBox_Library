// Metadata enrichment record of a CinemaBox title: verified TMDB/IMDb link,
// financial data, ratings, credits, seasons and episodes.
//
//   enrichTitle()     runs in the internal invocation /_cbx/enrich/{type}/{id}.json
//                     (own subrequest budget), stores the record.
//   loadEnrichment()  used by the meta handler: stored record, or the internal
//                     invocation with a deadline (ENRICH.waitMs). Never throws.
//
// Store keys:
//   x1:{type}:{cbxId}      enrichment record ({ none: true } when not linked)
//   xref:imdb:{tt}         -> { cbx, type }   (IMDb page -> CinemaBox title)
//   xref:tmdb:{kind}:{id}  -> { cbx, type }   (actor filmography -> CinemaBox title)
//   idlink:{type}:{cbxId}  -> { imdb?, tmdb? } universal ids owned by the title (ids.js)
//
// Values that the sources do not have stay null; they are never estimated,
// except `profit`, which is labelled as an estimate (worldwide gross minus
// budget) and only computed when both numbers exist.

import { ENRICH } from "./config.js";
import { claimXref, isDubbed, linkKey, tmdbKind } from "./ids.js";
import { cbxFacts, linkTitle } from "./linker.js";
import { omdbFacts } from "./omdb.js";
import { tmdbImage } from "./tmdb.js";

export const RECORD_VERSION = 2;
export const enrichKey = (type, cbxId) => `x1:${type}:${cbxId}`;
export const imdbXrefKey = (imdbId) => `xref:imdb:${imdbId}`;
export const tmdbXrefKey = (kind, id) => `xref:tmdb:${kind}:${id}`;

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

// Builds the stored record from the linked TMDB details (+ OMDb facts).
export function buildRecord({ cbxId, type, link, omdb = null, omdbChecked = false, seasonEpisodes = null, now = Date.now() }) {
  const d = link.details;
  const kind = link.kind;
  const credits = kind === "movie" ? movieCredits(d) : tvCredits(d);
  const imdbId = /^tt\d+$/.test(String(d?.external_ids?.imdb_id || d?.imdb_id || "")) ? String(d.external_ids?.imdb_id || d.imdb_id) : null;
  const countries = uniqueBy(
    [...(d.production_countries || []).map((c) => c.iso_3166_1), ...(d.origin_country || [])].filter(Boolean),
    (c) => c,
  ).map((c) => displayName("region", c));
  const spoken = (d.spoken_languages || []).map((l) => l.iso_639_1).filter(Boolean);
  const budget = kind === "movie" ? positive(d.budget) : null;
  const revenue = kind === "movie" ? positive(d.revenue) : null;
  const facts = omdbFacts(omdb);

  const record = {
    v: RECORD_VERSION,
    cbxId,
    type,
    updatedAt: new Date(now).toISOString(),
    link: { tmdbId: link.tmdbId, kind, method: link.method, evidence: link.evidence || null },
    ids: { tmdb: link.tmdbId, imdb: imdbId },
    titles: {
      ar: translation(d, "ar") || (kind === "movie" ? str(d.title) : str(d.name)),
      en: translation(d, "en"),
      original: str(d.original_title) || str(d.original_name),
    },
    overview: str(d.overview),
    tagline: str(d.tagline),
    status: str(d.status),
    statusAr: STATUS_AR[d.status] || str(d.status),
    released: str(d.release_date) || str(d.first_air_date),
    lastAirDate: kind === "tv" ? str(d.last_air_date) : null,
    runtime: kind === "movie" ? positive(d.runtime) : positive((d.episode_run_time || [])[0]),
    countries,
    originalLanguage: displayName("language", d.original_language),
    languages: spoken.map((l) => displayName("language", l)),
    genres: (d.genres || []).map((g) => g.name).filter(Boolean),
    poster: tmdbImage(d.poster_path, "w500"),
    backdrop: tmdbImage(d.backdrop_path, "w1280"),
    money: {
      budget,
      revenue,
      domestic: kind === "movie" ? facts?.domestic ?? null : null,
      profit: budget && revenue ? revenue - budget : null,
      currency: "USD",
    },
    ratings: {
      imdb: facts?.imdbRating ? { value: facts.imdbRating, votes: facts.imdbVotes } : null,
      tmdb: positive(d.vote_average) ? { value: Math.round(d.vote_average * 10) / 10, votes: positive(d.vote_count) } : null,
    },
    awards: facts?.awards || null,
    companies: (d.production_companies || []).map((c) => ({ id: c.id, name: c.name, country: c.origin_country || null })),
    networks: (d.networks || []).map((n) => ({ id: n.id, name: n.name })),
    distributors: null, // not published by TMDB / OMDb
    ...credits,
    sources: {
      tmdb: `https://www.themoviedb.org/${kind}/${link.tmdbId}`,
      imdb: imdbId ? `https://www.imdb.com/title/${imdbId}/` : null,
      omdb: Boolean(omdb),
    },
    // OMDb was configured when this record was built (records built without it
    // are refreshed once OMDB_API_KEY is added).
    omdbChecked: Boolean(omdbChecked || omdb),
  };

  if (kind === "tv") {
    record.numberOfSeasons = positive(d.number_of_seasons);
    record.numberOfEpisodes = positive(d.number_of_episodes);
    record.seasons = (d.seasons || []).map((s) => ({
      number: s.season_number,
      name: str(s.name),
      airDate: str(s.air_date),
      episodeCount: Number.isInteger(s.episode_count) ? s.episode_count : null,
      overview: str(s.overview),
      poster: tmdbImage(s.poster_path, "w342"),
    }));
    if (seasonEpisodes) record.episodes = seasonEpisodes;
  }
  return record;
}

// Episode names / air dates of the regular seasons (bounded).
async function loadSeasonEpisodes(tmdb, tvId, details) {
  const numbers = (details?.seasons || [])
    .map((s) => s.season_number)
    .filter((n) => Number.isInteger(n) && n >= 1)
    .slice(0, ENRICH.maxSeasons);
  const out = {};
  const results = await Promise.allSettled(numbers.map((n) => tmdb.tvSeason(tvId, n)));
  results.forEach((r, i) => {
    if (r.status !== "fulfilled" || !Array.isArray(r.value?.episodes)) return;
    out[numbers[i]] = r.value.episodes.map((e) => ({ e: e.episode_number, name: str(e.name), airDate: str(e.air_date), id: e.id }));
  });
  return out;
}

// Internal invocation: link, build and store the record.
// Returns { record } (record.none for unlinked titles) or throws on source failure.
export async function enrichTitle({ client, tmdb, omdb, store, type, cbxId, details: given = null, castNames = null }) {
  const details = given || (await client.details(cbxId));
  const names = castNames || castFromDetails(details);
  const facts = cbxFacts(details, type, names);
  const link = await linkTitle(tmdb, facts);
  const key = enrichKey(type, cbxId);
  if (link.none) {
    const record = { v: RECORD_VERSION, none: true, reason: link.reason, cbxId, type, updatedAt: new Date().toISOString() };
    await Promise.all([store.put(key, record, ENRICH.ttl.none), publishLink(store, type, cbxId, record)]);
    return { record };
  }
  const imdbId = link.details?.external_ids?.imdb_id;
  const [omdbRecord, seasonEpisodes] = await Promise.all([
    omdb && imdbId ? omdb.byImdb(imdbId) : null,
    link.kind === "tv" ? loadSeasonEpisodes(tmdb, link.tmdbId, link.details) : null,
  ]);
  const record = buildRecord({ cbxId, type, link, omdb: omdbRecord, omdbChecked: Boolean(omdb), seasonEpisodes });
  await store.put(key, record, ENRICH.ttl.linked);
  await publishLink(store, type, cbxId, record, details?.post_info?.title);
  return { record };
}

// Claims the external ids of a linked record and stores the universal ids the
// title owns (ids.js). A copy whose IMDb id belongs to another title publishes
// none (Nuvio turns a TMDB id into the same IMDb id). Returns the stored link.
export async function publishLink(store, type, cbxId, record, title = "") {
  if (!record || record.none || !record.ids?.tmdb) {
    await store.put(linkKey(type, cbxId), {}, ENRICH.ttl.none);
    return {};
  }
  const xref = { cbx: cbxId, type, ...(isDubbed(title) ? { dubbed: true } : {}) };
  const imdb = record.ids.imdb || null;
  const [ownsTmdb, ownsImdb] = await Promise.all([
    claimXref(store, tmdbXrefKey(tmdbKind(type), record.ids.tmdb), xref),
    imdb ? claimXref(store, imdbXrefKey(imdb), xref) : false,
  ]);
  const owned = imdb ? (ownsImdb ? { imdb, ...(ownsTmdb ? { tmdb: record.ids.tmdb } : {}) } : {}) : ownsTmdb ? { tmdb: record.ids.tmdb } : {};
  await store.put(linkKey(type, cbxId), owned, ENRICH.ttl.xref);
  return owned;
}

function castFromDetails(details) {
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
export function isCurrent(record, omdbEnabled = false) {
  if (!record || record.v !== RECORD_VERSION) return false;
  if (omdbEnabled && !record.none && record.ids?.imdb && !record.omdbChecked) return false;
  return true;
}

export async function loadEnrichment({ store, type, cbxId, enabled, omdbEnabled = false, fanout = null, inline = null, waitMs = ENRICH.waitMs, background = null }) {
  if (!enabled) return { record: null, pending: false };
  let stale = null;
  try {
    const stored = await store.get(enrichKey(type, cbxId));
    if (isCurrent(stored, omdbEnabled)) return { record: stored, pending: false };
    if (stored && stored.v === RECORD_VERSION && !stored.none) stale = stored;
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
