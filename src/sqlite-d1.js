// A small stand-in for Cloudflare D1's API on top of Node's built-in SQLite,
// so the same app code runs locally (npm start, tests, demo) and on Cloudflare.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const plain = (row) => (row == null ? null : { ...row });
const returnsRows = (sql) => /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);

class Statement {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) {
    args.forEach((a, i) => {
      // D1 rejects undefined, so we do too: it catches the same bugs in tests.
      if (a === undefined) throw new TypeError(`D1_TYPE_ERROR: undefined bound at position ${i + 1} in: ${this.sql}`);
    });
    return new Statement(this.db, this.sql, args.map((a) => (typeof a === 'boolean' ? Number(a) : a)));
  }
  #stmt() { return this.db.prepare(this.sql); }
  async first(column) {
    const row = plain(this.#stmt().get(...this.args));
    return column && row ? row[column] : row;
  }
  async all() { return { success: true, results: this.#stmt().all(...this.args).map(plain), meta: {} }; }
  async run() { return this.runSync(); }
  runSync() {
    if (returnsRows(this.sql)) return { success: true, results: this.#stmt().all(...this.args).map(plain), meta: {} };
    const r = this.#stmt().run(...this.args);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export function openSqliteD1(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return {
    prepare: (sql) => new Statement(db, sql),
    /** Like D1: all statements run in one transaction; any failure rolls the lot back. */
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const out = statements.map((s) => s.runSync());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(sql) { db.exec(sql); return { count: 1 }; },
    close: () => db.close(),
  };
}
