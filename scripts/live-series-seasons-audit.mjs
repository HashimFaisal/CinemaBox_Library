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

const requests = [
  ["dynamic_17950", "/shows/shows/dynamic/17950"],
  ["player_6138", "/shows/seasons/player/6138"],
  ["player_6139", "/shows/seasons/player/6139"],
  ["search_dabour_RAW", "/search?q=" + encodeURIComponent("الدبور")]
];

const startedAt = new Date().toISOString();
const responses = await Promise.all(requests.map(async ([name, path]) => {
  const response = await fetch(base + path, {
    headers,
    signal: AbortSignal.timeout(20000)
  });
  const raw = await response.text();
  let parsed;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  return {
    name,
    url: base + path,
    status: response.status,
    contentType: response.headers.get("content-type"),
    rawBody: parsed === null ? raw : parsed
  };
}));

const report = {
  startedAt,
  completedAt: new Date().toISOString(),
  host: base,
  note: "Four raw upstream responses captured in one run; no type filtering or field projection.",
  responses
};

await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/cinemabox-dabour-raw-diagnostic.json",
  JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
