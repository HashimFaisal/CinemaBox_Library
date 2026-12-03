// Cloudflare D1 / KV stand-ins for the identity registry tests.
// D1 runs on a real SQLite database (node:sqlite, Node 22+) with the
// production migration, and follows the D1 client API used by registry.js:
// prepare().bind().first() / all() / run(), and batch() as one transaction.
import { readdirSync, readFileSync } from "node:fs";

let sqlite = null;
try {
  sqlite = await import("node:sqlite");
} catch {
  sqlite = null;
}

export const hasSqlite = Boolean(sqlite?.DatabaseSync);
// All migrations in order, as `wrangler d1 migrations apply` runs them.
const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);
export const MIGRATION = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), "utf8"))
  .join("\n");

class Statement {
  constructor(d1, sql, params = []) {
    this.d1 = d1;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new Statement(this.d1, this.sql, params);
  }
  exec() {
    this.d1.check(this.sql);
    // node:sqlite has no columns(): infer whether the statement returns rows.
    // node:sqlite's positional arguments bind in SQL appearance order.
    // D1's ?N placeholders bind by index, which may appear out of order
    // (for example ?2 before ?1). Rewrite them and reorder/duplicate values.
    const ordered = [];
    const sql = this.sql.replace(/\?(\d+)/g, (_match, index) => {
      const position = Number(index) - 1;
      if (position < 0 || position >= this.params.length) {
        throw new Error(`D1 fake: missing binding for ?${index}`);
      }
      ordered.push(this.params[position]);
      return "?";
    });
    const params = ordered.length ? ordered : this.params;
    const stmt = this.d1.db.prepare(sql);
    if (/^\s*(select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql)) {
      return stmt.all(...params).map((r) => ({ ...r }));
    }
    stmt.run(...params);
    return [];
  }
  async first(column) {
    const [row] = this.exec();
    if (!row) return null;
    return column ? row[column] : row;
  }
  async all() {
    return { results: this.exec(), success: true };
  }
  async run() {
    this.exec();
    return { success: true };
  }
}

// options.failOn: regexp; a statement matching it throws (simulated D1 error).
export function fakeD1({ failOn = null } = {}) {
  const db = new sqlite.DatabaseSync(":memory:");
  db.exec(MIGRATION);
  const d1 = {
    db,
    failOn,
    queries: 0,
    check(sql) {
      d1.queries++;
      if (d1.failOn && d1.failOn.test(sql)) throw new Error("D1_ERROR: simulated failure");
    },
    prepare(sql) {
      return new Statement(d1, sql);
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const out = statements.map((s) => ({ results: s.exec(), success: true }));
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    rows(sql, ...params) {
      return db.prepare(sql).all(...params).map((r) => ({ ...r }));
    },
  };
  return d1;
}

// Workers KV binding: get(key, { type: "json" }), put, list({ prefix, limit, cursor }).
export function fakeKv(entries = {}) {
  const map = new Map(Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)]));
  const ops = { list: 0, get: 0 };
  return {
    map,
    ops,
    async get(key, opts) {
      ops.get++;
      const v = map.get(key);
      if (v === undefined) return null;
      return opts?.type === "json" ? JSON.parse(v) : v;
    },
    async put(key, value) {
      map.set(key, typeof value === "string" ? value : JSON.stringify(value));
    },
    async list({ prefix = "", limit = 1000, cursor = null } = {}) {
      ops.list++;
      const names = [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const slice = names.slice(start, start + limit);
      const end = start + slice.length;
      return { keys: slice.map((name) => ({ name })), list_complete: end >= names.length, cursor: end >= names.length ? undefined : String(end) };
    },
  };
}
