// Copies the Cloudflare D1 registry (`wrangler d1 export --no-schema` dump)
// into the local SQLite file used by the static build: linked titles, claims,
// meta/card stores, catalog indexes, seasons... Every table that also exists
// locally is imported; rows already present locally are replaced by D1's.
// Usage: node scripts/static/seed-d1.mjs dump.sql .static-cache/library.sqlite
import fs from "node:fs";
import { openDb } from "./runtime.mjs";

const [dump, file] = process.argv.slice(2);
if (!dump || !fs.existsSync(dump)) { console.log(`seed: no dump at ${dump}`); process.exit(0); }
const db = openDb(file);
const local = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
const skip = (t) => !local.has(t) || t.startsWith("_") || t === "d1_migrations" || t === "sqlite_sequence";

const text = fs.readFileSync(dump, "utf8");
console.log(`seed: dump ${Math.round(text.length / 1024)} KB, local tables: ${[...local].join(", ")}`);
const stats = {}; const errors = {};
const head = /^INSERT\s+INTO\s+["`\[]?([A-Za-z0-9_]+)["`\]]?/i;

// Statements end with ");" at a line end; a string value may span lines, so a
// statement is run once SQLite accepts it as complete (or the dump ends).
let buf = "";
const run = (sql) => {
  const m = sql.match(head);
  if (!m) return;
  const t = m[1];
  if (skip(t)) { stats[`${t} (skipped)`] = (stats[`${t} (skipped)`] || 0) + 1; return; }
  try {
    db.exec(sql.replace(/^INSERT\s+INTO/i, "INSERT OR REPLACE INTO"));
    stats[t] = (stats[t] || 0) + 1;
  } catch (e) {
    errors[t] = errors[t] || { n: 0, first: e.message };
    errors[t].n++;
  }
};
db.exec("BEGIN");
for (const line of text.split("\n")) {
  if (!buf && !head.test(line)) continue;
  buf += (buf ? "\n" : "") + line;
  // Quotes balanced = the statement is not inside a string literal.
  if (/\);\s*$/.test(line) && ((buf.match(/'/g) || []).length % 2 === 0)) { run(buf); buf = ""; }
}
if (buf) run(buf);
db.exec("COMMIT");

const total = Object.entries(stats).filter(([k]) => !k.includes("skipped")).reduce((a, [, n]) => a + n, 0);
console.log(`seeded ${total} rows`, JSON.stringify(stats));
if (Object.keys(errors).length) console.log("seed errors:", JSON.stringify(errors));
db.close();
