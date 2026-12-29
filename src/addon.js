// HTTP layer implementing the Stremio/Nuvio addon protocol.

import { imdbDatasetRating } from "./imdbdata.js";
import { SIMILAR_CATALOGS } from "./similar.js";
import { fallbackMeta, UPSTREAM_SLOW } from "./fallback.js";
import { applyFranchise, FRANCHISE, franchiseOf, presentMeta } from "./extras.js";
import { addTmdbSeasons, addUpcomingEpisodes, applySeasons } from "./enrich-meta.js";
import { listCatalogId } from "./tmdblists.js";
import { MY_NAME, MY_NAME_EN, myCatalogId } from "./mylist.js";
import { animeFillers, applyFillers } from "./anime.js";
import { createQuotaGate, QUOTA_KEY, quotaRecord, quotaSummary } from "./quota.js";
import { ADDON_VERSION, CACHE, DATA_VERSION, metaVersion, CARD_BATCH, PAGE_SIZE, edgeCacheKey, DISCOVER_CATALOGS, discoverOptions, ENRICH, hiddenSources, hidingRows, HOME_CATALOGS, ID_PREFIX, INDEX, optionHidden, LINK_BATCH, rowGenreLabels, rowHasGenreFilter, SEARCH_CATALOGS } from "./config.js";
import { genreEmpty } from "./emptygenres.js";
import { NUVIO_CATALOGS } from "./nuvio-catalogs.js";
import { createClient, NotFoundError, UpstreamError } from "./cinemabox.js";
import { CALENDAR_ROWS, calendarDays, calendarEntry } from "./calendar.js";
import { loadTonight, TONIGHT_OPTIONS, TONIGHT_OPTIONS_EN, tonightAnswer, withoutHidden } from "./tonight.js";
import { catalogNameEn, EN_DESCRIPTION } from "./i18n.js";
import { configSegment, DEFAULT_CONFIG, homeRows as configuredRows, parseConfigSegment } from "./userconfig.js";
import { annotateLinks, posterAvailability } from "./posters.js";
import { cardsBatch } from "./cards.js";
import { findCatalog, hiddenTitles, resolveCatalog } from "./catalogs.js";
import { exclusiveApplies, exclusiveTitles, unionExclude } from "./exclusive.js";
import { allLists, epochLeft, indexKey, indexPages, indexResponse, indexYears, lookupList } from "./catindex.js";
import { movieDetailsKey, resolveCast, resolveMeta } from "./meta.js";
import { enrichKey, enrichTitle, isCurrent, loadEnrichment, publishLink } from "./enrich.js";
import { canonicalId, parseAnyId } from "./ids.js";
import { createRegistry, migrateStep } from "./registry.js";
import { LINKER_VERSION, titleVariants } from "./linker.js";
import { addonType, cardFromDetails, parseContentId, toMeta, upstreamType } from "./mappers.js";
import { createOmdb } from "./omdb.js";
import { cinemetaRating } from "./imdbrating.js";
import { resolvePerson } from "./people.js";
import { createTmdb, TmdbError, tmdbCredentials } from "./tmdb.js";
import { episodesBatch, knownSeasons, nextSyncBatch, probeDirection, reportSeasons } from "./seasons.js";
import { createSeasonLedger, KNOWN_MAX } from "./seasonledger.js";
import { createStore, storeParts } from "./store.js";
import { createCardStore } from "./cardstore.js";
import { createMetaStore, freshUntil, keepUntil, META_STORE, metaRecord, retarget } from "./metastore.js";
import { isRecordKey, recordStore } from "./records.js";
import { backfillStep } from "./backfill.js";

// Hidden sections (3.33.0): a page is never answered with their titles in it.
class HiddenUnavailable extends Error {}
const HIDDEN_RETRY_S = 20;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

// options.imdb: titles are published under universal ids (tt..., tmdb:...)
// when their TMDB/IMDb link is verified, and meta requests for those ids are
// answered (enabled only with a TMDB key; ids.js).
// config: user settings (userconfig.js); the default addon without them.
export function buildManifest(origin = "", { imdb = false, config = DEFAULT_CONFIG } = {}) {
  const homeCatalog = ({ def: c }) => {
    const extra = [];
    const en = config.lang === "en";
    // Nuvio-native shelves are configurable Home rows and Discover catalogs.
    // Their optional extras stay identical whichever surface requested them.
    if (c.nuvio) {
      if (c.search) extra.push({ name: "search", isRequired: false });
      extra.push({ name: "skip", isRequired: false });
      const options = discoverOptions(c.id).filter((o) => !genreEmpty(c.id, o.label)).map((o) => o.label);
      if (options.length) extra.push({ name: "genre", isRequired: false, options, optionsLimit: 1 });
      return { type: c.type, id: c.id, name: c.name, extra };
    }
    // "ماذا أشاهد الليلة؟": the filter is the user's mood, time and company.
    if (c.kind === "tonight") {
      const options = en ? TONIGHT_OPTIONS_EN : TONIGHT_OPTIONS;
      return { type: c.type, id: c.id, name: c.name, extra: [{ name: "genre", isRequired: false, options }, { name: "skip", isRequired: false }] };
    }
    const genres = config.genreFilter && rowHasGenreFilter(c);
    // Optional genre filter of the row (catalogs.js rowGenreSlice).
    if (genres) extra.push({ name: "genre", isRequired: false, options: rowGenreLabels(c.type, config.lang, c.id) });
    if (c.paged) extra.push({ name: "skip", isRequired: false });
    // No search extra: the search screen is one flat list (cbx-search).
    // Row search (catalogs.js sectionSearch) still answers older manifests.
    return { type: c.type, id: c.id, name: c.name, extra };
  };
  // Hidden sections (3.32.0) are gone from the whole library: not on the home
  // screen, not in Discover (their options there too), and their titles are
  // left out of every other row (catalogs.js hiddenTitles).
  const rows = configuredRows(config).filter((r) => !r.hidden).map(homeCatalog);
  const hiding = hidingRows(config.hidden).flatMap((c) => hiddenSources(c));
  // "قائمتي" (mylist.js): right after "ماذا أشاهد الليلة؟" when it leads.
  if (config.myList?.length) {
    const my = { type: "movie", id: myCatalogId(config.myList), name: config.lang === "en" ? MY_NAME_EN : MY_NAME, extra: [{ name: "skip", isRequired: false }] };
    rows.splice(rows[0]?.id === "cbx-tonight" ? 1 : 0, 0, my);
  }
  const visibleNuvioHomeIds = new Set(rows.filter((r) => NUVIO_HOME_IDS.has(r.id)).map((r) => r.id));
  const hiddenNuvioHomeIds = new Set(configuredRows(config).filter((r) => r.hidden && r.def.nuvio).map((r) => r.def.id));
  const catalogs = [
    ...rows,
    // Custom TMDB lists (tmdblists.js), only with TMDB enabled.
    ...(imdb ? (config.lists || []).map((l) => ({ type: "movie", id: listCatalogId(l.id), name: l.name, extra: [{ name: "skip", isRequired: false }] })) : []),
    ...DISCOVER_CATALOGS.filter((c) => !visibleNuvioHomeIds.has(c.id)).map((c) => {
      const options = discoverOptions(c.id).filter((o) => !optionHidden(o, c.type, hiding) && !genreEmpty(c.id, o.label)).map((o) => o.label);
      const extra = [];
      if (c.search) extra.push({ name: "search", isRequired: false });
      if (c.nuvio) {
        extra.push({ name: "skip", isRequired: false });
        if (options.length) extra.push({ name: "genre", isRequired: false, options, optionsLimit: 1 });
      } else {
        if (options.length) extra.push({ name: "genre", isRequired: true, options });
        extra.push({ name: "skip", isRequired: false });
      }
      return { type: c.type, id: c.id, name: c.name, extra, ...(hiddenNuvioHomeIds.has(c.id) || c.showInHome === false ? { showInHome: false } : {}) };
    }).filter((c) => {
      const genre = c.extra.find((e) => e.name === "genre");
      return !genre || genre.options.length > 0;
    }),
    ...SEARCH_CATALOGS.filter((c) => !c.legacy).map((c) => ({
      type: c.type,
      id: c.id,
      name: c.name,
      extra: [
        { name: "search", isRequired: true },
        { name: "skip", isRequired: false },
      ],
    })),
    // "Similar titles" for one title (similar.js): a required extra keeps it
    // off every home screen; needs TMDB.
    ...(imdb ? SIMILAR_CATALOGS.map((c) => ({ type: c.type, id: c.id, name: c.name, extra: [{ name: "similar", isRequired: true }], showInHome: false })) : []),
  ];
  // Row names in English (settings "ln": "en", i18n.js); custom lists keep
  // the name the user gave them.
  if (config.lang === "en") for (const c of catalogs) c.name = catalogNameEn(c) || c.name;
  // Nuvio extension: page sizes must match the live API bridge. Provider,
  // world and Nuvio shelves map at most 20 TMDB candidates per invocation to
  // CinemaBox titles; the ordinary CinemaBox lists keep their 50-title pages.
  const livePageIds = new Set([
    ...HOME_CATALOGS.filter((c) => c.kind === "provider" && !c.world).map((c) => c.id),
    ...NUVIO_CATALOGS.map((c) => c.id),
    "cbx-browse-streaming",
  ]);
  const worldPageIds = new Set([
    ...HOME_CATALOGS.filter((c) => c.world).map((c) => c.id),
    "cbx-browse-movies-world", "cbx-browse-series-world",
  ]);
  for (const c of catalogs) if (c.extra?.some((e) => e.name === "skip")) {
    c.pageSize = worldPageIds.has(c.id) ? 50 : livePageIds.has(c.id) ? 20 : PAGE_SIZE;
  }

  const manifest = {
    id: "tv.hashimfaisal.cinemabox.library",
    version: ADDON_VERSION,
    name: "CinemaBox Library",
    description: config.lang === "en" ? EN_DESCRIPTION : "مكتبة أفلام ومسلسلات CinemaBox لتطبيق Nuvio: واجهة رئيسية منظّمة، تصفّح حسب النوع والمنشأ والسنة والمجموعات، وبحث. الأعمال الموثّقة تُنشر بمعرّفات IMDb/TMDB فتعمل معها إضافات الترجمة والمصادر الأخرى، ويبقى التشغيل المباشر عبر إضافة CinemaBox.",
    types: ["movie", "series"],
    idPrefixes: imdb ? META_PREFIXES : [ID_PREFIX],
    resources: ["catalog", { name: "meta", types: ["movie", "series"], idPrefixes: imdb ? META_PREFIXES : [ID_PREFIX] }],
    catalogs,
    // newEpisodeNotifications: apps may tell users when a series they follow
    // gets a new episode (the episodes and their dates come from the meta).
    // configurable: optional settings page (public/setup.html, userconfig.js).
    behaviorHints: { configurable: true, configurationRequired: false, newEpisodeNotifications: true, adult: false, p2p: false },
  };
  if (origin) manifest.logo = `${origin}/logo.png`;
  return manifest;
}

