import { mapHomeItem as mapNuvioCatalogItem } from "./catalog/catalog-mapper.js";
import { buildPagedSourceCatalog as buildNuvioPagedSourceCatalog, fetchHomeSectionPage as fetchNuvioHomeSectionPage, fetchPagedSourcePage as fetchNuvioPagedSourcePage } from "./catalog/catalog-data.js";
import { CURATED_CATALOGS, HOME_CATALOGS, MANIFEST, PAGE_SIZE, VERIFIED_SOURCE_CATALOGS } from "./catalog/catalog-definitions.js";
import { extractHomeSections as parseHomeSections, extractSectionItems as parseSectionItems, matchesHomeSection as matchesNuvioHomeSection, matchesMediaType, normalizeMediaType } from "./catalog/catalog-parser.js";
const API_BASES = ["https://pucinema.albox.co/api/v4", "https://cinema.albox.co/api/v4"];
const CINEMETA = "https://v3-cinemeta.strem.io";
const SOURCE_PAGE_SIZE = 25;
const SOURCE_PAGES_PER_REQUEST = 2;
const DEFAULT_LANGUAGE = "ar";
const DEFAULT_REGION = "US";
const MAX_SOURCE_PAGES_PER_INVOCATION = 20;
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, OPTIONS",
    "cache-control": "public, max-age=60, s-maxage=600",
    ...headers
  }});
}
function normalizeTitle(value) {
  return String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[ıİ]/g, "i").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه")
    .replace(/ى/g, "ي").replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .trim().replace(/\s+/g, " ");
}
function episodeRuntimeMinutes(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  const raw = String(value).trim().toLowerCase();
  if (!raw) return null;
  const clock = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (clock) {
    const hours = Number(clock[1]);
    const minutes = Number(clock[2]);
    const seconds = Number(clock[3] || 0);
    return hours * 60 + minutes + (seconds >= 30 ? 1 : 0);
  }
  const hours = raw.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/);
  const minutes = raw.match(/(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)\b/);
  const seconds = raw.match(/(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\b/);
  if (hours || minutes || seconds) {
    const total = Number(hours?.[1] || 0) * 60 +
      Number(minutes?.[1] || 0) + Number(seconds?.[1] || 0) / 60;
    return total > 0 ? Math.round(total) : null;
  }
  const numeric = Number(raw);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}
function dateTextOf(value) {
  if (value == null || value === "") return undefined;
  const raw = String(value).trim();
  const numericTimestamp = typeof value === "number" ||
    (typeof value === "string" && /^\d{10,13}$/.test(raw));
  if (numericTimestamp) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 1000000000) {
      const timestamp = numeric > 100000000000 ? numeric : numeric * 1000;
      const date = new Date(timestamp);
      if (Number.isFinite(date.getTime())) return date.toISOString().slice(0, 10);
    }
  }
  return raw;
}
function yearOf(value) {
  if (value == null || value === "") return "";
  const n = Number(value);
  if (Number.isFinite(n) && n > 1000000000) {
    const timestamp = n > 100000000000 ? n : n * 1000;
    const date = new Date(timestamp);
    if (Number.isFinite(date.getTime())) return String(date.getUTCFullYear());
  }
  const m = String(value).match(/\b(?:19|20)\d{2}\b/);
  return m ? m[0] : "";
}
function sortByReleaseYearDesc(metas) {
  return metas.map((meta, index) => ({ meta, index })).sort((a, b) => {
    const yearA = Number(yearOf(a.meta?.releaseInfo)) || 0;
    const yearB = Number(yearOf(b.meta?.releaseInfo)) || 0;
    return yearB - yearA || a.index - b.index;
  }).map(entry => entry.meta);
}
function proxyCinemaBoxImage(value, requestUrl) {
  if (typeof value !== "string" || !value) return value;
  try {
    const source = new URL(value);
    const allowedHosts = new Set(["online01.albox.co", "online02.albox.co"]);
    if (source.protocol !== "https:" || !allowedHosts.has(source.hostname) ||
        !/^\/shows\/[A-Za-z0-9-]+\.(?:jpe?g|png|webp)$/i.test(source.pathname)) return value;
    const proxy = new URL("/_image", requestUrl);
    proxy.searchParams.set("url", source.href);
    return proxy.href;
  } catch (_) { return value; }
}
function normalizeLocale(value) {
  const locale = String(value || DEFAULT_LANGUAGE).trim();
  return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(locale) ? locale : DEFAULT_LANGUAGE;
}
function normalizeRegion(value) {
  const region = String(value || DEFAULT_REGION).trim().toUpperCase();
  return /^[A-Z]{2}$/.test(region) ? region : DEFAULT_REGION;
}
function parseAddonPath(pathname) {
  const parts = String(pathname || "").split("/").filter(Boolean);
  const rawConfig = {};
  while (parts.length) {
    const separator = parts[0].indexOf("=");
    if (separator <= 0) break;
    let key, value;
    try {
      key = decodeURIComponent(parts[0].slice(0, separator));
      value = decodeURIComponent(parts[0].slice(separator + 1));
    } catch (_) { break; }
    if (key !== "language" && key !== "region") break;
    rawConfig[key] = value;
    parts.shift();
  }
  return { parts, config: {
    language: normalizeLocale(rawConfig.language),
    region: normalizeRegion(rawConfig.region)
  }};
}
function requestConfigKey(requestUrl) {
  try {
    const config = parseAddonPath(new URL(requestUrl).pathname).config;
    return encodeURIComponent(config.language) + "/" + encodeURIComponent(config.region);
  } catch (_) {
    return encodeURIComponent(DEFAULT_LANGUAGE) + "/" + encodeURIComponent(DEFAULT_REGION);
  }
}
async function fetchJson(url, options = {}) {
  const origin = new URL(url).origin;
  // Send non-account-specific application headers accepted by CinemaBox.
  // The alternate host is checked because it may expose metadata absent on the
  // primary host; its response is not assumed to contain a season list.
  const response = await fetch(url, { headers: {
    accept: "application/json",
    "accept-language": normalizeLocale(options.language),
    "user-agent": "CinemaBox-Library/0.1",
    "device-id": "cinemabox-library",
    "device-model": "Android",
    "device-os-version": "16",
    "device-store": "googleplay",
    "app-version": "4.6.12",
    "x-hide-sensitive-content": "true",
    "x-local-before": "false",
    referer: origin + "/", origin
  }});
  if (!response.ok) {
    const error = new Error("Upstream HTTP " + response.status);
    error.status = response.status;
    throw error;
  }
  return response.json();
}
async function cinemaBoxSearch(type, term, page, filters = {}, language = DEFAULT_LANGUAGE, requestBudget = null) {
  const accepted = type === "movie" ? ["MOVIE", "FILM"] : ["TV", "SERIES", "SHOW"];
  const params = new URLSearchParams({
    page_size: String(SOURCE_PAGE_SIZE), page_number: String(page), q: term || ""
  });
  if (filters.categoryId) params.set("category_id", filters.categoryId);
  if (filters.genre && filters.filter !== "genre-scan") params.set("genre", filters.genre);
  if (filters.sort) params.set("sort", filters.sort);
  const path = "/search?" + params.toString();
  const results = await Promise.allSettled(API_BASES.map(async base => {
    if (requestBudget) requestBudget.used++;
    const data = await fetchJson(base + path, { language });
    if (!data || !Array.isArray(data.results)) {
      throw new Error("CinemaBox search returned an invalid results payload");
    }
    const rows = data.results.filter(item =>
      item && item.id != null && matchesMediaType(item, type));
    return {
      rows,
      currentPage: Number(data.pagination?.current_page) || page,
      totalPages: Number(data.pagination?.total_pages) || 0,
      pageSize: Number(data.pagination?.page_size || data.pagination?.per_page || data.pagination?.limit) || data.results.length
    };
  }));
  const successful = results.filter(result => result.status === "fulfilled")
    .map(result => result.value);
  if (!successful.length) {
    const failed = results.find(result => result.status === "rejected");
    throw failed?.reason || new Error("CinemaBox API unavailable");
  }

  // Merge both source hosts in their configured order. Duplicate CinemaBox IDs
  // are enriched from the secondary host without changing the primary values.
  const byId = new Map();
  for (const source of successful) {
    for (const item of source.rows) {
      const id = String(item.id);
      const existing = byId.get(id);
      byId.set(id, existing ? mergeCinemaBoxInfo(existing, item) : item);
    }
  }
  return {
    rows: [...byId.values()],
    currentPage: Math.max(page, ...successful.map(source => source.currentPage)),
    totalPages: Math.max(0, ...successful.map(source => source.totalPages)),
    // A 404 means this host does not expose this API route; do not block
    // pagination when another configured host returned a valid page. Retry
    // the same page only for transient failures (network errors / 5xx / 429).
    incomplete: results.some(result => result.status === "rejected" &&
      Number(result.reason?.status) !== 404),
    pageSize: Math.max(0, ...successful.map(source => source.pageSize || source.rows.length))
  };
}
function mergeCinemaBoxInfo(primary, secondary) {
  const merged = { ...(secondary || {}), ...(primary || {}) };
  for (const [key, value] of Object.entries(secondary || {})) {
    if (merged[key] == null || merged[key] === "" ||
        (Array.isArray(merged[key]) && !merged[key].length)) merged[key] = value;
  }
  return merged;
}
function extractSeriesSections(payload) {
  const sections = [
    ...((Array.isArray(payload?.sections) ? payload.sections : [])),
    ...((Array.isArray(payload?.Sections) ? payload.Sections : [])),
    ...((Array.isArray(payload?.data?.sections) ? payload.data.sections : [])),
    ...((Array.isArray(payload?.data?.Sections) ? payload.data.Sections : []))
  ];
  const rowsOf = value => {
    if (Array.isArray(value)) return value;
    if (Array.isArray(value?.data)) return value.data;
    if (Array.isArray(value?.items)) return value.items;
    if (Array.isArray(value?.results)) return value.results;
    return [];
  };
  const allRows = sections.flatMap(section =>
    rowsOf(section?.data).length ? rowsOf(section.data) :
      rowsOf(section?.items).length ? rowsOf(section.items) :
        rowsOf(section?.results)
  );
  const markerOf = value => String(value?.card_type || value?.cardType ||
    value?.item_type || value?.itemType || value?.content_type ||
    value?.contentType || value?.type || "").toLowerCase().replace(/[\s_-]+/g, "");
  const isSeason = value => {
    const marker = markerOf(value);
    return marker === "season" || marker === "seasonposter" ||
      marker === "tvseason" || marker === "seasoncard";
  };
  const isEpisode = value => {
    const marker = markerOf(value);
    return marker === "episode" || marker === "episodecard" ||
      marker === "tvepisode";
  };

  // The official CinemaBox app reads seasons from the LAST_SEASONS shelf
  // embedded in the dynamic Post response. Data.type is not a reliable
  // discriminator for rows inside this dedicated shelf.
  const lastSeasonSections = sections.filter(section =>
    String(section?.section_type || section?.sectionType || "").trim().toUpperCase() === "LAST_SEASONS"
  );
  const publishedSeasonRows = lastSeasonSections.flatMap(section =>
    rowsOf(section?.data)
  ).filter(season => season && season.id != null);

  // Preserve compatibility with alternate season shapes already observed.
  const seasonSections = sections.filter(section => {
    const marker = (String(section?.section_type || section?.sectionType || "") + " " +
      String(section?.title || section?.name || "")).toLowerCase();
    return marker.includes("season");
  });
  const seasonSources = [
    payload?.seasons, payload?.Seasons, payload?.season_list, payload?.seasonList,
    payload?.data?.seasons, payload?.data?.Seasons,
    payload?.post_info?.seasons, payload?.post_info?.Seasons,
    ...seasonSections.map(section => section?.data ?? section?.items ?? section?.results)
  ];
  const explicitSeasonCards = allRows.filter(card =>
    card && card.id != null && isSeason(card)
  );
  const declaredSeasons = seasonSources.flatMap(rowsOf).filter(season =>
    season && season.id != null && (isSeason(season) || !markerOf(season) ||
      String(season?.section_type || "").toLowerCase().includes("season"))
  );
  const seasons = [];
  const seasonIds = new Set();
  for (const season of [...publishedSeasonRows, ...explicitSeasonCards, ...declaredSeasons]) {
    const id = String(season.id);
    if (seasonIds.has(id)) continue;
    seasonIds.add(id);
    seasons.push(season);
  }
  const directEpisodes = [
    ...allRows.filter(episode => episode && episode.id != null && isEpisode(episode)),
    ...rowsOf(payload?.episodes), ...rowsOf(payload?.Episodes),
    ...rowsOf(payload?.Episoedes), ...rowsOf(payload?.episoedes),
    ...rowsOf(payload?.data?.episodes), ...rowsOf(payload?.data?.Episodes),
    ...rowsOf(payload?.data?.Episoedes)
  ];
  return { seasons, directEpisodes, hasLastSeasonsSection: lastSeasonSections.length > 0 };
}
function extractEpisodeRows(payload) {
  const candidates = [
    payload?.episodes, payload?.Episodes, payload?.Episoedes, payload?.episoedes,
    payload?.data?.episodes, payload?.data?.Episodes, payload?.data?.Episoedes,
    payload?.results, payload?.data?.results, payload?.data, payload?.items
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
  }
  return extractSeriesSections(payload).directEpisodes;
}

