// Season discovery and episode loading for series.
//
// CinemaBox only lists the seasons of a show (seasonPoster cards) to Iraqi IPs; the
// /shows/seasons/{id} list endpoint is refused. What is available everywhere:
//   /shows/shows/dynamic/{show}?season_id={id}
// answers with post_info.current_season_id === id, season_number and the season
// poster when (and only when) the season belongs to the show. Season ids of one
// show are allocated close together, so ids around the current season are probed
// outward in both directions until SEASON_PROBE_MISSES consecutive ids miss.
//
// Work is split over several invocations when needed to keep upstream request
// budgets bounded: `fanout` calls this addon's internal endpoints
// (/_cbx/probe, /_cbx/episodes) which run as separate invocations with their own
// budget. Without fanout everything runs inline within the remaining budget.

import { CACHE, EPISODE_BATCH, MAX_SEASONS, SEASON_PROBE_MISSES, SEASON_PROBE_WAVE } from "./config.js";
import { BudgetError } from "./cinemabox.js";
import { extractCast, extractSeasons, imageUrl } from "./mappers.js";

const MAX_PROBE_ROUNDS = 4;

function seasonNumber(value) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

// Result of probing one season id. null = belongs to another show.
export function seasonFromProbe(showId, seasonId, payload) {
  const info = payload?.post_info;
  if (!info || Number(info.id) !== Number(showId)) return null;
  if (Number(info.current_season_id) !== Number(seasonId)) return null;
  return { id: Number(seasonId), number: seasonNumber(info.season_number), poster: imageUrl(info.image, "poster") };
}

// Probe ids start, start+dir, ... in parallel waves. Stops after `misses`
// consecutive misses, when MAX_SEASONS are found or when the budget is used.
// Returns { found, cast, next } — next is the id to continue from (null = done).
export async function probeDirection(client, showId, start, dir, { misses = SEASON_PROBE_MISSES, reserve = 0, maxWaves = Infinity, streak: startStreak = 0 } = {}) {
  const found = [];
  let cast = [];
  let streak = startStreak;
  let id = start;
  let waves = 0;
  while (streak < misses && found.length < MAX_SEASONS && id > 0) {
    if (waves++ >= maxWaves) return { found, cast, next: id, streak };
    const keep = typeof reserve === "function" ? reserve(found.length) : reserve;
    const wave = Math.min(SEASON_PROBE_WAVE, client.remaining() - keep);
    if (wave <= 0) return { found, cast, next: id, streak };
    const ids = Array.from({ length: wave }, (_, i) => id + i * dir).filter((x) => x > 0);
    const results = await Promise.allSettled(ids.map((sid) => client.detailsSeason(showId, sid)));
    for (let i = 0; i < ids.length; i++) {
      const result = results[i];
      if (result.status === "rejected") {
        // Unknown outcome: resume from this id later instead of guessing.
        return { found, cast, next: ids[i], streak };
      }
      if (!cast.length) cast = extractCast(result.value);
      const season = seasonFromProbe(showId, ids[i], result.value);
      if (season) {
        found.push(season);
        streak = 0;
      } else {
        streak++;
        if (streak >= misses) return { found, cast, next: null };
      }
    }
    id = ids[ids.length - 1] + dir;
  }
  return { found, cast, next: null };
}

