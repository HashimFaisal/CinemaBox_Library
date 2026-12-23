#!/usr/bin/env node
// Copy of the production D1 database into a local SQLite file, for the static
// library build (scripts/build-library.mjs).
//
// Why not `wrangler d1 export`: a running export blocks every other request
// to the database, so the live addon would stall while it runs. This script
// reads each table in bounded pages through the D1 query API instead (by
// rowid, so each page reads only its own rows), which never blocks the
// database and costs about one row read per row copied (D1 Free: 5 million
// rows read a day). The copy is reused for CBX_SNAPSHOT_MAX_AGE_H hours
// (default 20): the hourly deploys rebuild the sections from the day's copy.
//
// Usage: CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
//          node scripts/d1-snapshot.mjs [file]   (default .cache/d1.sqlite)
//   CBX_SNAPSHOT_TABLES   comma separated tables (default: every table)
//   CBX_SNAPSHOT_FORCE=1  copy again even when the file is recent
import fs from "node:fs";
import path from "node:path";
import { cf, DB_NAME } from "./build-providers.mjs";
import { openLocalD1 } from "./lib/local-d1.mjs";

const FILE = path.resolve(process.argv[2] || ".cache/d1.sqlite");
const MAX_AGE_H = Number(process.env.CBX_SNAPSHOT_MAX_AGE_H || 20);
const FORCE = process.env.CBX_SNAPSHOT_FORCE === "1";
const OFFLINE = process.env.CBX_SNAPSHOT_OFFLINE === "1";
// Rows per page: meta_parts rows are up to a few tens of KB each.
const PAGE = { meta_parts: 200, meta_store: 300, enrich_records: 300 };
const DEFAULT_PAGE = 1000;
const SKIP = /^(_cf_|sqlite_|d1_)/;

const STAMP = `${FILE}.json`;
// D1 Free allows 5 million rows read a day (reset 00:00 UTC). The copy is
// skipped when the day's reads are already past this share, so it can never
// push the live addon over the limit (the previous copy is used instead).
const READ_LIMIT = 5_000_000;
const READ_SHARE = Number(process.env.CBX_SNAPSHOT_MAX_READ_SHARE || 0.5);

async function rowsReadToday(uuid) {
  const day = new Date().toISOString().slice(0, 10);
  const query = `query($a:String!,$d:String!,$db:String!){viewer{accounts(filter:{accountTag:$a}){d1AnalyticsAdaptiveGroups(limit:1,filter:{date_geq:$d,databaseId:$db}){sum{rowsRead}}}}}`;
  const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { a: process.env.CLOUDFLARE_ACCOUNT_ID, d: day, db: uuid } }),
  });
  const body = await res.json().catch(() => null);
  const v = body?.data?.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups?.[0]?.sum?.rowsRead;
  return Number.isFinite(v) ? v : null;
}

function recent() {
  if (FORCE || !fs.existsSync(FILE) || !fs.existsSync(STAMP)) return false;
  try {
    const { at } = JSON.parse(fs.readFileSync(STAMP, "utf8"));
    return Date.now() - Date.parse(at) < MAX_AGE_H * 3600 * 1000;
  } catch {
    return false;
  }
}

async function main() {
  if (recent()) {
    console.log(`D1 snapshot: ${FILE} is recent (under ${MAX_AGE_H} h), kept`);
    return;
  }
  if (OFFLINE) throw new Error("no recent local D1 snapshot; offline mode refuses all remote D1 calls");
  const dbs = await cf(`/d1/database?name=${DB_NAME}`);
  const remote = (dbs || []).find((d) => d.name === DB_NAME);
  if (!remote) throw new Error("D1 database not found");
  const read = await rowsReadToday(remote.uuid).catch(() => null);
  console.log(`D1 rows read today: ${read ?? "unknown"} of ${READ_LIMIT}`);
  if (read == null) throw new Error("D1 usage is unknown; refusing to read any D1 rows");
  if (read > READ_LIMIT * READ_SHARE) throw new Error(`D1 usage ${read} exceeds the safe snapshot share ${READ_LIMIT * READ_SHARE}; previous snapshot is left untouched`);
  const query = async (sql, params = []) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const [result] = await cf(`/d1/database/${remote.uuid}/query`, { method: "POST", body: JSON.stringify({ sql, params }) });
        return result?.results || [];
      } catch (e) {
        if (attempt >= 4) throw e;
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  };

  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true });
  const local = await openLocalD1(tmp);
  const localTables = new Set(local.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((r) => r.name));
  const wanted = process.env.CBX_SNAPSHOT_TABLES ? new Set(process.env.CBX_SNAPSHOT_TABLES.split(",").map((s) => s.trim())) : null;
  const tables = (await query("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name"))
    .map((r) => r.name)
    .filter((n) => !SKIP.test(n) && localTables.has(n) && (!wanted || wanted.has(n)));

  const started = Date.now();
  let total = 0;
  for (const table of tables) {
    const cols = local.db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
    const insert = local.db.prepare(`INSERT OR REPLACE INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`);
    const size = PAGE[table] || DEFAULT_PAGE;
    let last = 0;
    let count = 0;
    for (;;) {
      const rows = await query(`SELECT rowid AS __rid, * FROM "${table}" WHERE rowid > ?1 ORDER BY rowid LIMIT ${size}`, [last]);
      if (!rows.length) break;
      local.db.exec("BEGIN");
      for (const row of rows) insert.run(...cols.map((c) => (row[c] === undefined ? null : row[c])));
      local.db.exec("COMMIT");
      last = rows[rows.length - 1].__rid;
      count += rows.length;
      if (rows.length < size) break;
    }
    total += count;
    console.log(`  ${table}: ${count} rows`);
  }
  local.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  local.close();
  for (const f of [FILE, `${FILE}-wal`, `${FILE}-shm`]) fs.rmSync(f, { force: true });
  fs.renameSync(tmp, FILE);
  fs.writeFileSync(STAMP, JSON.stringify({ at: new Date().toISOString(), rows: total, tables }));
  console.log(`D1 snapshot: ${total} rows from ${tables.length} tables in ${Math.round((Date.now() - started) / 1000)} s -> ${FILE}`);
}

main().catch((e) => {
  console.error(`D1 snapshot failed: ${e.message}`);
  process.exit(1);
});
