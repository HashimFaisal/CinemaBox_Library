// Builds public/an/ (src/anime.js) from Fribb/anime-lists, once a day in deploy.yml.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AN_SHARDS, animeEntry, fillerEntry } from "../src/anime.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "an");
const TMP = path.join(ROOT, "public", ".an-new");
const URL_LIST = "https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json";
// Filler episodes (animefillerlist.com, rebuilt weekly), keyed by MyAnimeList id.
const URL_FILLERS = "https://github.com/cedya77/anime-offline-database/releases/download/fillers/fillers.json";

export function buildFillers(body) {
  const out = {};
  for (const [id, show] of Object.entries(body?.shows || {})) {
    const mal = Number(id);
    if (!Number.isInteger(mal) || mal <= 0) continue;
    const entry = fillerEntry(show);
    if (entry) out[mal] = entry;
  }
  return out;
}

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
  // Fillers: a failed download keeps the previous file.
  const old = path.join(OUT, "fillers.json");
  try {
    const res = await fetch(URL_FILLERS);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const fillers = buildFillers(await res.json());
    const count = Object.keys(fillers).length;
    if (count < 50) throw new Error(`filler list looks truncated (${count})`);
    fs.writeFileSync(path.join(TMP, "fillers.json"), JSON.stringify(fillers));
    console.log(`fillers: ${count} anime`);
  } catch (e) {
    console.warn(`fillers skipped: ${e.message}`);
    if (fs.existsSync(old)) fs.copyFileSync(old, path.join(TMP, "fillers.json"));
  }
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
