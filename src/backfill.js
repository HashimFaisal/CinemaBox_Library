// Registry backfill: links CinemaBox titles before anyone opens them, so their
// catalog cards already carry the universal id (tt...) that Nuvio and other
// addons use. Run by the admin endpoint /_cbx/registry/backfill.json, called
// by .github/workflows/registry-backfill.yml (scripts/registry-backfill.mjs).
//
// Modes:
//   recent  the newest titles (list "date added"), cursor-scanned across
//           the latest 5,000 positions and restarted when the index refreshes.
//   popular the 5,000 most-viewed titles, with a saved cursor before full.
//   full    the whole library (list "all"), a cursor saved in the registry
//           moves through it a step per call and starts again at the end.
//
// Every step reads `scan` positions of the list, asks the registry which of
// those titles need linking (registry.needsLink) and links at most `max` of
// them, a few at a time, each in its own invocation (enrichOne). When `max`
// stops a step early, the cursor stays after the last title handled, so no
// title is skipped.
//
// The work is bounded on purpose: Cloudflare free plan limits (D1 rows
// written, subrequests per invocation) and the TMDB / CinemaBox load.

import { LINKER_VERSION } from "./linker.js";

export const BACKFILL = {
  // recent: the newest 5,000 added titles; popular: the 5,000 most viewed.
  // Both are cursor-scanned so one bounded run can continue where it stopped.
  lists: { recent: "screated_at.p50", popular: "sviews.p50", full: "all" },
  scan: 200,
  maxScan: 1000,
  max: 20,
  maxMax: 30,
  concurrency: 6,
  noneDays: 30,
  tmdbOnlyDays: 14,
};

