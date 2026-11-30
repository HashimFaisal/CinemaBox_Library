import { mkdir, writeFile } from "node:fs/promises";

const base = "https://pucinema.albox.co/api/v4";
const origin = new URL(base).origin;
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
  "x-local-before": "false",
  referer: origin + "/",
  origin
};

async function get(path) {
  const response = await fetch(base + path, {
    headers,
    signal: AbortSignal.timeout(20000)
  });
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch (_) {}
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    json,
    raw: json === null ? raw : null
  };
}

const paths = [
  "/shows/shows/dynamic/17950",
  "/shows/shows/dynamic/6139",
  "/shows/seasons/player/6138",
  "/shows/seasons/player/6139"
];
const [d17950, d6139, p6138, p6139] = await Promise.all(paths.map(get));

const report = {
  generatedAt: new Date().toISOString(),
  base,
  requests: Object.fromEntries(paths.map((path, i) => [
    path, [d17950, d6139, p6138, p6139][i]
  ])),
  dynamic_17950_FULL: d17950.json,
  dynamic_6139: d6139.json,
  player_6138_firstEpisode_FULL: p6138.json?.episodes?.[0] ?? null,
  player_6139_firstEpisode_FULL: p6139.json?.episodes?.[0] ?? null,
  player_6139_lastEpisode_FULL: p6139.json?.episodes?.at(-1) ?? null
};

await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/cinemabox-final-season-link-audit.json",
  JSON.stringify(report, null, 2) + "\n");

console.log(JSON.stringify({
  generatedAt: report.generatedAt,
  dynamic17950: {
    status: d17950.status,
    post_info: d17950.json?.post_info ?? d17950.json?.data?.post_info ?? null,
    sections: d17950.json?.sections ?? d17950.json?.data?.sections ?? null
  },
  dynamic6139: {
    status: d6139.status,
    post_info: d6139.json?.post_info ?? d6139.json?.data?.post_info ?? null,
    payloadKeys: d6139.json && typeof d6139.json === "object" ? Object.keys(d6139.json) : null
  },
  player6138: {
    status: p6138.status,
    episodeCount: p6138.json?.episodes?.length ?? null,
    firstEpisode: p6138.json?.episodes?.[0] ?? null
  },
  player6139: {
    status: p6139.status,
    episodeCount: p6139.json?.episodes?.length ?? null,
    firstEpisode: p6139.json?.episodes?.[0] ?? null,
    lastEpisode: p6139.json?.episodes?.at(-1) ?? null
  }
}, null, 2));
