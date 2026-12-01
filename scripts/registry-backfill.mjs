// Links CinemaBox titles in the identity registry before they are opened
// (/_cbx/registry/backfill.json of a deployed addon, src/backfill.js):
//   1. the newest movies and series (mode recent), every run;
//   2. the most viewed titles (mode popular, trending and popular rows), then
//      the whole library (mode full), from their saved cursors, until the
//      budget of this run is used.
// Usage:
//   CBX_BASE=https://cinemabox-library.pages.dev CBX_ADMIN_TOKEN=... node scripts/registry-backfill.mjs
// Options (environment):
//   CBX_BACKFILL_BUDGET   titles linked per run (default 400; D1 free plan
//                         allows ~100k rows written a day, a link writes ~12)
//   CBX_BACKFILL_MODES    "recent,popular,full" (default) or some of them
//   CBX_BACKFILL_MINUTES  time limit of a run (default 20)
const base = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/$/, "");
const token = process.env.CBX_ADMIN_TOKEN;
const budget = Number(process.env.CBX_BACKFILL_BUDGET) || 400;
const modes = (process.env.CBX_BACKFILL_MODES || "recent,popular,full").split(",").map((m) => m.trim()).filter(Boolean);
const deadline = Date.now() + (Number(process.env.CBX_BACKFILL_MINUTES) || 20) * 60e3;
if (!token) {
  console.log("CBX_ADMIN_TOKEN is not set: nothing to do");
  process.exit(0);
}

const status = await (await fetch(`${base}/_cbx/registry/status.json`)).json().catch(() => ({}));
if (status.backend !== "d1") {
  console.log(`registry backend is "${status.backend}", not d1: nothing to do (bind D1 with the deploy workflow first)`);
  process.exit(0);
}

async function step(type, mode) {
  const qs = new URLSearchParams({ type, mode, scan: "200", max: "20" });
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${base}/_cbx/registry/backfill.json?${qs}`, { headers: { "X-CBX-Admin": token } }).catch(() => null);
    if (res?.ok) return res.json();
    console.log(`  ${type}/${mode}: HTTP ${res?.status ?? "error"}, retrying`);
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
  return null;
}

const total = { linked: 0, none: 0, error: 0, scanned: 0, steps: 0 };
const used = () => total.linked + total.none + total.error;
for (const mode of modes) {
  for (const type of ["series", "movie"]) {
    // recent: one step per type (the newest titles); full: until the budget
    // of this run, the time limit, or the end of the list.
    let failures = 0;
    for (let n = 0; used() < budget && Date.now() < deadline; n++) {
      const r = await step(type, mode);
      if (!r) {
        console.log(`  ${type}/${mode}: unavailable, next type`);
        break;
      }
      total.steps++;
      total.scanned += r.scanned;
      for (const k of ["linked", "none", "error"]) total[k] += r[k];
      const done = r.linked + r.none + r.error;
      console.log(`${type}/${mode} [${r.from}-${r.from + r.scanned}/${r.count}] linked ${r.linked}, none ${r.none}, error ${r.error}${r.pending ? `, pending ${r.pending}` : ""}${r.wrapped ? " (end of list)" : ""}`);
      for (const t of r.titles.filter((t) => t.status === "linked")) console.log(`    cbx_${t.id} -> ${t.imdb || "tmdb only"} (${t.why})`);
      failures = done && r.error > done / 2 ? failures + 1 : 0;
      if (failures >= 2) {
        console.log(`  ${type}/${mode}: too many errors (CinemaBox or TMDB unavailable?), stopping this type`);
        break;
      }
      if (mode === "recent" && !r.pending) break;
      if (r.wrapped) break;
    }
  }
}
console.log(JSON.stringify({ total }, null, 2));
