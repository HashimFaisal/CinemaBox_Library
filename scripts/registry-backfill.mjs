// Links CinemaBox titles in the identity registry before they are opened.
// Each mode alternates series and movies in bounded batches so one large type
// cannot consume the complete run budget before the other type gets a turn.
import fs from "node:fs";
import { runBackfill } from "./backfill-scheduler.mjs";

if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, "linked=0\n");
const base = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/$/, "");
const token = process.env.CBX_ADMIN_TOKEN;
const budget = Number(process.env.CBX_BACKFILL_BUDGET) || 600;
const modes = (process.env.CBX_BACKFILL_MODES || "recent,home,popular,full").split(",").map((m) => m.trim()).filter(Boolean);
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

async function step(type, mode, limit) {
  const qs = new URLSearchParams({ type, mode, scan: "200", max: String(limit) });
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${base}/_cbx/registry/backfill.json?${qs}`, { headers: { "X-CBX-Admin": token } }).catch(() => null);
    if (res?.ok) return res.json();
    console.log(`  ${type}/${mode}: HTTP ${res?.status ?? "error"}, retrying`);
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
  return null;
}

const total = await runBackfill({
  modes, budget, deadline, step,
  log: (message) => console.log(message),
});
console.log(JSON.stringify({ total }, null, 2));
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, "linked=" + total.linked + "\n");
  fs.appendFileSync(process.env.GITHUB_OUTPUT, "none=" + total.none + "\n");
  fs.appendFileSync(process.env.GITHUB_OUTPUT, "error=" + total.error + "\n");
}