function playerBelongsToSeries(payload, info, sourceId) {
  const episodes = extractEpisodeRows(payload);
  const objects = [
    payload, payload?.data, payload?.season, payload?.season_info,
    payload?.seasonInfo, payload?.data?.season, payload?.data?.season_info,
    payload?.data?.seasonInfo, payload?.show, payload?.series,
    payload?.data?.show, payload?.data?.series, payload?.post_info,
    ...episodes
  ].filter(value => value && typeof value === "object" && !Array.isArray(value));
  const idKeys = ["show_id", "showId", "series_id", "seriesId", "tv_show_id",
    "tvShowId", "post_id", "postId", "parent_show_id", "parentShowId"];
  const titleKeys = ["show_title", "showTitle", "series_title", "seriesTitle",
    "post_title", "postTitle", "parent_show_title", "parentShowTitle"];
  const ids = objects.flatMap(value => idKeys
    .filter(key => value[key] != null && value[key] !== "")
    .map(key => String(value[key])));
  const titles = objects.flatMap(value => titleKeys
    .filter(key => value[key] != null && value[key] !== "")
    .map(key => normalizeTitle(value[key])));
  const expectedTitle = normalizeTitle(info?.title);
  if (ids.length) {
    if (ids.some(id => id !== String(sourceId))) return false;
  } else if (!titles.length || !expectedTitle || titles.some(title => title !== expectedTitle)) {
    return false;
  }
  if (titles.length && (!expectedTitle || titles.some(title => title !== expectedTitle))) {
    return false;
  }
  return true;
}
async function getDetails(item, type, language = DEFAULT_LANGUAGE) {
  const path = "/shows/shows/dynamic/" + encodeURIComponent(item.id);
  let merged = null;
  let lastError = null;
  for (const base of API_BASES) {
    try {
      const data = await fetchJson(base + path, { language });
      const info = data?.post_info;
      if (!info || String(info.id) !== String(item.id) || !info.title) continue;
      if (normalizeMediaType(info) !== type) continue;
      merged = mergeCinemaBoxInfo(merged, info);
    } catch (error) { lastError = error; }
  }
  if (merged) return merged;
  if (lastError) throw lastError;
  return null;
}

