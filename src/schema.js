// Database schema. The same SQL runs on Cloudflare D1 and, for local use and tests, on Node's built-in SQLite.
// Each statement is applied with CREATE ... IF NOT EXISTS, so this is safe to run on every cold start.

export const SCHEMA_VERSION = 14;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS families (
  id                 INTEGER PRIMARY KEY,
  name               TEXT NOT NULL,
  currency           TEXT NOT NULL DEFAULT 'AUD',
  time_zone          TEXT NOT NULL DEFAULT 'Australia/Sydney',
  reminder_frequency TEXT NOT NULL DEFAULT 'weekly',
  reminder_hour      INTEGER NOT NULL DEFAULT 18,
  reminder_weekday   INTEGER NOT NULL DEFAULT 0,
  last_reminder_on   TEXT,
  shopping_approver_id INTEGER,
  cabana_check_in    INTEGER NOT NULL DEFAULT 18,
  cabana_check_out   INTEGER NOT NULL DEFAULT 8,
  shop_order_by      TEXT,
  shop_delivery      TEXT,
  shop_delivery_time TEXT,
  shop_settled       TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  family_id     INTEGER NOT NULL REFERENCES families(id),
  role          TEXT NOT NULL CHECK (role IN ('parent','child')),
  name          TEXT NOT NULL,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  last_currency TEXT,
  calendar_token TEXT,
  avatar        TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
  key      TEXT PRIMARY KEY,
  fails    INTEGER NOT NULL,
  first_at INTEGER NOT NULL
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
  currency              TEXT NOT NULL,
  original_amount_pence INTEGER NOT NULL,
  fx_rate               REAL NOT NULL DEFAULT 1,
  fx_date               TEXT,
  fx_source             TEXT,
  category              TEXT NOT NULL,
  spent_on              TEXT NOT NULL,
  notes                 TEXT,
  receipt_file          TEXT,
  status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','paid')),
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
  reminders  INTEGER NOT NULL DEFAULT 1,
  bookings   INTEGER NOT NULL DEFAULT 1,
  shopping   INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS notify_queue (
  id         INTEGER PRIMARY KEY,
  child_id   INTEGER NOT NULL,
  expense_id INTEGER NOT NULL,
  queued_at  INTEGER NOT NULL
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
CREATE TABLE IF NOT EXISTS taxi_bookings (
  id            INTEGER PRIMARY KEY,
  family_id     INTEGER NOT NULL REFERENCES families(id),
  child_id      INTEGER NOT NULL REFERENCES users(id),
  created_by    INTEGER NOT NULL REFERENCES users(id),
  pickup_at     TEXT NOT NULL,
  from_place    TEXT NOT NULL,
  to_place      TEXT NOT NULL,
  return_at     TEXT,
  asap          INTEGER NOT NULL DEFAULT 0,
  notes         TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','declined','cancelled')),
  decided_by    INTEGER REFERENCES users(id),
  decision_note TEXT,
  decided_at    TEXT,
  cancelled_by  INTEGER REFERENCES users(id),
  cleared_at   TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS cabana_bookings (
  id           INTEGER PRIMARY KEY,
  family_id    INTEGER NOT NULL REFERENCES families(id),
  user_id      INTEGER NOT NULL REFERENCES users(id),
  created_by   INTEGER NOT NULL REFERENCES users(id),
  start_date   TEXT NOT NULL,
  end_date     TEXT NOT NULL,
  morning_only    INTEGER NOT NULL DEFAULT 0,
  note         TEXT,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  cancelled_by INTEGER REFERENCES users(id),
  cancelled_at TEXT,
  late_checkout   TEXT,
  late_status     TEXT CHECK (late_status IN ('pending','approved','declined')),
  late_note       TEXT,
  late_decided_by INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS trips (
  id          INTEGER PRIMARY KEY,
  family_id   INTEGER NOT NULL REFERENCES families(id),
  name        TEXT NOT NULL,
  page_file   TEXT,
  state       TEXT NOT NULL DEFAULT '{}',
  rev         INTEGER NOT NULL DEFAULT 0,
  created_by  INTEGER REFERENCES users(id),
  updated_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_trips_family ON trips(family_id);
CREATE TABLE IF NOT EXISTS avatar_photos (
  file        TEXT PRIMARY KEY,
  family_id   INTEGER NOT NULL REFERENCES families(id),
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS shopping_items (
  id            INTEGER PRIMARY KEY,
  family_id     INTEGER NOT NULL REFERENCES families(id),
  added_by      INTEGER NOT NULL REFERENCES users(id),
  item          TEXT NOT NULL,
  quantity      TEXT,
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','included','declined','bought')),
  decided_by    INTEGER REFERENCES users(id),
  decision_note TEXT,
  decided_at    TEXT,
  bought_by     INTEGER REFERENCES users(id),
  bought_at     TEXT,
  included_on   TEXT,
  delivered_on  TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expenses_family_status ON expenses(family_id, status);
CREATE INDEX IF NOT EXISTS idx_expenses_child ON expenses(child_id);
CREATE INDEX IF NOT EXISTS idx_expenses_receipt ON expenses(receipt_file);
CREATE INDEX IF NOT EXISTS idx_payments_child ON payments(child_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_notify_queue_child ON notify_queue(child_id);
CREATE TABLE IF NOT EXISTS driving_lessons (
  id            INTEGER PRIMARY KEY,
  family_id     INTEGER NOT NULL REFERENCES families(id),
  learner_id    INTEGER NOT NULL REFERENCES users(id),
  created_by    INTEGER NOT NULL REFERENCES users(id),
  supervisor_id INTEGER REFERENCES users(id),
  start_at      TEXT NOT NULL,
  minutes       INTEGER NOT NULL DEFAULT 60,
  night_minutes INTEGER NOT NULL DEFAULT 0,
  route         TEXT,
  skills        TEXT,
  notes         TEXT,
  status        TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','booked','declined','cancelled','logged','signed')),
  decided_by    INTEGER REFERENCES users(id),
  decision_note TEXT,
  signed_by     INTEGER REFERENCES users(id),
  signed_at     TEXT,
  cancelled_by  INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_driving_family_start ON driving_lessons(family_id, start_at);
CREATE INDEX IF NOT EXISTS idx_taxi_family_pickup ON taxi_bookings(family_id, pickup_at);
CREATE INDEX IF NOT EXISTS idx_cabana_family_dates ON cabana_bookings(family_id, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_shopping_family_status ON shopping_items(family_id, status)
`;

/** Columns added after the first release, for databases created before them. */
const ADDED_COLUMNS = [
  'ALTER TABLE notify_prefs ADD COLUMN bookings INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE notify_prefs ADD COLUMN shopping INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE families ADD COLUMN shopping_approver_id INTEGER',
  'ALTER TABLE families ADD COLUMN cabana_check_in INTEGER NOT NULL DEFAULT 18',
  'ALTER TABLE families ADD COLUMN cabana_check_out INTEGER NOT NULL DEFAULT 8',
  'ALTER TABLE cabana_bookings ADD COLUMN late_checkout TEXT',
  "ALTER TABLE cabana_bookings ADD COLUMN late_status TEXT CHECK (late_status IN ('pending','approved','declined'))",
  'ALTER TABLE cabana_bookings ADD COLUMN late_note TEXT',
  'ALTER TABLE cabana_bookings ADD COLUMN late_decided_by INTEGER REFERENCES users(id)',
  'ALTER TABLE taxi_bookings ADD COLUMN asap INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE users ADD COLUMN calendar_token TEXT',
  'ALTER TABLE families ADD COLUMN shop_order_by TEXT',
  'ALTER TABLE families ADD COLUMN shop_delivery TEXT',
  'ALTER TABLE families ADD COLUMN shop_settled TEXT',
  'ALTER TABLE shopping_items ADD COLUMN included_on TEXT',
  'ALTER TABLE shopping_items ADD COLUMN delivered_on TEXT',
  'ALTER TABLE users ADD COLUMN avatar TEXT',
  'ALTER TABLE families ADD COLUMN shop_delivery_time TEXT',
  'ALTER TABLE cabana_bookings ADD COLUMN morning_only INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE taxi_bookings ADD COLUMN cleared_at TEXT',
  'ALTER TABLE users ADD COLUMN birth_date TEXT',
];

export const STATEMENTS = SCHEMA.split(';').map((s) => s.trim()).filter(Boolean);

/** Create any missing tables. D1 runs a batch atomically, in one round trip. */
export async function ensureSchema(db) {
  await db.batch(STATEMENTS.map((sql) => db.prepare(sql)));
  const stored = await db.prepare("SELECT value FROM app_settings WHERE key = 'schema_version'").first();
  if (Number(stored?.value || 0) >= SCHEMA_VERSION) return;
  for (const sql of ADDED_COLUMNS) {
    try { await db.prepare(sql).run(); } catch (err) {
      if (!/duplicate column/i.test(String(err?.message || err) + String(err?.cause?.message || ''))) throw err;
    }
  }
  await db.prepare("INSERT INTO app_settings (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(String(SCHEMA_VERSION)).run();
}