const NUVIO_HOME_IDS = new Set(HOME_CATALOGS.filter((c) => c.nuvio).map((c) => c.id));
const META_PREFIXES = [ID_PREFIX, "tt", "tmdb:"];

// Edge copy of a title page (meta route, metastore.js).
// Movies, and series with at least one episode CinemaBox has (not a coming one).
export const hasPlayable = (meta) => meta?.type !== "series" || (Array.isArray(meta.videos) && meta.videos.some((v) => !v?.upcoming && v?.available !== false));
export const metaKeepKey = (type, id) => `mk:${type}:${id}`;


function json(body, status = 200, maxAge = 0, clientMaxAge = maxAge) {
  const headers = { "Content-Type": "application/json; charset=utf-8", ...CORS };
  headers["Cache-Control"] = maxAge > 0 ? `public, max-age=${Math.min(maxAge, clientMaxAge)}, s-maxage=${maxAge}` : "no-store";
  return new Response(JSON.stringify(body), { status, headers });
}

// Match Nuvio Catalog response caching on Vercel: fresh for the page TTL,
// then stale-while-revalidate for an hour and stale-if-error for one day.
// Vercel-CDN-Cache-Control makes this a shared CDN cache, not per-isolate memory.
function nuvioCatalogCache(response, ttl) {
  const seconds = Math.max(1, Math.floor(Number(ttl) || 0));
  const policy = `public, max-age=${seconds}, stale-while-revalidate=3600, stale-if-error=86400`;
  response.headers.set("Cache-Control", policy);
  response.headers.set("Vercel-CDN-Cache-Control", policy);
  return response;
}

// How long the app may keep a complete title page. Series stay short so the
// seasons reported by the plugin show up soon; movies have none.
export const metaClientTtl = (type) => (type === "movie" ? CACHE.metaClientMovie : CACHE.metaClient);

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// "genre=a&skip=50" -> { genre: "a", skip: "50" }. Split on "&" before decoding
// so that encoded "&" (%26) inside a value is preserved.
export function parseExtra(segment) {
  const extra = {};
  if (!segment) return extra;
  for (const part of segment.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = safeDecode(eq === -1 ? part : part.slice(0, eq)).trim();
    const value = eq === -1 ? "" : safeDecode(part.slice(eq + 1).replace(/\+/g, "%20"));
    if (key) extra[key] = value;
  }
  return extra;
}

function stripJson(segment) {
  return segment.endsWith(".json") ? segment.slice(0, -5) : segment;
}