// Merge metadata and season discovery across every available CinemaBox API host.
// Episode retrieval is best-effort per season using the official player endpoint.
async function getSeriesDetails(item, language = DEFAULT_LANGUAGE) {
  const sourceId = String(item.id);
  const path = "/shows/shows/dynamic/" + encodeURIComponent(sourceId);
  const payloads = [];
  let info = null;
  let lastError = null;

  const addPayload = (base, payload) => {
    const candidate = payload?.post_info || payload?.postInfo;
    if (candidate && String(candidate.id) === sourceId && candidate.title &&
        normalizeMediaType(candidate) === "series") {
      info = mergeCinemaBoxInfo(info, candidate);
      payloads.push({ base, payload });
    }
    const extracted = extractSeriesSections(payload);
    return extracted;
  };

  // Start with the ordinary series detail response from each configured host.
  for (const base of API_BASES) {
    try {
      const payload = await fetchJson(base + path, { language });
      addPayload(base, payload);
    } catch (error) { lastError = error; }
  }
  if (!info) {
    if (lastError) throw lastError;
    return null;
  }

  const seasonMap = new Map();
  const directEpisodes = [];
  let hasLastSeasonsSection = false;
  const mergeSeasonPayload = payload => {
    const extracted = extractSeriesSections(payload);
    directEpisodes.push(...extracted.directEpisodes);
    hasLastSeasonsSection ||= extracted.hasLastSeasonsSection;
    for (const season of extracted.seasons) {
      const id = String(season.id);
      const previous = seasonMap.get(id) || {};
      seasonMap.set(id, mergeCinemaBoxInfo(season, previous));
    }
  };
  for (const { payload } of payloads) mergeSeasonPayload(payload);

  // The official app gets the complete season shelf from this same dynamic
  // response; there is no separate season-list endpoint or scoped request.
  const currentSeasonId = info.current_season_id ?? info.currentSeasonId;
  const discoveredPlayerPayloads = new Map();

  // Some Arabic series publish only the current season in LAST_SEASONS.
  // Probe nearby IDs only for that one-season case, and accept a candidate
  // only when its player payload explicitly identifies this same series.
  // Probes use the primary host and their successful payloads are reused below.
  if (hasLastSeasonsSection && seasonMap.size === 1 && currentSeasonId != null) {
    const center = Number(currentSeasonId);
    if (Number.isSafeInteger(center) && center > 0) {
      const probeDirection = async step => {
        let failures = 0;
        for (let offset = 1; offset <= 20 && failures < 2; offset++) {
          const candidateId = center + step * offset;
          if (candidateId <= 0) break;
          const candidateKey = String(candidateId);
          if (seasonMap.has(candidateKey) ||
              [...seasonMap.values()].some(season => String(season.id) === candidateKey)) {
            failures = 0;
            continue;
          }
          try {
            const player = await fetchJson(API_BASES[0] +
              "/shows/seasons/player/" + encodeURIComponent(candidateKey), { language });
            const rows = extractEpisodeRows(player);
            if (!rows.length || !playerBelongsToSeries(player, info, sourceId)) {
              failures++;
              continue;
            }
            const seasonInfo = player?.season || player?.season_info ||
              player?.seasonInfo || player?.data?.season ||
              player?.data?.season_info || player?.data?.seasonInfo || {};
            const episodeSeasonNumber = rows.map(episode =>
              Number(episode?.season_number ?? episode?.seasonNumber)
            ).find(value => Number.isInteger(value) && value > 0);
            const seasonNumber = Number(seasonInfo?.season_number ??
              seasonInfo?.seasonNumber ?? seasonInfo?.number ?? episodeSeasonNumber);
            if (!Number.isInteger(seasonNumber) || seasonNumber < 0 ||
                [...seasonMap.values()].some(season =>
                  Number(season.season_number ?? season.seasonNumber ?? season.number) === seasonNumber)) {
              failures++;
              continue;
            }
            const seasonId = String(seasonInfo?.id ?? player?.season_id ??
              player?.seasonId ?? candidateKey);
            seasonMap.set(seasonId, {
              ...seasonInfo,
              id: seasonId,
              season_number: seasonNumber,
              title: seasonInfo?.title || seasonInfo?.name || ("Season " + seasonNumber)
            });
            discoveredPlayerPayloads.set(seasonId, player);
            failures = 0;
          } catch (_) {
            failures++;
          }
        }
      };
      await probeDirection(1);
      await probeDirection(-1);
    }
  }

  // A series with no published season shelf can still expose its current season.
  // Keep that fallback, but do not mark it complete: it cannot prove all seasons
  // have been discovered.
  const hasPublishedSeasonList = seasonMap.size > 0 && (
    hasLastSeasonsSection ||
    payloads.some(({ payload }) => extractSeriesSections(payload).seasons.length > 0)
  );
  if (!seasonMap.size && (directEpisodes.length || currentSeasonId != null)) {
    seasonMap.set(currentSeasonId == null ? "current" : String(currentSeasonId), {
      id: currentSeasonId == null ? null : String(currentSeasonId),
      season_number: Number(info.season_number ?? info.seasonNumber) || 1,
      directEpisodes
    });
  } else if (seasonMap.size === 0 && currentSeasonId != null) {
    seasonMap.set(String(currentSeasonId), {
      id: String(currentSeasonId),
      season_number: Number(info.season_number ?? info.seasonNumber) || 1,
      directEpisodes
    });
  }

  const seasons = [...seasonMap.values()];
  const availableBases = [...new Set([...payloads.map(entry => entry.base), ...API_BASES])];
  const collected = [];
  const seen = new Set();
  let everySeasonResolved = seasons.length > 0 && hasPublishedSeasonList;

  for (let index = 0; index < seasons.length; index++) {
    const season = seasons[index];
    const seasonId = season.id == null ? null : String(season.id);
    let seasonNumber = Number(
      season.season_number ?? season.seasonNumber ?? season.number ??
      String(season.title || season.name || "").match(/\d+/)?.[0]
    ) || index + 1;
    let rows = [];
    let seasonResolved = false;

    if (seasonId != null) {
      // Merge each available host's season feed. One host can expose only
      // part of a season, so the second host may add missing episode records.
      const hostEpisodeRows = [];
      for (const base of availableBases) {
        try {
          const player = base === API_BASES[0] && discoveredPlayerPayloads.has(seasonId)
            ? discoveredPlayerPayloads.get(seasonId)
            : await fetchJson(base + "/shows/seasons/player/" +
              encodeURIComponent(seasonId), { language });
          const hostRows = extractEpisodeRows(player);
          if (hostRows.length) hostEpisodeRows.push(...hostRows);
        } catch (error) { lastError = error; }
      }
      rows = hostEpisodeRows;
      seasonResolved = rows.length > 0;
    }

    // Some player feeds carry the authoritative season_number on MediaInfo.
    const playerSeasonNumber = rows.map(episode =>
      Number(episode?.season_number ?? episode?.seasonNumber)
    ).find(value => Number.isInteger(value) && value > 0);
    if (playerSeasonNumber) seasonNumber = playerSeasonNumber;

    if (!rows.length && Array.isArray(season.directEpisodes) && season.directEpisodes.length) {
      rows = season.directEpisodes;
      seasonResolved = true;
    }
    if (!rows.length && directEpisodes.length && seasonId != null &&
        String(currentSeasonId) === seasonId) {
      rows = directEpisodes;
      seasonResolved = true;
    }
    if (!seasonResolved) everySeasonResolved = false;

    // Merge duplicate episode records by episode number, retaining populated fields.
    const mergedEpisodeRows = new Map();
    for (let episodeIndex = 0; episodeIndex < rows.length; episodeIndex++) {
      const episode = rows[episodeIndex];
      const title = String(episode?.title || episode?.name || episode?.episode_title || "");
      const titleNumber = title.match(/episode\s*0*(\d+)/i)?.[1];
      const episodeNumber = Number(
        episode?.episode_number ?? episode?.episodeNumber ?? episode?.number ?? titleNumber
      ) || episodeIndex + 1;
      const existing = mergedEpisodeRows.get(episodeNumber);
      mergedEpisodeRows.set(episodeNumber, existing
        ? mergeCinemaBoxInfo(existing, episode)
        : episode);
    }

    for (const [episodeNumber, episode] of mergedEpisodeRows) {
      const title = String(episode?.title || episode?.name || episode?.episode_title || "");
      const unique = seasonNumber + ":" + episodeNumber;
      if (seen.has(unique)) continue;
      seen.add(unique);
      const runtimeNumber = episodeRuntimeMinutes(episode?.runtime ?? episode?.duration ?? episode?.length);
      const ratingNumber = Number(episode?.rating?.value ?? episode?.rating ?? episode?.imdbRating);
      const imdbEpisodeId = String(episode?.imdb_id || episode?.imdbId || "").trim();
      const seasonPoster = season.image || season.poster || season.thumbnail ||
        season.image_url || season.poster_url || season.poster_path ||
        season.cover || season.cover_image || season.style?.image || null;
      collected.push({
        season: seasonNumber,
        episode: episodeNumber,
        title: title || ("Episode " + String(episodeNumber).padStart(2, "0")),
        thumbnail: episode?.image || episode?.thumbnail || episode?.poster ||
          episode?.image_url || episode?.poster_url || episode?.poster_path || undefined,
        seasonPoster: episode?.seasonPoster || episode?.season_poster || episode?.season_poster_path ||
          episode?.seasonPosterUrl || seasonPoster || undefined,
        overview: episode?.description || episode?.overview || episode?.plot || undefined,
        released: dateTextOf(episode?.release_date || episode?.releaseDate || episode?.released ||
          episode?.air_date || episode?.airDate),
        available: !(episode?.available === false || episode?.available === 0 ||
          String(episode?.available).toLowerCase() === "false"),
        runtime: runtimeNumber || undefined,
        rating: Number.isFinite(ratingNumber) && ratingNumber > 0 ? ratingNumber : undefined,
        imdbId: /^tt\d{7,10}$/i.test(imdbEpisodeId) ? imdbEpisodeId : undefined,
        imdbSeason: episode?.imdbSeason == null || episode.imdbSeason === "" ? undefined :
          (Number.isInteger(Number(episode.imdbSeason)) && Number(episode.imdbSeason) >= 0
            ? Number(episode.imdbSeason) : undefined),
        imdbEpisode: episode?.imdbEpisode == null || episode.imdbEpisode === "" ? undefined :
          (Number.isInteger(Number(episode.imdbEpisode)) && Number(episode.imdbEpisode) >= 0
            ? Number(episode.imdbEpisode) : undefined)
      });
    }
  }

  collected.sort((a, b) => a.season - b.season || a.episode - b.episode);
  const seasonPosters = {};
  seasons.forEach((season, index) => {    const number = Number(season.season_number ?? season.seasonNumber ?? season.number ??
      String(season.title || season.name || "").match(/\d+/)?.[0]) || index + 1;    const poster = season.image || season.poster || season.thumbnail ||      season.image_url || season.poster_url || season.poster_path ||
      season.cover || season.cover_image || season.style?.image;
    if (poster) seasonPosters[String(number)] = poster;
  });
  const enrichedInfo = Object.keys(seasonPosters).length
    ? { ...info, _cinemaboxSeasonPosters: seasonPosters }
    : info;
  return { info: enrichedInfo, episodes: collected, complete: everySeasonResolved };
}
function firstMetadataValue(...values) {
  return values.find(value => value != null &&
    (typeof value !== "string" || value.trim() !== "") &&
    (!Array.isArray(value) || value.length > 0) &&
    (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 0));
}
function metadataTextList(value) {
  const textOf = entry => typeof entry === "string" ? entry :
    entry?.name || entry?.title || entry?.full_name || entry?.english_name ||
    entry?.original_name || entry?.value || entry?.code || "";
  if (Array.isArray(value)) return value.map(textOf)
    .map(value => String(value).trim()).filter(Boolean);
  if (typeof value === "string") return value.split(/[,|]/).map(value => value.trim()).filter(Boolean);
  if (value && typeof value === "object") {    const name = textOf(value);
    return name ? [String(name).trim()] : [];
  }
  return [];
}
function metadataPeople(value, requestUrl) {
  const rows = Array.isArray(value) ? value :
    value && typeof value === "object" ? [value] : [];
  return rows.map(entry => {
    if (!entry || typeof entry !== "object") return null;
    const name = String(entry.name || entry.title || entry.full_name ||
      entry.fullName || entry.english_name || "").trim();
    if (!name) return null;
    const character = String(entry.character || entry.role || "").trim();
    const photoValue = entry.photo || entry.image || entry.profile_path ||
      entry.profile_image || entry.profilePicture || entry.profile_picture ||
      entry.image_url || entry.profileUrl || entry.profile_url || "";
    const photo = proxyCinemaBoxImage(String(photoValue).trim(), requestUrl);
    return {
      name,
      ...(character ? { character } : {}),
      ...(photo ? { photo } : {})
    };
  }).filter(Boolean);
}
function metadataCreditCards(value, requestUrl) {
  const richPeople = metadataPeople(value, requestUrl);
  if (richPeople.length) {
    return richPeople.map(({ name, character, photo }) => ({
      name,
      ...(character ? { character } : {}),
      ...(photo ? { photo } : {})
    }));
  }
  return metadataTextList(value).map(name => ({ name }));
}
function firstRichPeopleSource(values) {
  return values.find(value => metadataPeople(value, "https://example.invalid").length > 0) ??
    firstMetadataValue(...values);
}
function normalizedImdbRating(info) {
  const sourceLists = [
    info?.rating?.sources,
    info?.ratings,
    info?.ratingSources,
    info?.rating_sources
  ];
  const imdbSource = sourceLists.flatMap(value => Array.isArray(value) ? value : [])
    .find(source => /\bimdb\b/i.test(String(
      source?.title || source?.name || source?.source || source?.provider || ""
    )));
  const raw = info?.imdbRating ?? info?.imdb_rating ??
    imdbSource?.value ?? imdbSource?.rating;
  if (raw == null || raw === "") return undefined;
  const match = String(raw).trim().match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*10)?$/);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 && value <= 10
    ? String(value) : undefined;
}
function buildSourceMeta(id, type, info, requestUrl, episodes = null) {
  const country = metadataTextList(firstMetadataValue(info.country, info.countries)).join(", ");
  const language = metadataTextList(firstMetadataValue(info.language, info.languages)).join(", ");
  const directors = metadataTextList(firstMetadataValue(info.director, info.directors));
  const writers = metadataTextList(firstMetadataValue(info.writer, info.writers));
  const castSource = firstMetadataValue(info.cast, info.actors);
  const cast = metadataTextList(castSource);
  // Keep text cast names and rich actor cards independent: CinemaBox may return
  // cast as strings while actors contains the corresponding profile objects.
  const castPeople = metadataCreditCards(
    firstRichPeopleSource([info.actors, info.cast]), requestUrl
  );
  const directorPeople = metadataCreditCards(
    firstRichPeopleSource([info.directors, info.director]), requestUrl
  );
  const writerPeople = metadataCreditCards(
    firstRichPeopleSource([info.writers, info.writer]), requestUrl
  );
  const ratingValue = normalizedImdbRating(info);
  const certification = firstMetadataValue(info.age_rating, info.ageRating, info.certification,
    info.content_rating, info.contentRating, info.maturity_rating, info.maturityRating,
    info.rating_certificate, info.rating?.age, info.rating?.certificate,
    info.rating?.certification, info.app_extras?.certification);
  const meta = {
    id, type, name: String(info.title || ""),
    imdb_id: info.imdb_id || info.imdbId || info.imdbID || info.imdb || undefined,
    poster: proxyCinemaBoxImage(info.image || info.poster || info.image_url ||
      info.poster_url || info.poster_path || info.posterImage || info.poster_image ||
      info.thumbnail || info.thumb || info.cover || info.cover_image || info.coverImage ||
      info.style?.image, requestUrl) || undefined,
    background: proxyCinemaBoxImage(info.background_image || info.backgroundImage || info.background ||
      info.banner || info.backdrop || info.backdrop_path || info.backdropPath ||
      info.cover_landscape || info.landscape || info.style?.background, requestUrl) || undefined,
    landscapePoster: proxyCinemaBoxImage(info.landscapePoster || info.landscape_poster || info.landscape_image ||
      info.landscapeImage, requestUrl) || undefined,
    logo: proxyCinemaBoxImage(info.logo || info.logo_url || info.style?.logo, requestUrl) || undefined,
    posterShape: ["square", "landscape", "poster"].includes(String(
      info.posterShape || info.poster_shape || "").toLowerCase())
      ? String(info.posterShape || info.poster_shape).toLowerCase() : undefined,
    description: info.description || info.overview || info.plot || info.synopsis || undefined,
    releaseInfo: yearOf(info.release_date || info.releaseDate || info.release_year ||
      info.releaseYear || info.first_air_date || info.firstAirDate || info.air_date ||
      info.airDate || info.premiere_date || info.premiereDate || info.premiered ||
      info.release_info || info.releaseInfo || info.release || info.released ||
      info.year_of_release || info.year) || undefined,
    released: dateTextOf(info.released || info.release_date || info.releaseDate ||
      info.first_air_date || info.firstAirDate || info.air_date || info.airDate ||
      info.premiere_date || info.premiereDate || info.premiered),
    runtime: (info.runtime ?? info.duration ?? info.length ?? info.episode_runtime) == null
      ? undefined : String(info.runtime ?? info.duration ?? info.length ?? info.episode_runtime),
    genres: genreNames(info, info),
    director: directors.length ? directors : undefined,
    writer: writers.length ? writers : undefined,
    cast: cast.length ? cast : undefined,
    country: country || undefined,
    language: language || undefined,
    awards: info.awards || undefined,
    website: info.website || undefined,
    status: info.status || undefined,
    lastAirDate: dateTextOf(info.last_air_date || info.lastAirDate ||
      info.last_episode_to_air?.air_date || info.last_episode?.release_date),
    ageRating: certification || undefined,
    imdbRating: ratingValue == null ? undefined : String(ratingValue),
    trailers: Array.isArray(info.trailers) ? info.trailers : undefined,
    links: Array.isArray(info.links) ? info.links : undefined,
    behaviorHints: info.behaviorHints && typeof info.behaviorHints === "object" &&
      !Array.isArray(info.behaviorHints) ? info.behaviorHints : undefined
  };
  const seasonPosters = info._cinemaboxSeasonPosters &&
    typeof info._cinemaboxSeasonPosters === "object" ? info._cinemaboxSeasonPosters : {};
  const normalizedSeasonPosters = Object.fromEntries(Object.entries(seasonPosters)
    .map(([season, poster]) => [season, proxyCinemaBoxImage(poster, requestUrl)])
    .filter(([, poster]) => Boolean(poster)));
  const appExtras = info.app_extras && typeof info.app_extras === "object"
    ? { ...info.app_extras } : {};
  if (Object.keys(normalizedSeasonPosters).length) {
    appExtras.seasonPosters = {
      ...(appExtras.seasonPosters && typeof appExtras.seasonPosters === "object"
        ? appExtras.seasonPosters : {}),
      ...normalizedSeasonPosters
    };
  }
  const certificationText = metadataTextList(certification).join(", ") ||
    (typeof certification === "string" ? certification.trim() : "");
  if (certificationText && appExtras.certification == null) {
    appExtras.certification = certificationText;
  }
  if (castPeople.length) appExtras.cast = castPeople;
  if (directorPeople.length) appExtras.directors = directorPeople;
  if (writerPeople.length) appExtras.writers = writerPeople;
  if (Object.keys(appExtras).length) meta.app_extras = appExtras;
  if (type === "series" && Array.isArray(episodes) && episodes.length) {
    meta.videos = episodes.map(video => ({
      id: id + ":" + video.season + ":" + video.episode,
      title: video.title,
      season: video.season,
      episode: video.episode,
      thumbnail: proxyCinemaBoxImage(video.thumbnail, requestUrl) || undefined,
      seasonPoster: proxyCinemaBoxImage(video.seasonPoster, requestUrl) ||
        normalizedSeasonPosters[String(video.season)] || undefined,
      overview: video.overview,
      released: video.released,
      available: video.available !== false,
      runtime: video.runtime,
      rating: video.rating,
      imdb_id: video.imdbId,
      imdbSeason: video.imdbSeason,
      imdbEpisode: video.imdbEpisode
    }));
  }
  return meta;
}
function titleCandidates(value) {
  const full = String(value || "").trim();
  const parts = full.split(/\s+[-–—|/]\s+/).map(part => part.trim()).filter(part => part.length > 2);
  return [...new Set([full, ...parts])];
}
function titleSimilarity(left, right) {
  const a = normalizeTitle(left);
  const b = normalizeTitle(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const aWords = new Set(a.split(" "));
  const bWords = new Set(b.split(" "));
  const overlap = [...aWords].filter(word => bWords.has(word)).length;
  const tokenScore = overlap / Math.max(aWords.size, bWords.size);
  const containment = a.includes(b) || b.includes(a)
    ? Math.min(a.length, b.length) / Math.max(a.length, b.length) : 0;
  return Math.max(tokenScore, containment);
}
async function findImdbMeta(type, title, year, language = DEFAULT_LANGUAGE) {
  if (!title) return null;
  let best = null;
  let bestScore = 0;
  for (const candidate of titleCandidates(title)) {
    const url = CINEMETA + "/catalog/" + type + "/top/search=" + encodeURIComponent(candidate) + ".json";
    let data;
    try { data = await fetchJson(url, { language }); } catch (_) { continue; }
    const matches = (Array.isArray(data.metas) ? data.metas : []).filter(meta =>
      meta && meta.type === type && /^tt\d{7,10}$/i.test(String(meta.id || "")));
    for (const meta of matches) {
      const score = titleSimilarity(title, meta.name);
      const yearMatch = Boolean(year && yearOf(meta.releaseInfo) === year);
      const rankedScore = score + (yearMatch ? 0.08 : 0);
      // Exact title matches can still be the wrong remake or season-era entry.
      // Prefer a matching release year before accepting the first exact title.
      if (rankedScore > bestScore) {
        best = meta;
        bestScore = rankedScore;
      }
    }
  }
  // Allow strong alternate-title/punctuation matches without accepting unrelated records.
  return best && bestScore >= 0.68 ? best : null;
}
async function mapLimit(items, limit, mapper) {
  const out = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      try { out[i] = await mapper(items[i]); } catch (_) { out[i] = null; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}
function parseExtras(raw) {
  const out = {};
  for (const part of String(raw || "").split("&")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    try { out[decodeURIComponent(part.slice(0, i).replace(/\+/g, " "))] = decodeURIComponent(part.slice(i + 1).replace(/\+/g, " ")); }
    catch (_) {}
  }
  return out;
}
async function readCatalogState(requestUrl, type, term, genre) {
  if (typeof caches === "undefined" || !caches.default) return { metas: [], nextPage: 1, done: false };
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/catalog-state/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + requestConfigKey(requestUrl) + "/" + encodeURIComponent(term) + "/" + encodeURIComponent(genre || ""));
  const response = await caches.default.match(key);
  if (!response) return { metas: [], nextPage: 1, done: false };
  try { return await response.json(); }
  catch (_) { return { metas: [], nextPage: 1, done: false }; }
}
async function writeCatalogState(requestUrl, type, term, genre, state) {
  if (typeof caches === "undefined" || !caches.default) return;
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/catalog-state/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + requestConfigKey(requestUrl) + "/" + encodeURIComponent(term) + "/" + encodeURIComponent(genre || ""));
  await caches.default.put(key, json(state, 200, { "cache-control": "public, max-age=3600" }));
}

