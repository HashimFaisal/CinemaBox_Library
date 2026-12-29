import { CACHE } from "./config.js";
import { NotFoundError } from "./cinemabox.js";
import { applyImdbPoster, buildVideos, extractCast, parseContentId, toMeta } from "./mappers.js";
import { discoverSeasons, loadEpisodes, markWanted } from "./seasons.js";
import { createSeasonLedger } from "./seasonledger.js";
import { storeParts } from "./store.js";
import { applyEnrichment } from "./enrich-meta.js";
import { withDatasetRating } from "./imdbdata.js";
import { animeFillers, animeIds, applyAnimeIds, applyFillers } from "./anime.js";

// CinemaBox includes the cast section only in uncached responses. Cast seen once is
// remembered per show; when it is missing one uncached request is made. Shows
// without any cast on CinemaBox are remembered too (no repeated requests).
// prefetched: optional result of prefetchCast (started with the details request).
export async function resolveCast(client, store, showId, details, harvested = [], prefetched = null) {
  const key = `cast:${showId}`;
  const live = extractCast(details);
  let cast = live.length ? live : harvested;
  if (!cast.length) {
    const early = prefetched ? await prefetched : null;
    const stored = early ? early.stored : await store.get(key);
    if (Array.isArray(stored)) return stored;
    if (stored?.none) return [];
    try {
      cast = extractCast(early?.uncached ? await early.uncached : await client.detailsUncached(showId));
    } catch {
      return [];
    }
    if (!cast.length) {
      await store.put(key, { none: true }, CACHE.castNone);
      return [];
    }
  }
  await store.put(key, cast, CACHE.cast);
  return cast;
}

// Movies: the stored cast, or (not stored) the uncached CinemaBox request that
// carries it, started together with the details request instead of after it.
// Resolves to { stored, uncached: Promise | null }; never rejects.
export async function prefetchCast(client, store, showId) {
  const stored = await store.get(`cast:${showId}`).catch(() => null);
  if (Array.isArray(stored) || stored?.none) return { stored, uncached: null };
  const uncached = client.detailsUncached(showId);
  uncached.catch(() => {});
  return { stored: null, uncached };
}

// What the meta store (metastore.js) needs of the TMDB record to choose how
// long the page is kept: status (Ended, Returning Series, Released...),
// release / last / next air dates.
function storeHints(record) {
  if (!record || record.none) return null;
  return { status: record.status || null, released: record.released || null, lastAir: record.lastAirDate || null, nextAir: record.nextAirDate || null };
}

// Like Cinemeta: a series with episodes still to come says so
// (behaviorHints.hasScheduledVideos). Nuvio then shows "episodes not
// published yet" instead of "no episode data" on a series CinemaBox lists
// before uploading its episodes (The Law of Beasts, cbx_43300), and knows a
// running series has more episodes coming (TMDB next_episode_to_air).
export function hasScheduledVideos(meta, record, now = Date.now()) {
  if (!Array.isArray(meta?.videos) || meta.videos.length === 0) return true;
  const next = Date.parse(record && !record.none ? record.nextAirDate || "" : "");
  return Number.isFinite(next) && next >= now - 24 * 3600 * 1000;
}

// Movie details kept at the edge by the card batches (addon.js /_cbx/cards).
export const movieDetailsKey = (showId) => `dt:movie:${showId}`;

async function movieDetails(client, store, showId) {
  const kept = await storeParts(store).edge.get(movieDetailsKey(showId)).catch(() => null);
  if (kept?.post_info) return kept;
  return client.details(showId);
}

// Returns { meta, complete } or throws NotFoundError / UpstreamError.
// options.enrichment(showId, type, details) -> Promise<{ record, pending }>
// (never rejects) starts the TMDB/OMDb enrichment in parallel with the
// CinemaBox requests; its wait is bounded by ENRICH.waitMs. Partial when the
// enrichment is still pending so the next open gets it.
// options.metaId: id the meta is published under (the requested id: cbx_N or
// a universal id resolved to this title, ids.js); defaults to cbx_N.
// options.posterCheck: async (tt) -> true | false | null, whether the IMDb
// poster source has an image (posters.js); without it the poster is used as is.
async function imdbPoster(meta, imdbId, posterCheck) {
  if (!imdbId) return true;
  const ok = posterCheck ? await posterCheck(imdbId).catch(() => null) : true;
  if (ok === true) applyImdbPoster(meta, imdbId);
  // Not checked in time: library poster for now, short cache.
  return ok !== null;
}

// options.ratingCheck: async (type, tt) -> IMDb rating string | "" | null
// (imdbrating.js), asked only when the record has no OMDb rating.
async function imdbRatingFallback(meta, record, type, imdbId, ratingCheck) {
  if (!ratingCheck || !imdbId || record?.ratings?.imdb?.value) return;
  const r = await ratingCheck(type, imdbId).catch(() => null);
  if (r) meta.imdbRating = r;
}

// options.imdbRatings: async (tt) -> { value, votes } | null, the official
// IMDb dataset (imdbdata.js). It wins over a stored OMDb value and, when
// present, Cinemeta is not asked at all.
async function datasetRating(record, publicId, imdbRatings) {
  if (!imdbRatings) return null;
  const tt = record?.ids?.imdb || (/^tt[0-9]{5,}$/.test(publicId) ? publicId : "");
  return tt ? imdbRatings(tt).catch(() => null) : null;
}

function applyDatasetRating(meta, rating) {
  if (rating) meta.imdbRating = String(rating.value);
}

