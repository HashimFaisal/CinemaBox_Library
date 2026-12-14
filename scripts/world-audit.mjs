// Audit of the world sections (public/ws): a sample of every section (the
// newest titles and random older ones) read from CinemaBox; the section the
// title's own details point to must be the section it is on.
// Usage: node scripts/world-audit.mjs [per-section sample, default 20]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { API_BASES, UPSTREAM_HEADERS } from "../src/config.js";
import { WORLD_SECTIONS, worldSectionOf } from "../src/worldsections.js";
import { detailGenres } from "./build-world.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const N = Number(process.argv[2] || 20);
async function details(id) {
  for (const base of API_BASES) {
    const res = await fetch(`${base}/shows/shows/dynamic/${id}`, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (res?.ok) return (await res.json())?.post_info || null;
  }
  return null;
}
let ok = 0, bad = 0, noGenre = 0;
const report = [];
for (const type of ["movie", "series"]) {
  for (const s of WORLD_SECTIONS[type]) {
    const ids = JSON.parse(fs.readFileSync(path.join(ROOT, "public", "ws", `${type}-${s.key}.json`), "utf8")).items.map(([, id]) => id);
    const newest = [...ids].sort((a, b) => b - a).slice(0, Math.ceil(N / 2));
    const rest = ids.filter((id) => !newest.includes(id)).sort(() => Math.random() - 0.5).slice(0, N - newest.length);
    let sOk = 0, sBad = 0;
    const wrong = [];
    await Promise.all([...newest, ...rest].map(async (id) => {
      const post = await details(id);
      if (!post) return;
      const want = worldSectionOf(type, detailGenres(type, post));
      if (want === s.key) { sOk++; ok++; }
      else if (want === "more") { noGenre++; sOk++; }
      else { sBad++; bad++; wrong.push(`${post.title} [${(post.genres || []).join("، ")}] -> ${want}`); }
    }));
    report.push({ type, key: s.key, name: s.name, size: ids.length, ok: sOk, bad: sBad, wrong });
    console.log(`${s.name} (${ids.length}): ${sOk}/${sOk + sBad} correct${wrong.length ? `\n    ${wrong.join("\n    ")}` : ""}`);
  }
}
console.log(`total: ${ok} correct, ${bad} on another section, ${noGenre} without a section genre in their details`);
fs.writeFileSync("/tmp/world-audit.json", JSON.stringify(report, null, 1));
