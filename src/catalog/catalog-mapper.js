function imdbRatingFrom(...items) {
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const direct = item.imdbRating ?? item.imdb_rating;
    const sources = [
      item.rating?.sources,
      item.ratings,
      item.ratingSources,
      item.rating_sources
    ].flatMap(value => Array.isArray(value) ? value : []);
    const imdbSource = sources.find(source => /\bimdb\b/i.test(String(
      source?.title || source?.name || source?.source || source?.provider || ""
    )));
    const raw = direct ?? imdbSource?.value ?? imdbSource?.rating;
    if (raw == null || raw === "") continue;
    const match = String(raw).trim().match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*10)?$/);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 10) return String(value);
  }
  return undefined;
}

export async function mapHomeItem(item, catalog, selectedGenre, providedInfo = null, requestUrl, resolveImdb = false, deps) {
  const {
    matchesGenre, yearOf, dateTextOf, findImdbMeta,
    writeSourceMeta, proxyCinemaBoxImage, genreNames
  } = deps;
  // Match Nuvio's catalog flow: catalog requests return preview metadata only.
  // Full CinemaBox post_info and series videos are resolved by the /meta resource
  // when the user opens an item, so one unavailable detail endpoint cannot hide a shelf.
  let info = providedInfo || item;
  if (!matchesGenre(info, item, selectedGenre)) return null;
  const title = String(info.title || info.name || info.original_title || info.original_name ||
    item.title || item.name || item.original_title || item.original_name || "").trim();
  if (!title) return null;
  let year = yearOf(
    info.release_date || info.releaseDate || info.release_year || info.releaseYear ||
    info.first_air_date || info.firstAirDate || info.air_date || info.airDate ||
    info.premiere_date || info.premiereDate || info.premiered || info.year ||
    info.released || info.release_info || info.releaseInfo || info.release || info.year_of_release ||
    item.release_date || item.releaseDate || item.release_year || item.releaseYear ||
    item.first_air_date || item.firstAirDate || item.air_date || item.airDate ||
    item.premiere_date || item.premiereDate || item.premiered || item.year ||
    item.released || item.release_info || item.releaseInfo || item.release || item.year_of_release
  );
  let rating = imdbRatingFrom(info, item);
  let detailsLoaded = false;
  if ((!year || rating == null) && typeof deps.getCatalogDetails === "function") {
    const details = await deps.getCatalogDetails(item, catalog.type);
    if (details && typeof details === "object") {
      info = { ...info, ...details };
      year = year || yearOf(
        details.release_date || details.releaseDate || details.release_year ||
        details.releaseYear || details.first_air_date || details.firstAirDate ||
        details.air_date || details.airDate || details.premiere_date ||
        details.premiereDate || details.premiered || details.year ||
        details.released || details.release_info || details.releaseInfo ||
        details.release || details.year_of_release
      );
      rating = rating ?? imdbRatingFrom(details);
      detailsLoaded = true;
    }
  }
  // Catalog responses stay lightweight previews, matching Nuvio's catalog flow.
  // Missing release years are not hydrated with per-item detail requests; /meta owns full details.
  const directImdb = String(info.imdb_id || info.imdbId || info.imdbID || info.imdb ||
    item.imdb_id || item.imdbId || item.imdbID || item.imdb || "").trim();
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
  const image = info.poster || info.poster_url || info.posterUrl || info.poster_path ||
    info.posterImage || info.poster_image || info.image || info.image_url || info.imageUrl ||
    info.thumbnail || info.thumb || info.thumb_url || info.cover || info.cover_url ||
    info.cover_image || info.coverImage ||
    item.poster || item.poster_url || item.posterUrl || item.poster_path ||
    item.posterImage || item.poster_image || item.image || item.image_url || item.imageUrl ||
    item.thumbnail || item.thumb || item.thumb_url || item.cover || item.cover_url ||
    item.cover_image || item.coverImage ||
    info.style?.image || item.style?.image;
  const background = info.banner || info.background_image || info.backgroundImage || info.background_url ||
    info.backdrop || info.backdrop_path || info.backdropPath || info.backdrop_url ||
    info.background || info.cover_landscape || info.coverLandscape || info.landscape ||
    item.banner || item.background_image || item.backgroundImage || item.background_url ||
    item.backdrop || item.backdrop_path || item.backdropPath || item.backdrop_url ||
    item.background || item.cover_landscape || item.coverLandscape || item.landscape ||
    info.style?.background || item.style?.background;
  const landscapePoster = info.landscapePoster || info.landscape_poster || info.landscape_poster_url ||
    info.landscapePosterUrl || info.landscape_image || info.landscapeImage ||
    item.landscapePoster || item.landscape_poster || item.landscape_poster_url ||
    item.landscapePosterUrl || item.landscape_image || item.landscapeImage;
  const logo = info.logo || info.logo_url || item.logo || item.logo_url || item.style?.logo;
  const rawPosterShape = String(info.posterShape || info.poster_shape ||
    item.posterShape || item.poster_shape || "").trim().toLowerCase();
  const posterShape = ["square", "landscape", "poster"].includes(rawPosterShape)
    ? rawPosterShape : undefined;
  const released = info.released || info.release_date || info.releaseDate ||
    info.first_air_date || info.firstAirDate || info.air_date || info.airDate ||
    info.premiere_date || info.premiereDate || info.premiered ||
    item.released || item.release_date || item.releaseDate ||
    item.first_air_date || item.firstAirDate || item.air_date || item.airDate ||
    item.premiere_date || item.premiereDate || item.premiered;
  const runtime = info.runtime ?? info.duration ?? info.length ?? info.episode_runtime ??
    item.runtime ?? item.duration ?? item.length ?? item.episode_runtime;
  const status = info.status || item.status;
  // Nuvio's imdbRating field is reserved for an IMDb-sourced score.
  // Generic provider ratings and TMDB vote averages must not be mislabeled.
  rating = rating ?? imdbRatingFrom(info, item);
  const sourceMeta = { ...item, ...info,
    imdb_id: /^tt\d{7,10}$/i.test(String(matched?.id || "")) ? matched.id :
      (info.imdb_id || info.imdbId || info.imdbID || info.imdb ||
        item.imdb_id || item.imdbId || item.imdbID || item.imdb),
    tmdb_id: info.tmdb_id || info.tmdbId || info.tmdb?.id ||
      item.tmdb_id || item.tmdbId || item.tmdb?.id
  };
  // Only TMDB IDs need a source-to-TMDB lookup record. cbx_ IDs resolve their
  // full source metadata lazily in /meta, avoiding one cache write per catalog card.
  if (matched?.id && item.id != null) {
    await writeSourceMeta(catalog.type, item.id, sourceMeta, requestUrl, detailsLoaded);
  }
  return {
    id: outputId, type: catalog.type, name: title,
    poster: proxyCinemaBoxImage(image || matched?.poster, requestUrl) || undefined,
    banner: proxyCinemaBoxImage(background, requestUrl) || undefined,
    background: proxyCinemaBoxImage(background || matched?.background, requestUrl) || undefined,
    landscapePoster: proxyCinemaBoxImage(landscapePoster, requestUrl) || undefined,
    logo: proxyCinemaBoxImage(logo, requestUrl) || undefined,
    posterShape,
    description: info.description || info.overview || info.plot || info.synopsis || info.summary ||
      item.description || item.overview || item.plot || item.synopsis || item.summary || undefined,
    releaseInfo: year || yearOf(matched?.releaseInfo) || undefined,
    released: dateTextOf(released),
    runtime: runtime == null ? undefined : String(runtime),
    status: status == null ? undefined : String(status),
    genres: genreNames(info, item),
    imdbRating: rating == null ? undefined : String(rating)
  };
}
