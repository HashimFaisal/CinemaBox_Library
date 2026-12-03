// Live search latency benchmark against the deployed Nuvio addon.
// Run: ADDON_URL=https://cinemabox-library.pages.dev node scripts/search-benchmark.mjs
const BASE = (process.env.ADDON_URL || "https://cinemabox-library.pages.dev").replace(/\/+$/, "");
const samples = [
  ["movie", "cbx-search-movies", "The Godfather"],
  ["movie", "cbx-search-movies", "Interstellar"],
  ["series", "cbx-search-series", "The Sopranos"],
  ["movie", "cbx-trending", "Oppenheimer"],
  ["movie", "cbx-popular-horror", "It"],
  ["series", "cbx-series-horror", "Stranger Things"],
];
const rounds = Number(process.env.SEARCH_BENCH_ROUNDS || 2);
const results = [];
for (let round = 1; round <= rounds; round++) {
  for (const [type, catalog, query] of samples) {
    const url = `${BASE}/catalog/${type}/${catalog}/search=${encodeURIComponent(query)}.json?bench=${round}`;
    const started = performance.now();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(35000) });
      const body = await response.json().catch(() => null);
      results.push({
        round, type, catalog, query, ms: Math.round(performance.now() - started),
        status: response.status, results: body?.metas?.length ?? 0,
        cache: response.headers.get("cf-cache-status") || response.headers.get("cache-control") || "",
      });
    } catch (error) {
      results.push({ round, type, catalog, query, ms: Math.round(performance.now() - started), status: 0, results: 0, error: error.name });
    }
  }
}
for (const row of results) console.log(JSON.stringify(row));
for (const group of ["dedicated search", "home row search"]) {
  const rows = results.filter((r) => group === "dedicated search" ? r.catalog.startsWith("cbx-search-") : !r.catalog.startsWith("cbx-search-"));
  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  const median = times.length ? times[Math.floor(times.length / 2)] : 0;
  const max = times.length ? Math.max(...times) : 0;
  console.log(`SUMMARY ${group}: median=${median}ms max=${max}ms samples=${times.length}`);
}
