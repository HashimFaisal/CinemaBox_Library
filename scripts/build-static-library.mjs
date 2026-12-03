import { mkdir, writeFile } from "node:fs/promises";
import { createClient } from "../src/cinemabox.js";
import { withTransientRetry } from "./retry-transient.mjs";
import { buildVideos, extractSeasons, toCatalogItems, toMeta } from "../src/mappers.js";

const OUT = new URL("../static-library/", import.meta.url);
const PAGE_SIZE = Math.max(5, Math.min(50, Number(process.env.STATIC_PAGE_SIZE) || 30));
const CONCURRENCY = 3;
const client = createClient({ budget: 5000, timeoutMs: 20000 });

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

async function saveJson(path, value) {
  const url = new URL(path, OUT);
  await mkdir(new URL(".", url), { recursive: true });
  await writeFile(url, `${JSON.stringify(value)}\n`);
}

async function list(type) {
  const data = await client.search({ type: type === "movie" ? "MOVIE" : "SERIES", sort: "release_date", page: 1, pageSize: PAGE_SIZE });
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows.filter((row) => String(row?.type || "").toUpperCase() === (type === "movie" ? "MOVIE" : "SERIES"));
}

async function metadata(type, row) {
  const id = Number(row?.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`invalid_${type}_id`);
  const details = await withTransientRetry(() => client.details(id));
  if (!details?.post_info || Number(details.post_info.id) !== id) throw new Error(`invalid_details_${id}`);
  let videos = [];
  let seasons = [];
  if (type === "series") {
    seasons = extractSeasons(details);
    const seasonPayloads = await mapLimit(seasons, 2, async (season) => {
      const payload = await withTransientRetry(() => client.seasonPlayer(season.id));
      return { season, episodes: Array.isArray(payload?.episodes) ? payload.episodes : [] };
    });
    videos = buildVideos(`cbx_${id}`, seasonPayloads);
    if (seasons.length && !videos.length) throw new Error(`series_has_seasons_but_no_episodes_${id}`);
  }
  const meta = toMeta(details, type, videos, seasons);
  if (!meta || meta.id !== `cbx_${id}`) throw new Error(`meta_mapping_failed_${id}`);
  return meta;
}

const manifest = {
  id: "tv.hashimfaisal.cinemabox.library.static",
  version: "0.1.0",
  name: "CinemaBox Library (Static Preview)",
  description: "نسخة تجريبية ثابتة من مكتبة CinemaBox. القوائم والبيانات تُحدّث عبر GitHub Actions.",
  types: ["movie", "series"],
  idPrefixes: ["cbx_"],
  resources: ["catalog", { name: "meta", types: ["movie", "series"], idPrefixes: ["cbx_"] }],
  catalogs: [
    { type: "movie", id: "static-latest-movies", name: "أحدث الأفلام" },
    { type: "series", id: "static-latest-series", name: "أحدث المسلسلات" },
  ],
  behaviorHints: { configurable: false, configurationRequired: false },
};

await saveJson("manifest.json", manifest);
const summary = { generatedAt: new Date().toISOString(), pageSize: PAGE_SIZE, catalogs: {}, metadata: { movie: 0, series: 0 }, errors: [] };
for (const type of ["movie", "series"]) {
  const rows = await list(type);
  const metas = toCatalogItems(rows);
  await saveJson(`catalog/${type}/static-latest-${type === "movie" ? "movies" : "series"}.json`, { metas });
  summary.catalogs[type] = metas.length;
  const mapped = await mapLimit(rows, CONCURRENCY, async (row) => {
    try {
      const meta = await metadata(type, row);
      await saveJson(`meta/${type}/${meta.id}.json`, { meta });
      summary.metadata[type]++;
      return null;
    } catch (error) {
      return { id: row?.id ?? null, error: String(error?.message || error) };
    }
  });
  summary.errors.push(...mapped.filter(Boolean));
}
await saveJson("sync-manifest.json", summary);
console.log(JSON.stringify(summary, null, 2));
if (summary.catalogs.movie === 0 || summary.catalogs.series === 0) throw new Error("one_or_more_catalogs_empty");
if (summary.metadata.movie === 0 || summary.metadata.series === 0) throw new Error("one_or_more_metadata_types_empty");
const totalCatalogItems = summary.catalogs.movie + summary.catalogs.series;
// The snapshot contains both movies and series; measure failures against all requested metadata.
if (summary.errors.length > Math.ceil(totalCatalogItems * 0.2)) throw new Error(`too_many_metadata_errors:${summary.errors.length}/${totalCatalogItems}`);