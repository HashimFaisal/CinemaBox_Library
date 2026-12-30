// Copies titles/claims rows from a `wrangler d1 export` dump into the local
// SQLite file used by the static build (first run only, best effort).
// Usage: node scripts/static/seed-d1.mjs dump.sql .static-cache/library.sqlite
import fs from "node:fs";
import { openDb } from "./runtime.mjs";
const [dump, file] = process.argv.slice(2);
const db = openDb(file);
let n = 0;
for (const line of fs.readFileSync(dump, "utf8").split("\n")) {
  if (!/^INSERT INTO "?(titles|claims)"? /i.test(line)) continue;
  try { db.exec(line.replace(/^INSERT INTO/i, "INSERT OR IGNORE INTO")); n++; } catch {}
}
console.log(`seeded ${n} rows`);
db.close();