// MyAnimeList / AniList / Kitsu / AniDB ids of an anime (anime.js).
async function applyAnime(meta, record, type) {
  const tmdb = record && !record.none ? record.ids?.tmdb : null;
  if (!tmdb) return;
  const ids = await animeIds(type, tmdb).catch(() => null);
  applyAnimeIds(meta, ids);
  // Filler / mixed / recap episodes (series only).
  if (type === "series" && ids?.mal) applyFillers(meta, await animeFillers(ids.mal).catch(() => null));
}

export async function resolveMeta(client, store, type, id, { metaId = null, fanout = null, enrichment = null, titleUrl = "", posterCheck = null, ratingCheck = null, imdbRatings = null } = {}) {
  const showId = parseContentId(id);
  if (!showId) throw new NotFoundError("invalid_id");
  const publicId = metaId || id;

  if (type === "movie") {
    // Details and cast in parallel (the cached details never carry the cast).
    const castEarly = prefetchCast(client, store, showId);
    const details = await movieDetails(client, store, showId);
    if (!details?.post_info) throw new NotFoundError();
    if (!toMeta(details, "movie")) throw new NotFoundError("type_mismatch");
    const extra = enrichment ? enrichment(showId, "movie", details) : null;
    const cast = await resolveCast(client, store, showId, details, [], castEarly);
    const meta = toMeta(details, "movie", null, [], cast);
    meta.id = publicId;
    meta.behaviorHints = { ...(meta.behaviorHints || {}), defaultVideoId: publicId };
    const { record: stored, pending } = extra ? await extra : { record: null, pending: false };
    const official = await datasetRating(stored, publicId, imdbRatings);
    const record = withDatasetRating(stored, official);
    applyEnrichment(meta, record, { titleUrl: titleUrl && record && !record.none ? titleUrl : "" });
    applyDatasetRating(meta, official);
    await applyAnime(meta, record, "movie");
    const imdbId = meta.imdb_id || (/^tt[0-9]{5,}$/.test(publicId) ? publicId : "");
    const [posterKnown] = await Promise.all([imdbPoster(meta, imdbId, posterCheck), imdbRatingFallback(meta, record, "movie", imdbId, ratingCheck)]);
    const franchise = record && !record.none && record.ids?.tmdb ? { tmdb: record.ids.tmdb, collection: record.collection } : null;
    return { meta, complete: !pending && posterKnown, hints: storeHints(record), franchise };
  }

  const details = await client.details(showId);
  if (!details?.post_info) throw new NotFoundError();
  if (!toMeta(details, "series", [])) throw new NotFoundError("type_mismatch");

  const extra = enrichment ? enrichment(showId, "series", details) : null;
  const ledger = createSeasonLedger(store?.indexDb || store);
  const discovery = await discoverSeasons(client, store, showId, details, { fanout, ledger });
  // Seasons found only by probing may miss seasons added years later (their
  // ids are far from the first season's): the Iraqi sync
  // (scripts/iraq-season-sync.mjs, /_cbx/seasons/wanted.json) reads this
  // series first.
  if (!discovery.confirmed) {
    if (ledger) await ledger.opened(showId).catch(() => {});
    // Keep the one-shot plugin sync queue for compatibility; the permanent
    // ledger independently retains the series until its Iraq report arrives.
    if (client.remaining() > 4) await markWanted(store, showId);
  }
  const { seasonEpisodes, complete: episodesComplete, firstError } = await loadEpisodes(client, discovery.seasons, { fanout });
  // If every season request failed the episode list is unknown: report an error
  // instead of returning a series with no episodes.
  if (discovery.seasons.length > 0 && seasonEpisodes.length === 0 && firstError) throw firstError;

  const cast = await resolveCast(client, store, showId, details, discovery.cast);
  const videos = buildVideos(publicId, seasonEpisodes);
  const loadedSeasons = seasonEpisodes.map((s) => s.season);
  const meta = toMeta(details, "series", videos, loadedSeasons, cast);
  meta.id = publicId;
  const { record: stored, pending } = extra ? await extra : { record: null, pending: false };
  const official = await datasetRating(stored, publicId, imdbRatings);
  const record = withDatasetRating(stored, official);
  applyEnrichment(meta, record, { titleUrl: titleUrl && record && !record.none ? titleUrl : "" });
  applyDatasetRating(meta, official);
  await applyAnime(meta, record, "series");
  // Episodes without a picture show the series background (or the season
  // poster) instead of an empty frame.
  for (const v of meta.videos || []) if (!v.thumbnail && (meta.background || v.seasonPoster)) v.thumbnail = meta.background || v.seasonPoster;
  const imdbId = meta.imdb_id || (/^tt[0-9]{5,}$/.test(publicId) ? publicId : "");
  const [posterKnown] = await Promise.all([imdbPoster(meta, imdbId, posterCheck), imdbRatingFallback(meta, record, "series", imdbId, ratingCheck)]);
  if (hasScheduledVideos(meta, record)) meta.behaviorHints = { ...(meta.behaviorHints || {}), hasScheduledVideos: true };
  // A series page without one episode CinemaBox already has (the series was
  // listed before its episodes were uploaded, or every season answered empty)
  // is never a finished page: it is built again on the next open instead of
  // being kept for days (3.34.0: 25 of 400 series pages checked were empty
  // while CinemaBox had their episodes).
  const playable = (meta.videos || []).some((v) => !v?.upcoming && v?.available !== false);
  const hints = { ...(storeHints(record) || {}), seasonsConfirmed: Boolean(discovery.confirmed) };
  return { meta, complete: playable && discovery.complete && episodesComplete && !pending && posterKnown, hints };
}
