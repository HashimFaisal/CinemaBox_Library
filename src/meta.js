import { CACHE } from "./config.js";
import { NotFoundError } from "./cinemabox.js";
import { buildVideos, extractCast, parseContentId, toMeta } from "./mappers.js";
import { discoverSeasons, loadEpisodes, markWanted } from "./seasons.js";
import { applyEnrichment } from "./enrich-meta.js";

// CinemaBox includes the cast section only in uncached responses. Cast seen once is
// remembered per show; when it is missing one uncached request is made. Shows
// without any cast on CinemaBox are remembered too (no repeated requests).
export async function resolveCast(client, store, showId, details, harvested = []) {
  const key = `cast:${showId}`;
  const live = extractCast(details);
  let cast = live.length ? live : harvested;
  if (!cast.length) {
    const stored = await store.get(key);
    if (Array.isArray(stored)) return stored;
    if (stored?.none) return [];
    try {
      cast = extractCast(await client.detailsUncached(showId));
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

// Returns { meta, complete } or throws NotFoundError / UpstreamError.
// options.enrichment(showId, type, details) -> Promise<{ record, pending }>
// (never rejects) starts the TMDB/OMDb enrichment in parallel with the
// CinemaBox requests; its wait is bounded by ENRICH.waitMs. Partial when the
// enrichment is still pending so the next open gets it.
// options.metaId: id the meta is published under (the requested id: cbx_N or
// a universal id resolved to this title, ids.js); defaults to cbx_N.
export async function resolveMeta(client, store, type, id, { metaId = null, fanout = null, enrichment = null, titleUrl = "" } = {}) {
  const showId = parseContentId(id);
  if (!showId) throw new NotFoundError("invalid_id");
  const publicId = metaId || id;

  const details = await client.details(showId);
  if (!details?.post_info) throw new NotFoundError();

  if (type === "movie") {
    if (!toMeta(details, "movie")) throw new NotFoundError("type_mismatch");
    const extra = enrichment ? enrichment(showId, "movie", details) : null;
    const cast = await resolveCast(client, store, showId, details);
    const meta = toMeta(details, "movie", null, [], cast);
    meta.id = publicId;
    meta.behaviorHints = { ...(meta.behaviorHints || {}), defaultVideoId: publicId };
    const { record, pending } = extra ? await extra : { record: null, pending: false };
    applyEnrichment(meta, record, { titleUrl: titleUrl && record && !record.none ? titleUrl : "" });
    return { meta, complete: !pending };
  }

  if (!toMeta(details, "series", [])) throw new NotFoundError("type_mismatch");

  const extra = enrichment ? enrichment(showId, "series", details) : null;
  const discovery = await discoverSeasons(client, store, showId, details, { fanout });
  // Seasons found only by probing may miss seasons added years later: ask the
  // plugin (next time it runs on the user's device) to read this series first.
  if (discovery.source === "probed" && client.remaining() > 4) await markWanted(store, showId);
  const { seasonEpisodes, complete: episodesComplete, firstError } = await loadEpisodes(client, discovery.seasons, { fanout });
  // If every season request failed the episode list is unknown: report an error
  // instead of returning a series with no episodes.
  if (discovery.seasons.length > 0 && seasonEpisodes.length === 0 && firstError) throw firstError;

  const cast = await resolveCast(client, store, showId, details, discovery.cast);
  const videos = buildVideos(publicId, seasonEpisodes);
  const loadedSeasons = seasonEpisodes.map((s) => s.season);
  const meta = toMeta(details, "series", videos, loadedSeasons, cast);
  meta.id = publicId;
  const { record, pending } = extra ? await extra : { record: null, pending: false };
  applyEnrichment(meta, record, { titleUrl: titleUrl && record && !record.none ? titleUrl : "" });
  return { meta, complete: discovery.complete && episodesComplete && !pending };
}
