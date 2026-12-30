// Runs the addon (src/worker.js) in Node with persistent stand-ins for the
// Cloudflare bindings, so the whole library can be built on GitHub Actions:
//   CBX_IDS  (D1)  -> SQLite file (node:sqlite, Node 22.13+), same migrations
//   CBX_DATA (KV)  -> table in the same SQLite file
// Nothing here runs for app users: they only read the static files it writes.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS = new URL("../../migrations/", import.meta.url);

class Statement {
  constructor(d1, sql, params = []) { this.d1 = d1; this.sql = sql; this.params = params; }
  bind(...params) { return new Statement(this.d1, this.sql, params); }
  exec() {
    const ordered = [];
    const sql = this.sql.replace(/\?(\d+)/g, (_m, i) => { ordered.push(this.params[Number(i) - 1]); return "?"; });
    const params = (ordered.length ? ordered : this.params).map((v) => (v === undefined ? null : typeof v === "boolean" ? Number(v) : v));
    const stmt = this.d1.db.prepare(sql);
    if (/^\s*(select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql)) return stmt.all(...params).map((r) => ({ ...r }));
    const info = stmt.run(...params);
    this.lastInfo = info;
    return [];
  }
  async first(column) { const [row] = this.exec(); if (!row) return null; return column ? row[column] : row; }
  async all() { return { results: this.exec(), success: true, meta: {} }; }
  async run() { this.exec(); return { success: true, meta: { changes: Number(this.lastInfo?.changes || 0) } }; }
  async raw() { return this.exec().map((r) => Object.values(r)); }
}

export function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;");
  db.exec("CREATE TABLE IF NOT EXISTS _static_migrations (name TEXT PRIMARY KEY)");
  db.exec("CREATE TABLE IF NOT EXISTS _static_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)");
  const done = new Set(db.prepare("SELECT name FROM _static_migrations").all().map((r) => r.name));
  for (const f of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    db.exec(fs.readFileSync(new URL(f, MIGRATIONS), "utf8"));
    db.prepare("INSERT INTO _static_migrations (name) VALUES (?)").run(f);
  }
  return db;
}

export function d1Binding(db) {
  const d1 = {
    db,
    prepare: (sql) => new Statement(d1, sql),
    async batch(statements) {
      db.exec("BEGIN");
      try { const out = statements.map((s) => ({ results: s.exec(), success: true })); db.exec("COMMIT"); return out; }
      catch (err) { db.exec("ROLLBACK"); throw err; }
    },
    async exec(sql) { db.exec(sql); return { count: 1 }; },
  };
  return d1;
}

export function kvBinding(db) {
  const now = () => Math.floor(Date.now() / 1000);
  const getQ = db.prepare("SELECT v, exp FROM _static_kv WHERE k = ?");
  const putQ = db.prepare("INSERT OR REPLACE INTO _static_kv (k, v, exp) VALUES (?, ?, ?)");
  const delQ = db.prepare("DELETE FROM _static_kv WHERE k = ?");
  return {
    async get(key, opts) {
      const row = getQ.get(key);
      if (!row || (row.exp && row.exp < now())) return null;
      const type = typeof opts === "string" ? opts : opts?.type;
      if (type === "json") { try { return JSON.parse(row.v); } catch { return null; } }
      if (type === "arrayBuffer") return Buffer.from(row.v, "base64").buffer;
      return row.v;
    },
    async put(key, value, opts) {
      let v = value;
      if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) v = Buffer.from(value.buffer ? value.buffer : value).toString("base64");
      else if (typeof value !== "string") v = JSON.stringify(value);
      const exp = opts?.expirationTtl ? now() + Number(opts.expirationTtl) : opts?.expiration || null;
      putQ.run(key, v, exp);
    },
    async delete(key) { delQ.run(key); },
    async list({ prefix = "", limit = 1000, cursor = null } = {}) {
      const start = cursor ? Number(cursor) : 0;
      const rows = db.prepare("SELECT k FROM _static_kv WHERE k >= ? AND k < ? ORDER BY k LIMIT ? OFFSET ?")
        .all(prefix, prefix + "\uffff", limit, start);
      const end = start + rows.length;
      return { keys: rows.map((r) => ({ name: r.k })), list_complete: rows.length < limit, cursor: rows.length < limit ? undefined : String(end) };
    },
  };
}

// Starts the addon on localhost. Background work (ctx.waitUntil) is awaited
// by drain(), so nothing the addon schedules is lost between steps.
export async function startAddon({ dbFile, port = 8787, env: extra = {} }) {
  const { default: worker } = await import("../../src/worker.js");
  const db = openDb(dbFile);
  const env = { CBX_IDS: d1Binding(db), CBX_DATA: kvBinding(db), ...extra };
  const pending = new Set();
  const server = http.createServer(async (req, res) => {
    try {
      const url = `http://localhost:${port}${req.url}`;
      const ctx = { waitUntil: (p) => { const q = Promise.resolve(p).catch(() => {}); pending.add(q); q.finally(() => pending.delete(q)); }, passThroughOnException() {} };
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const r = await worker.fetch(new Request(url, { headers }), env, ctx);
      const body = Buffer.from(await r.arrayBuffer());
      const out = {};
      r.headers.forEach((v, k) => { if (k !== "content-encoding" && k !== "content-length") out[k] = v; });
      res.writeHead(r.status, out); res.end(body);
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain" }); res.end(String(e?.stack || e));
    }
  });
  await new Promise((r) => server.listen(port, r));
  return {
    base: `http://localhost:${port}`,
    db, env,
    async drain(maxMs = 120000) {
      const until = Date.now() + maxMs;
      while (pending.size && Date.now() < until) await Promise.race([Promise.all([...pending]), new Promise((r) => setTimeout(r, 1000))]);
    },
    close: () => new Promise((r) => server.close(r)),
  };
}
