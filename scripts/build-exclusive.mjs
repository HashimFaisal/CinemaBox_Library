// Builds public/ex/exclusive.json (src/exclusive.js): every title of the
// exclusive rows (Arabic, Turkish, Indian, anime, cartoon), kept out of the
// general rows. Reads the CinemaBox lists directly (no Worker request), on
// every deploy so a title added today leaves "latest" within the hour.
//
// A failed or too small read keeps the previous file (deploy.yml restores
// it from the cache), and never fails the deploy.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exclusiveSources } from "../src/exclusive.js";
import { readList } from "./build-world.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "ex", "exclusive.json");

async function main() {
  const sources = exclusiveSources();
  const keys = new Set();
  const counts = {};
  for (const src of sources) {
    const ids = await readList(src.type, src.params.categoryId);
    const label = `${src.type} c${src.params.categoryId}`;
    if (!ids.length) throw new Error(`${label}: empty list`);
    counts[label] = ids.length;
    const t = src.type === "series" ? "s" : "m";
    for (const id of ids) if (Number.isInteger(id) && id > 0) keys.add(`${t}${id}`);
    console.log(`${label}: ${ids.length}`);
  }
  let previous = 0;
  try { previous = JSON.parse(fs.readFileSync(OUT, "utf8")).keys.length; } catch {}
  // A list that suddenly lost most of its titles is a CinemaBox hiccup.
  if (previous && keys.size < previous * 0.7) throw new Error(`only ${keys.size} titles (previous ${previous})`);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(`${OUT}.tmp`, JSON.stringify({ built: new Date().toISOString(), counts, keys: [...keys] }));
  fs.renameSync(`${OUT}.tmp`, OUT);
  console.log(`exclusive titles: ${keys.size}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.warn(`exclusive sections skipped (previous file kept): ${e.message}`);
  });
}