// Internal endpoints used to split series loading over several invocations:
//   /_cbx/probe/{showId}/{startSeasonId}/{dir}.json   (dir = 1 | -1)
//   /_cbx/episodes/{seasonId,seasonId,...}.json
//   /_cbx/report/{showId}/{seasonId,seasonId,...}.json (CinemaBox's season list
//                                    read in Iraq: CinemaBox plugin, iraq-season-sync)
//   /_cbx/seasons/known/{showId,...}.json  known season ids of up to 500 series
//   /_cbx/seasons/status.json        season ledger summary (seasonledger.js)
//   /_cbx/seasons/wanted.json?limit=N  series opened whose list is not confirmed from Iraq
//   /_cbx/cards/{showId,showId,...}.json  (details records for catalog cards)
//   /_cbx/sync/next.json?total=N  (which series the plugin should read next)
//   /_cbx/index/{type}/{key}.json?seg=0,1&force=1  catalog index (catindex.js)
//   /_cbx/ixpages/{type}/{key}/{from}-{to}.json    pages of a list (index build)
//   /_cbx/ixyears/{type}/{id,id,...}.json           years from the details (index build)
//   /_cbx/ixinfo/{type}/{key}.json                  index summary (audit: counts vs CinemaBox)
//   /_cbx/index/{type}/{key}.json?publish=1          also publishes the shared snapshot to Upstash
//   /_cbx/ixlist.json                               every indexed list (warm-up)
//   /_cbx/links/{m12,s34,...}.json   universal ids of catalog titles (m = movie, s = series)
//   /_cbx/xref/imdb/{tt}.json?type=  /_cbx/xref/tmdb/{movie|tv}/{id}.json
//                                    external id -> CinemaBox title (CinemaBox plugin);
//                                    series add the season ids reported from Iraq
//   /_cbx/registry/status.json               identity registry summary (backend, counts)
//   /_cbx/registry/title/{type}/{id}.json    registry row of a title (D1 only)
//   /_cbx/registry/migrate.json?phase=&cursor=&limit=
//                                    imports the KV identity keys into D1 (admin
//                                    token in the X-CBX-Admin header)
//   /_cbx/registry/backfill.json?type=&mode=recent|full&scan=&max=
//                                    links titles before they are opened
//                                    (backfill.js; admin token)
//   /_cbx/enrich/{type}/{id}.json?refresh=1&omdb=0&edge=1
//                                    options of the backfill (admin token):
//                                    link again, without OMDb, record kept in
//                                    the edge cache only (no KV write)
async function handleInternal(client, store, registry, parts, origin, searchParams = new URLSearchParams(), sources = {}, fanout = null, admin = null, background = null, cardStore = null) {
  if ((parts[1] === "index" || parts[1] === "ixinfo") && parts.length === 4) {
    const type = parts[2];
    const key = stripJson(parts[3]);
    if (!lookupList(type, key)) return null;
    const want = parts[1] === "index" ? String(searchParams.get("seg") || "").split(",").filter(Boolean).map(Number) : [];
    const force = parts[1] === "index" && searchParams.get("force") === "1";
    const publish = parts[1] === "index" && searchParams.get("publish") === "1";
    const result = await indexResponse({ client, fanout, store, type, key, want, force, background, publish });
    if (!result) return json({ error: "upstream_unavailable" }, 502);
    return json(parts[1] === "index" ? result : { head: result.head }, 200, 0);
  }
  // Every indexed list (warm-up after a deploy, scripts/warm-indexes.mjs).
  if (parts.length === 2 && stripJson(parts[1]) === "ixlist") {
    return json({ version: ADDON_VERSION, lists: allLists().map(({ type, params }) => ({ type, key: indexKey(params) })), global: Boolean(store.indexDb || store.persistent) }, 200, 0);
  }
  if (parts[1] === "links" && parts.length === 3) {
    const keys = stripJson(parts[2]).split(",").map((k) => [k[0] === "m" ? "movie" : k[0] === "s" ? "series" : null, Number(k.slice(1))]);
    if (!keys.length || keys.length > LINK_BATCH || keys.some(([t, n]) => !t || !Number.isInteger(n) || n <= 0)) return null;
    const { links, stale } = await registry.ownedMany(keys);
    // IMDb poster availability (posters.js) checked in this invocation's budget.
    if (sources.posterFetch) await annotateLinks(links, { registry, fetchImpl: sources.posterFetch }).catch(() => null);
    return json({ links: Object.fromEntries(links), stale: [...stale] }, 200, 0);
  }
  if (parts[1] === "xref" && (parts.length === 4 || parts.length === 5)) {
    let ref;
    if (parts[2] === "imdb" && parts.length === 4) {
      const tt = stripJson(parts[3]);
      if (!/^tt\d{5,}$/.test(tt)) return null;
      const wanted = searchParams.get("type");
      ref = await registry.resolve("imdb", tt, wanted === "movie" || wanted === "series" ? wanted : null);
    } else if (parts[2] === "tmdb" && parts.length === 5 && (parts[3] === "movie" || parts[3] === "tv")) {
      const id = Number(stripJson(parts[4]));
      if (!Number.isInteger(id) || id <= 0) return null;
      ref = await registry.resolve("tmdb", id, parts[3] === "movie" ? "movie" : "series");
    } else if (parts[2] === "cbx" && parts.length === 4) {
      // Library ids already are CinemaBox ids: only the season list is new.
      const id = Number(stripJson(parts[3]));
      if (!Number.isInteger(id) || id <= 0) return null;
      ref = { cbx: id, type: "series" };
    } else return null;
    if (!ref?.cbx) return json({ error: "not_found" }, 404);
    const body = { cbx: ref.cbx, id: `${ID_PREFIX}${ref.cbx}`, type: ref.type };
    if (ref.type === "series") {
      // Every season id known for the show (reported from Iraq or probed).
      // The plugin uses them to open seasons CinemaBox hides outside Iraq
      // (title opened from a global catalog by IMDb/TMDB id), and sends a new
      // report only when CinemaBox lists a season missing here.
      const known = await knownSeasons(store, ref.cbx, createSeasonLedger(store.indexDb || store));
      if (known.ids.length) {
        body.seasons = known.ids;
        if (known.reported) body.reported = true;
      }
    }
    return json(body, 200, 0);
  }
  if (parts[1] === "registry") {
    const what = stripJson(parts[2] || "");
    if (what === "status" && parts.length === 3) return json(await registry.status(), 200, 0);
    if (what === "metastatus" && parts.length === 3) return json({ metaStore: await createMetaStore(store.indexDb || (store.persistent ? store : null))?.status() ?? null }, 200, 0);
    if (what === "quota" && parts.length === 3) {
      // Day's Worker requests (quota.js). Read by anyone; ?used=N&limit=L
      // writes the reading of quota.yml (admin only).
      const used = searchParams.get("used");
      if (used !== null) {
        if (!admin?.token || admin.given !== admin.token) return null;
        if (registry.kind !== "d1" || !registry.setState) return json({ error: "registry_not_d1" }, 409);
        const record = quotaRecord({ used, limit: searchParams.get("limit") || undefined });
        if (!record) return json({ error: "bad_used" }, 400);
        await registry.setState(QUOTA_KEY, record);
        admin.quotaSet?.(record);
        return json(quotaSummary(record), 200, 0);
      }
      const raw = registry.getState ? await registry.getState(QUOTA_KEY).catch(() => null) : null;
      return json(quotaSummary(raw), 200, 0);
    }
    if (what === "title" && parts.length === 5 && registry.row) {
      const type = parts[3];
      const id = Number(stripJson(parts[4]));
      if ((type !== "movie" && type !== "series") || !Number.isInteger(id) || id <= 0) return null;
      const row = await registry.row(type, id);
      return row ? json({ title: row }, 200, 0) : json({ error: "not_found" }, 404);
    }
    if (what === "backfill" && parts.length === 3) {
      if (!admin?.token || admin.given !== admin.token) return null;
      if (registry.kind !== "d1") return json({ error: "registry_not_d1" }, 409);
      if (!sources.tmdb) return json({ error: "enrichment_disabled" }, 409);
      const type = searchParams.get("type") || "movie";
      const mode = searchParams.get("mode") || "recent";
      const result = await backfillStep({
        registry,
        type,
        mode,
        scan: Number(searchParams.get("scan")) || undefined,
        max: Number(searchParams.get("max")) || undefined,
        readEntries: (t, key, from, to) => readListRange({ client, fanout, store, type: t, key, from, to }),
        // mode=home: the rows of the home screen, in their order.
        homeRows: homeRows(),
        readCollection: async (id) => (await client.collectionAll(id)).map((it) => ({ id: Number(it?.id), type: addonType(it?.type) })),
        enrichOne: (t, id, how) => backfillEnrich({ client, store, registry, sources, fanout, admin, type: t, id, ...how }),
      });
      return json(result, typeof result.error === "string" ? 400 : 200, 0);
    }
    if (what === "metaupkeep" && parts.length === 3) {
      // After every sync run (meta-sync.mjs): expired pages removed, least
      // recently read titles removed past the size budget (metastore.js).
      if (!admin?.token || admin.given !== admin.token) return null;
      const metaStore = createMetaStore(store.indexDb || (store.persistent ? store : null));
      if (!metaStore) return json({ error: "registry_not_d1" }, 409);
      const max = Number(searchParams.get("maxBytes"));
      return json(await metaStore.upkeep(Date.now(), Number.isFinite(max) && max > 0 ? max : undefined), 200, 0);
    }
    if (what === "metasync" && parts.length === 3) {
      // Global meta store sync (meta-sync.yml): the pages of the titles that
      // have none (or one due for a refresh), newest titles first, then the
      // home rows, the most viewed and the whole library (backfill.js cursors).
      if (!admin?.token || admin.given !== admin.token) return null;
      const metaStore = createMetaStore(store.indexDb || (store.persistent ? store : null));
      if (!metaStore) return json({ error: "meta_store_unavailable" }, 409);
      const type = searchParams.get("type") || "movie";
      const mode = searchParams.get("mode") || "recent";
      const result = await backfillStep({
        registry,
        type,
        mode,
        prefix: "metasync",
        select: (t, ids) => metaStore.needs(t, ids, Date.now(), metaVersion(t)),
        scan: Number(searchParams.get("scan")) || undefined,
        max: Number(searchParams.get("max")) || undefined,
        readEntries: (t, key, from, to) => readListRange({ client, fanout, store, type: t, key, from, to }),
        homeRows: homeRows(),
        readCollection: async (id) => (await client.collectionAll(id)).map((it) => ({ id: Number(it?.id), type: addonType(it?.type) })),
        enrichOne: (t, id) => metaBuild({ fanout, admin, type: t, id }),
      });
      return json(result, typeof result.error === "string" ? 400 : 200, 0);
    }
    if (what === "migrate" && parts.length === 3) {
      // Disabled unless CBX_ADMIN_TOKEN is set and sent in X-CBX-Admin.
      if (!admin?.token || admin.given !== admin.token) return null;
      if (registry.kind !== "d1" || !admin.kv?.list) return json({ error: "registry_not_d1" }, 409);
      const result = await migrateStep({
        kv: admin.kv,
        db: registry.db,
        phase: searchParams.get("phase") || "claims",
        cursor: searchParams.get("cursor") || null,
        limit: Number(searchParams.get("limit")) || 200,
      });
      return json(result, 200, 0);
    }
    return null;
  }
  if (parts[1] === "ixpages" && parts.length === 5) {
    const type = parts[2];
    const list = lookupList(type, parts[3]);
    const m = /^(\d+)-(\d+)$/.exec(stripJson(parts[4]));
    if (!list || !m) return null;
    const from = Number(m[1]);
    const to = Number(m[2]);
    if (from < 1 || to < from || to - from > 40) return null;
    return json(await indexPages(client, type, list.params, from, to), 200, 0);
  }
  if (parts[1] === "ixyears" && parts.length === 4) {
    const type = parts[2];
    const ids = stripJson(parts[3]).split(",").map(Number);
    if ((type !== "movie" && type !== "series") || !ids.length || ids.length > 1000 || ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
    return json(await indexYears(client, fanout, ids, { withInfo: searchParams.get("info") === "1" }), 200, 0);
  }
  if (parts[1] === "enrich" && parts.length === 4) {
    const type = parts[2];
    const showId = Number(stripJson(parts[3]));
    if ((type !== "movie" && type !== "series") || !Number.isInteger(showId) || showId <= 0) return null;
    if (!sources.tmdb) return json({ error: "enrichment_disabled" }, 404);
    const opts = enrichOptions(searchParams);
    if (opts) {
      // Backfill options: admin only, and never served from the edge cache.
      if (!admin?.token || admin.given !== admin.token) return json({ error: "forbidden" }, 403);
      const { record } = await runEnrichment(client, opts.edge ? edgeWrites(store) : store, registry, opts.omdb ? sources : { ...sources, omdb: null }, type, showId, null, { force: opts.refresh, republish: opts.republish, persist: opts.persist });
      return json({ record: linkSummary(record) }, 200, 0);
    }
    const { record } = await runEnrichment(client, store, registry, sources, type, showId);
    return json({ record }, 200, record.none ? Math.round(ENRICH.ttl.edge / 2) : ENRICH.ttl.edge);
  }
  if (parts[1] === "report" && parts.length === 4) {
    const showId = Number(parts[2]);
    const ids = stripJson(parts[3]).split(",").map(Number);
    if (!Number.isInteger(showId) || showId <= 0 || !ids.length || ids.length > 100 || ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
    const result = await reportSeasons(client, store, showId, ids, { ledger: createSeasonLedger(store.indexDb || store) });
    if (result.added > 0) {
      // Drop this data center's cached meta so the next open shows every season.
      const link = await registry.owned("series", showId).catch(() => null);
      const ids = [...new Set([`${ID_PREFIX}${showId}`, canonicalId(showId, link)])];
      await createMetaStore(store.indexDb || (store.persistent ? store : null))?.drop("series", showId);
      for (const id of ids) {
        await storeParts(store).edge.put(metaKeepKey("series", id), { dropped: true }, 60).catch(() => {});
        if (typeof caches === "undefined" || !caches?.default) continue;
        try {
          await caches.default.delete(edgeCacheKey(`${origin}/meta/series/${encodeURIComponent(id)}.json`));
        } catch {
          // ignore
        }
      }
    }
    return json(result, 200, 0);
  }
  if (parts[1] === "seasons" && parts.length === 4 && parts[2] === "known") {
    const ids = stripJson(parts[3]).split(",").map(Number);
    if (!ids.length || ids.length > KNOWN_MAX || ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
    const ledger = createSeasonLedger(store.indexDb || store);
    if (!ledger) return json({ error: "ledger_unavailable" }, 503, 0);
    return json({ shows: await ledger.knownMany(ids) }, 200, 0);
  }
  if (parts[1] === "seasons" && parts.length === 3) {
    const what = stripJson(parts[2]);
    const ledger = createSeasonLedger(store.indexDb || store);
    if (!ledger) return json({ error: "ledger_unavailable" }, 503, 0);
    if (what === "status") return json({ version: ADDON_VERSION, ledger: await ledger.status() }, 200, 0);
    if (what === "wanted") return json({ ids: await ledger.wanted(Number(searchParams.get("limit")) || 200) }, 200, 0);
    return null;
  }
  if (parts[1] === "sync" && parts.length === 3 && stripJson(parts[2]) === "next") {
    const total = Number(searchParams.get("total"));
    return json(await nextSyncBatch(store, Number.isInteger(total) && total > 0 ? total : null), 200, 0);
  }
  if (parts[1] === "probe" && parts.length === 5) {
    const showId = Number(parts[2]);
    const start = Number(parts[3]);
    const dir = Number(stripJson(parts[4]));
    if (!Number.isInteger(showId) || showId <= 0 || !Number.isInteger(start) || start <= 0 || (dir !== 1 && dir !== -1)) return null;
    const streak = Number(searchParams.get("streak"));
    const result = await probeDirection(client, showId, start, dir, { streak: Number.isInteger(streak) && streak > 0 ? streak : 0 });
    return json(result, 200, result.next === null ? CACHE.meta : 0);
  }
  if (parts[1] === "cards" && parts.length === 3) {
    if (stripJson(parts[2]) === "migrate") {
      if (!admin?.token || admin.given !== admin.token) return json({ error: "forbidden" }, 403);
      if (registry.kind !== "d1" || typeof cardStore?.migrateBatch !== "function") return json({ error: "card_migration_unavailable" }, 409);
      const key = "r2-card-migration:v1";
      const saved = await registry.getState(key).catch(() => null);
      if (saved?.completed) return json({ scanned: 0, copied: 0, skipped: 0, failed: 0, cursor: 0, done: true, completed: true }, 200, 0);
      const cursor = Math.max(0, Number(searchParams.get("cursor") ?? saved?.cursor ?? 0) || 0);
      const limit = Math.max(1, Math.min(50, Number(searchParams.get("limit")) || 50));
      const result = await cardStore.migrateBatch(cursor, limit);
      const next = result.failed > 0 ? cursor : (result.done ? 0 : result.cursor);
      const completed = result.done && result.failed === 0;
      await registry.setState(key, { cursor: next, completed, at: new Date().toISOString() });
      return json({ ...result, nextCursor: next, completed }, 200, 0);
    }
    const ids = stripJson(parts[2]).split(",").map(Number);
    if (!ids.length || ids.length > CARD_BATCH || ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
    const { edge } = storeParts(store);
    const kept = [];
    // Edge cache only: never one KV write per card.
    const keep = edge.kind === "kv" ? null : (id, details) => {
      if (addonType(details?.post_info?.type) === "movie") kept.push(edge.put(movieDetailsKey(id), details, CACHE.movieDetails));
    };
    // Global card store (cardstore.js): stored cards are answered at once,
    // only titles never read wait for CinemaBox; old cards are read again
    // after the answer.
    const stored = cardStore ? await cardStore.getMany(ids).catch(() => new Map()) : new Map();
    const missing = ids.filter((id) => !stored.has(id));
    const stale = ids.filter((id) => stored.has(id) && !stored.get(id).fresh);
    const result = missing.length ? await cardsBatch(client, missing, { keep }) : { cards: {}, complete: true };
    const fetched = { ...result.cards };
    for (const [id, entry] of stored) if (!(id in result.cards)) result.cards[id] = entry.card;
    const saves = [Promise.all(kept)];
    if (cardStore && Object.keys(fetched).length) saves.push(cardStore.putMany(fetched));
    if (cardStore && stale.length) {
      saves.push(cardsBatch(client, stale, { keep: null }).then((again) => (Object.keys(again.cards).length ? cardStore.putMany(again.cards) : 0)));
    }
    // Saved after the answer when possible (the batch does not wait for it).
    const saving = Promise.all(saves).catch(() => {});
    if (background) background(saving);
    else await saving;
    result.complete = ids.every((id) => id in result.cards);
    return json(result, 200, result.complete ? (stale.length ? CACHE.cardsStale : CACHE.cards) : 0);
  }
  if (parts[1] === "episodes" && parts.length === 3) {
    const ids = stripJson(parts[2]).split(",").map(Number);
    if (!ids.length || ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
    const result = await episodesBatch(client, ids);
    return json(result, 200, result.complete ? CACHE.catalog : 0);
  }
  return null;
}

// Home rows as backfill sources (backfill.js homeTargets).
function homeRows() {
  const rows = [];
  for (const c of HOME_CATALOGS) {
    if (c.kind === "list") rows.push({ type: c.type, key: indexKey(c.params) });
    else if (c.kind === "mixed") for (const src of c.sources) rows.push({ type: src.type, key: indexKey(src.params) });
    else if (c.kind === "collection") rows.push({ type: c.type, collection: c.value });
  }
  return rows;
}

// Backfill options of /_cbx/enrich (null when none is given).
function enrichOptions(searchParams) {
  const has = ["refresh", "republish", "omdb", "edge", "persist"].some((k) => searchParams.has(k));
  if (!has) return null;
  return {
    refresh: searchParams.get("refresh") === "1",
    republish: searchParams.get("republish") === "1",
    omdb: searchParams.get("omdb") !== "0",
    edge: searchParams.get("edge") === "1",
    persist: searchParams.get("persist") === "1",
  };
}

// The store, with writes kept in the edge cache only (reads still see KV), so
// the backfill does not use the KV write quota (free plan: 1000/day). The link
// itself is kept by the identity registry (D1), the enrichment record by the
// D1 record store (records.js), which every data center reads.
function edgeWrites(store) {
  const { edge } = storeParts(store);
  const put = (k, v, ttl) => (store.records === "d1" && isRecordKey(k) ? store.put(k, v, ttl) : edge.put(k, v, ttl));
  return { kind: "edge-writes", edge, kv: null, records: store.records, get: (k) => store.get(k), put };
}

// What the backfill needs to know of a record.
const linkSummary = (record) =>
  record?.none ? { none: true, reason: record.reason || null } : { ids: record?.ids || null, method: record?.link?.method || null };

// Entries [from, to) of an indexed list: { entries, count, built } or null.
async function readListRange({ client, fanout, store, type, key, from, to }) {
  const size = INDEX.segmentSize;
  const want = [];
  for (let n = Math.floor(from / size); n <= Math.floor(Math.max(from, to - 1) / size); n++) want.push(n);
  let body = null;
  if (fanout) {
    const res = await fanout(`/_cbx/index/${type}/${key}.json?seg=${want.join(",")}`).catch(() => null);
    body = res?.ok ? await res.json().catch(() => null) : null;
  } else {
    body = await indexResponse({ client, fanout: null, store, type, key, want });
  }
  const head = body?.head;
  if (!head || !Number.isInteger(head.count)) return null;
  const entries = [];
  for (const n of want) {
    const seg = body.segments?.[n];
    if (!Array.isArray(seg)) {
      if (n * (head.segSize || size) < head.count) return null;
      continue;
    }
    const base = n * (head.segSize || size);
    for (let i = Math.max(from, base); i < Math.min(to, base + seg.length); i++) entries.push(seg[i - base]);
  }
  return { entries, count: head.count, built: head.built ?? null };
}

// One title page of the meta sync, built and stored in its own invocation.
async function metaBuild({ fanout, admin, type, id }) {
  if (!fanout) return { status: "error", error: "no_fanout" };
  const res = await fanout(`/_cbx/metabuild/${type}/${id}.json?n=${Date.now().toString(36)}`, { "X-CBX-Admin": admin.token });
  if (!res?.ok) return { status: "error", error: `http_${res?.status ?? "none"}` };
  const body = await res.json().catch(() => null);
  return body?.status ? body : { status: "error", error: "bad_answer" };
}

// One title of the backfill, in its own invocation (own subrequest budget).
async function backfillEnrich({ client, store, registry, sources, fanout, admin, type, id, force = false, republish = false, persist = false }) {
  let record;
  if (fanout) {
    const nonce = Date.now().toString(36);
    const res = await fanout(`/_cbx/enrich/${type}/${id}.json?refresh=${force ? 1 : 0}&republish=${republish ? 1 : 0}&omdb=0&edge=1${persist ? "&persist=1" : ""}&n=${nonce}`, { "X-CBX-Admin": admin.token });
    if (!res?.ok) return { status: "error", error: `http_${res?.status ?? "none"}` };
    record = (await res.json().catch(() => null))?.record;
  } else {
    record = (await runEnrichment(client, edgeWrites(store), registry, { ...sources, omdb: null }, type, id, null, { force, republish, persist })).record;
  }
  if (!record) return { status: "error", error: "no_record" };
  return record.none ? { status: "none" } : { status: "linked", ...(record.ids?.imdb ? { imdb: record.ids.imdb } : {}) };
}

// Stored record, or link + build now (internal invocation / inline in tests).
// force: link again even when a current record is stored (backfill).
// republish: publish the stored link again under the current rules (copy
// rank of Phase 2); a record without the language of the work is linked again.
// persist: a current record found in another layer (edge cache, KV) is written
// to the record store again (D1 when bound: global, records.js).
async function runEnrichment(client, store, registry, sources, type, showId, details = null, { force = false, republish = false, persist = false } = {}) {
  let stored = force ? null : await store.get(enrichKey(type, showId));
  if (republish && stored && !stored.none && !stored.originalLanguageCode) stored = null;
  if (republish && isCurrent(stored, false)) {
    const title = details?.post_info?.title ?? (await client.details(showId))?.post_info?.title;
    await publishLink(registry, type, showId, { ...stored, linker: LINKER_VERSION }, title || "");
    return { record: stored };
  }
  if (isCurrent(stored, Boolean(sources.omdb))) {
    // A record the identity registry does not know yet (built before the
    // registry, or whose publication was lost): publish the link once.
    if (!(await registry.owned(type, showId))) {
      const title = details?.post_info?.title ?? (stored.none ? "" : (await client.details(showId).catch(() => null))?.post_info?.title);
      await publishLink(registry, type, showId, stored, title || "");
    }
    if (persist) await store.put(enrichKey(type, showId), stored, stored.none ? ENRICH.ttl.none : ENRICH.ttl.linked);
    return { record: stored };
  }
  const d = details || (await client.details(showId));
  if (!d?.post_info) throw new NotFoundError();
  if (addonType(d.post_info.type) !== type) throw new NotFoundError("type_mismatch");
  const cast = await resolveCast(client, store, showId, d);
  return enrichTitle({ client, tmdb: sources.tmdb, omdb: sources.omdb, store, registry, type, cbxId: showId, details: d, castNames: cast.map((c) => c.name) });
}

const sameTitle = (a, b) => {
  const wanted = new Set(titleVariants(a));
  return titleVariants(b).some((v) => wanted.has(v));
};

// IMDb ids without a CinemaBox title (negative cache; the identity registry
// is always read first, so a title linked later is found at once).
const imdbMissKey = (imdbId) => `xmiss:imdb:${imdbId}`;

// IMDb id -> CinemaBox id. Identity registry first; otherwise TMDB find +
// CinemaBox search + the same forward verification as enrichment.
// Returns the show id or null. Negative results are remembered.
async function resolveImdb(client, store, registry, sources, type, imdbId) {
  const owner = await registry.resolve("imdb", imdbId);
  if (owner?.cbx) return owner.type === type ? owner.cbx : null;
  const key = imdbMissKey(imdbId);
  if ((await store.get(key))?.none) return null;
  if (!sources.tmdb) return null;
  const found = await sources.tmdb.findImdb(imdbId, "en-US");
  const hit = (type === "movie" ? found?.movie_results : found?.tv_results)?.[0];
  if (!hit) {
    await store.put(key, { none: true }, ENRICH.ttl.none);
    return null;
  }
  const titles = [hit.title, hit.name, hit.original_title, hit.original_name].filter(Boolean);
  const year = Number(String(hit.release_date || hit.first_air_date || "").slice(0, 4)) || null;
  const candidates = new Map();
  for (const q of new Set(titles)) {
    const data = await client.search({ q, type: upstreamType(type), page: 1, pageSize: 20 });
    for (const item of Array.isArray(data?.results) ? data.results : []) {
      if (addonType(item?.type) !== type || !titles.some((t) => sameTitle(t, item?.title))) continue;
      const id = Number(item.id);
      if (Number.isInteger(id) && id > 0) candidates.set(id, item);
    }
  }
  // A lookup cut short by an upstream error is not a miss (3.47.1): it
  // answers "not known yet" (undefined) and stores nothing, so the title page
  // is asked again soon instead of staying an empty page for days.
  let failed = false;
  for (const id of [...candidates.keys()].slice(0, 3)) {
    const card = cardFromDetails(await client.details(id).catch(() => { failed = true; return null; }));
    if (year && card?.year && Math.abs(card.year - year) > 1) continue;
    const { record } = await runEnrichment(client, store, registry, sources, type, id).catch(() => { failed = true; return { record: null }; });
    if (record?.ids?.imdb === imdbId) return id;
  }
  if (failed) return undefined;
  await store.put(key, { none: true }, ENRICH.ttl.none);
  return null;
}

// Universal id -> CinemaBox id (stored cross-reference first). TMDB ids
// without a stored cross-reference are turned into their IMDb id.
async function resolveExternal(client, store, registry, sources, type, parsed) {
  if (parsed.kind === "imdb") return resolveImdb(client, store, registry, sources, type, parsed.value);
  const ref = await registry.resolve("tmdb", parsed.value, type);
  if (ref?.cbx) return ref.cbx;
  const details = await (type === "movie" ? sources.tmdb.movie(parsed.value, "en-US") : sources.tmdb.tv(parsed.value, "en-US")).catch(() => undefined);
  if (details === undefined) return undefined;
  const imdb = details?.external_ids?.imdb_id || details?.imdb_id;
  return imdb ? resolveImdb(client, store, registry, sources, type, imdb) : null;
}

const META_BUILD_WAIT_MS = 8000;

function withDeadline(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]).finally(() => clearTimeout(timer));
}

// options.fetchImpl: upstream fetch (tests). options.selfFetch: how internal
// endpoints of this addon are called (defaults to global fetch of the same origin).
// options.sourceFetch: fetch used for TMDB / OMDb (tests).
// options.d1: identity registry database (tests); in production env.CBX_IDS.
// options.posterFetch: fetch used to check IMDb posters (posters.js). Tests
// with a custom upstream and no posterFetch publish the poster URL unchecked.
export function createAddon({ fetchImpl, selfFetch, sourceFetch, posterFetch, store: fixedStore, d1: fixedD1 } = {}) {
  const clientState = { preferred: 0 };
  const fallbackStore = fixedStore || null;
  let sharedStore = null;
  // Saver mode (quota.js): one D1 read per isolate every few minutes.
  let quotaDb = null;
  const quotaGate = createQuotaGate(() =>
    quotaDb ? quotaDb.prepare("SELECT v FROM registry_state WHERE k = ?1").bind(QUOTA_KEY).first("v") : null,
  );
  const saverNow = async (d1) => {
    if (!d1) return false;
    quotaDb = d1;
    return quotaGate.saver().catch(() => false);
  };

  async function handle(request, env = {}, ctx = null) {
    const client = createClient({ ...(fetchImpl ? { fetchImpl } : {}), state: clientState });
    const credentials = tmdbCredentials(env);
    const extFetch = sourceFetch || ((...args) => fetch(...args));
    const sources = {
      tmdb: createTmdb({ credentials, fetchImpl: extFetch }),
      omdb: credentials ? createOmdb({ apiKey: env?.OMDB_API_KEY, fetchImpl: extFetch }) : null,
      posterFetch: posterFetch || (fetchImpl ? null : (...args) => fetch(...args)),
    };
    const background = (promise) => {
      if (ctx?.waitUntil) ctx.waitUntil(Promise.resolve(promise).catch(() => {}));
    };
    // Shared Upstash Redis is the cross-instance store on Vercel. If it is not
    // configured, createStore falls back to memory and catalog fetching stays direct.
    const baseStore = fallbackStore || (sharedStore ||= createStore(env));
    if (baseStore.ready) await baseStore.ready;
    const d1 = fixedD1 || null; // injectable only in tests
    // Without a persistent store, home/list catalogs must query CinemaBox
    // directly. Building an id-only index in per-isolate memory discards the
    // titles/images from search results and forces one details request per id.
    const directCatalog = !fallbackStore && !d1;
    const registry = createRegistry({ d1, store: baseStore });
    const store = recordStore(baseStore, d1);
    const cardStore = d1 ? createCardStore(d1) : null;
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Max-Age": "86400" } });
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method_not_allowed" }, 405);

    // Supplemental static datasets are disabled: catalogue and details come from live APIs.
    const url = new URL(request.url);
    // Raw (still encoded) segments; strip an optional leading configuration-free prefix.
    let parts = url.pathname.split("/").filter(Boolean);
    // Optional user settings: /cfg_.../manifest.json (userconfig.js).
    let config = DEFAULT_CONFIG;
    let configured = false;
    // Hidden sections whose titles are hidden everywhere (3.32.0).
    let hidingDefs = [];
    if (parts[0]?.startsWith("cfg_")) {
      const parsed = parseConfigSegment(parts[0]);
      if (!parsed) return json({ error: "invalid_config" }, 400);
      config = parsed;
      if (config.hidden.length) hidingDefs = hidingRows(config.hidden);
      configured = true;
      parts = parts.slice(1);
    }

    if (parts.length === 0 || (parts.length === 1 && parts[0] === "manifest.json")) {
      return json(buildManifest(url.origin, { imdb: Boolean(sources.tmdb), config }), 200, CACHE.manifest, CACHE.manifestClient);
    }
    // Settings page (Nuvio opens {addon}/configure).
    if (parts.length === 1 && parts[0] === "configure") {
      const target = `${url.origin}/setup${configured ? `?c=${encodeURIComponent(configSegment(config))}` : ""}`;
      return new Response(null, { status: 302, headers: { ...CORS, Location: target, "Cache-Control": "no-store" } });
    }
    if (parts.length === 1 && parts[0] === "health") {
      return json({ ok: true, version: ADDON_VERSION, enrichment: { tmdb: Boolean(sources.tmdb), omdb: Boolean(sources.omdb) }, registry: registry.kind }, 200, 0);
    }

    // Calls this addon's internal endpoints as separate invocations (own
    // subrequest budget). A custom upstream (tests) without selfFetch runs
    // everything inline.
    const fanoutFor = () => {
      const doSelfFetch = selfFetch || (fetchImpl ? null : (req) => fetch(req));
      return doSelfFetch
        ? (path, headers = {}) => doSelfFetch(new Request(`${url.origin}${path}`, { headers: { Accept: "application/json", ...headers } }), env)
        : null;
    };
    // Titles of the hidden sections ("m123" / "s456"), null without any.
    let excluded = null;
    const excludeNow = () => {
      if (!hidingDefs.length) return Promise.resolve(null);
      // Never a page with the hidden titles in it: a failure is an error.
      if (!excluded) excluded = hiddenTitles(client, store, hidingDefs, { fanout: fanoutFor(), background, cardStore: cardStore }).catch(() => { throw new HiddenUnavailable(); });
      return excluded;
    };

    // Enrichment for meta responses: stored record, or the internal invocation
    // (inline without selfFetch in tests), bounded by ENRICH.waitMs.
    const enrichmentFor = (waitMs = ENRICH.waitMs) =>
      sources.tmdb
        ? (showId, type, details) => {
            const fanout = fanoutFor();
            return loadEnrichment({
              store,
              type,
              cbxId: showId,
              enabled: true,
              omdbEnabled: Boolean(sources.omdb),
              waitMs,
              background,
              fanout,
              inline: fanout ? null : () => runEnrichment(client, store, registry, sources, type, showId, details),
            });
          }
        : null;

    // Title pages (meta): edge copy, then the global store (D1, metastore.js),
    // then built from CinemaBox. A stored page is answered at once; one that is
    // due for a refresh (or built by another version) is built again after the
    // answer, for the next open (stale-while-revalidate, like AIOMetadata).
    const metaFlow = () => {
      const { edge } = storeParts(store);
      const metaStore = createMetaStore(store.indexDb || (store.persistent ? store : null));
      // Pages built with other sources (TMDB/OMDb added or removed) are not
      // used: the answer would miss what the new source adds.
      const metaSources = `${sources.tmdb ? "t" : ""}${sources.omdb ? "o" : ""}`;
      const flow = {
        edgeGet: (type, id) => edge.get(metaKeepKey(type, id)).catch(() => null),
        edgePut: (type, id, record, cbx) => edge.put(metaKeepKey(type, id), { ...record, cbx }, META_STORE.edge).catch(() => {}),
        storeGet: (type, cbx) => (metaStore ? metaStore.get(type, cbx, Date.now(), background) : null),
        // A stored series page without a playable episode is not answered once
        // it is due for a refresh: it is built again now (3.34.0), so a series
        // listed before its episodes were uploaded does not stay empty.
        usable: (r) => Boolean(r?.meta) && r.s === metaSources && Date.now() < keepUntil(r) && (hasPlayable(r.meta) || (r.v === metaVersion(r.meta.type) && Date.now() < freshUntil(r))),
        async showOf(type, parsed) {
          if (parsed.kind === "cbx") return { id: parsed.value };
          // Universal id (from this library's catalogs, or from another source
          // such as a TMDB/IMDb page): the CinemaBox title it belongs to.
          if (!sources.tmdb) return { response: json({ error: "not_found" }, 404) };
          // An error (CinemaBox or TMDB unavailable) is "not known yet", not "not
          // in the library": short cache, asked again (3.47.1).
          const lookup = resolveExternal(client, store, registry, sources, type, parsed).catch(() => undefined);
          background(lookup);
          const showId = await withDeadline(lookup, ENRICH.imdbLookupWaitMs);
          if (!showId) return { response: json({ error: "not_found" }, 404, showId === undefined ? 0 : 600), pending: showId === undefined };
          return { id: showId };
        },
        // The meta keeps the requested id (Nuvio matches meta.id with it) and
        // its episodes are {id}:{season}:{episode}.
        async build(type, id, showId) {
          const { meta, complete, hints, franchise } = await resolveMeta(client, store, type, `${ID_PREFIX}${showId}`, {
            metaId: id,
            fanout: fanoutFor(),
            enrichment: enrichmentFor(),
            titleUrl: `${url.origin}/title.html?type=${type}&id=${ID_PREFIX}${showId}`,
            posterCheck: sources.posterFetch
              ? async (tt) => (await posterAvailability([tt], { registry, fetchImpl: sources.posterFetch })).get(tt) ?? null
              : null,
            ratingCheck: sources.posterFetch ? (t, tt) => cinemetaRating(sources.posterFetch, store, t, tt) : null,
            imdbRatings: (tt) => imdbDatasetRating(tt),
          });
          // Keep the public universal id for subtitles and other addons, but
          // expose the verified CinemaBox id to the CinemaBox scraper so it can
          // skip a separate xref round trip when Nuvio passes meta to providers.
          meta.cinemaboxId = `${ID_PREFIX}${showId}`;
          // The franchise of a film (extras.js), when TMDB answers in time.
          if (type === "movie" && franchise?.tmdb && sources.tmdb) {
            const found = await withDeadline(franchiseOf({ tmdb: sources.tmdb, registry, edge, tmdbId: franchise.tmdb, known: franchise.collection }).catch(() => null), FRANCHISE.waitMs);
            if (found) applyFranchise(meta, found);
          }
          const record = metaRecord({ type, meta, publicId: id, version: metaVersion(type), sources: metaSources, complete, hints });
          await Promise.all([flow.edgePut(type, id, record, showId), metaStore ? metaStore.put(type, showId, record) : null]);
          return record;
        },
        async answer(type, id, parsed, record, cbx) {
          const meta = { ...retarget(record.meta, record.publicId || id, id) };
          // Pages stored before 3.47.1 keep TMDB's Teaser/Clip types, which the
          // Stremio meta schema rejects: sent as Trailer, like new builds.
          if (Array.isArray(meta.trailers) && meta.trailers.some((t) => t?.type !== "Trailer")) {
            meta.trailers = meta.trailers.map((t) => ({ ...t, type: "Trailer" }));
          }
          // Series page stored before 3.21.0: the seasons lines from the
          // stored TMDB record (no CinemaBox request), until it is rebuilt.
          // Coming episodes (3.22.1) on a page stored before them: added from
          // the same stored TMDB record (no CinemaBox request).
          const ex = meta?.app_extras || {};
          const needSeasons = !Array.isArray(ex.seasonsInfo);
          const needUpcoming = ex.upcomingEpisodes === undefined && (needSeasons || ex.nextSeason || ex.nextEpisode);
          // Page stored before 3.37.0: the TMDB seasons CinemaBox does not name
          // outside Iraq are added from the stored TMDB record at once (no
          // CinemaBox request), not only after the rebuild that follows.
          const needTmdbSeasons = ex.tmdbSeasonEpisodes === undefined;
          if (type === "series" && cbx && (needSeasons || needUpcoming || needTmdbSeasons)) {
            const enriched = await store.get(enrichKey("series", cbx)).catch(() => null);
            if (enriched) {
              if (needTmdbSeasons && Array.isArray(meta.videos)) {
                meta.videos = meta.videos.filter((v) => !v?.upcoming).map((v) => ({ ...v }));
                addTmdbSeasons(meta, enriched, { cbxName: meta.name || "" });
                meta.app_extras = { ...(meta.app_extras || {}), upcomingEpisodes: undefined };
                addUpcomingEpisodes(meta, enriched);
              }
              if (needSeasons) applySeasons(meta, enriched);
              if (needUpcoming && !needTmdbSeasons) {
                meta.videos = Array.isArray(meta.videos) ? meta.videos.map((v) => ({ ...v })) : meta.videos;
                if (!addUpcomingEpisodes(meta, enriched)) meta.app_extras = { ...(meta.app_extras || {}), upcomingEpisodes: 0 };
              }
            }
          }
          // Anime page stored before fillers could be marked (3.20.0 / gaps
          // fixed in 3.21.4): marked from /an/fillers.json at answer time.
          const mal = meta?.app_extras?.animeIds?.mal;
          if (type === "series" && mal && !meta.app_extras.fillers && Array.isArray(meta.videos)) {
            const entry = await animeFillers(mal).catch(() => null);
            if (entry) {
              const copy = { ...meta, videos: meta.videos.map((v) => ({ ...v })) };
              if (applyFillers(copy, entry)) Object.assign(meta, copy);
            }
          }
          const fresh = record.v === metaVersion(type) && record.complete && Date.now() < freshUntil(record);
          // Saver mode: a complete page is answered as it is, without the
          // background rebuild (the next open after the quota reset rebuilds it).
          if (!fresh && !(flow.saver && record.complete)) {
            background((async () => {
              const showId = cbx || (await flow.showOf(type, parsed)).id;
              if (showId) await flow.build(type, id, showId);
            })().catch(() => {}));
          }
          return json({ meta: presentMeta(meta) }, 200, fresh ? CACHE.meta : CACHE.metaPartial, fresh ? metaClientTtl(type) : CACHE.metaPartial);
        },
        metaStore,
      };
      return flow;
    };

    // Sync of the global meta store (meta-sync.yml through /_cbx/metasync):
    // one title page built and stored, in its own invocation. Admin only.
    if (parts.length === 4 && parts[0] === "_cbx" && parts[1] === "metabuild") {
      const admin = env?.CBX_ADMIN_TOKEN || null;
      if (!admin || request.headers.get("X-CBX-Admin") !== admin) return json({ error: "not_found" }, 404);
      const type = parts[2];
      const showId = Number(stripJson(parts[3]));
      if ((type !== "movie" && type !== "series") || !Number.isInteger(showId) || showId <= 0) return json({ error: "not_found" }, 404);
      try {
        const link = await registry.owned(type, showId).catch(() => null);
        const record = await metaFlow().build(type, canonicalId(showId, link), showId);
        return json({ status: "linked", id: record.meta.id, complete: record.complete }, 200, 0);
      } catch (err) {
        if (err instanceof NotFoundError) return json({ status: "none" }, 200, 0);
        return json({ status: "error", error: String(err?.message || err) }, 200, 0);
      }
    }

    // Home rows for the settings page (public/setup.html).
    if (parts.length === 2 && parts[0] === "_cbx" && parts[1] === "homerows.json") {
      const rows = HOME_CATALOGS.map((c) => ({ id: c.id.replace(/^cbx-/, ""), catalogId: c.id, name: c.name, nameEn: catalogNameEn(c), type: c.type, kind: c.kind, genreFilter: rowHasGenreFilter(c) }));
      return json({ version: ADDON_VERSION, rows }, 200, CACHE.manifest, CACHE.manifestClient);
    }

    if (parts[0] === "_cbx") {
      try {
        const admin = { token: env?.CBX_ADMIN_TOKEN || null, given: request.headers.get("X-CBX-Admin"), kv: env?.CBX_DATA || null, quotaSet: (v) => quotaGate.set(v) };
        const res = await handleInternal(client, store, registry, parts, url.origin, url.searchParams, sources, fanoutFor(), admin, background, cardStore);
        if (res) return res;
      } catch (err) {
        if (err instanceof NotFoundError) return json({ error: "not_found" }, 404);
        if (err instanceof UpstreamError || err instanceof TmdbError) return json({ error: "upstream_unavailable", message: err.message }, 502);
        return json({ error: "internal_error" }, 500);
      }
      return json({ error: "not_found" }, 404);
    }

    if (parts[0] === "api") {
      try {
        return await handleApi(parts);
      } catch (err) {
        if (err instanceof HiddenUnavailable) return json({ error: "hidden_unavailable" }, 503, 10);
        if (err instanceof NotFoundError) return json({ error: "not_found" }, 404);
        if (err instanceof UpstreamError || err instanceof TmdbError) return json({ error: "upstream_unavailable", message: err.message }, 502);
        return json({ error: "internal_error" }, 500);
      }
    }

    // Web pages API (public/title.html, public/person.html):
    //   /api/title/{movie|series}/cbx_N.json  CinemaBox basics + enrichment record
    //   /api/person/{tmdbPersonId}.json      person record + filmography
    async function handleApi(p) {
      // "ماذا أشاهد الليلة؟" (public/tonight.html, tonight.js):
      //   /api/tonight.json?mood=happy|sad|bored|action&time=1h|2h|3h&with=alone|family|friends&n=0
      if (p[1] === "tonight.json" && p.length === 2) {
        const hiddenNow = await excludeNow();
        const exclude0 = () => (hiddenNow?.incomplete ? HIDDEN_RETRY_S : 600);
        const items = withoutHidden(await loadTonight(), hiddenNow);
        if (!items) return json({ error: "not_ready" }, 503, 30);
        const q = Object.fromEntries(url.searchParams);
        return json(tonightAnswer(items, q), 200, exclude0(), 300);
      }
      // Release calendar (public/calendar.html, calendar.js).
      if (p[1] === "calendar.json" && p.length === 2) {
        const exclude = await excludeNow();
        const rows = await Promise.all(CALENDAR_ROWS.map((id) => resolveCatalog(client, store, "movie", id, {}, { fanout: fanoutFor(), background, cardStore: cardStore, linking: false, registry, posterFetch: sources.posterFetch, tmdb: sources.tmdb, exclude }).catch(() => null)));
        const metas = [];
        const seen = new Set();
        for (const r of rows) for (const m of r?.metas || []) if (m?.type === "series" && !seen.has(m.id)) { seen.add(m.id); metas.push(m); }
        const records = await Promise.all(metas.map((m) => {
          const cbx = parseContentId(String(m.id));
          return cbx ? store.get(enrichKey("series", cbx)).catch(() => null) : null;
        }));
        const now = Date.now();
        const out = calendarDays(metas.map((m, i) => calendarEntry(m, records[i], now)), now);
        return json(out, 200, exclude?.incomplete ? HIDDEN_RETRY_S : 3600, 600);
      }
      if (p[1] === "person" && p.length === 3) {
        const id = Number(stripJson(p[2]));
        if (!Number.isInteger(id) || id <= 0) return json({ error: "not_found" }, 404);
        if (!sources.tmdb) return json({ error: "enrichment_disabled" }, 503);
        const person = await resolvePerson({ tmdb: sources.tmdb, store, registry, id });
        if (!person) return json({ error: "not_found" }, 404);
        return json({ person }, 200, 6 * 3600, 3600);
      }
      // Actor and director search of the website (public/browse.html):
      //   /api/people.json?q=name -> { people: [{ id, name, photo, job, known: [title] }] }
      if (p[1] === "people.json" && p.length === 2) {
        const q = String(url.searchParams.get("q") || "").trim().slice(0, 80);
        if (!q) return json({ people: [] }, 200, 600);
        if (!sources.tmdb) return json({ error: "enrichment_disabled" }, 503);
        const lang = url.searchParams.get("lang") === "en" ? "en" : "ar";
        const res = await sources.tmdb.search("person", q, lang);
        const people = (Array.isArray(res?.results) ? res.results : [])
          .filter((x) => Number.isInteger(x?.id) && x.name)
          .sort((a, b) => (b.profile_path ? 1 : 0) - (a.profile_path ? 1 : 0) || (b.popularity || 0) - (a.popularity || 0))
          .slice(0, 12)
          .map((x) => ({
            id: x.id,
            name: String(x.name),
            photo: x.profile_path ? `https://image.tmdb.org/t/p/w185${x.profile_path}` : null,
            job: x.known_for_department || null,
            known: (Array.isArray(x.known_for) ? x.known_for : []).map((k) => k?.title || k?.name).filter(Boolean).slice(0, 3),
          }));
        return json({ people }, 200, 6 * 3600, 3600);
      }
      // Linked catalog items carry the IMDb id: /api/title/{type}/tt123.json
      // answers with the CinemaBox id of the same title ({ redirect: "cbx_N" }).
      if (p[1] === "title" && p.length === 4 && /^tt\d{5,10}$/.test(stripJson(p[3]))) {
        const ref = await registry.resolve("imdb", stripJson(p[3]), p[2]).catch(() => null);
        if (!ref?.cbx) return json({ error: "not_found" }, 404, 600);
        return json({ redirect: `cbx_${ref.cbx}`, type: ref.type }, 200, 3600, 600);
      }
      if (p[1] === "title" && p.length === 4) {
        const type = p[2];
        const showId = parseContentId(safeDecode(stripJson(p[3])));
        if ((type !== "movie" && type !== "series") || !showId) return json({ error: "not_found" }, 404);
        const details = await client.details(showId);
        if (!details?.post_info || addonType(details.post_info.type) !== type) return json({ error: "not_found" }, 404);
        const m = toMeta(details, type, type === "series" ? [] : null) || {};
        const basics = {
          id: `cbx_${showId}`,
          type,
          name: m.name || null,
          poster: m.poster || null,
          background: m.background || null,
          description: m.description || null,
          year: m.releaseInfo || null,
          genres: m.genres || [],
          rating: m.imdbRating || null,
        };
        const enrich = enrichmentFor(8000);
        const { record, pending } = enrich ? await enrich(showId, type, details) : { record: null, pending: false };
        return json({ title: basics, enrichment: { enabled: Boolean(sources.tmdb), record, pending } }, 200, pending ? 60 : 3600, 600);
      }
      return json({ error: "not_found" }, 404);
    }

    const [resource, rawType, ...rest] = parts;
    const type = safeDecode(rawType || "");
    if (type !== "movie" && type !== "series") return json({ error: "not_found" }, 404);

    try {
      if (resource === "catalog" && (rest.length === 1 || rest.length === 2)) {
        const id = safeDecode(rest.length === 1 ? stripJson(rest[0]) : rest[0]);
        const extra = rest.length === 2 ? parseExtra(stripJson(rest[1])) : {};
        // The scheduled snapshot builder must read the live addon, not loop
        // back to the previous Bunny snapshot after production routing is enabled.
        const liveSnapshot = url.searchParams.get("__cbx_live") === "1";
        // Stremio-style query string extras are accepted too.
        for (const [k, v] of url.searchParams) if (k !== "__cbx_live" && k !== "__cbx_nonce" && !(k in extra)) extra[k] = v;
        // Complete, prebuilt default catalog pages are served directly by Bunny's
        // CDN. Dynamic searches, genre filters, personal lists and configured
        // manifests continue through the normal addon path.
        const bunnyBase = String(env?.VERCEL === "1" && env?.VERCEL_ENV === "production" && env?.BUNNY_STATIC_ENABLED === "1" && !env?.BUNNY_STATIC_BUILD ? (env?.BUNNY_CDN_BASE || "https://cbxlibrarycdn.b-cdn.net") : "").replace(/\/+$/, "");
        const staticCatalog = buildManifest(url.origin, { imdb: Boolean(sources.tmdb), config }).catalogs
          .find((c) => c.type === type && c.id === id && !(c.extra || []).some((e) => e.isRequired)
            && !/^cbx-(my|tl)-/.test(c.id));
        const staticExtrasOnly = Object.keys(extra).every((k) => k === "skip");
        const staticSkip = extra.skip === undefined ? 0 : Number(extra.skip);
        if (bunnyBase && !liveSnapshot && !configured && !hidingDefs.length && staticCatalog && staticExtrasOnly
          && Number.isInteger(staticSkip) && staticSkip >= 0 && staticSkip % PAGE_SIZE === 0) {
          const page = staticSkip ? `/skip=${staticSkip}` : "";
          const target = `${bunnyBase}/catalog/${type}/${encodeURIComponent(id)}${page}.json`;
          return new Response(null, { status: 302, headers: { ...CORS, Location: target, "Cache-Control": "public, max-age=300" } });
        }
        // Exclusive sections (3.49.0, exclusive.js): Arabic, Turkish, Indian,
        // anime and cartoon titles stay out of the general rows.
        const exclusive = exclusiveApplies(findCatalog(type, id), extra) ? await exclusiveTitles().catch(() => null) : null;
        const exclude = unionExclude(await excludeNow(), exclusive);
        const result = await resolveCatalog(client, store, type, id, extra, { fanout: fanoutFor(), background, cardStore: cardStore, linking: Boolean(sources.tmdb), registry, posterFetch: sources.posterFetch, tmdb: sources.tmdb, exclude, region: config.region, directCatalog });
        if (!result) return json({ error: "catalog_not_found" }, 404);
        // A hidden section that could not be read in full: seconds of cache.
        if (exclude?.incomplete) {
          const response = json({ metas: result.metas }, 200, HIDDEN_RETRY_S);
          response.headers.set("X-CBX-Refresh-TTL", String(HIDDEN_RETRY_S));
          return response;
        }
        if (result.kind === "similar" || result.kind === "tmdblist" || result.kind === "mylist") {
          const age = result.complete ? (result.kind === "similar" ? CACHE.similar : CACHE.tmdbList) : CACHE.catalogPartial;
          const response = json({ metas: result.metas }, 200, age);
          response.headers.set("X-CBX-Refresh-TTL", String(age));
          if (result.complete) nuvioCatalogCache(response, age);
          return response;
        }
        const base = result.kind === "search"
          ? (result.searchComplete === false ? CACHE.searchPartial : result.complete ? CACHE.search : CACHE.catalogPartial)
          : (result.complete ? CACHE.catalog : CACHE.catalogPartial);
        // An empty page that could not be read in full (CinemaBox slow or
        // unavailable) is asked again within seconds instead of staying empty
        // for minutes (3.47.1).
        const emptyRetry = !result.complete && !(result.metas || []).length && !(extra.skip > 0);
        let maxAge = emptyRetry ? CACHE.catalogEmptyRetry : result.linksPending ? Math.min(base, CACHE.catalogLinking) : base;
        // Stable pages: every page of a row expires at the end of the hour,
        // when the next index build is served (catindex.js servedHead).
        if (result.kind !== "search") maxAge = Math.min(maxAge, epochLeft());
        // Keep the real refresh interval separate from the shorter stable-page
        // cache lifetime. The latter only ends at the hour boundary; using it
        // for refresh-ahead repeatedly rebuilds the same page near that boundary.
        const response = json({ metas: result.metas }, 200, maxAge);
        response.headers.set("X-CBX-Refresh-TTL", String(
          emptyRetry ? CACHE.catalogEmptyRetry : result.linksPending ? Math.min(base, CACHE.catalogLinking) : base,
        ));
        // Searches and incomplete/link-pending pages keep their short TTLs.
        // Complete shared catalog pages use Nuvio's six-hour + stale windows.
        if (result.kind !== "search" && result.complete && !result.linksPending) {
          nuvioCatalogCache(response, maxAge);
        }
        return response;
      }

      if (resource === "meta" && rest.length === 1) {
        const id = safeDecode(stripJson(rest[0]));
        const parsed = parseAnyId(id);
        if (!parsed || /:\d+:\d+$/.test(id)) return json({ error: "not_found" }, 404);
        const flow = metaFlow();
        flow.saver = await saverNow(d1);
        // 1. This data center's copy (no lookup at all).
        const kept = await flow.edgeGet(type, id);
        if (flow.usable(kept)) return flow.answer(type, id, parsed, kept, kept.cbx);
        // 2. The CinemaBox title of the id.
        const show = await flow.showOf(type, parsed);
        if (show.response) {
          // Not on CinemaBox, or still being looked up: a TMDB-only page
          // instead of an error (fallback.js), so the app opens it.
          const fallback = sources.tmdb
            ? await fallbackMeta(sources.tmdb, type, id, parsed, { pending: show.pending }).catch(() => null)
            : null;
          if (fallback) {
            const age = show.pending ? CACHE.fallbackPending : CACHE.fallback;
            return json({ meta: fallback }, 200, age, age);
          }
          return show.response;
        }
        // 3. The global store (D1): built once, answered by every data center.
        const stored = await flow.storeGet(type, show.id);
        if (flow.usable(stored)) {
          background(flow.edgePut(type, id, stored, show.id));
          return flow.answer(type, id, parsed, stored, show.id);
        }
        // 4. Built now (first open of the title anywhere). CinemaBox too slow
        // or down: the TMDB page for now (fallback.js), asked again soon,
        // while the build goes on in the background.
        // 3.21.3: the first build gets META_BUILD_WAIT_MS (a slow CinemaBox
        // took over 40 s); past it the same build goes on in the background.
        const building = flow.build(type, id, show.id);
        const done = await withDeadline(building.then((r) => ({ r }), (e) => ({ e })), META_BUILD_WAIT_MS);
        const late = !done && sources.tmdb;
        if (done?.e || late) {
          const err = done?.e || new UpstreamError("CinemaBox slow");
          if (!(err instanceof UpstreamError) || !sources.tmdb) throw err;
          const fallback = await fallbackMeta(sources.tmdb, type, id, parsed, { note: UPSTREAM_SLOW }).catch(() => null);
          if (!fallback) {
            if (done) throw err;
          } else {
            background(done ? flow.build(type, id, show.id).catch(() => null) : building.catch(() => null));
            return json({ meta: fallback }, 200, CACHE.fallbackPending, CACHE.fallbackPending);
          }
        }
        const record = done ? done.r : await building;
        return json({ meta: presentMeta(record.meta) }, 200, record.complete ? CACHE.meta : CACHE.metaPartial, record.complete ? metaClientTtl(type) : CACHE.metaPartial);
      }
    } catch (err) {
      if (err instanceof HiddenUnavailable) return json({ error: "hidden_unavailable" }, 503, 10);
      if (err instanceof NotFoundError) return json({ error: "not_found" }, 404);
      if (err instanceof UpstreamError || err instanceof TmdbError) return json({ error: "upstream_unavailable", message: err.message }, 502);
      return json({ error: "internal_error" }, 500);
    }

    return json({ error: "not_found" }, 404);
  }

  // worker.js: refresh-ahead is skipped in saver mode.
  return { handle, saver: (env = {}) => saverNow(fixedD1 || env?.CBX_IDS || null) };
}
