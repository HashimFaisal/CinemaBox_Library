// Builds public/an/ (src/anime.js) from Fribb/anime-lists, once a day in deploy.yml.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AN_SHARDS, animeEntry } from "../src/anime.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "an");
const TMP = path.join(ROOT, "public", ".an-new");
const URL_LIST = "https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json";

export function buildAnimeShards(list) {
  const shards = Array.from({ length: AN_SHARDS }, () => ({}));
  let rows = 0;
  for (const e of Array.isArray(list) ? list : []) {
    const got = animeEntry(e);
    if (!got) continue;
    const [key, ids] = got;
    const n = Number(key.split(":")[1]) % AN_SHARDS;
    if (shards[n][key]) continue; // first entry (the show's first season) wins
    shards[n][key] = ids;
    rows++;
  }
  return { shards, rows };
}

async function main() {
  const file = process.argv[2];
  const list = file ? JSON.parse(fs.readFileSync(file, "utf8")) : await (await fetch(URL_LIST)).json();
  const { shards, rows } = buildAnimeShards(list);
  if (rows < 1000) throw new Error(`anime list looks truncated (${rows})`);
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  shards.forEach((s, n) => fs.writeFileSync(path.join(TMP, `${n}.json`), JSON.stringify(s)));
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.renameSync(TMP, OUT);
  console.log(`anime ids: ${rows} titles in ${AN_SHARDS} shards`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.warn(`anime ids skipped: ${e.message}`);
    fs.rmSync(TMP, { recursive: true, force: true });
  });
}
