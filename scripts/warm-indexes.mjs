// Prepares every catalog index after a deploy (deploy.yml), and copies each
// complete build to the global copy in D1 (src/ixglobal.js), so the first
// visit of a row in any data center reads the index instead of building it.
// Usage: CBX_BASE=https://cinemabox-library.pages.dev node scripts/warm-indexes.mjs
const base = (process.env.CBX_BASE || "https://cinemabox-library.pages.dev").replace(/\/$/, "");
const expected = process.env.CBX_EXPECT_VERSION || null;
const concurrency = Number(process.env.CBX_WARM_CONCURRENCY) || 3;
const deadline = Date.now() + (Number(process.env.CBX_WARM_MINUTES) || 15) * 60e3;

const getJson = async (path, timeoutMs = 120000) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}${path}`, { signal: ctl.signal, headers: { Accept: "application/json" } });
    return res.ok ? await res.json() : { error: `http_${res.status}` };
  } catch (err) {
    return { error: String(err?.name || err) };
  } finally {
    clearTimeout(timer);
  }
};

// Wait until the new deployment answers.
let info = null;
for (let i = 0; i < 20; i++) {
  info = await getJson("/_cbx/ixlist.json", 30000);
  if (Array.isArray(info?.lists) && (!expected || info.version === expected)) break;
  info = null;
  await new Promise((r) => setTimeout(r, 15000));
}
if (!info) {
  console.log(`warm-up: ${base} did not answer with version ${expected || "(any)"}; skipped`);
  process.exit(0);
}
console.log(`warm-up: ${info.lists.length} lists, version ${info.version}, global copy ${info.global ? "on" : "off (no D1)"}`);

const summary = { ready: 0, built: 0, published: 0, failed: 0 };
const queue = [...info.lists];
async function worker() {
  while (queue.length && Date.now() < deadline) {
    const { type, key } = queue.shift();
    const t0 = Date.now();
    let body = null;
    for (let attempt = 0; attempt < 3 && !body?.head; attempt++) body = await getJson(`/_cbx/index/${type}/${key}.json?publish=1`);
    const ms = Date.now() - t0;
    if (!body?.head) {
      summary.failed++;
      console.log(`  ${type}/${key}: ${body?.error || "no index"}`);
      continue;
    }
    if (ms > 5000) summary.built++;
    else summary.ready++;
    if (body.published) summary.published++;
    console.log(`  ${type}/${key}: ${body.head.count} titles${body.head.complete ? "" : " (partial)"}, ${ms} ms${body.published ? ", global" : ""}`);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
if (queue.length) console.log(`warm-up: time is up, ${queue.length} lists left (built on first visit)`);
console.log(JSON.stringify(summary));

// Then the first page of every home row and the details of its first titles
// (what most visits open first): their answers are cached at the edge.
// Own time budget: it runs even when the indexes used all of theirs.
const metaCount = Number(process.env.CBX_WARM_META) || 10;
const homeDeadline = Date.now() + (Number(process.env.CBX_WARM_HOME_MINUTES) || 6) * 60e3;
const manifest = await getJson("/manifest.json", 30000);
const rows = await getJson("/_cbx/homerows.json", 30000);
const homeIds = new Set((rows?.rows || []).map((r) => `cbx-${r.id}`));
const homes = (manifest?.catalogs || []).filter((c) => homeIds.has(c.id));
const metas = { rows: 0, metas: 0, failed: 0 };
const jobs = [...homes];
async function homeWorker() {
  while (jobs.length && Date.now() < homeDeadline) {
    const c = jobs.shift();
    const page = await getJson(`/catalog/${c.type}/${c.id}.json`);
    if (!Array.isArray(page?.metas)) {
      metas.failed++;
      continue;
    }
    metas.rows++;
    for (const m of page.metas.slice(0, metaCount)) {
      if (Date.now() >= homeDeadline) break;
      const got = await getJson(`/meta/${m.type}/${encodeURIComponent(m.id)}.json`, 60000);
      if (got?.meta) metas.metas++;
      else metas.failed++;
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, homeWorker));
console.log(`home warm-up: ${JSON.stringify(metas)}`);
