// Imports the KV identity keys of 3.0.0 into the D1 identity registry of a
// deployed addon (/_cbx/registry/migrate.json), step by step, then prints the
// registry summary. Usage:
//   CBX_BASE=https://cinemabox-library.pages.dev CBX_ADMIN_TOKEN=... node scripts/migrate-registry.mjs
const base = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/$/, "");
const token = process.env.CBX_ADMIN_TOKEN;
const limit = Number(process.env.CBX_MIGRATE_LIMIT) || 200;
if (!token) {
  console.error("CBX_ADMIN_TOKEN is required");
  process.exit(1);
}

const status = async () => (await fetch(`${base}/_cbx/registry/status.json`)).json();
const before = await status();
if (before.backend !== "d1") {
  console.error(`registry backend is "${before.backend}", not d1: bind D1 first (deploy workflow)`);
  process.exit(1);
}

let step = { phase: "claims", cursor: null };
let total = { read: 0, imported: 0, steps: 0 };
while (step) {
  const qs = new URLSearchParams({ phase: step.phase, limit: String(limit), ...(step.cursor ? { cursor: step.cursor } : {}) });
  let res;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await fetch(`${base}/_cbx/registry/migrate.json?${qs}`, { headers: { "X-CBX-Admin": token } });
    if (res.ok) break;
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  if (!res.ok) {
    console.error(`step failed: HTTP ${res.status} ${await res.text()}`);
    process.exit(1);
  }
  const r = await res.json();
  total = { read: total.read + r.read, imported: total.imported + r.imported, steps: total.steps + 1 };
  console.log(`${r.phase}: read ${r.read}, imported ${r.imported}${r.done ? " (done)" : ""}`);
  step = r.next;
}
console.log(JSON.stringify({ total, registry: await status() }, null, 2));
