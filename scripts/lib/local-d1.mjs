// A D1 binding backed by a local SQLite file (node:sqlite, Node 22+).
//
// The static library build (scripts/build-library.mjs) runs the addon inside
// GitHub Actions against a copy of the production D1 database
// (scripts/d1-snapshot.mjs), so building every section and title page never
// sends a single request to the deployed Worker (Workers Free: 100,000/day).
// Same client API as the Workers binding, as used by src/: prepare().bind()
// .first() / all() / run(), and batch() as one transaction.
import { readdirSync, readFileSync } from "node:fs";

const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);
export const MIGRATION = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), "utf8"))
  .join("\n");

const normalize = (v) => (typeof v === "boolean" ? Number(v) : v === undefined ? null : v);

class Statement {
  constructor(d1, sql, params = []) {
    this.d1 = d1;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new Statement(this.d1, this.sql, params.map(normalize));
  }
  exec() {
    this.d1.queries++;
    // D1 binds ?N by index; node:sqlite binds "?" in appearance order.
    const ordered = [];
    const sql = this.sql.replace(/\?(\d+)/g, (_m, index) => {
      ordered.push(this.params[Number(index) - 1] ?? null);
      return "?";
    });
    const params = ordered.length ? ordered : this.params;
    const stmt = this.d1.db.prepare(sql);
    if (/^\s*(select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql)) {
      return stmt.all(...params).map((r) => ({ ...r }));
    }
    const info = stmt.run(...params);
    this.d1.writes++;
    return { changes: Number(info?.changes || 0) };
  }
  async first(column) {
    const out = this.exec();
    const row = Array.isArray(out) ? out[0] : null;
    if (!row) return null;
    return column ? row[column] ?? null : row;
  }
  async all() {
    const out = this.exec();
    return { results: Array.isArray(out) ? out : [], success: true, meta: { changes: out?.changes || 0 } };
  }
  async run() {
    const out = this.exec();
    return { success: true, meta: { changes: Array.isArray(out) ? 0 : out.changes } };
  }
  async raw() {
    const out = this.exec();
    return Array.isArray(out) ? out.map((r) => Object.values(r)) : [];
  }
}

export async function openLocalD1(file, { migrate = true } = {}) {
  const sqlite = await import("node:sqlite");
  const db = new sqlite.DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF;");
  if (migrate) {
    // Migrations are idempotent except ALTER TABLE ADD COLUMN: run each
    // statement on its own and ignore "duplicate column" on an existing file.
    for (const part of MIGRATION.split(/;\s*(?:\n|$)/)) {
      const sql = part.replace(/^\s*--.*$/gm, "").trim();
      if (!sql) continue;
      try {
        db.exec(sql);
      } catch (e) {
        if (!/duplicate column|already exists/i.test(String(e?.message))) throw e;
      }
    }
  }
  const d1 = {
    db,
    queries: 0,
    writes: 0,
    prepare(sql) {
      return new Statement(d1, sql);
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const out = statements.map((s) => {
          const r = s.exec();
          return { results: Array.isArray(r) ? r : [], success: true };
        });
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(sql) {
      db.exec(sql);
      return { count: 1 };
    },
    close() {
      db.close();
    },
  };
  return d1;
}
