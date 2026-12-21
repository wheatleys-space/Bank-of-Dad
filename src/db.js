'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS families (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  currency   TEXT NOT NULL DEFAULT 'AUD',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  family_id     INTEGER NOT NULL REFERENCES families(id),
  role          TEXT NOT NULL CHECK (role IN ('parent','child')),
  name          TEXT NOT NULL,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id           INTEGER PRIMARY KEY,
  family_id    INTEGER NOT NULL REFERENCES families(id),
  child_id     INTEGER NOT NULL REFERENCES users(id),
  amount_pence INTEGER NOT NULL,
  method       TEXT NOT NULL,
  reference    TEXT,
  paid_on      TEXT NOT NULL,
  recorded_by  INTEGER NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS expenses (
  id                    INTEGER PRIMARY KEY,
  family_id             INTEGER NOT NULL REFERENCES families(id),
  child_id              INTEGER NOT NULL REFERENCES users(id),
  description           TEXT NOT NULL,
  amount_pence          INTEGER NOT NULL CHECK (amount_pence > 0),
  category              TEXT NOT NULL,
  spent_on              TEXT NOT NULL,
  notes                 TEXT,
  receipt_file          TEXT,
  status                TEXT NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending','approved','rejected','paid')),
  approved_amount_pence INTEGER,
  decision_note         TEXT,
  decided_by            INTEGER REFERENCES users(id),
  decided_at            TEXT,
  payment_id            INTEGER REFERENCES payments(id),
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id              INTEGER PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint        TEXT NOT NULL UNIQUE,
  p256dh          TEXT NOT NULL,
  auth            TEXT NOT NULL,
  user_agent      TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_success_at TEXT
);

CREATE TABLE IF NOT EXISTS notify_prefs (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  new_claims INTEGER NOT NULL DEFAULT 1,
  decisions  INTEGER NOT NULL DEFAULT 1,
  payments   INTEGER NOT NULL DEFAULT 1,
  reminders  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS fx_rates (
  day        TEXT NOT NULL,
  base       TEXT NOT NULL,
  quote      TEXT NOT NULL,
  rate       REAL NOT NULL,
  rate_date  TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (day, base, quote)
);

CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_expenses_family_status ON expenses(family_id, status);
CREATE INDEX IF NOT EXISTS idx_expenses_child ON expenses(child_id);
CREATE INDEX IF NOT EXISTS idx_payments_child ON payments(child_id);
`;

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Add columns introduced after the first release to existing databases. */
function migrate(db) {
  const has = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  const add = (table, col, def) => { if (!has(table, col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };
  add('families', 'reminder_frequency', "TEXT NOT NULL DEFAULT 'weekly'");
  add('families', 'reminder_hour', 'INTEGER NOT NULL DEFAULT 18');
  add('families', 'reminder_weekday', 'INTEGER NOT NULL DEFAULT 0');
  add('families', 'last_reminder_on', 'TEXT');
  add('users', 'last_currency', 'TEXT');
  // Foreign-currency claims: amount_pence stays in the family's home currency; these keep what was actually spent.
  add('expenses', 'currency', 'TEXT');
  add('expenses', 'original_amount_pence', 'INTEGER');
  add('expenses', 'fx_rate', 'REAL');
  add('expenses', 'fx_date', 'TEXT');
  add('expenses', 'fx_source', 'TEXT');
  db.exec(`UPDATE expenses SET currency = (SELECT currency FROM families f WHERE f.id = expenses.family_id),
    original_amount_pence = amount_pence, fx_rate = 1 WHERE currency IS NULL`);
}

/** Run fn inside a transaction; rolls back if it throws. */
function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { openDb, tx };