const stateKey = (type, key, prefix = "backfill") => `${prefix}:${type}/${key}`;
const clamp = (v, def, hi) => (Number.isInteger(v) && v > 0 ? Math.min(v, hi) : def);

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]);
      } catch (err) {
        out[i] = { status: "error", error: String(err?.message || err) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

// ---- home: the titles shown on the home screen first ---------------------------
// The first HOME.depth positions of every home row (HOME_CATALOGS: indexed
// lists, both lists of the mixed rows, the collections), taken position by
// position across the rows (the first card of every row, then the second...),
// so the titles the user sees first are linked first. The list of titles is
// collected in its own step (it reads every row) and saved with a cursor; it
// is collected again when the cursor reaches its end or after HOME.refresh.

export const HOME = { depth: 100, refresh: 3 * 3600 };

// rows: [{ type, key } | { type, collection }] in home order.
// readEntries as below; readCollection(id) -> [{ id, type }] (addon types).
export async function homeTargets({ rows, type, readEntries, readCollection, depth = HOME.depth }) {
  const columns = [];
  let complete = true;
  for (const row of rows) {
    if (row.type !== type) continue;
    let ids = null;
    if (row.collection !== undefined) {
      const items = readCollection ? await readCollection(row.collection).catch(() => null) : null;
      ids = Array.isArray(items) ? items.filter((it) => it.type === type).map((it) => Number(it.id)) : null;
    } else {
      const page = await readEntries(type, row.key, 0, depth).catch(() => null);
      ids = page ? page.entries.map((e) => Number(e[0])) : null;
    }
    if (!ids) {
      complete = false;
      continue;
    }
    columns.push(ids.filter((n) => Number.isInteger(n) && n > 0).slice(0, depth));
  }
  const seen = new Set();
  const out = [];
  for (let p = 0; p < depth; p++) {
    for (const col of columns) {
      const id = col[p];
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return { ids: out, complete };
}

async function homeStep({ registry, readEntries, readCollection, homeRows, enrichOne, type, scanN, maxN, now, select, prefix }) {
  const key = stateKey(type, "home", prefix);
  let state = await registry.getState(key);
  const stale = !Array.isArray(state?.ids) || !state.ids.length || !(state.pos < state.ids.length) || now - Date.parse(state.at || 0) > HOME.refresh * 1000;
  if (stale) {
    if (!homeRows?.length) return { error: "bad_request" };
    const got = await homeTargets({ rows: homeRows, type, readEntries, readCollection });
    if (!got.ids.length) return { error: "index_unavailable", type, mode: "home" };
    state = { ids: got.ids, pos: 0, at: new Date(now).toISOString(), complete: got.complete };
    await registry.setState(key, state);
    // Collecting reads every row: the titles are linked from the next step on.
    return { type, mode: "home", list: "home", from: 0, scanned: 0, next: 0, wrapped: false, count: got.ids.length, pending: got.ids.length, collected: got.ids.length, linked: 0, none: 0, error: 0, titles: [] };
  }
  const from = state.pos;
  const ids = state.ids.slice(from, from + scanN);
  const page = { entries: ids.map((n) => [n]), count: state.ids.length };
  const r = await linkPage({ registry, enrichOne, type, ids, page, from, maxN, now, select });
  await registry.setState(key, { ...state, pos: r.wrapped ? state.ids.length : r.next });
  return { mode: "home", list: "home", ...r, type };
}

// readEntries(type, key, from, to) -> { entries: [[id, year], ...], count, built } | null
// enrichOne(type, id, { force, republish }) -> { status: "linked" | "none" | "error", imdb? }
// mode "home": homeRows ([{ type, key } | { type, collection }]) and
// readCollection(id) as in homeTargets.
// select(type, ids) -> [{ cbx, why, ... }]: the titles to handle (default: the
// registry titles that need linking); prefix: name of the saved cursors (one
// set per job: "backfill" links titles, "metasync" stores their pages).
export async function backfillStep({ registry, readEntries, readCollection = null, homeRows = null, enrichOne, type, mode = "recent", scan, max, now = Date.now(), select = null, prefix = "backfill" }) {
  if (mode === "home") {
    if (type !== "movie" && type !== "series") return { error: "bad_request" };
    return homeStep({ registry, readEntries, readCollection, homeRows, enrichOne, type, scanN: clamp(scan, BACKFILL.scan, BACKFILL.maxScan), maxN: clamp(max, BACKFILL.max, BACKFILL.maxMax), now, select, prefix });
  }
  const key = BACKFILL.lists[mode];
  if (!key || (type !== "movie" && type !== "series")) return { error: "bad_request" };
  const scanN = clamp(scan, BACKFILL.scan, BACKFILL.maxScan);
  const maxN = clamp(max, BACKFILL.max, BACKFILL.maxMax);
  const cursorKey = stateKey(type, key, prefix);
  const saved = await registry.getState(cursorKey);
  let from = Number.isInteger(saved?.pos) && saved.pos >= 0 ? saved.pos : 0;

  let page = await readEntries(type, key, from, from + scanN);
  if (!page) return { error: "index_unavailable", type, mode };
  // The recent index is rebuilt as new CinemaBox titles arrive. Its positions
  // shift, so restart that cursor on a new index generation; already-linked
  // titles are skipped by registry.needsLink and are not written again.
  if (mode === "recent" && saved && saved.built !== (page.built ?? null)) {
    from = 0;
    page = await readEntries(type, key, 0, scanN);
    if (!page) return { error: "index_unavailable", type, mode };
  }
  if (from >= page.count && from > 0) {
    from = 0;
    page = await readEntries(type, key, 0, scanN);
    if (!page) return { error: "index_unavailable", type, mode };
  }
  const ids = page.entries.map((e) => Number(e[0])).filter((n) => Number.isInteger(n) && n > 0);
  const r = await linkPage({ registry, enrichOne, type, ids, page, from, maxN, now, select });
  await registry.setState(cursorKey, { pos: r.next, count: page.count, built: page.built ?? null, at: new Date(now).toISOString() });
  return { type, mode, list: key, ...r };
}

// Links the titles of one scanned stretch that need it (at most maxN).
async function linkPage({ registry, enrichOne, type, ids, page, from, maxN, now, select = null }) {
  const wanted = select
    ? await select(type, ids)
    : await registry.needsLink(type, ids, {
        linker: LINKER_VERSION,
        noneDays: BACKFILL.noneDays,
        tmdbOnlyDays: BACKFILL.tmdbOnlyDays,
        now,
      });
  const todo = wanted.slice(0, maxN);
  const results = await pool(todo, BACKFILL.concurrency, (t) =>
    enrichOne(type, t.cbx, { force: t.force, republish: Boolean(t.republish), ...(t.persist ? { persist: true } : {}) }),
  );

  // Positions consumed: all scanned, or up to the last title handled. When
  // most titles failed (CinemaBox or TMDB unavailable) the cursor stays, so
  // the next step tries them again instead of skipping a whole stretch.
  const failed = results.filter((r) => r?.status === "error").length;
  const outage = todo.length > 0 && failed * 2 > todo.length;
  let consumed = page.entries.length;
  if (wanted.length > todo.length) consumed = ids.indexOf(todo[todo.length - 1].cbx) + 1;
  if (outage) consumed = 0;
  let next = from + consumed;
  const wrapped = !outage && next >= page.count;
  if (wrapped) next = 0;

  const summary = { linked: 0, none: 0, error: 0 };
  const titles = todo.map((t, i) => {
    const r = results[i] || { status: "error" };
    summary[r.status in summary ? r.status : "error"]++;
    return { id: t.cbx, why: t.why, status: r.status, ...(r.imdb ? { imdb: r.imdb } : {}), ...(r.error ? { error: r.error } : {}) };
  });
  return {
    from,
    scanned: consumed,
    next,
    wrapped,
    count: page.count,
    pending: wanted.length - todo.length,
    ...(outage ? { outage: true } : {}),
    ...summary,
    titles,
  };
}