async function readShelfState(requestUrl, catalogId, skip) {
  if (typeof caches === "undefined" || !caches.default) return null;
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/shelf-state/" + MANIFEST.version + "/" +
    requestConfigKey(requestUrl) + "/" + encodeURIComponent(catalogId) + "/" + skip);
  const response = await caches.default.match(key);
  if (!response) return null;
  try { return await response.json(); } catch (_) { return null; }
}
async function writeShelfState(requestUrl, catalogId, nextSkip, state) {
  if (typeof caches === "undefined" || !caches.default) return;
  const url = new URL(requestUrl);
  const key = new Request(url.origin + "/__internal/shelf-state/" + MANIFEST.version + "/" +
    requestConfigKey(requestUrl) + "/" + encodeURIComponent(catalogId) + "/" + nextSkip);
  await caches.default.put(key, json(state, 200, { "cache-control": "public, max-age=3600" }));
}
async function writeShelfStateForNextPage(requestUrl, catalogId, skip, metas, state) {
  // Nuvio advances skip by the raw metas count returned in this response.
  // Store only that exact cursor so a continuation cannot start at a false offset.
  await writeShelfState(requestUrl, catalogId, skip + metas.length, state);
}
async function fetchCinemaBoxHome(language = DEFAULT_LANGUAGE, requestBudget = null) {
  const results = await Promise.allSettled(API_BASES.map(async base => {
    if (requestBudget) requestBudget.used++;
    return { base, payload: await fetchJson(base + "/home", { language }) };
  }));
  const successful = results.filter(result => result.status === "fulfilled")
    .map(result => result.value);
  if (!successful.length) {
    const failed = results.find(result => result.status === "rejected");
    throw failed?.reason || new Error("CinemaBox home API unavailable");
  }

  // The two public hosts can expose different home shelves. A successful but
  // incomplete response from the primary host must not hide shelves available
  // on the secondary host. Preserve primary ordering and enrich duplicates.
  const sections = [];
  const indexes = new Map();
  for (const { payload } of successful) {
    for (const section of parseHomeSections(payload)) {
      const id = section?.id == null ? "" : String(section.id);
      const title = normalizeTitle(section?.title || section?.name || "");
      const key = id ? "id:" + id : title ? "title:" + title : "";
      const index = key ? indexes.get(key) : undefined;
      if (index == null) {
        const copy = { ...section };
        const items = parseSectionItems(section);
        if (items.length) copy.data = items.map(item => ({ ...item }));
        const nextIndex = sections.push(copy) - 1;
        if (key) indexes.set(key, nextIndex);
        continue;
      }

      const current = sections[index];
      const merged = { ...section, ...current };
      const items = [...parseSectionItems(current)];
      const itemIndexes = new Map(items.filter(item => item?.id != null)
        .map((item, itemIndex) => [String(item.id), itemIndex]));
      for (const item of parseSectionItems(section)) {
        if (item?.id == null) {
          items.push(item);
          continue;
        }
        const existingIndex = itemIndexes.get(String(item.id));
        if (existingIndex == null) {
          itemIndexes.set(String(item.id), items.length);
          items.push({ ...item });
        } else {
          items[existingIndex] = mergeCinemaBoxInfo(items[existingIndex], item);
        }
      }
      merged.data = items;
      sections[index] = merged;
    }
  }
  return { Discover: { sections } };
}
function metadataGenres(info, item) {
  const values = [];
  for (const source of [info?.genres, info?.genre, item?.genres, item?.genre]) {
    if (Array.isArray(source)) values.push(...source.map(value =>
      typeof value === "string" ? value : String(value?.name || value?.title || "")));
    else if (typeof source === "string") values.push(...source.split(/[,|]/));
  }
  return values.map(normalizeTitle).filter(Boolean);
}
function canonicalGenre(value) {
  const normalized = normalizeTitle(value);
  const aliases = {    "sci fi": "science fiction", "scifi": "science fiction",
    "science fiction": "science fiction", "suspense": "thriller",
    "cartoon": "animation", "cartoons": "animation",
    "tv show": "television", "tv shows": "television", "television": "television"
  };
  return aliases[normalized] || normalized;
}
function matchesCuratedCatalog(catalog, info, item) {
  if (catalog.filter === "year") {
    const year = yearOf(info?.release_date || info?.releaseDate || info?.year || item?.release_date || item?.releaseDate || item?.year);
    return year === catalog.year;
  }
  if (catalog.filter === "genre" || catalog.filter === "genre-scan") {
    const wanted = canonicalGenre(catalog.genre);
    return metadataGenres(info, item).some(genre => canonicalGenre(genre) === wanted);
  }
  return true;
}
function catalogDataDeps(language = DEFAULT_LANGUAGE, requestBudget = null) {
  return {
    apiBases: API_BASES,
    fetchJson: url => {
      if (requestBudget) requestBudget.used++;
      return fetchJson(url, { language });
    },
    pageSize: SOURCE_PAGE_SIZE,
    extractSectionItems: parseSectionItems
  };
}
const fetchHomeSectionPage = (sectionId, pageNumber, language = DEFAULT_LANGUAGE, requestBudget = null) =>
  fetchNuvioHomeSectionPage(sectionId, pageNumber, catalogDataDeps(language, requestBudget));
