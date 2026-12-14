// Live search latency benchmark against the deployed Nuvio addon.
// Compares unique-URL requests (to reduce edge-cache reuse) with repeated identical
// requests (warm-cache behavior). Unique URLs do not guarantee an origin-cold cache.
const BASE = (process.env.ADDON_URL || "https://cinemabox-library.pages.dev").replace(/\/+$/, "");
const samples = [
  ["movie", "cbx-search-movies", "The Godfather"],
  ["movie", "cbx-search-movies", "Interstellar"],
  ["series", "cbx-search-series", "The Sopranos"],
  ["movie", "cbx-trending", "Oppenheimer"],
  ["movie", "cbx-world-movie-horror", "It"],
  ["series", "cbx-world-series-scifi", "Stranger Things"],
];
const rounds = Math.max(1, Math.min(20, Number(process.env.SEARCH_BENCH_ROUNDS || 10)));
const results = [];
async function measure(type, catalog, query, mode, round, url) {
  const started = performance.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(35000) });
    const body = await response.json().catch(() => null);
    const row = {
      mode, round, type, catalog, query,
      ms: Math.round(performance.now() - started),
      status: response.status,
      results: body?.metas?.length ?? 0,
      cacheStatus: response.headers.get("cf-cache-status") || "",
      cacheControl: response.headers.get("cache-control") || "",
    };
    results.push(row);
  } catch (error) {
    results.push({
      mode, round, type, catalog, query,
      ms: Math.round(performance.now() - started),
      status: 0, results: 0, error: error.name,
    });
  }
}
for (const [type, catalog, query] of samples) {
  const path = `${BASE}/catalog/${type}/${catalog}/search=${encodeURIComponent(query)}.json`;
  for (let round = 1; round <= rounds; round++) {
    await measure(type, catalog, query, "unique-key", round, `${path}?bench=unique-${round}-${Date.now()}`);
  }
  const warmUrl = `${path}?bench=warm-repeat`;
  await fetch(warmUrl, { signal: AbortSignal.timeout(35000) }).catch(() => {});
  for (let round = 1; round <= rounds; round++) {
    await measure(type, catalog, query, "warm-repeat", round, warmUrl);
  }
}
for (const row of results) console.log(JSON.stringify(row));
function percentile(sorted, p) {
  return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] : 0;
}
for (const mode of ["unique-key", "warm-repeat"]) {
  for (const group of ["dedicated search", "home row search"]) {
    const rows = results.filter((r) => r.mode === mode &&
      (group === "dedicated search" ? r.catalog.startsWith("cbx-search-") : !r.catalog.startsWith("cbx-search-")));
    const times = rows.map((r) => r.ms).sort((a, b) => a - b);
    const ok = rows.filter((r) => r.status === 200);
    const counts = [...new Set(ok.map((r) => r.results))].sort((a, b) => a - b);
    console.log(`SUMMARY mode=${mode} group=${group}: p50=${percentile(times, 0.50)}ms p95=${percentile(times, 0.95)}ms max=${times.at(-1) || 0}ms min=${times[0] || 0}ms samples=${rows.length} successful=${ok.length} result-counts=${counts.join(",")}`);
  }
}


// Simulate Nuvio's search screen: it requests every catalog that advertises
// a search extra at once. The single-catalog samples above cannot expose
// contention or a slow row holding up the screen.
async function screenFanout(mode, round, query = "The") {
  const manifestResponse = await fetch(`${BASE}/manifest.json`, { signal: AbortSignal.timeout(35000) });
  if (!manifestResponse.ok) throw new Error(`manifest HTTP ${manifestResponse.status}`);
  const manifest = await manifestResponse.json();
  const catalogs = (manifest.catalogs || []).filter((c) =>
    Array.isArray(c.extra) && c.extra.some((e) => e.name === "search"),
  );
  const suffix = mode === "unique-key" ? `screen-${round}-${Date.now()}` : "screen-warm";
  const started = performance.now();
  const rows = await Promise.all(catalogs.map(async (c) => {
    const path = `${BASE}/catalog/${c.type}/${c.id}/search=${encodeURIComponent(query)}.json`;
    const t = performance.now();
    try {
      const response = await fetch(`${path}?bench=${suffix}`, { signal: AbortSignal.timeout(35000) });
      const body = await response.json().catch(() => null);
      return { catalog: c.id, ms: Math.round(performance.now() - t), status: response.status, results: body?.metas?.length ?? 0 };
    } catch (error) {
      return { catalog: c.id, ms: Math.round(performance.now() - t), status: 0, results: 0, error: error.name };
    }
  }));
  const elapsed = Math.round(performance.now() - started);
  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  const failed = rows.filter((r) => r.status !== 200);
  const slowest = [...rows].sort((a, b) => b.ms - a.ms).slice(0, 5);
  console.log(JSON.stringify({
    mode, group: "full Nuvio search-screen fanout", round, query,
    catalogs: rows.length, elapsed, p50: percentile(times, 0.50),
    p95: percentile(times, 0.95), max: times.at(-1) || 0,
    failed: failed.length, slowest,
  }));
}
const screenRounds = Math.max(1, Math.min(10, Number(process.env.SEARCH_SCREEN_ROUNDS || 5)));
for (let round = 1; round <= screenRounds; round++) await screenFanout("unique-key", round);
await screenFanout("warm-repeat", 0);
for (let round = 1; round <= screenRounds; round++) await screenFanout("warm-repeat", round);
