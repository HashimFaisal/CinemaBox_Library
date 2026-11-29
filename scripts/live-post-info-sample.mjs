import { mkdir, writeFile } from "node:fs/promises";

const base = "https://pucinema.albox.co/api/v4";
const headers = {
  accept: "application/json",
  "accept-language": "ar",
  "user-agent": "CinemaBox-Library/0.1",
  "device-id": "cinemabox-library",
  "device-model": "Android",
  "device-os-version": "16",
  "device-store": "googleplay",
  "app-version": "4.6.12",
  "x-hide-sensitive-content": "true",
  "x-local-before": "false"
};
async function getJson(url) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  const text = await response.text();
  let payload = null;
  try { payload = JSON.parse(text); } catch (_) {}
  return { status: response.status, payload };
}
const categories = [
  { id: "18", type: "movie" },
  { id: "20", type: "series" }
];
const results = [];
for (const category of categories) {
  try {
    const page = await getJson(base + "/categories/" + category.id +
      "/shows/more?page_size=5&page_number=1");
    const rows = Array.isArray(page.payload?.results) ? page.payload.results : [];
    const details = await Promise.all(rows.slice(0, 3).map(async item => {
      const response = await getJson(base + "/shows/shows/dynamic/" + encodeURIComponent(item.id));
      const info = response.payload?.post_info || null;
      return {
        sourceId: String(item.id),
        cardTitle: item.title || item.name || null,
        detailStatus: response.status,
        detailTitle: info?.title || null,
        releaseDate: info?.release_date ?? info?.releaseDate ?? null,
        ratingValue: info?.rating?.value ?? null,
        ratingAge: info?.rating?.age ?? null,
        ratingSources: Array.isArray(info?.rating?.sources)
          ? info.rating.sources.map(source => ({
              title: source?.title || source?.name || null,
              value: source?.value ?? source?.rating ?? null
            })) : [],
        detailKeys: info ? Object.keys(info) : []
      };
    }));
    results.push({ type: category.type, categoryId: category.id, pageStatus: page.status,
      rowCount: rows.length, details });
  } catch (error) {
    results.push({ type: category.type, categoryId: category.id, error: String(error?.message || error) });
  }
}
const report = {
  checkedAt: new Date().toISOString(),
  purpose: "Read-only sample of real movie and series post_info metadata fields; no playback URLs are requested or stored.",
  results
};
await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/cinemabox-post-info-sample.json", JSON.stringify(report, null, 2) + "\n");
console.log("POST_INFO_SAMPLE=" + JSON.stringify(report));
