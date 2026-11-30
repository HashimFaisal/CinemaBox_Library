import { MAX_SEASON_REQUESTS } from "./config.js";
import { NotFoundError } from "./cinemabox.js";
import { buildVideos, extractSeasons, parseContentId, toMeta } from "./mappers.js";

// Returns { meta, complete } or throws NotFoundError / UpstreamError.
export async function resolveMeta(client, type, id) {
  const showId = parseContentId(id);
  if (!showId) throw new NotFoundError("invalid_id");

  const details = await client.details(showId);
  if (!details?.post_info) throw new NotFoundError();

  if (type === "movie") {
    const meta = toMeta(details, "movie");
    if (!meta) throw new NotFoundError("type_mismatch");
    return { meta, complete: true };
  }

  if (!toMeta(details, "series", [])) throw new NotFoundError("type_mismatch");

  const seasons = extractSeasons(details).slice(0, MAX_SEASON_REQUESTS);
  const results = await Promise.allSettled(seasons.map((season) => client.seasonPlayer(season.id)));
  let complete = true;
  const seasonEpisodes = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      seasonEpisodes.push({ season: seasons[index], episodes: result.value?.episodes });
    } else {
      complete = false;
    }
  });
  // If every season request failed the episode list is unknown: report an error
  // instead of returning a series with no episodes.
  if (seasons.length > 0 && seasonEpisodes.length === 0) {
    throw results.find((r) => r.status === "rejected").reason;
  }
  const metaId = `cbx_${showId}`;
  const videos = buildVideos(metaId, seasonEpisodes);
  const meta = toMeta(details, "series", videos, seasons);
  return { meta, complete };
}