async function fetchPagedSourcePage(catalog, pageNumber, extras = {}, language = DEFAULT_LANGUAGE, requestBudget = null) {
  if (catalog.source === "search") {
    const page = await cinemaBoxSearch(catalog.type, String(extras.search || ""),
      pageNumber, {
        categoryId: String(catalog.categoryId),
        genre: String(extras.genre || "")
      }, language, requestBudget);
    return {
      items: page.rows,
      currentPage: page.currentPage,
      totalPages: page.totalPages,
      pageSize: page.pageSize
    };
  }
  return fetchNuvioPagedSourcePage(catalog, pageNumber, catalogDataDeps(language, requestBudget));
}
async function buildPagedSourceCatalog(requestUrl, catalog, extras, language = DEFAULT_LANGUAGE, requestBudget = null) {
  return buildNuvioPagedSourceCatalog(requestUrl, catalog, extras, {
    pageSize: PAGE_SIZE,
    sourcePageSize: SOURCE_PAGE_SIZE,
    fetchPage: (sourceCatalog, pageNumber, sourceExtras) =>
      fetchPagedSourcePage(sourceCatalog, pageNumber, sourceExtras, language, requestBudget),
    readShelfState,
    writeShelfStateForNextPage,
    mapLimit,
    mapHomeItem: (...args) => mapHomeItem(...args, false, requestBudget, language),
    sortByReleaseYearDesc
  });
}
async function readSourceMeta(type, sourceId, requestUrl) {
  if (typeof caches === "undefined" || !caches.default) return null;
  const key = new Request(new URL("/__internal/source-meta/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + requestConfigKey(requestUrl) + "/" + encodeURIComponent(sourceId), requestUrl).toString());
  const response = await caches.default.match(key);
  if (!response) return null;
  try { return await response.json(); } catch (_) { return null; }
}
async function writeSourceMeta(type, sourceId, info, requestUrl, isFullDetails = false, seriesEpisodes = null, seriesComplete = true) {
  if (typeof caches === "undefined" || !caches.default || sourceId == null || !info) return;
  const key = new Request(new URL("/__internal/source-meta/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + requestConfigKey(requestUrl) + "/" + encodeURIComponent(sourceId), requestUrl).toString());
  // Series completeness is separate from basic post_info completeness.
  // Cache normalized episode metadata only; upstream playback URLs are never stored.
  const record = {
    ...info,
    _cinemaboxDetails: isFullDetails,
    _cinemaboxSeriesVideos: seriesComplete && Array.isArray(seriesEpisodes) && seriesEpisodes.length > 0,
    ...(Array.isArray(seriesEpisodes) ? { _cinemaboxEpisodes: seriesEpisodes } : {}),
    _cinemaboxSourceId: String(sourceId)
  };
  await caches.default.put(key, json(record, 200, { "cache-control": "public, max-age=3600" }));
  const externalIds = [
    String(info.imdb_id || info.imdbId || info.imdbID || info.imdb || ""),
    /^\d+$/.test(String(info.tmdb_id || info.tmdbId || info.tmdb?.id || ""))
      ? "tmdb:" + String(info.tmdb_id || info.tmdbId || info.tmdb?.id) : ""
  ].filter(Boolean);
  await Promise.all(externalIds.map(externalId => {
    const externalKey = new Request(new URL("/__internal/external-meta/" + MANIFEST.version + "/" +
      encodeURIComponent(type) + "/" + requestConfigKey(requestUrl) + "/" + encodeURIComponent(externalId.toLowerCase()), requestUrl).toString());
    return caches.default.put(externalKey, json(record, 200, { "cache-control": "public, max-age=3600" }));
  }));
}
async function getCatalogDetails(item, type, requestUrl, language, budget) {
  if (!budget || !(budget.detailCache instanceof Map) || item?.id == null) return null;
  const sourceId = String(item.id);
  const key = String(type) + ":" + sourceId;
  if (budget.detailCache.has(key)) return budget.detailCache.get(key);
  const pending = (async () => {
    const cached = await readSourceMeta(type, sourceId, requestUrl);
    if (cached?._cinemaboxDetails && cached.title) return cached;
    // Check cache before consuming the per-invocation subrequest budget.
    if (budget.used >= budget.maxSubrequests) return null;
    budget.used++;
    // The live audit found pucinema is the active metadata host; cinema.albox.co
    // returned 404 for the same routes. Use one detail request per card.
    try {
      const data = await fetchJson(API_BASES[0] + "/shows/shows/dynamic/" +
        encodeURIComponent(sourceId), { language });
      const info = data?.post_info;
      if (!info || String(info.id) !== sourceId || !info.title ||
          normalizeMediaType(info) !== type) return null;
      await writeSourceMeta(type, sourceId, info, requestUrl, true, null, false);
      return info;
    } catch (_) {
      return null;
    }
  })();
  budget.detailCache.set(key, pending);
  return pending;
}
function genreNames(info, item) {
  const values = [];
  for (const source of [info?.genres, info?.genre, item?.genres, item?.genre]) {
    if (Array.isArray(source)) {
      for (const entry of source) {
        if (typeof entry === "string") values.push(entry);
        else if (entry && typeof entry === "object") {
          const name = entry.name || entry.title || entry.label;
          if (name) values.push(String(name));
        }
      }    } else if (typeof source === "string") values.push(...source.split(/[,|]/));
  }  return [...new Set(values.map(value => String(value).trim()).filter(Boolean))];
}function matchesGenre(info, item, selectedGenre) {
  if (!selectedGenre) return true;
  const wanted = canonicalGenre(selectedGenre);
  return genreNames(info, item).some(value => canonicalGenre(value) === wanted);
}
async function mapHomeItem(item, catalog, selectedGenre, providedInfo = null, requestUrl, resolveImdb = false, requestBudget = null, language = DEFAULT_LANGUAGE) {
  return mapNuvioCatalogItem(item, catalog, selectedGenre, providedInfo, requestUrl, resolveImdb, {
    matchesGenre, yearOf, dateTextOf, findImdbMeta,
    writeSourceMeta, proxyCinemaBoxImage, genreNames,
    getCatalogDetails: (sourceItem, sourceType) =>
      getCatalogDetails(sourceItem, sourceType, requestUrl, language, requestBudget)
  });
}
function resolveHomeCatalogSection(sections, catalog) {
  // Match the visible shelf title first. CinemaBox can reorder or reuse numeric
  // shelf IDs, so an ID-only match can silently route one catalog to another shelf.
  const byTitle = sections.find(section =>
    matchesNuvioHomeSection(section, catalog, normalizeTitle));
  if (byTitle) return byTitle;
  // Keep the native ID as a fallback for upstream title changes.
  if (catalog.sectionId != null) {
    return sections.find(section => String(section?.id) === String(catalog.sectionId)) || null;
  }
  return null;
}
async function buildHomeCatalog(requestUrl, catalog, extras, language = DEFAULT_LANGUAGE, requestBudget = null) {
  if (catalog.filter === "iraq-trending") return { metas: [] };
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  const selectedGenre = String(extras.genre || "").trim();
  const selectedSearch = normalizeTitle(extras.search || "");
  const cacheCatalogId = catalog.id + ":" + selectedSearch + ":" + normalizeTitle(selectedGenre);
  const isNativeSection = catalog.source === "home" || (Array.isArray(catalog.sectionNames) && catalog.sectionNames.length > 0);
  if (isNativeSection) {
    // Cache only accelerates continuation; skip remains the public Nuvio cursor.
    // On cache eviction the requested offset is reconstructed from CinemaBox.
    let state = await readShelfState(requestUrl, cacheCatalogId, skip);
    const hasMatchingContinuation = Boolean(state && state.sectionId);
    let remainingSkip = hasMatchingContinuation ? 0 : skip;
    let home = null;
    let section = null;
    if (!hasMatchingContinuation) {
      home = await fetchCinemaBoxHome(language, requestBudget);
      const sections = parseHomeSections(home);
      section = resolveHomeCatalogSection(sections, catalog);
      if (!section || section.id == null) return { metas: [] };
      state = {
        sectionId: String(section.id),
        pageId: String(section.id),
        nextPage: 1, buffer: [], seenSourceIds: [], seenMetaIds: [], done: false
      };
    }
    state.buffer = Array.isArray(state.buffer) ? state.buffer : [];
    state.seenSourceIds = Array.isArray(state.seenSourceIds) ? state.seenSourceIds : [];
    state.seenMetaIds = Array.isArray(state.seenMetaIds) ? state.seenMetaIds : [];
    const seen = new Set(state.seenSourceIds.map(String));
    const seenMeta = new Set(state.seenMetaIds.map(String));
    let scannedPages = 0;
    while ((remainingSkip > 0 || state.buffer.length < PAGE_SIZE) &&
        !state.done && scannedPages < MAX_SOURCE_PAGES_PER_INVOCATION) {
      let sourcePage = { items: [], currentPage: state.nextPage, totalPages: 0 };
      if (state.nextPage === 1) {
        if (!home) home = await fetchCinemaBoxHome(language, requestBudget);
        const sections = parseHomeSections(home);
        section = sections.find(entry => String(entry?.id) === state.sectionId) ||
          resolveHomeCatalogSection(sections, catalog);
        if (!section) { state.done = true; break; }
        // Home shelves often expose only a small preview in /home. Try the
        // real paginated page 1 for every native shelf, not just its later pages.
        // Some curated shelves reject /more entirely, so preserve their preview
        // as a safe fallback rather than failing or returning an empty catalog.
        try {
          sourcePage = await fetchHomeSectionPage(state.pageId || state.sectionId, 1, language, requestBudget);
          if (!sourcePage.items.length) {
            sourcePage = {
              items: parseSectionItems(section),
              currentPage: 1,
              totalPages: Number(section.pagination?.total_pages) || 0,
              previewOnly: Number(section.pagination?.total_pages) === 1
            };
          }
        } catch (_) {
          sourcePage = {
            items: parseSectionItems(section),
            currentPage: 1,
            totalPages: Number(section.pagination?.total_pages) || 0,
            previewOnly: Number(section.pagination?.total_pages) === 1
          };
        }
      } else {
        try {
          sourcePage = await fetchHomeSectionPage(state.pageId || state.sectionId, state.nextPage, language, requestBudget);
        } catch (error) {          // Some native home shelves expose only their preview items and reject
          // the paginated route. Keep the valid preview instead of failing the
          // entire catalog; still surface the error when no items were mapped.
          if (state.buffer.length > 0) {
            state.done = true;
            break;
          }
          throw error;
        }
      }
      const currentPage = state.nextPage++;
      const sourceItems = sourcePage.items;
      scannedPages++;
      if (!sourceItems.length) { state.done = true; break; }
      const candidates = sourceItems.filter(item => {
        if (!item || item.id == null || seen.has(String(item.id))) return false;
        // Use the shared alias normalizer so media_type/content_type and
        // FEATURE_FILM/TV_SHOW cannot leak into the opposite native shelf.
        const normalizedType = normalizeMediaType(item);
        const validType = !normalizedType || normalizedType === catalog.type;
        if (validType) seen.add(String(item.id));
        return validType;
      });
      const mapped = await mapLimit(candidates, 6, item => mapHomeItem(item, catalog, selectedGenre, item, requestUrl, false, requestBudget, language));
      const uniqueMapped = mapped.filter(meta => {
        if (!meta || !meta.id || seenMeta.has(String(meta.id))) return false;
        if (selectedSearch && !normalizeTitle(meta.name || "").includes(selectedSearch)) return false;
        seenMeta.add(String(meta.id));
        return true;
      });
      state.buffer.push(...uniqueMapped);
      // A shelf that only exposes its /home preview has no further source pages.
      if (sourcePage.previewOnly) state.done = true;
      // Reconstruct Nuvio's requested skip offset from mapped metas, because
      // Nuvio advances skip using the metas array returned by the addon.
      if (remainingSkip > 0) {
        const consumed = Math.min(remainingSkip, state.buffer.length);
        if (consumed > 0) {
          state.buffer.splice(0, consumed);
          remainingSkip -= consumed;
        }
      }
      // CinemaBox can return fewer rows than requested page_size while
      // still having another page. Without total_pages, continue until empty.
      if (sourcePage.totalPages > 0 && sourcePage.currentPage >= sourcePage.totalPages) {
        state.done = true;
      }
    }
    // Sparse shelves can exceed the safe scan budget. Return what was found;
    // the saved continuation lets the next Nuvio skip request resume efficiently.
    const metas = remainingSkip > 0 ? [] : state.buffer.splice(0, PAGE_SIZE);
    state.seenSourceIds = [...seen].slice(-1000);
    state.seenMetaIds = [...seenMeta].slice(-1000);
    await writeShelfStateForNextPage(requestUrl, cacheCatalogId, skip, metas, state);
    return { metas };
  }

  const home = await fetchCinemaBoxHome(language, requestBudget);
  const sections = parseHomeSections(home);
  const candidates = [];
  const seenSourceIds = new Set();
  for (const section of sections) {
    for (const item of parseSectionItems(section)) {
      if (!item || item.id == null || seenSourceIds.has(String(item.id))) continue;
      if (!matchesMediaType(item, catalog.type, true)) continue;
      seenSourceIds.add(String(item.id));
      candidates.push(item);
    }
  }
  const mapped = await mapLimit(candidates.slice(0, 180), 6, async item => {
    const info = await getDetails(item, catalog.type, language).catch(() => null);
    if (!info || !matchesCuratedCatalog(catalog, info, item) ||
        !matchesGenre(info, item, selectedGenre)) return null;
    return mapHomeItem(item, catalog, selectedGenre, info);
  });
  const unique = new Set();
  const metas = mapped.filter(meta => meta && !unique.has(meta.id) && unique.add(meta.id));
  return { metas: metas.slice(skip, skip + PAGE_SIZE) };
}
async function buildCinemaBoxCatalog(requestUrl, catalog, extras, config = {}) {
  const language = normalizeLocale(config.language);
  // Reserve five of Cloudflare's 50 free-plan subrequests for route overhead.
  // Source pages and detail hydration share this budget so sparse catalogs cannot exceed it.
  const requestBudget = { used: 0, maxSubrequests: 45, detailCache: new Map() };
  // Keep CinemaBox-specific source selection behind the addon catalog boundary.
  // Nuvio only sees a catalog request and the normalized { metas } response.
  if (["collection", "category", "genre", "search"].includes(catalog.source)) {
    return buildPagedSourceCatalog(requestUrl, catalog, extras, language, requestBudget);
  }
  if (catalog.source === "home" ||
      (Array.isArray(catalog.sectionNames) && catalog.sectionNames.length > 0)) {
    return buildHomeCatalog(requestUrl, catalog, extras, language, requestBudget);
  }
  return buildCatalog(requestUrl, catalog.type, extras, catalog, language, requestBudget);
}
async function buildCatalog(requestUrl, type, extras, catalog, language = DEFAULT_LANGUAGE, requestBudget = null) {
  const term = String(extras.search || "").trim();
  const skip = Math.max(0, Number.parseInt(extras.skip || "0", 10) || 0);
  const wantedCount = skip + PAGE_SIZE;
  const genre = catalog.id + ":" + normalizeTitle(extras.genre || "");
  const state = await readCatalogState(requestUrl, type, term, genre);
  const collected = Array.isArray(state.metas) ? state.metas : [];
  const collectedIndex = new Map(collected.map((meta, index) => [meta.id, index]));
  let nextPage = Math.max(1, Number(state.nextPage) || 1);
  let done = Boolean(state.done);

  // Keep each Worker invocation under conservative subrequest limits.
  for (let batch = 0; batch < SOURCE_PAGES_PER_REQUEST && !done &&
      collected.length < wantedCount; batch++, nextPage++) {
    const sourcePage = await cinemaBoxSearch(type, term, nextPage,
      { ...catalog, genre: extras.genre || "" }, language, requestBudget);
    const rows = sourcePage.rows;
    if (!rows.length && !sourcePage.incomplete) { done = true; break; }
    const pageMetas = await mapLimit(rows, 10, async item => {
      const info = item;
      if (!matchesMediaType({ type: info.type || item.type }, type) ||
          !matchesCuratedCatalog(catalog, info, item) ||
          !matchesGenre(info, item, extras.genre)) return null;
      return mapHomeItem(item, { type }, extras.genre || "", info, requestUrl, false, requestBudget, language);
    });
    for (const meta of pageMetas) {
      if (!meta) continue;
      const existingIndex = collectedIndex.get(meta.id);
      if (existingIndex != null) {
        // A retry can reveal fields from the host that failed on the prior
        // request. Enrich the stored preview instead of dropping that update.
        collected[existingIndex] = mergeCinemaBoxInfo(collected[existingIndex], meta);
        continue;
      }
      collectedIndex.set(meta.id, collected.length);
      collected.push(meta);
    }
    if (sourcePage.incomplete) {
      // Keep this page as the continuation point so the unavailable host is
      // retried on the next request instead of permanently skipping its rows.
      break;
    }
    if (sourcePage.totalPages > 0) {
      done = sourcePage.currentPage >= sourcePage.totalPages;
    } else if (rows.length < SOURCE_PAGE_SIZE) {
      done = true;
    }
  }

  await writeCatalogState(requestUrl, type, term, genre, { metas: collected, nextPage, done });
  return { metas: collected.slice(skip, skip + PAGE_SIZE), _incomplete: !done };
}
function mergeSeriesVideos(sourceVideos, externalVideos, metaId, allowExternalEpisodes = false) {
  const nativeRows = Array.isArray(sourceVideos) ? sourceVideos : [];
  const externalRows = Array.isArray(externalVideos) ? externalVideos : [];
  const byEpisode = new Map();
  const add = video => {
    if (!video || typeof video !== "object") return;
    const season = Number(video.season ?? video.season_number);
    const episode = Number(video.episode ?? video.episode_number);
    if (!Number.isInteger(season) || season < 0 ||
        !Number.isInteger(episode) || episode < 1) return;
    const key = season + ":" + episode;
    const { streams, ...metadata } = video;
    const normalized = { ...metadata, id: String(metaId) + ":" + season + ":" + episode, season, episode };
    const existing = byEpisode.get(key);
    byEpisode.set(key, existing ? mergeCinemaBoxInfo(normalized, existing) : normalized);
  };
  if (allowExternalEpisodes || nativeRows.length === 0) {
    for (const video of externalRows) add(video);
  }
  for (const video of nativeRows) add(video);
  return [...byEpisode.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
}
function mergeExternalMetaFallback(sourceMeta, externalMeta, allowExternalEpisodes = false) {
  if (!sourceMeta || !externalMeta || typeof externalMeta !== "object") return sourceMeta;
  const merged = { ...sourceMeta };
  const fallbackFields = [
    "name", "poster", "background", "logo", "description", "releaseInfo", "released",
    "runtime", "genres", "director", "writer", "cast", "country", "language",
    "awards", "website", "status", "lastAirDate", "ageRating", "imdbRating",
    "trailers", "links"
  ];
  for (const field of fallbackFields) {
    const current = merged[field];
    const missing = current == null || current === "" ||
      (Array.isArray(current) && current.length === 0);
    const fallback = externalMeta[field];
    if (missing && fallback != null && fallback !== "" &&
        (!Array.isArray(fallback) || fallback.length > 0)) {
      merged[field] = fallback;
    }
  }
  // Source identity and native CinemaBox episode data always remain authoritative.
  merged.id = sourceMeta.id;
  merged.type = sourceMeta.type;
  merged.name = sourceMeta.name || externalMeta.name || "";
  if (sourceMeta.type === "series") {
    merged.videos = mergeSeriesVideos(sourceMeta.videos, externalMeta.videos, sourceMeta.id, allowExternalEpisodes);
  } else if (sourceMeta.videos?.length) {
    merged.videos = sourceMeta.videos;
  }
  const sourceExtras = sourceMeta.app_extras && typeof sourceMeta.app_extras === "object"
    ? sourceMeta.app_extras : {};
  const externalExtras = externalMeta.app_extras && typeof externalMeta.app_extras === "object"
    ? externalMeta.app_extras : {};
  const mergedExtras = { ...externalExtras, ...sourceExtras };
  for (const [key, value] of Object.entries(externalExtras)) {
    const current = mergedExtras[key];
    const missing = current == null || current === "" ||
      (Array.isArray(current) && current.length === 0);
    if (missing && value != null && value !== "" &&
        (!Array.isArray(value) || value.length > 0)) {
      mergedExtras[key] = value;
      continue;
    }
    if (["cast", "directors", "writers"].includes(key) &&
        Array.isArray(current) && Array.isArray(value)) {
      const byName = new Map(value.filter(person => person?.name)
        .map(person => [normalizeTitle(person.name), person]));
      mergedExtras[key] = current.map(person => {
        const fallback = byName.get(normalizeTitle(person?.name));
        return fallback ? { ...fallback, ...person } : person;
      });
    }
  }
  if (Object.keys(mergedExtras).length) merged.app_extras = mergedExtras;
  return merged;
}
async function fetchCachedCinemetaMeta(type, imdbId, requestUrl, language = DEFAULT_LANGUAGE) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = cache ? new Request(new URL(
    "/__internal/cinemeta-meta/" + MANIFEST.version + "/" + encodeURIComponent(type) + "/" + requestConfigKey(requestUrl) +
      "/" + encodeURIComponent(imdbId.toLowerCase()),
    requestUrl
  ).toString()) : null;
  if (cache && key) {
    const cached = await cache.match(key);
    if (cached) {
      try {
        const payload = await cached.json();
        if (payload?.meta?.type === type) return payload;
      } catch (_) {}
    }
  }
  const payload = await fetchJson(
    CINEMETA + "/meta/" + type + "/" + encodeURIComponent(imdbId) + ".json",
    { language }
  );
  if (cache && key && payload?.meta?.type === type) {
    await cache.put(key, json(payload, 200, { "cache-control": "public, max-age=3600" }));
  }
  return payload;
}
async function enrichSourceMetaFromCinemeta(sourceMeta, info, type, requestUrl, language = DEFAULT_LANGUAGE, seriesComplete = true) {
  const directId = String(info?.imdb_id || info?.imdbId || info?.imdbID || info?.imdb || "").trim();
  let imdbId = /^tt\d{7,10}$/i.test(directId) ? directId : "";
  if (!imdbId) {
    const match = await findImdbMeta(type, sourceMeta.name, sourceMeta.releaseInfo, language).catch(() => null);
    if (/^tt\d{7,10}$/i.test(String(match?.id || ""))) imdbId = match.id;
  }
  if (!imdbId) return sourceMeta;
  try {
    const payload = await fetchCachedCinemetaMeta(type, imdbId, requestUrl, language);
    const externalMeta = payload?.meta;
    if (!externalMeta || externalMeta.type !== type) return sourceMeta;
    return mergeExternalMetaFallback(sourceMeta, externalMeta, type === "series" && !seriesComplete);
  } catch (_) {
    return sourceMeta;
  }
}
async function loadCachedExternalSourceMeta(type, id, requestUrl, language = DEFAULT_LANGUAGE) {
  if (typeof caches === "undefined" || !caches.default) return null;
  const key = new Request(new URL("/__internal/external-meta/" + MANIFEST.version + "/" +
    encodeURIComponent(type) + "/" + requestConfigKey(requestUrl) + "/" + encodeURIComponent(id.toLowerCase()), requestUrl).toString());
  const cached = await caches.default.match(key);
  if (!cached) return null;
  let info;
  try { info = await cached.json(); } catch (_) { return null; }
  let episodes = info?._cinemaboxSeriesVideos ? info._cinemaboxEpisodes : null;
  let seriesComplete = Boolean(info?._cinemaboxSeriesVideos);
  const sourceId = info?._cinemaboxSourceId;
  if (type === "series" && sourceId && !episodes) {
    const resolved = await getSeriesDetails({ id: sourceId }, language);
    if (resolved) {
      info = resolved.info;
      episodes = resolved.episodes;
      seriesComplete = resolved.complete;
      await writeSourceMeta(type, sourceId, info, requestUrl, true, episodes, resolved.complete);
    }
  } else if (type === "movie" && !info?._cinemaboxDetails && sourceId) {
    const details = await getDetails({ id: sourceId }, type, language).catch(() => null);
    if (details) {
      info = { ...details, _cinemaboxDetails: true, _cinemaboxSourceId: sourceId };
      await writeSourceMeta(type, sourceId, info, requestUrl, true);
    }
  }
  if (normalizeMediaType(info) !== type) return null;
  const sourceMeta = buildSourceMeta(id, type, info, requestUrl, episodes);
  return enrichSourceMetaFromCinemeta(sourceMeta, info, type, requestUrl, language, seriesComplete);
}
async function cachedResponse(request, loader) {
  if (typeof caches === "undefined" || !caches.default) return loader();
  const cache = caches.default;
  const keyUrl = new URL(request.url);
  keyUrl.searchParams.set("__catalog_version", MANIFEST.version);
  const key = new Request(keyUrl.toString(), request);
  const hit = await cache.match(key);  if (hit) return hit;
  const response = await loader();
  if (response.ok && !String(response.headers.get("cache-control") || "").includes("no-store")) await cache.put(key, response.clone());
  return response;
}
export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: {
      "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "content-type"
    }});
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    const url = new URL(request.url);
    const { parts, config } = parseAddonPath(url.pathname);
    if (parts.length === 1 && parts[0] === "manifest.json") return json(MANIFEST, 200,
      { "cache-control": "public, max-age=300, s-maxage=3600" });
    if (parts.length === 1 && parts[0] === "health") return json({ ok: true, service: "CinemaBox Library", version: MANIFEST.version });
    if (url.pathname === "/__debug/home") {
      const summarize = (label, payload) => {
        const sections = parseHomeSections(payload);
        return {
          label,
          topLevelKeys: Object.keys(payload || {}),
          sectionCount: sections.length,
          sections: sections.map(section => {
            const items = parseSectionItems(section);
            const typeCounts = {};
            for (const item of items) {
              const type = normalizeMediaType(item) || "unknown";
              typeCounts[type] = (typeCounts[type] || 0) + 1;
            }
            return {
              id: section?.id == null ? null : String(section.id),
              title: String(section?.title || section?.name || ""),
              sectionType: section?.section_type || section?.sectionType || null,
              itemCount: items.length,
              typeCounts,
              sampleTitles: items.slice(0, 3).map(item =>
                String(item?.title || item?.name || item?.original_title || item?.original_name || "")
              )
            };
          }),
          matchedCatalogs: HOME_CATALOGS.filter(catalog =>
            sections.some(section => matchesNuvioHomeSection(section, catalog, normalizeTitle))
          ).map(catalog => catalog.id)
        };
      };
      const upstream = await Promise.all(API_BASES.map(async base => {
        try {
          return summarize(new URL(base).hostname, await fetchJson(base + "/home"));
        } catch (error) {
          return { label: new URL(base).hostname, error: String(error?.message || error).slice(0, 180) };
        }
      }));
      let merged;
      try {
        merged = summarize("merged", await fetchCinemaBoxHome());
      } catch (error) {
        merged = { label: "merged", error: String(error?.message || error).slice(0, 180) };
      }
      return json({
        diagnostic: "home-shelves-v1",
        manifestVersion: MANIFEST.version,
        catalogCount: MANIFEST.catalogs.length,
        upstream,
        merged
      }, 200, { "cache-control": "no-store" });
    }
    // Temporary Hrins comparison for series 17950. Values from the network
    // status response are forwarded upstream but never exposed in this diagnostic.
    // Temporary fixed-scope diagnostic: compare direct-IP routing with the public hostname.
    // Temporary fixed-scope header comparison for series 17950.
    // No account token, device identifier, ISP identity, IP, or city is forwarded.
    if (url.pathname === "/__debug/header-compare/17950") {
      const endpoint = "https://cinema.albox.co/api/v4/shows/shows/dynamic/17950";
      const origin = "https://cinema.albox.co";
      const currentWorkerHeaders = {
        accept: "application/json",
        "accept-language": "ar",
        "user-agent": "CinemaBox-Library/0.1",
        "device-id": "cinemabox-library",
        "device-model": "Android",
        "device-os-version": "16",
        "device-store": "googleplay",
        "app-version": "4.6.12",
        "x-hide-sensitive-content": "true",
        "x-local-before": "false",
        referer: origin + "/",
        origin
      };
      // Exact non-personal headers from the successful Termux request.
      const termuxHeaders = {
        accept: "application/json",
        "accept-language": "ar",
        "user-agent": "okhttp/4.12.0",
        "app-version": "4.6.12",
        "device-store": "Cinema Box",
        referer: origin + "/",
        origin
      };
      // APK-style public app headers only. Deliberately omit Device-ID and
      // Hrins-derived X-ISP-ID, X-IP, and X-City values.
      const appPublicHeaders = {
        accept: "application/json",
        "accept-language": "ar",
        "user-agent": "okhttp/4.12.0",
        "device-model": "Android",        "device-os-version": "16",        "device-store": "Cinema Box",
        "app-version": "4.6.12",
        "x-hide-sensitive-content": "true",
        "x-local-before": "false",        referer: origin + "/",
        origin
      };
      async function probe(label, headers) {
        try {
          const response = await fetch(endpoint, { headers });
          const body = await response.text();
          let payload = null;
          try { payload = JSON.parse(body); } catch (_) {}
          const extracted = payload ? extractSeriesSections(payload) : { seasons: [], directEpisodes: [] };
          const bodyPreview = payload ? undefined : body
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<[^>]*>/g, " ")
            .replace(/\s+/g, " ").trim().slice(0, 240);
          return {
            label,
            status: response.status,
            contentType: response.headers.get("content-type"),
            server: response.headers.get("server"),
            cfRay: response.headers.get("cf-ray"),
            cfMitigated: response.headers.get("cf-mitigated"),
            cfCacheStatus: response.headers.get("cf-cache-status"),
            cfVisitor: response.headers.get("cf-visitor"),
            retryAfter: response.headers.get("retry-after"),
            location: response.headers.get("location"),
            validJson: Boolean(payload && typeof payload === "object"),
            title: payload?.post_info?.title || null,
            seasonIds: extracted.seasons.map(season => String(season.id)),
            seasonCount: extracted.seasons.length,
            bodyPreview
          };
        } catch (error) {
          return { label, error: String(error?.message || error).slice(0, 180) };
        }
      }
      const results = [];
      results.push(await probe("current_worker_headers", currentWorkerHeaders));
      results.push(await probe("termux_success_headers", termuxHeaders));
      results.push(await probe("apk_public_headers", appPublicHeaders));
      return json({
        diagnostic: "temporary-header-compare-17950-v2",
        results
      }, 200, { "cache-control": "no-store" });
    }
    if (url.pathname === "/__debug/direct-ip/17950") {
      const targets = [
        { label: "https_direct_ip", url: "https://194.135.90.198/api/v4/shows/shows/dynamic/17950" },
        { label: "http_direct_ip", url: "http://194.135.90.198/api/v4/shows/shows/dynamic/17950" }
      ];
      const probes = await Promise.all(targets.map(async target => {
        try {
          const response = await fetch(target.url, { headers: {
            host: "cinema.albox.co",
            accept: "application/json",
            "accept-language": "ar",
            "user-agent": "CinemaBox-Library/0.1",
            "device-id": "cinemabox-library",
            "device-model": "Android",
            "device-os-version": "16",
            "device-store": "googleplay",
            "app-version": "4.6.12",
            "x-hide-sensitive-content": "true",
            "x-local-before": "false",
            referer: "https://cinema.albox.co/",
            origin: "https://cinema.albox.co"
          }});
          const body = await response.text();
          let payload = null;
          try { payload = JSON.parse(body); } catch (_) {}
          const extracted = payload ? extractSeriesSections(payload) : { seasons: [] };
          return {
            label: target.label,
            status: response.status,
            contentType: response.headers.get("content-type"),
            server: response.headers.get("server"),
            cfRay: response.headers.get("cf-ray"),
            title: payload?.post_info?.title || null,
            seasonIds: extracted.seasons.map(season => String(season.id)),
            bodyPreview: payload ? undefined : body.slice(0, 220)
          };
        } catch (error) {
          return { label: target.label, error: String(error?.message || error).slice(0, 240) };
        }
      }));
      return json({ diagnostic: "temporary-direct-ip-17950-v1", probes },
        200, { "cache-control": "no-store" });
    }
    if (url.pathname === "/__debug/hrins/17950") {
      const baseHeaders = {
        accept: "application/json",
        "accept-language": "ar",
        "user-agent": "CinemaBox-Library/0.1",
        "device-id": "cinemabox-library",
        "device-model": "Android",
        "device-os-version": "16",
        "device-store": "googleplay",
        "app-version": "4.6.12",
        "x-hide-sensitive-content": "true",
        "x-local-before": "false",
        referer: "https://statuscheck.albox.co/",
        origin: "https://statuscheck.albox.co"
      };
      let hrins = null;
      let hrinsCheck;
      try {
        const response = await fetch("https://statuscheck.albox.co/", { headers: baseHeaders });
        const body = await response.text();
        let parsed = null;
        try { parsed = JSON.parse(body); } catch (_) {}
        hrinsCheck = {
          status: response.status,
          contentType: response.headers.get("content-type"),
          server: response.headers.get("server"),
          cfRay: response.headers.get("cf-ray"),
          parsed: Boolean(parsed),
          bodyPreview: parsed ? undefined : body.slice(0, 250)
        };
        if (response.ok && parsed && typeof parsed === "object") hrins = parsed;
      } catch (error) {
        hrinsCheck = { error: String(error?.message || error).slice(0, 180) };
      }
      const hrinsStatus = hrins?.status === true;
      const headersWithHrins = {
        ...baseHeaders,
        referer: "https://cinema.albox.co/",
        origin: "https://cinema.albox.co",
        "x-local-before": String(hrinsStatus)
      };
      if (hrins?.id != null) headersWithHrins["x-isp-id"] = String(hrins.id);
      if (hrins?.ip) headersWithHrins["x-ip"] = String(hrins.ip);
      if (hrins?.city) headersWithHrins["x-city"] = String(hrins.city);
      async function probeCinemaBox(label, headers) {
        try {
          const response = await fetch("https://cinema.albox.co/api/v4/shows/shows/dynamic/17950", { headers });
          const body = await response.text();
          let payload = null;
          try { payload = JSON.parse(body); } catch (_) {}
          const extracted = payload ? extractSeriesSections(payload) : { seasons: [] };
          return {
            label, status: response.status,
            contentType: response.headers.get("content-type"),
            server: response.headers.get("server"),
            cfRay: response.headers.get("cf-ray"),
            title: payload?.post_info?.title || null,
            seasonIds: extracted.seasons.map(season => String(season.id)),
            bodyPreview: payload ? undefined : body.slice(0, 180)
          };
        } catch (error) {
          return { label, error: String(error?.message || error).slice(0, 180) };
        }
      }
      const probes = await Promise.all([
        probeCinemaBox("without_hrins_headers", {
          ...baseHeaders,
          referer: "https://cinema.albox.co/",
          origin: "https://cinema.albox.co"
        }),
        hrins ? probeCinemaBox("with_hrins_headers", headersWithHrins) :
          Promise.resolve({ label: "with_hrins_headers", skipped: "Hrins response unavailable" })
      ]);
      return json({
        diagnostic: "temporary-hrins-compare-v1",
        hrinsCheck,
        hrinsSummary: hrins ? {
          status: hrins.status === true,
          hasIspId: hrins.id != null,
          hasIp: Boolean(hrins.ip),
          hasCity: Boolean(hrins.city),
          companyPresent: Boolean(hrins.company),
          countryPresent: Boolean(hrins.country)
        } : null,
        probes
      }, 200, { "cache-control": "no-store" });
    }
    // Temporary, fixed-scope diagnostic for series 17950. Uses the same
    // app-compatible fetcher and parsing path as the real metadata endpoint.
    // Temporary structural diagnostic for the pucinema series payload.
    // Temporary fixed-scope diagnostic: compare the website's HTTP API
    // configuration with HTTPS and the library's current Android headers.
    if (url.pathname === "/__debug/cinemabox-scheme/17950") {
      const apiPath = "/api/v4/shows/shows/dynamic/17950";
      const webHeaders = scheme => ({
        accept: "application/json",
        "accept-language": "ar",
        "user-agent": "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36",
        "App-Version": "1.10.1",
        "Device-Store": "Cinema Box",
        "x-device-brand": "android",
        referer: scheme + "://cinema.albox.co/show/17950",
        origin: scheme + "://cinema.albox.co"
      });
      const appHeaders = {
        accept: "application/json",
        "accept-language": "ar",
        "user-agent": "CinemaBox-Library/0.1",
        "device-id": "cinemabox-library",
        "device-model": "Android",
        "device-os-version": "16",
        "device-store": "googleplay",
        "app-version": "4.6.12",
        "x-hide-sensitive-content": "true",
        "x-local-before": "false",
        referer: "https://cinema.albox.co/",
        origin: "https://cinema.albox.co"
      };
      async function probe(label, scheme, headers) {
        try {
          const response = await fetch(scheme + "://cinema.albox.co" + apiPath, { headers });
          const body = await response.text();
          let payload = null;
          try { payload = JSON.parse(body); } catch (_) {}
          const extracted = payload ? extractSeriesSections(payload) : { seasons: [] };
          return {
            label,
            status: response.status,
            statusText: response.statusText,
            finalUrl: response.url || null,
            contentType: response.headers.get("content-type"),
            server: response.headers.get("server"),
            cfRay: response.headers.get("cf-ray"),
            title: payload?.post_info?.title || null,
            currentSeasonId: payload?.post_info?.current_season_id ?? null,
            seasonIds: extracted.seasons.map(season => String(season.id)),
            bodyPreview: payload ? undefined : body.slice(0, 240)
          };
        } catch (error) {
          return { label, error: String(error?.message || error).slice(0, 240) };
        }
      }
      const results = await Promise.all([
        probe("http_website_headers", "http", webHeaders("http")),
        probe("https_website_headers", "https", webHeaders("https")),
        probe("https_current_library_headers", "https", appHeaders)
      ]);
      return json({
        diagnostic: "temporary-cinemabox-scheme-17950-v1",
        results
      }, 200, { "cache-control": "no-store" });
    }
    if (url.pathname === "/__debug/pucinema-structure/17950") {
      try {
        const payload = await fetchJson(API_BASES[0] + "/shows/shows/dynamic/17950");
        const summarizeRows = value => {
          const rows = Array.isArray(value) ? value :
            Array.isArray(value?.data) ? value.data :
            Array.isArray(value?.items) ? value.items :
            Array.isArray(value?.results) ? value.results : [];
          return {
            count: rows.length,
            sample: rows.slice(0, 3).map(row => ({
              id: row?.id ?? null,
              title: row?.title ?? row?.name ?? null,
              type: row?.type ?? null,
              card_type: row?.card_type ?? row?.cardType ?? null,
              item_type: row?.item_type ?? row?.itemType ?? null,
              keys: row && typeof row === "object" ? Object.keys(row).slice(0, 35) : []
            }))
          };
        };
        const sections = Array.isArray(payload?.sections) ? payload.sections :
          Array.isArray(payload?.data?.sections) ? payload.data.sections : [];
        return json({
          diagnostic: "temporary-pucinema-structure-17950-v1",
          topLevelKeys: Object.keys(payload || {}),
          postInfoKeys: Object.keys(payload?.post_info || {}),
          postInfoSeasonFields: {
            seasons: summarizeRows(payload?.post_info?.seasons),
            seasonsCamel: summarizeRows(payload?.post_info?.season),
            items: summarizeRows(payload?.post_info?.items)
          },
          topLevelSeasons: summarizeRows(payload?.seasons),
          dataSeasons: summarizeRows(payload?.data?.seasons),
          sections: sections.map(section => ({
            title: section?.title ?? section?.name ?? null,
            section_type: section?.section_type ?? section?.sectionType ?? null,
            keys: Object.keys(section || {}).slice(0, 30),
            data: summarizeRows(section?.data),
            items: summarizeRows(section?.items),
            results: summarizeRows(section?.results)
          }))
        }, 200, { "cache-control": "no-store" });
      } catch (error) {
        return json({ diagnostic: "temporary-pucinema-structure-17950-v1",
          error: String(error?.message || error) }, 502, { "cache-control": "no-store" });
      }
    }
    if (url.pathname === "/__debug/series/17950") {
      const checks = [];
      for (const base of API_BASES) {
        const host = new URL(base).hostname;
        const entry = { host };
        try {
          const payload = await fetchJson(base + "/shows/shows/dynamic/17950");
          const extracted = extractSeriesSections(payload);
          entry.dynamic = {
            title: payload?.post_info?.title || null,
            type: payload?.post_info?.type || null,
            seasonIds: extracted.seasons.map(season => ({
              id: season.id,
              title: season.title,
              card_type: season.card_type
            })),
            directEpisodes: extracted.directEpisodes.length
          };
        } catch (error) {
          entry.dynamicError = String(error?.message || error).slice(0, 180);
          // Capture the upstream response details for this fixed diagnostic only.
          // Do not change the shared fetchJson behavior or production resolution.
          try {
            const diagnosticUrl = base + "/shows/shows/dynamic/17950";
            const origin = new URL(diagnosticUrl).origin;
            const rawResponse = await fetch(diagnosticUrl, { headers: {
              accept: "application/json",
              "accept-language": "ar",
              "user-agent": "CinemaBox-Library/0.1",
              "device-id": "cinemabox-library",
              "device-model": "Android",
              "device-os-version": "16",
              "device-store": "googleplay",
              "app-version": "4.6.12",
              "x-hide-sensitive-content": "true",
              "x-local-before": "false",
              referer: origin + "/", origin
            }});
            const rawBody = await rawResponse.text();
            entry.dynamicResponse = {
              status: rawResponse.status,
              statusText: rawResponse.statusText,
              contentType: rawResponse.headers.get("content-type"),
              server: rawResponse.headers.get("server"),
              cfRay: rawResponse.headers.get("cf-ray"),
              body: rawBody.slice(0, 700)
            };
          } catch (diagnosticError) {
            entry.dynamicResponseError = String(diagnosticError?.message || diagnosticError).slice(0, 180);
          }
        }
        entry.players = [];
        for (const seasonId of ["6138", "6139"]) {
          try {
            const player = await fetchJson(base + "/shows/seasons/player/" + seasonId);
            const episodes = extractEpisodeRows(player);
            const summarizeRows = value => {
              const rows = Array.isArray(value) ? value :
                Array.isArray(value?.data) ? value.data :
                Array.isArray(value?.items) ? value.items :
                Array.isArray(value?.results) ? value.results : [];
              return {
                count: rows.length,
                sample: rows.slice(0, 2).map(row => ({
                  keys: row && typeof row === "object" ? Object.keys(row).filter(key =>
                    !/video|stream|url|token|auth|source/i.test(key)).slice(0, 40) : [],
                  id: row?.id ?? null,
                  title: row?.title ?? row?.name ?? null,
                  episode_number: row?.episode_number ?? row?.episodeNumber ?? null,
                  season_number: row?.season_number ?? row?.seasonNumber ?? null,
                  season_id: row?.season_id ?? row?.seasonId ?? null,
                  type: row?.type ?? null,
                  card_type: row?.card_type ?? row?.cardType ?? null
                }))
              };
            };
            entry.players.push({
              seasonId,
              topLevelKeys: Object.keys(player || {}),
              dataKeys: player?.data && !Array.isArray(player.data) ?
                Object.keys(player.data) : [],
              episodeCount: episodes.length,
              episodeFields: summarizeRows(episodes),
              wrapperArrays: {
                episodes: summarizeRows(player?.episodes),
                dataEpisodes: summarizeRows(player?.data?.episodes),
                results: summarizeRows(player?.results),
                dataResults: summarizeRows(player?.data?.results),
                items: summarizeRows(player?.items)
              },
              seasonHints: (() => {
                const season = player?.season ?? player?.data?.season ?? null;
                const seasonInfo = player?.season_info ?? player?.seasonInfo ??
                  player?.data?.season_info ?? player?.data?.seasonInfo ?? null;
                const summarizeSeason = value => value && typeof value === "object" ? {
                  keys: Object.keys(value).filter(key =>
                    !/video|stream|url|token|auth|source/i.test(key)).slice(0, 30),
                  id: value.id ?? null,
                  title: value.title ?? value.name ?? null,
                  season_number: value.season_number ?? value.seasonNumber ?? value.number ?? null
                } : value == null ? null : String(value).slice(0, 80);
                return {
                  season: summarizeSeason(season),
                  seasonInfo: summarizeSeason(seasonInfo)
                };
              })()
            });
          } catch (error) {
            entry.players.push({
              seasonId,
              error: String(error?.message || error).slice(0, 180)
            });
          }
        }
        checks.push(entry);
      }
      let resolved = null;
      try {
        const result = await getSeriesDetails({ id: "17950" });
        resolved = result ? {
          title: result.info?.title || null,
          episodes: result.episodes.length,
          seasons: [...new Set(result.episodes.map(episode => episode.season))],
          bySeason: Object.fromEntries([...new Set(result.episodes.map(episode => episode.season))]
            .map(season => [String(season), result.episodes.filter(episode => episode.season === season).length])),
          complete: result.complete
        } : null;
      } catch (error) {
        resolved = { error: String(error?.message || error).slice(0, 240) };
      }
      return json({
        diagnostic: "temporary-series-17950-v3",
        version: MANIFEST.version,
        checks,
        libraryResolution: resolved
      }, 200, { "cache-control": "no-store" });
    }
    if (url.pathname === "/_image") {
      const rawImageUrl = url.searchParams.get("url") || "";
      let imageUrl;
      try { imageUrl = new URL(rawImageUrl); } catch (_) {
        return json({ error: "Invalid image URL" }, 400, { "cache-control": "no-store" });
      }
      const allowedHosts = new Set(["online01.albox.co", "online02.albox.co"]);
      if (imageUrl.protocol !== "https:" || !allowedHosts.has(imageUrl.hostname) ||
          !/^\/shows\/[A-Za-z0-9-]+\.(?:jpe?g|png|webp)$/i.test(imageUrl.pathname)) {
        return json({ error: "Image host or path not allowed" }, 403, { "cache-control": "no-store" });
      }
      const cacheKeyUrl = new URL("/__image_cache/" + encodeURIComponent(imageUrl.href), url.origin);
      const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });
      const cache = typeof caches !== "undefined" ? caches.default : null;
      try {
        const cached = cache ? await cache.match(cacheKey) : null;
        if (cached) return cached;
        const upstream = await fetch(imageUrl.href, { headers: { accept: "image/avif,image/webp,image/*" } });
        if (!upstream.ok) return new Response("Image upstream unavailable", {
          status: upstream.status, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" }
        });
        const contentType = upstream.headers.get("content-type") || "";
        if (!contentType.toLowerCase().startsWith("image/")) {
          return new Response("Upstream did not return an image", {            status: 502, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" }
          });
        }
        const headers = new Headers(upstream.headers);
        headers.set("content-type", contentType);
        headers.set("cache-control", "public, max-age=2592000, s-maxage=2592000");
        headers.set("access-control-allow-origin", "*");
        headers.delete("set-cookie");
        const response = new Response(upstream.body, { status: 200, headers });
        if (cache) await cache.put(cacheKey, response.clone());
        return response;
      } catch (_) {
        return new Response("Image proxy unavailable", {
          status: 502, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" }
        });
      }
    }
    if (parts[0] === "catalog" && parts.length >= 3) {
      const type = decodeURIComponent(parts[1]);
      const rawId = decodeURIComponent(parts[2]);
      const id = rawId.toLowerCase().endsWith(".json") ? rawId.slice(0, -5) : rawId;
      if (!["movie", "series"].includes(type)) return json({ error: "Unsupported catalog type" }, 404);
      const nativeCatalog = HOME_CATALOGS.find(catalog => catalog.id === id && catalog.type === type) ||
        VERIFIED_SOURCE_CATALOGS.find(catalog => catalog.id === id && catalog.type === type) ||
        CURATED_CATALOGS.find(catalog => catalog.id === id && catalog.type === type && ["home", "collection", "genre"].includes(catalog.source));
      const curatedCatalog = CURATED_CATALOGS.find(catalog => catalog.id === id && catalog.type === type);
      // Curated feeds remain callable by catalog URL, but are not advertised in the manifest.
      // This keeps them available without adding extra shelves to Nuvio home.
      if (!nativeCatalog && !curatedCatalog) return json({ error: "Catalog not found" }, 404);
      const extras = { ...parseExtras(parts.slice(3).join("/").replace(/\.json$/i, "")), ...Object.fromEntries(url.searchParams.entries()) };
      return cachedResponse(request, async () => {
        try {
          const result = nativeCatalog
            ? await buildCinemaBoxCatalog(request.url, nativeCatalog, extras, config)
            : await buildCatalog(request.url, type, extras, curatedCatalog || { id, type }, normalizeLocale(config.language));
          const incomplete = Boolean(result?._incomplete);
          const { _incomplete, ...catalogPayload } = result || { metas: [] };
          return json(catalogPayload, 200, {
            "cache-control": incomplete ? "no-store" :
              catalogPayload.metas.length ? "public, max-age=600, s-maxage=3600" : "no-store"
          });
        } catch (error) {
          return json({
            error: "upstream_unavailable",
            message: String(error?.message || "CinemaBox catalog source unavailable").slice(0, 240)
          }, 502, { "cache-control": "no-store" });
        }
      });
    }
    if (parts[0] === "meta" && parts.length >= 3) {
      const type = decodeURIComponent(parts[1]);
      const rawId = decodeURIComponent(parts[2]);
      const id = rawId.toLowerCase().endsWith(".json") ? rawId.slice(0, -5) : rawId;
      if (!["movie", "series"].includes(type)) return json({ meta: null });
      if (/^cbx_/.test(id)) {
        const sourceId = id.slice(4);
        try {
          let info = await readSourceMeta(type, sourceId, request.url);
          let episodes = info?._cinemaboxSeriesVideos ? info._cinemaboxEpisodes : null;
  let seriesComplete = Boolean(info?._cinemaboxSeriesVideos);
          if (type === "series" && !episodes) {
            const resolved = await getSeriesDetails({ id: sourceId }, config.language);
            if (resolved) {
              info = resolved.info;
              episodes = resolved.episodes;
              seriesComplete = resolved.complete;
              await writeSourceMeta(type, sourceId, info, request.url, true, episodes, resolved.complete);
            }
          } else if (type === "movie" && !info?._cinemaboxDetails) {
            const details = await getDetails({ id: sourceId }, type, config.language).catch(() => null);
            if (details) {
              info = details;
              await writeSourceMeta(type, sourceId, details, request.url, true);
            }
          }
          if (!info) return json({ meta: null, error: "source_meta_missing", sourceId });
          const kind = normalizeMediaType(info);
          if (kind !== type) return json({ meta: null, error: "source_type_mismatch", sourceType: info.type || null });
          const sourceMeta = buildSourceMeta(id, type, info, request.url, episodes);
          const enrichedMeta = await enrichSourceMetaFromCinemeta(sourceMeta, info, type, request.url, config.language, seriesComplete);
          return json({ meta: enrichedMeta });
        } catch (error) { return json({ meta: null, error: String(error?.message || error) }); }
      }
      if (/^tmdb:\d+$/i.test(id)) {
        const externalKey = new Request(new URL("/__internal/external-meta/" + MANIFEST.version + "/" +
          encodeURIComponent(type) + "/" + requestConfigKey(request.url) + "/" + encodeURIComponent(id.toLowerCase()), request.url).toString());
        try {
          const cached = await caches?.default?.match(externalKey);
          if (!cached) return json({ meta: null, error: "tmdb_meta_missing" });
          let info = await cached.json();
          let episodes = info?._cinemaboxSeriesVideos ? info._cinemaboxEpisodes : null;
  let seriesComplete = Boolean(info?._cinemaboxSeriesVideos);
          const sourceId = info?._cinemaboxSourceId;
          if (type === "series" && sourceId && !episodes) {
            const resolved = await getSeriesDetails({ id: sourceId }, config.language);
            if (resolved) {
              info = resolved.info;
              episodes = resolved.episodes;
              seriesComplete = resolved.complete;
              await writeSourceMeta(type, sourceId, info, request.url, true, episodes, resolved.complete);
            }
          } else if (type === "movie" && !info?._cinemaboxDetails && sourceId) {
            const details = await getDetails({ id: sourceId }, type, config.language).catch(() => null);
            if (details) {
              info = { ...details, _cinemaboxDetails: true, _cinemaboxSourceId: sourceId };
              await caches.default.put(externalKey, json(info, 200, { "cache-control": "public, max-age=3600" }));
            }
          }
          if (normalizeMediaType(info) !== type) return json({ meta: null, error: "source_type_mismatch" });
          const sourceMeta = buildSourceMeta(id, type, info, request.url, episodes);
          const enrichedMeta = await enrichSourceMetaFromCinemeta(sourceMeta, info, type, request.url, config.language, seriesComplete);
          return json({ meta: enrichedMeta });
        } catch (error) { return json({ meta: null, error: String(error?.message || error) }); }
      }
      if (!/^tt\d{7,10}$/i.test(id)) return json({ meta: null });
      try {
        const nativeMeta = await loadCachedExternalSourceMeta(type, id, request.url);
        if (nativeMeta) return json({ meta: nativeMeta });
        return json(await fetchJson(CINEMETA + "/meta/" + type + "/" + encodeURIComponent(id) + ".json", { language: config.language }));
      } catch (_) { return json({ meta: null }); }
    }
    return json({ error: "Not found" }, 404);
  }
};