async function fanoutJson(fanout, path) {
  try {
    const res = await fanout(path);
    if (!res || !res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function mergeSeasons(lists) {
  const byId = new Map();
  for (const list of lists) {
    for (const season of Array.isArray(list) ? list : []) {
      const id = Number(season?.id);
      if (!Number.isInteger(id) || id <= 0 || byId.has(id)) continue;
      const number = seasonNumber(season.number);
      if (number === null) continue;
      byId.set(id, { id, number, poster: typeof season.poster === "string" ? season.poster : "" });
    }
  }
  // One entry per season number; the first source (card / current season) wins.
  const byNumber = new Map();
  for (const season of byId.values()) if (!byNumber.has(season.number)) byNumber.set(season.number, season);
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

// Probe both directions around the current season id.
async function probeAll(client, showId, currentId, fanout) {
  const directions = [
    { dir: -1, next: currentId - 1 },
    { dir: 1, next: currentId + 1 },
  ];
  const found = [];
  let cast = [];
  let complete = true;
  const collect = (result) => {
    found.push(...(Array.isArray(result?.found) ? result.found : []));
    if (!cast.length && Array.isArray(result?.cast)) cast = result.cast;
  };

  // 1) Separate invocations (each with its own subrequest budget).
  if (fanout) {
    for (let round = 0; round < MAX_PROBE_ROUNDS && directions.some((d) => d.next !== null); round++) {
      const active = directions.filter((d) => d.next !== null);
      const results = await Promise.all(active.map((d) => fanoutJson(fanout, `/_cbx/probe/${showId}/${d.next}/${d.dir}.json${d.streak ? `?streak=${d.streak}` : ""}`)));
      if (results.some((r) => !r)) break; // fall back to inline for what is left
      results.forEach((result, i) => {
        collect(result);
        active[i].next = Number.isInteger(result.next) ? result.next : null;
        active[i].streak = Number.isInteger(result.streak) ? result.streak : 0;
      });
    }
  }

  // 2) Inline, both directions one wave at a time, always keeping one request
  //    per season found so far for loading its episodes.
  for (let progress = true; progress && directions.some((d) => d.next !== null); ) {
    progress = false;
    for (const d of directions) {
      if (d.next === null) continue;
      let result;
      try {
        result = await probeDirection(client, showId, d.next, d.dir, { reserve: (n) => found.length + n + 1, maxWaves: 1, streak: d.streak || 0 });
      } catch (err) {
        if (!(err instanceof BudgetError)) throw err;
        result = { found: [], cast: [], next: d.next, streak: d.streak };
      }
      collect(result);
      const next = Number.isInteger(result.next) ? result.next : null;
      if (next !== d.next) progress = true;
      d.next = next;
      d.streak = result.streak || 0;
    }
  }
  if (directions.some((d) => d.next !== null)) complete = false;
  return { found, cast, complete };
}

// Returns { seasons, cast, complete, source, confirmed }.
// confirmed: the list is CinemaBox's own complete list (read in Iraq, or the
// details themselves listed every season), not only what probing could find.
export async function discoverSeasons(client, store, showId, details, { fanout = null } = {}) {
  const info = details?.post_info || {};
  const listed = extractSeasons(details);
  const currentId = Number(info.current_season_id);
  if (listed.length > 1 || !Number.isInteger(currentId) || currentId <= 0) {
    // A season list returned by CinemaBox is stronger than a numeric probe.
    // Persist it in shared Redis without a TTL so every Vercel instance and
    // every user's IMDb/TMDB/cbx request can reuse the verified season IDs.
    let persistedSeasons = listed;
    if (listed.length) {
      const key = seasonsKey(showId);
      const stored = await store.get(key).catch(() => null);
      persistedSeasons = mergeSeasons([listed, stored?.seasons]);
      await store.put(key, { ...stored, seasons: persistedSeasons, reported: Boolean(stored?.reported), source: "listed", at: Date.now() });
    }
    return { seasons: persistedSeasons, cast: [], complete: true, source: "listed", confirmed: true };
  }

  const key = seasonsKey(showId);
  const stored = await store.get(key);
  const storedSeasons = Array.isArray(stored?.seasons) ? stored.seasons : [];
  const legacy = stored ? null : await store.get(legacySeasonsKey(showId));
  const legacySeasons = Array.isArray(legacy?.seasons) ? legacy.seasons : [];
  const knownIds = new Set(storedSeasons.map((s) => Number(s.id)));
  const fromIraq = Boolean(stored?.reported);

  if (fromIraq && knownIds.has(currentId)) {
    return { seasons: mergeSeasons([listed, storedSeasons]), cast: [], complete: true, source: "iraq", confirmed: true };
  }
  const probeFresh = Boolean(stored?.probed) && Date.now() - Number(stored.at || 0) < CACHE.seasons * 1000;
  if (!fromIraq && probeFresh && storedSeasons.length) {
    return { seasons: mergeSeasons([listed, storedSeasons]), cast: [], complete: true, source: "probed", confirmed: false };
  }

  const probe = await probeAll(client, showId, currentId, fanout);
  const seasons = mergeSeasons([listed, probe.found, storedSeasons, legacySeasons]);
  if (probe.complete || probe.found.length) {
    // Keep every verified season across deployments/instances. Redis writes
    // without a TTL are durable; the probe freshness timestamp still controls
    // when discovery is retried, so incomplete probes are never called final.
    await store.put(key, { ...stored, seasons, probed: Boolean(probe.complete), reported: fromIraq, at: Date.now() });
  }
  return { seasons, cast: probe.cast, complete: probe.complete, source: "probed", confirmed: false };
}

// v2 entries use the wider probe window; older v1 entries are retained as
// already-verified seeds during the next direct API probe.
export const seasonsKey = (showId) => `seasons2:${showId}`;
const legacySeasonsKey = (showId) => `seasons:${showId}`;

// Every season id known for a series in this runtime cache.
export async function knownSeasons(store, showId) {
  const stored = await store.get(seasonsKey(showId)).catch(() => null);
  const ids = new Set();
  for (const season of Array.isArray(stored?.seasons) ? stored.seasons : []) {
    const n = Number(season?.id);
    if (Number.isInteger(n) && n > 0) ids.add(n);
  }
  return { ids: [...ids], reported: Boolean(stored?.reported) };
}

// Season ids of CinemaBox's own list, read on an Iraqi network (the CinemaBox
// plugin on the user's device). Each id is
// verified with CinemaBox before it is stored, so a wrong report cannot add a
// season of another series. When every id is verified the list is marked as
// confirmed from Iraq: the series page then lists exactly these seasons.
export async function reportSeasons(client, store, showId, ids) {
  const key = seasonsKey(showId);
  const stored = await store.get(key);
  const storedSeasons = Array.isArray(stored?.seasons) ? stored.seasons : [];
  const knownList = mergeSeasonsById([storedSeasons]);
  const known = new Map(knownList.map((s) => [s.id, s]));
  const reported = [...new Set(ids)];
  const unknown = reported.filter((id) => !known.has(id));
  // Store reads and writes also count as subrequests.
  const fresh = unknown.slice(0, Math.max(0, client.remaining() - 3));
  const results = await Promise.allSettled(fresh.map((id) => client.detailsSeason(showId, id)));
  const verified = [];
  let rejected = 0;
  let failed = 0;
  results.forEach((result, i) => {
    if (result.status === "rejected") {
      failed++;
      return;
    }
    const season = seasonFromProbe(showId, fresh[i], result.value);
    if (season && season.number !== null) verified.push(season);
    else rejected++;
  });
  // Ids not checked in this call (budget or upstream error): the caller repeats.
  const pending = unknown.length - fresh.length + failed;
  // Only a list whose every id belongs to the series is CinemaBox's own list:
  // a report with a foreign id never confirms anything.
  const complete = pending === 0 && rejected === 0;

  const everyKnown = reported.every((id) => known.has(id) || verified.some((s) => s.id === id));
  if (verified.length || (complete && everyKnown && !stored?.reported)) {
    const seasons = mergeSeasons([storedSeasons, verified]);
    // Season records are permanent shared data, not short-lived cache entries.
    // This is the Redis equivalent of the old season ledger's non-expiring rows.
    await store.put(key, { ...stored, seasons, probed: Boolean(stored?.probed), reported: complete || Boolean(stored?.reported), source: complete ? "iraq" : (stored?.source || "probe"), at: Date.now() });
  }
  return { added: verified.length, rejected, pending, known: known.size, complete };
}

// Seasons by id (several entries may share a number until mergeSeasons).
function mergeSeasonsById(lists) {
  const byId = new Map();
  for (const list of lists) {
    for (const season of Array.isArray(list) ? list : []) {
      const id = Number(season?.id);
      const number = seasonNumber(season?.number);
      if (!Number.isInteger(id) || id <= 0 || number === null || byId.has(id)) continue;
      byId.set(id, { id, number, poster: typeof season.poster === "string" ? season.poster : "" });
    }
  }
  return [...byId.values()];
}

// Loads season player payloads. Returns { seasonEpisodes, complete }.
export async function loadEpisodes(client, seasons, { fanout = null } = {}) {
  const payloads = new Map();
  let complete = true;

  if (fanout && seasons.length > 0) {
    const batches = [];
    for (let i = 0; i < seasons.length; i += EPISODE_BATCH) batches.push(seasons.slice(i, i + EPISODE_BATCH));
    const results = await Promise.all(batches.map((batch) => fanoutJson(fanout, `/_cbx/episodes/${batch.map((s) => s.id).join(",")}.json`)));
    results.forEach((result) => {
      for (const [id, episodes] of Object.entries(result?.seasons || {})) if (Array.isArray(episodes)) payloads.set(Number(id), episodes);
    });
  }

  const missing = seasons.filter((s) => !payloads.has(s.id));
  const inline = missing.slice(0, client.remaining());
  if (inline.length < missing.length) complete = false;
  const results = await Promise.allSettled(inline.map((s) => client.seasonPlayer(s.id)));
  results.forEach((result, i) => {
    if (result.status === "fulfilled") payloads.set(inline[i].id, Array.isArray(result.value?.episodes) ? result.value.episodes : []);
    else complete = false;
  });

  const seasonEpisodes = seasons.filter((s) => payloads.has(s.id)).map((season) => ({ season, episodes: payloads.get(season.id) }));
  return { seasonEpisodes, complete, firstError: results.find((r) => r.status === "rejected")?.reason || null };
}

// Internal endpoint: one batch of season players. Returns { seasons: { id: episodes|null } }.
export async function episodesBatch(client, ids) {
  const list = ids.slice(0, Math.min(EPISODE_BATCH, client.remaining()));
  const results = await Promise.allSettled(list.map((id) => client.seasonPlayer(id)));
  const seasons = {};
  results.forEach((result, i) => {
    seasons[list[i]] = result.status === "fulfilled" && Array.isArray(result.value?.episodes) ? result.value.episodes : null;
  });
  return { seasons, complete: list.length === ids.length && results.every((r) => r.status === "fulfilled") };
}

// Plugin sync (the CinemaBox plugin runs on the user's device in Iraq, where
// CinemaBox lists every season). The plugin asks which series to read next:
//   wanted: series opened in an app whose seasons were only probed (not reported)
//   page:   next page of CinemaBox's series list (cursor, wraps at `total`)
// Stored per data center, like the reports themselves.
export const SYNC_CURSOR_KEY = "sync:cursor";
export const SYNC_WANTED_KEY = "sync:wanted";
export const SYNC_WANTED_MAX = 60;

export async function markWanted(store, showId) {
  const stored = await store.get(SYNC_WANTED_KEY);
  const list = Array.isArray(stored?.ids) ? stored.ids.filter((n) => n !== showId) : [];
  list.unshift(showId);
  await store.put(SYNC_WANTED_KEY, { ids: list.slice(0, SYNC_WANTED_MAX) }, CACHE.reportedSeasons);
}

export async function nextSyncBatch(store, total) {
  const [cursor, wanted] = await Promise.all([store.get(SYNC_CURSOR_KEY), store.get(SYNC_WANTED_KEY)]);
  let page = Number.isInteger(cursor?.page) && cursor.page > 0 ? cursor.page : 1;
  if (Number.isInteger(total) && total > 0 && page > total) page = 1;
  const ids = Array.isArray(wanted?.ids) ? wanted.ids.filter((n) => Number.isInteger(n) && n > 0) : [];
  const writes = [store.put(SYNC_CURSOR_KEY, { page: page + 1, at: Date.now() }, CACHE.reportedSeasons)];
  if (ids.length) writes.push(store.put(SYNC_WANTED_KEY, { ids: [] }, CACHE.reportedSeasons));
  await Promise.all(writes);
  return { page, wanted: ids };
}
