// Card enrichment. CinemaBox list endpoints return incomplete cards: /home
// sections and collections have no release year, most lists have no background
// or logo, and some list images point to files that no longer exist. The details
// endpoint (/shows/shows/dynamic/{id}) has all of it, so every catalog card is
// completed from the details of the same title (no matching, no guessing).
//
// Details are loaded in batches of CARD_BATCH ids through the internal endpoint
// /_cbx/cards/{id,id,...}.json. Each batch runs as its own invocation (own
// subrequest budget) and is cached at the edge for CACHE.cards seconds. Ids are
// sorted before batching so a page that gains one new title keeps most of its
// batch URLs (and their cache).

import { CARD_BATCH } from "./config.js";
import { NotFoundError } from "./cinemabox.js";
import { cardFromDetails } from "./mappers.js";

export function cardIds(rawItems) {
  const ids = new Set();
  for (const item of rawItems) {
    const id = Number(item?.id);
    if (Number.isInteger(id) && id > 0) ids.add(id);
  }
  return [...ids].sort((a, b) => a - b);
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// Runs inside one invocation. Returns { cards: { id: record }, complete }.
// A title CinemaBox reports as gone ("show not exist", 400/404) gets
// { gone: true }: its card would open a missing title, so it is not listed.
// keep(id, details): optional, receives every details response (addon.js keeps
// movie details at the edge so opening the title does not wait for CinemaBox).
export async function cardsBatch(client, ids, { reserve = 0, keep = null } = {}) {
  const cards = {};
  let complete = true;
  const runnable = [];
  for (const id of ids) {
    if (runnable.length >= Math.max(0, client.remaining() - reserve)) {
      complete = false;
      break;
    }
    runnable.push(id);
  }
  const results = await Promise.allSettled(runnable.map((id) => client.details(id)));
  results.forEach((result, i) => {
    const id = runnable[i];
    if (result.status === "fulfilled") {
      cards[id] = cardFromDetails(result.value) || {};
      if (keep) keep(id, result.value);
    }
    else if (result.reason instanceof NotFoundError) cards[id] = { gone: true };
    else complete = false;
  });
  return { cards, complete };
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

// Returns { cards: Map(id -> record), complete }.
// cardStore (cardstore.js): the global card store. Stored cards are used at
// once; only titles never read go through the batches (and CinemaBox), old
// cards are refreshed by a batch after the answer.
export async function loadCards(client, rawItems, { fanout = null, cardStore = null, background = null } = {}) {
  const all = cardIds(rawItems);
  const cards = new Map();
  if (!all.length) return { cards, complete: true };
  let ids = all;
  if (cardStore && fanout) {
    const stored = await cardStore.getMany(all).catch(() => new Map());
    for (const [id, entry] of stored) cards.set(id, entry.card);
    ids = all.filter((id) => !stored.has(id));
    const stale = all.filter((id) => stored.has(id) && !stored.get(id).fresh);
    if (stale.length && background) {
      background(Promise.all(chunk(stale, CARD_BATCH).map((batch) => fanoutJson(fanout, `/_cbx/cards/${batch.join(",")}.json`))));
    }
    if (!ids.length) return { cards, complete: true };
  }

  if (!fanout) {
    const { cards: found, complete } = await cardsBatch(client, ids);
    for (const [id, card] of Object.entries(found)) cards.set(Number(id), card);
    return { cards, complete };
  }

  const batches = chunk(ids, CARD_BATCH);
  const results = await Promise.all(batches.map((batch) => fanoutJson(fanout, `/_cbx/cards/${batch.join(",")}.json`)));
  let complete = true;
  for (const result of results) {
    if (!result || typeof result.cards !== "object" || result.cards === null) {
      complete = false;
      continue;
    }
    if (!result.complete) complete = false;
    for (const [id, card] of Object.entries(result.cards)) if (card && typeof card === "object") cards.set(Number(id), card);
  }
  return { cards, complete };
}
