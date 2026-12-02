// Fills the global meta store (D1, src/metastore.js) before titles are opened,
// so a title page opens at once in every data center, CinemaBox only being
// asked to refresh it afterwards. Same order as the registry backfill: newest
// titles, home rows, most viewed, then the whole library from a saved cursor.
// Only titles whose page is missing or due for a refresh are built.
import { runBackfill } from "./backfill-scheduler.mjs";

const base = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/$/, "");
const token = process.env.CBX_ADMIN_TOKEN;
const budget = Number(process.env.CBX_META_BUDGET) || 600;
const modes = (process.env.CBX_META_MODES || "recent,home,popular,full").split(",").map((m) => m.trim()).filter(Boolean);
const deadline = Date.now() + (Number(process.env.CBX_META_MINUTES) || 20) * 60e3;
if (!token) {
  console.log("CBX_ADMIN_TOKEN is not set: nothing to do");
  process.exit(0);
}

const status = await (await fetch(`${base}/_cbx/registry/metastatus.json`).catch(() => null))?.json().catch(() => null);
if (!status?.metaStore) {
  console.log("the meta store is not available (D1 not bound or not migrated): nothing to do");
  process.exit(0);
}
console.log(`meta store before: ${JSON.stringify(status.metaStore)}`);

async function step(type, mode, limit) {
  const qs = new URLSearchParams({ type, mode, scan: "200", max: String(limit) });
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${base}/_cbx/registry/metasync.json?${qs}`, { headers: { "X-CBX-Admin": token } }).catch(() => null);
    if (res?.ok) return res.json();
    console.log(`  ${type}/${mode}: HTTP ${res?.status ?? "error"}, retrying`);
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
  return null;
}

const total = await runBackfill({ modes, budget, deadline, step, log: (message) => console.log(message.replace(/\blinked\b/, "built")) });
console.log(JSON.stringify({ built: total.linked, gone: total.none, error: total.error, scanned: total.scanned, steps: total.steps }, null, 2));
const upkeep = await fetch(`${base}/_cbx/registry/metaupkeep.json`, { headers: { "X-CBX-Admin": token } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
console.log(`upkeep: ${JSON.stringify(upkeep)}`);
const after = await (await fetch(`${base}/_cbx/registry/metastatus.json`).catch(() => null))?.json().catch(() => null);
console.log(`meta store after: ${JSON.stringify(after?.metaStore ?? null)}`);
