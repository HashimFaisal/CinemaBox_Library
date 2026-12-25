const base = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/$/, "");
const token = process.env.CBX_ADMIN_TOKEN;
if (!token) throw new Error("CBX_ADMIN_TOKEN is required");
let totals = { scanned: 0, copied: 0, skipped: 0, failed: 0, batches: 0 };
// 40 bounded batches × 250 rows = up to 10,000 D1 rows per workflow run.
// Each batch remains independently resumable; no large D1/R2 request is made.
for (let i = 0; i < 40; i++) {
  const response = await fetch(`${base}/_cbx/cards/migrate.json?limit=250`, {
    headers: { "X-CBX-Admin": token, "Accept": "application/json" },
    signal: AbortSignal.timeout(55000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Migration endpoint ${response.status}: ${JSON.stringify(body)}`);
  for (const k of ["scanned", "copied", "skipped", "failed"]) totals[k] += Number(body[k] || 0);
  totals.batches++;
  console.log(JSON.stringify({ batch: totals.batches, ...body }));
  if (body.completed || body.done) break;
  if (body.failed > 0) throw new Error("Batch had failed objects; cursor retained for retry.");
}
console.log("R2 migration run:", JSON.stringify(totals));
