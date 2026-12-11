// Daily request quota and saver mode (3.11.0).
//
// The Workers Free plan allows 100,000 Worker requests a day (Pages Functions
// included, static files excluded), reset at midnight UTC. When the quota runs
// out the addon stops answering until the next day. The day's usage is read
// from the Cloudflare GraphQL Analytics API by .github/workflows/quota.yml
// (scripts/quota.mjs) and stored in registry_state under "quota"; the Worker
// never calls the analytics API itself.
//
// Saver mode, from QUOTA.saverAt of the day's quota: work that only prepares
// the *next* answer is held back so the remaining requests serve users:
//   - catalog refresh-ahead (worker.js) is skipped: the copy is rebuilt when
//     it actually expires, not before;
//   - a stored title page that is complete but due for a refresh is answered
//     as it is, without the background rebuild (rebuilt again the next day).
// Answers themselves never change: a missing page is still built.
import { QUOTA } from "./config.js";

export const QUOTA_KEY = "quota";

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// Stored value -> { used, limit, day, at } or null when unusable.
export function parseQuota(raw) {
  if (!raw) return null;
  let v = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const used = Number(v?.used);
  const limit = Number(v?.limit) || QUOTA.daily;
  const at = Number(v?.at);
  if (!Number.isFinite(used) || used < 0 || !Number.isFinite(at) || at <= 0) return null;
  return { used, limit, day: typeof v.day === "string" ? v.day : dayOf(at), at };
}

// Reading of the current UTC day, not older than QUOTA.staleMs, else null.
export function currentQuota(raw, now = Date.now()) {
  const q = parseQuota(raw);
  if (!q || q.day !== dayOf(now) || now - q.at > QUOTA.staleMs) return null;
  const share = q.limit > 0 ? q.used / q.limit : 0;
  return { ...q, share, saver: share >= QUOTA.saverAt };
}

// Summary for /_cbx/registry/quota.json and the status page.
export function quotaSummary(raw, now = Date.now()) {
  const q = currentQuota(raw, now);
  const resetsIn = Math.ceil((Date.parse(`${dayOf(now)}T00:00:00Z`) + 86400e3 - now) / 1000);
  if (!q) return { known: false, saver: false, limit: QUOTA.daily, saverAt: QUOTA.saverAt, resetsIn };
  return {
    known: true,
    used: q.used,
    limit: q.limit,
    share: Math.round(q.share * 1000) / 1000,
    saver: q.saver,
    saverAt: QUOTA.saverAt,
    day: q.day,
    at: new Date(q.at).toISOString(),
    resetsIn,
  };
}

// Value written by the workflow (admin only).
export function quotaRecord({ used, limit = QUOTA.daily, now = Date.now() }) {
  const n = Number(used);
  if (!Number.isFinite(n) || n < 0) return null;
  const l = Number(limit) > 0 ? Number(limit) : QUOTA.daily;
  return { used: Math.round(n), limit: Math.round(l), day: dayOf(now), at: now };
}

// Per-isolate memo of the stored reading: one D1 read per QUOTA.memoMs at
// most, shared by every request of the isolate. read() returns the raw value.
export function createQuotaGate(read, { memoMs = QUOTA.memoMs, clock = () => Date.now() } = {}) {
  let raw = null;
  let until = 0;
  let pending = null;
  const refresh = () => {
    if (!pending) {
      pending = Promise.resolve()
        .then(read)
        .then((v) => {
          raw = v ?? null;
        })
        .catch(() => {})
        .finally(() => {
          until = clock() + memoMs;
          pending = null;
        });
    }
    return pending;
  };
  return {
    async state() {
      if (clock() >= until) await refresh();
      return currentQuota(raw, clock());
    },
    async saver() {
      return Boolean((await this.state())?.saver);
    },
    // After the workflow wrote a new reading through this isolate.
    set(value) {
      raw = value;
      until = clock() + memoMs;
    },
  };
}
