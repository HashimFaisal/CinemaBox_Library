// Registry backfill: links CinemaBox titles before anyone opens them, so their
// catalog cards already carry the universal id (tt...) that Nuvio and other
// addons use. Run by the admin endpoint /_cbx/registry/backfill.json, called
// by .github/workflows/registry-backfill.yml (scripts/registry-backfill.mjs).
//
// Modes:
//   recent  the newest titles (list "date added", the "new" home rows),
//           always from the start: new movies and series are linked within
//           one scheduled run of being added to CinemaBox.
//   popular the most viewed titles (list "most viewed", top 2000), with a
//           saved cursor like full: the titles of the trending and popular
//           home rows are linked before the rest of the library.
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
  // recent: the browse option "recently added" (last 1000 added titles).
  lists: { recent: "screated_at.p10", popular: "sviews.p20", full: "all" },
  scan: 200,
  maxScan: 1000,
  max: 20,
  maxMax: 30,
  concurrency: 6,
  noneDays: 30,
  tmdbOnlyDays: 14,
};

const stateKey = (type, key) => `backfill:${type}/${key}`;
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

// readEntries(type, key, from, to) -> { entries: [[id, year], ...], count, built } | null
// enrichOne(type, id, { force, republish }) -> { status: "linked" | "none" | "error", imdb? }
export async function backfillStep({ registry, readEntries, enrichOne, type, mode = "recent", scan, max, now = Date.now() }) {
  const key = BACKFILL.lists[mode];
  if (!key || (type !== "movie" && type !== "series")) return { error: "bad_request" };
  const scanN = clamp(scan, BACKFILL.scan, BACKFILL.maxScan);
  const maxN = clamp(max, BACKFILL.max, BACKFILL.maxMax);
  const saved = mode !== "recent" ? await registry.getState(stateKey(type, key)) : null;
  let from = Number.isInteger(saved?.pos) && saved.pos >= 0 ? saved.pos : 0;

  let page = await readEntries(type, key, from, from + scanN);
  if (!page) return { error: "index_unavailable", type, mode };
  if (from >= page.count && from > 0) {
    from = 0;
    page = await readEntries(type, key, 0, scanN);
    if (!page) return { error: "index_unavailable", type, mode };
  }
  const ids = page.entries.map((e) => Number(e[0])).filter((n) => Number.isInteger(n) && n > 0);
  const wanted = await registry.needsLink(type, ids, {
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
  if (mode !== "recent") await registry.setState(stateKey(type, key), { pos: next, count: page.count, built: page.built ?? null, at: new Date(now).toISOString() });

  const summary = { linked: 0, none: 0, error: 0 };
  const titles = todo.map((t, i) => {
    const r = results[i] || { status: "error" };
    summary[r.status in summary ? r.status : "error"]++;
    return { id: t.cbx, why: t.why, status: r.status, ...(r.imdb ? { imdb: r.imdb } : {}), ...(r.error ? { error: r.error } : {}) };
  });
  return {
    type,
    mode,
    list: key,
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
