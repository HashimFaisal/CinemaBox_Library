// Builds public/imr/ from IMDb's official ratings dataset (src/imdbdata.js).
// Run in the deploy workflow; the files ship as static assets.
//   node scripts/build-ratings.mjs [--file title.ratings.tsv.gz] [--out public/imr]
import { createReadStream, mkdirSync, rmSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { createGunzip } from "node:zlib";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { IMR_MIN_VOTES, IMR_SHARDS, imrShard, parseRatingLine } from "../src/imdbdata.js";

const URL_TSV = "https://datasets.imdbws.com/title.ratings.tsv.gz";
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const out = arg("--out") || "public/imr";
const file = arg("--file");

export async function buildShards(lines, minVotes = IMR_MIN_VOTES) {
  const shards = Array.from({ length: IMR_SHARDS }, () => ({}));
  let rows = 0;
  for await (const line of lines) {
    const row = parseRatingLine(line, minVotes);
    if (!row) continue;
    shards[imrShard(row[0])][row[0]] = [row[1], row[2]];
    rows++;
  }
  return { shards, rows };
}

async function source() {
  if (file) return createReadStream(file);
  const res = await fetch(URL_TSV, { headers: { "User-Agent": "CinemaBox-Library ratings build" } });
  if (!res.ok || !res.body) throw new Error(`IMDb dataset: HTTP ${res.status}`);
  return Readable.fromWeb(res.body);
}

async function main() {
  const lines = createInterface({ input: (await source()).pipe(createGunzip()), crlfDelay: Infinity });
  const { shards, rows } = await buildShards(lines);
  if (rows < 100000) throw new Error(`IMDb dataset looks truncated (${rows} rows)`);
  const tmp = `${out}.new`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  shards.forEach((s, n) => writeFileSync(`${tmp}/${n}.json`, JSON.stringify(s)));
  writeFileSync(`${tmp}/info.json`, JSON.stringify({ day: new Date().toISOString().slice(0, 10), rows, minVotes: IMR_MIN_VOTES, shards: IMR_SHARDS }));
  if (existsSync(out)) rmSync(out, { recursive: true, force: true });
  renameSync(tmp, out);
  console.log(`IMDb ratings: ${rows} titles with ${IMR_MIN_VOTES}+ votes in ${IMR_SHARDS} shards -> ${out}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    // A failed download must not fail the deploy: pages fall back to OMDb / Cinemeta.
    console.warn(`IMDb ratings skipped: ${e.message}`);
  });
}
