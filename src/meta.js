import { CACHE } from "./config.js";
import { NotFoundError } from "./cinemabox.js";
import { buildVideos, extractCast, parseContentId, toMeta } from "./mappers.js";
import { discoverSeasons, loadEpisodes } from "./seasons.js";

// CinemaBox includes the cast section only in some responses (typically the first
// request from an IP). Cast seen once is remembered per show.
async function resolveCast(store, showId, details, harvested = []) {
  const key = `cast:${showId}`;
  const live = extractCast(details);
  const cast = live.length ? live : harvested;
  if (cast.length) {
    await store.put(key, cast, CACHE.cast);
    return cast;
  }
  const stored = await store.get(key);
  return Array.isArray(stored) ? stored : [];
}

// Returns { meta, complete } or throws NotFoundError / UpstreamError.
export async function resolveMeta(client, store, type, id, { fanout = null } = {}) {
  const showId = parseContentId(id);
  if (!showId) throw new NotFoundError("invalid_id");

  const details = await client.details(showId);
  if (!details?.post_info) throw new NotFoundError();

  if (type === "movie") {
    if (!toMeta(details, "movie")) throw new NotFoundError("type_mismatch");
    const cast = await resolveCast(store, showId, details);
    return { meta: toMeta(details, "movie", null, [], cast), complete: true };
  }

  if (!toMeta(details, "series", [])) throw new NotFoundError("type_mismatch");

  const discovery = await discoverSeasons(client, store, showId, details, { fanout });
  const { seasonEpisodes, complete: episodesComplete, firstError } = await loadEpisodes(client, discovery.seasons, { fanout });
  // If every season request failed the episode list is unknown: report an error
  // instead of returning a series with no episodes.
  if (discovery.seasons.length > 0 && seasonEpisodes.length === 0 && firstError) throw firstError;

  const cast = await resolveCast(store, showId, details, discovery.cast);
  const metaId = `cbx_${showId}`;
  const videos = buildVideos(metaId, seasonEpisodes);
  const loadedSeasons = seasonEpisodes.map((s) => s.season);
  const meta = toMeta(details, "series", videos, loadedSeasons, cast);
  return { meta, complete: discovery.complete && episodesComplete };
}
