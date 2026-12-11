// Circuit breaker (3.16.0). When an upstream (TMDB, OMDb, a CinemaBox API
// base) fails several times in a row, every request would otherwise wait for
// the full timeout before falling back to the stored copy. After
// BREAKER_FAILS consecutive failures the circuit opens for BREAKER_OPEN_MS:
// calls fail at once (the callers already fall back to stale data or the
// other API base). After that one trial call is let through; a success
// closes the circuit, a failure opens it again. Per isolate, no storage.

export const BREAKER_FAILS = 5;
export const BREAKER_OPEN_MS = 30_000;

const circuits = new Map();
// Off until the production entry point (public/_worker.js) turns it on, so
// unit tests that simulate failures never share circuit state.
let enabled = false;
export function enableBreakers(on = true) {
  enabled = Boolean(on);
  if (!enabled) circuits.clear();
}

function circuit(name) {
  let c = circuits.get(name);
  if (!c) circuits.set(name, (c = { fails: 0, openUntil: 0, trial: false }));
  return c;
}

// true when a call may go out now.
export function allow(name, now = Date.now()) {
  if (!enabled) return true;
  const c = circuits.get(name);
  if (!c || c.fails < BREAKER_FAILS) return true;
  if (now < c.openUntil) return false;
  if (c.trial) return false; // one trial call at a time
  c.trial = true;
  return true;
}

export function success(name) {
  const c = circuits.get(name);
  if (c) circuits.delete(name);
}

export function failure(name, now = Date.now()) {
  if (!enabled) return;
  const c = circuit(name);
  c.fails++;
  c.trial = false;
  if (c.fails >= BREAKER_FAILS) c.openUntil = now + BREAKER_OPEN_MS;
}

export function isOpen(name, now = Date.now()) {
  const c = circuits.get(name);
  return Boolean(c && c.fails >= BREAKER_FAILS && (now < c.openUntil || c.trial));
}

export function breakerState() {
  const out = {};
  for (const [name, c] of circuits) out[name] = { fails: c.fails, open: c.fails >= BREAKER_FAILS };
  return out;
}

export function resetBreakers() {
  circuits.clear();
}
