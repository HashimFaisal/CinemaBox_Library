export async function mapHomeItem(item, catalog, selectedGenre, providedInfo = null, requestUrl, resolveImdb = false, deps) {
  const {
    matchesGenre, yearOf, dateTextOf, getHomeReleaseYear, findImdbMeta,
    writeSourceMeta, proxyCinemaBoxImage, genreNames
  } = deps;
  // Match Nuvio's catalog flow: catalog requests return preview metadata only.
  // Full CinemaBox post_info and series videos are resolved by the /meta resource
  // when the user opens an item, so one unavailable detail endpoint cannot hide a shelf.
  const info = providedInfo || item;
  if (!matchesGenre(info, item, selectedGenre)) return null;
  const title = String(info.title || info.name || info.original_title || info.original_name ||
    item.title || item.name || item.original_title || item.original_name || "").trim();
  if (!title) return null;
  let year = yearOf(
    info.release_date || info.releaseDate || info.release_year || info.releaseYear ||
    info.first_air_date || info.firstAirDate || info.air_date || info.airDate ||
    info.premiere_date || info.premiereDate || info.premiered || info.year ||
    info.release_info || info.releaseInfo || info.release ||
    item.release_date || item.releaseDate || item.release_year || item.releaseYear ||
    item.first_air_date || item.firstAirDate || item.air_date || item.airDate ||
    item.premiere_date || item.premiereDate || item.premiered || item.year ||
    item.release_info || item.releaseInfo || item.release
  );
  // Home previews omit release dates for many items. Resolve only missing years,
  // with the caller's bounded mapLimit concurrency, and cache the small result.
  if (!year && item.id != null) {
    year = await getHomeReleaseYear(item, catalog.type, requestUrl);
  }
  const directImdb = String(info.imdb_id || info.imdb || item.imdb_id || item.imdb || "").trim();
  const directTmdb = String(
    info.tmdb_id || info.tmdbId || info.tmdb?.id ||
    item.tmdb_id || item.tmdbId || item.tmdb?.id || ""
  ).trim();
  const matched = /^tt\d{7,10}$/i.test(directImdb)
    ? { id: directImdb, name: title }
    : /^\d+$/.test(directTmdb)
      ? { id: "tmdb:" + directTmdb, name: title }
      : resolveImdb ? await findImdbMeta(catalog.type, title, year) : null;
  // Prefer public IMDb/TMDB IDs, but never drop a valid CinemaBox shelf item
  // just because external title matching failed. The cbx_ prefix is declared
  // by this catalog's meta resource and resolves through the source-meta route.
  const outputId = matched?.id || (item.id != null ? "cbx_" + String(item.id) : "");
  if (!outputId) return null;
  const image = info.image || info.poster || info.image_url || info.poster_url ||
    info.poster_path || info.thumbnail || info.thumb ||
    item.image || item.poster || item.image_url || item.poster_url ||
    item.poster_path || item.thumbnail || item.thumb || item.style?.image;
  const background = info.banner || info.background_image || info.backgroundImage ||
    info.backdrop || info.backdrop_path || info.background ||
    item.banner || item.background_image || item.backgroundImage ||
    item.backdrop || item.backdrop_path || item.background || item.style?.background;
  const landscapePoster = info.landscapePoster || info.landscape_poster ||
    info.landscape_image || info.landscapeImage ||
    item.landscapePoster || item.landscape_poster || item.landscape_image || item.landscapeImage;
  const logo = info.logo || info.logo_url || item.logo || item.logo_url || item.style?.logo;
  const rawPosterShape = String(info.posterShape || info.poster_shape ||
    item.posterShape || item.poster_shape || "").trim().toLowerCase();
  const posterShape = ["square", "landscape", "poster"].includes(rawPosterShape)
    ? rawPosterShape : undefined;
  const released = info.released || info.release_date || info.releaseDate ||
    info.first_air_date || info.firstAirDate || info.air_date || info.airDate ||
    info.premiere_date || info.premiereDate ||
    item.released || item.release_date || item.releaseDate ||
    item.first_air_date || item.firstAirDate || item.air_date || item.airDate ||
    item.premiere_date || item.premiereDate;
  const runtime = info.runtime ?? item.runtime;
  const status = info.status || item.status;
  const rating = info.rating?.value ?? info.rating?.score ?? info.rating ??
    info.imdbRating ?? info.imdb_rating ??
    item.rating?.value ?? item.rating?.score ?? item.rating ??
    item.imdbRating ?? item.imdb_rating;
  const sourceMeta = { ...info, imdb_id: /^tt\d{7,10}$/i.test(String(matched?.id || "")) ? matched.id : (info.imdb_id || info.imdb), tmdb_id: info.tmdb_id || info.tmdbId || info.tmdb?.id || item.tmdb_id || item.tmdbId || item.tmdb?.id };
  // Only TMDB IDs need a source-to-TMDB lookup record. cbx_ IDs resolve their
  // full source metadata lazily in /meta, avoiding one cache write per catalog card.
  if (matched?.id && item.id != null) {
    await writeSourceMeta(catalog.type, item.id, sourceMeta, requestUrl, false);
  }
  return {
    id: outputId, type: catalog.type, name: matched?.name || title,
    poster: proxyCinemaBoxImage(matched?.poster || image, requestUrl) || undefined,
    banner: proxyCinemaBoxImage(background, requestUrl) || undefined,
    background: proxyCinemaBoxImage(matched?.background || background, requestUrl) || undefined,
    landscapePoster: proxyCinemaBoxImage(landscapePoster, requestUrl) || undefined,
    logo: proxyCinemaBoxImage(logo, requestUrl) || undefined,
    posterShape,
    description: info.description || item.description || undefined,
    releaseInfo: year || yearOf(matched?.releaseInfo) || undefined,
    released: dateTextOf(released),
    runtime: runtime == null ? undefined : String(runtime),
    status: status == null ? undefined : String(status),
    genres: genreNames(info, item),
    imdbRating: rating == null ? undefined : String(rating)
  };
}
