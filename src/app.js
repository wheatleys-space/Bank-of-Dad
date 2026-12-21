'use strict';
const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { openDb, tx } = require('./db');
const auth = require('./auth');
const { createNotifier, PREF_KEYS } = require('./notify');
const receipt = require('./receipt');
const { createFx, CURRENCIES, DEFAULT_CURRENCY, FxError } = require('./fx');

const CATEGORIES = [
  'Food & snacks', 'Transport', 'School', 'Clothes', 'Entertainment',
  'Gifts', 'Hobbies & sport', 'Tech & games', 'Toiletries', 'Other',
];
const PAYMENT_METHODS = ['Bank transfer', 'Cash', 'Added to pocket money', 'Other'];
const RECEIPT_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const COOKIE = 'bod_session';

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; this.expose = true; }
}
const bad = (msg) => new HttpError(400, msg);

// ---------- validation helpers ----------
function str(v, field, { max = 200, required = true } = {}) {
  if (v === undefined || v === null || String(v).trim() === '') {
    if (required) throw bad(`${field} is required`);
    return null;
  }
  const s = String(v).trim();
  if (s.length > max) throw bad(`${field} must be at most ${max} characters`);
  return s;
}
function pence(v, field = 'Amount', max = 1_000_000) {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n) || n <= 0) throw bad(`${field} must be more than zero`);
  if (n > max) throw bad(`${field} is too large`);
  return Math.round(n * 100);
}
function isoDate(v, field = 'Date', { required = true } = {}) {
  if (!v) { if (required) throw bad(`${field} is required`); return null; }
  const s = String(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw bad(`${field} must be YYYY-MM-DD`);
  return s;
}
function password(v, role) {
  const s = String(v ?? '');
  const min = role === 'child' ? 4 : 8;
  if (s.length < min) throw bad(`Password must be at least ${min} characters${role === 'child' ? ' (a 4-digit PIN is fine)' : ''}`);
  if (s.length > 200) throw bad('Password is too long');
  return s;
}
function username(v) {
  const s = str(v, 'Username', { max: 40 }).toLowerCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(s)) throw bad('Username can only use letters, numbers, dots, dashes and underscores');
  return s;
}
const today = () => new Date().toISOString().slice(0, 10);

function createApp({
  dbFile = path.join(__dirname, '..', 'data', 'bank-of-dad.db'), dataDir,
  pushSender, receiptReader, fxFetcher, scheduler = false, log = console,
} = {}) {
  const db = openDb(dbFile);
  const fx = createFx({ db, ...(fxFetcher ? { fetcher: fxFetcher } : {}) });

  // ---------- push notifications (Web Push / VAPID) ----------
  const webpush = require('web-push');
  function vapidKeys() {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
      return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
    }
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'vapid'").get();
    if (row) return JSON.parse(row.value);
    const keys = webpush.generateVAPIDKeys();
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('vapid', ?)").run(JSON.stringify(keys));
    return keys;
  }
  const vapid = vapidKeys();
  const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:bank-of-dad@example.com';
  const sender = pushSender || ((sub, payload) => webpush.sendNotification(sub, payload, {
    TTL: 24 * 3600, urgency: 'normal',
    vapidDetails: { subject: vapidSubject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
  }));
  const notifier = createNotifier({ db, sender, log });
  if (scheduler) notifier.start();
  const fireAndForget = (p) => Promise.resolve(p).catch((err) => log.error?.('Notification failed', err));

  const readReceiptText = receiptReader || ((buf) => receipt.ocr(buf));
  const ocrEnabled = process.env.RECEIPT_OCR !== 'off';

  const receiptDir = path.resolve(dataDir || (dbFile === ':memory:' ? fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bod-')) : path.dirname(dbFile)), 'receipts');
  fs.mkdirSync(receiptDir, { recursive: true });
  const limiter = auth.makeLoginLimiter();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(express.json({ limit: '8mb' }));
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
    });
    next();
  });
  // Only accept JSON bodies on writes (blocks simple cross-site form posts).
  app.use('/api', (req, res, next) => {
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && req.headers['content-type'] && !req.is('application/json')) {
      return next(new HttpError(415, 'Expected JSON'));
    }
    next();
  });

  // ---------- session ----------
  const sessionUser = db.prepare(`
    SELECT u.id, u.family_id, u.role, u.name, u.username, u.last_currency, f.name AS family_name, f.currency
    FROM sessions s JOIN users u ON u.id = s.user_id JOIN families f ON f.id = u.family_id
    WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`);
  app.use((req, res, next) => {
    const token = auth.parseCookies(req.headers.cookie)[COOKIE];
    req.user = token ? sessionUser.get(token, new Date().toISOString()) : undefined;
    req.token = token;
    next();
  });
  const requireUser = (req, res, next) => (req.user ? next() : next(new HttpError(401, 'Please log in')));
  const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const requireParent = (req, res, next) =>
    !req.user ? next(new HttpError(401, 'Please log in'))
      : req.user.role !== 'parent' ? next(new HttpError(403, 'Only parents can do that')) : next();

  function setSessionCookie(req, res, token, expires) {
    res.cookie(COOKIE, token, {
      httpOnly: true, sameSite: 'lax', secure: req.secure, expires: new Date(expires), path: '/',
    });
  }

  function publicMe(u) {
    return {
      id: u.id, role: u.role, name: u.name, username: u.username,
      family: { name: u.family_name, currency: u.currency },
      // New claims default to the currency this person used last.
      last_currency: CURRENCIES.includes(u.last_currency) ? u.last_currency : u.currency,
    };
  }

  // ---------- helpers ----------
  const getChild = (familyId, childId) => {
    const c = db.prepare("SELECT id, name FROM users WHERE id = ? AND family_id = ? AND role = 'child'").get(Number(childId), familyId);
    if (!c) throw bad('Unknown child');
    return c;
  };
  const expenseSelect = `
    SELECT e.*, c.name AS child_name, d.name AS decided_by_name,
           p.paid_on, p.method AS payment_method, p.reference AS payment_reference
    FROM expenses e
    JOIN users c ON c.id = e.child_id
    LEFT JOIN users d ON d.id = e.decided_by
    LEFT JOIN payments p ON p.id = e.payment_id`;
  function loadExpense(req, id) {
    const e = db.prepare(`${expenseSelect} WHERE e.id = ? AND e.family_id = ?`).get(Number(id), req.user.family_id);
    if (!e || (req.user.role === 'child' && e.child_id !== req.user.id)) throw new HttpError(404, 'Expense not found');
    return e;
  }
  function shapeExpense(e) {
    return {
      id: e.id, child_id: e.child_id, child_name: e.child_name,
      description: e.description, category: e.category, spent_on: e.spent_on, notes: e.notes,
      amount: e.amount_pence / 100,
      currency: e.currency,
      original_amount: (e.original_amount_pence ?? e.amount_pence) / 100,
      fx_rate: e.fx_rate ?? 1, fx_date: e.fx_date, fx_source: e.fx_source,
      approved_amount: e.approved_amount_pence == null ? null : e.approved_amount_pence / 100,
      status: e.status, decision_note: e.decision_note, decided_by_name: e.decided_by_name, decided_at: e.decided_at,
      payment_id: e.payment_id, paid_on: e.paid_on, payment_method: e.payment_method, payment_reference: e.payment_reference,
      receipt_url: e.receipt_file ? `/api/receipts/${e.receipt_file}` : null,
      created_at: e.created_at, updated_at: e.updated_at,
    };
  }
  /**
   * Work out a claim's value in the family's home currency.
   * A parent or kid can supply their own rate (e.g. what the bank actually charged); otherwise the
   * reference rate for the day of the purchase is used.
   */
  async function priceClaim(homeCurrency, { currency, original, spentOn, manualRate }) {
    if (!CURRENCIES.includes(currency)) throw bad('Unsupported currency');
    if (currency === homeCurrency) return { currency, original, rate: 1, fxDate: null, source: null, home: original };
    let rate;
    let fxDate = null;
    let source = 'manual';
    if (manualRate !== undefined && manualRate !== null && manualRate !== '') {
      rate = Number(manualRate);
      if (!Number.isFinite(rate) || rate <= 0 || rate > 100_000) throw bad('Exchange rate must be a positive number');
    } else {
      try {
        const r = await fx.getRate(currency, homeCurrency, spentOn);
        ({ rate } = r);
        fxDate = r.date;
        source = 'auto';
      } catch (err) {
        if (!(err instanceof FxError)) throw err;
        log.warn?.(`FX lookup failed: ${err.message}`);
        throw new HttpError(503, `Couldn't look up the ${currency} → ${homeCurrency} exchange rate right now. Enter the rate yourself (e.g. from your bank statement).`);
      }
    }
    const home = Math.round(original * rate);
    if (home < 1) throw bad('That amount is too small once converted');
    if (home > 100_000_000) throw bad('That amount is too large once converted');
    return { currency, original, rate, fxDate, source, home };
  }

  function saveReceipt(dataUrl) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m) throw bad('Receipt must be a JPEG, PNG or WebP image');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > MAX_RECEIPT_BYTES) throw bad('Receipt image is too large (max 5 MB)');
    const name = `${crypto.randomBytes(16).toString('hex')}.${RECEIPT_TYPES[m[1]]}`;
    fs.writeFileSync(path.join(receiptDir, name), buf);
    return name;
  }
  function removeReceipt(name) {
    if (name) fs.rm(path.join(receiptDir, path.basename(name)), { force: true }, () => {});
  }

  // ---------- setup & auth ----------
  app.get('/api/status', (req, res) => {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM families').get();
    res.json({ needsSetup: n === 0, loggedIn: !!req.user, currencies: CURRENCIES, defaultCurrency: DEFAULT_CURRENCY });
  });

  app.post('/api/setup', (req, res) => {
    if (db.prepare('SELECT 1 FROM families').get()) throw new HttpError(409, 'Bank of Dad is already set up');
    const b = req.body || {};
    const familyName = str(b.familyName, 'Family name', { max: 80 });
    const currency = CURRENCIES.includes(b.currency) ? b.currency : DEFAULT_CURRENCY;
    const name = str(b.name, 'Your name', { max: 60 });
    const user = username(b.username);
    const pw = password(b.password, 'parent');
    const userId = tx(db, () => {
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM families').get();
      if (n > 0) throw new HttpError(409, 'Bank of Dad is already set up');
      const fam = db.prepare('INSERT INTO families (name, currency) VALUES (?, ?)').run(familyName, currency);
      return db.prepare("INSERT INTO users (family_id, role, name, username, password_hash) VALUES (?, 'parent', ?, ?, ?)")
        .run(fam.lastInsertRowid, name, user, auth.hashPassword(pw)).lastInsertRowid;
    });
    const s = auth.createSession(db, userId);
    setSessionCookie(req, res, s.token, s.expires);
    res.status(201).json({ me: publicMe(sessionUser.get(s.token, new Date().toISOString())) });
  });

  app.post('/api/login', (req, res) => {
    const b = req.body || {};
    const key = `${req.ip}|${String(b.username || '').toLowerCase()}`;
    if (limiter.blocked(key)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
    const u = db.prepare('SELECT id, password_hash FROM users WHERE username = ? AND active = 1').get(String(b.username || '').trim());
    if (!u || !auth.verifyPassword(String(b.password || ''), u.password_hash)) {
      limiter.fail(key);
      throw new HttpError(401, 'Wrong username or password');
    }
    limiter.reset(key);
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
    const s = auth.createSession(db, u.id);
    setSessionCookie(req, res, s.token, s.expires);
    res.json({ me: publicMe(sessionUser.get(s.token, new Date().toISOString())) });
  });

  app.post('/api/logout', (req, res) => {
    if (req.token) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.token);
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/me', requireUser, (req, res) => {
    res.json({ me: publicMe(req.user), categories: CATEGORIES, paymentMethods: PAYMENT_METHODS, currencies: CURRENCIES });
  });

  app.post('/api/me/password', requireUser, (req, res) => {
    const b = req.body || {};
    const u = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!auth.verifyPassword(String(b.current || ''), u.password_hash)) throw bad('Current password is wrong');
    const pw = password(b.password, req.user.role);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(pw), req.user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, req.token);
    res.json({ ok: true });
  });

  // ---------- family & members (parents) ----------
  app.get('/api/family', requireUser, (req, res) => {
    const members = db.prepare(`SELECT id, role, name, username, active, created_at FROM users
      WHERE family_id = ? ${req.user.role === 'child' ? "AND role = 'parent' AND active = 1" : ''}
      ORDER BY role DESC, name`).all(req.user.family_id);
    const f = db.prepare('SELECT reminder_frequency, reminder_hour, reminder_weekday FROM families WHERE id = ?').get(req.user.family_id);
    res.json({
      name: req.user.family_name, currency: req.user.currency, members: members.map((m) => ({ ...m, active: !!m.active })),
      reminders: { frequency: f.reminder_frequency, hour: f.reminder_hour, weekday: f.reminder_weekday },
      has_claims: !!db.prepare('SELECT 1 FROM expenses WHERE family_id = ? LIMIT 1').get(req.user.family_id),
    });
  });

  app.patch('/api/family', requireParent, (req, res) => {
    const b = req.body || {};
    const name = b.name !== undefined ? str(b.name, 'Family name', { max: 80 }) : req.user.family_name;
    const currency = b.currency !== undefined ? b.currency : req.user.currency;
    if (!CURRENCIES.includes(currency)) throw bad('Unsupported currency');
    if (currency !== req.user.currency && db.prepare('SELECT 1 FROM expenses WHERE family_id = ? LIMIT 1').get(req.user.family_id)) {
      throw bad("The home currency can't be changed once there are claims, because every balance is kept in it. Claims can still be made in any currency.");
    }
    const cur = db.prepare('SELECT reminder_frequency, reminder_hour, reminder_weekday FROM families WHERE id = ?').get(req.user.family_id);
    const rem = b.reminders || {};
    const frequency = rem.frequency !== undefined ? rem.frequency : cur.reminder_frequency;
    if (!['off', 'daily', 'weekly'].includes(frequency)) throw bad('Reminders must be off, daily or weekly');
    const hour = rem.hour !== undefined ? Number(rem.hour) : cur.reminder_hour;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw bad('Reminder hour must be 0–23');
    const weekday = rem.weekday !== undefined ? Number(rem.weekday) : cur.reminder_weekday;
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw bad('Reminder day must be 0–6');
    const scheduleChanged = frequency !== cur.reminder_frequency || hour !== cur.reminder_hour || weekday !== cur.reminder_weekday;
    db.prepare(`UPDATE families SET name = ?, currency = ?, reminder_frequency = ?, reminder_hour = ?, reminder_weekday = ?
      ${scheduleChanged ? ', last_reminder_on = NULL' : ''} WHERE id = ?`).run(name, currency, frequency, hour, weekday, req.user.family_id);
    res.json({ name, currency, reminders: { frequency, hour, weekday } });
  });

  app.post('/api/members', requireParent, (req, res) => {
    const b = req.body || {};
    const role = b.role === 'parent' ? 'parent' : 'child';
    const name = str(b.name, 'Name', { max: 60 });
    const user = username(b.username);
    const pw = password(b.password, role);
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(user)) throw new HttpError(409, 'That username is taken');
    const r = db.prepare('INSERT INTO users (family_id, role, name, username, password_hash) VALUES (?, ?, ?, ?, ?)')
      .run(req.user.family_id, role, name, user, auth.hashPassword(pw));
    res.status(201).json({ id: Number(r.lastInsertRowid), role, name, username: user, active: true });
  });

  app.patch('/api/members/:id', requireParent, (req, res) => {
    const m = db.prepare('SELECT * FROM users WHERE id = ? AND family_id = ?').get(Number(req.params.id), req.user.family_id);
    if (!m) throw new HttpError(404, 'Member not found');
    const b = req.body || {};
    const name = b.name !== undefined ? str(b.name, 'Name', { max: 60 }) : m.name;
    const user = b.username !== undefined ? username(b.username) : m.username;
    if (user !== m.username && db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?').get(user, m.id)) {
      throw new HttpError(409, 'That username is taken');
    }
    let active = m.active;
    if (b.active !== undefined) {
      active = b.active ? 1 : 0;
      if (!active && m.id === req.user.id) throw bad("You can't deactivate yourself");
      if (!active && m.role === 'parent') {
        const { n } = db.prepare("SELECT COUNT(*) AS n FROM users WHERE family_id = ? AND role = 'parent' AND active = 1 AND id != ?").get(req.user.family_id, m.id);
        if (n === 0) throw bad('There must be at least one active parent');
      }
    }
    const hash = b.password ? auth.hashPassword(password(b.password, m.role)) : m.password_hash;
    db.prepare('UPDATE users SET name = ?, username = ?, active = ?, password_hash = ? WHERE id = ?').run(name, user, active, hash, m.id);
    if (b.password || !active) db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(m.id, req.token || '');
    res.json({ id: m.id, role: m.role, name, username: user, active: !!active });
  });

  // ---------- expenses ----------
  app.get('/api/expenses', requireUser, (req, res) => {
    const where = ['e.family_id = ?'];
    const args = [req.user.family_id];
    const q = req.query;
    if (req.user.role === 'child') { where.push('e.child_id = ?'); args.push(req.user.id); }
    else if (q.child_id) { where.push('e.child_id = ?'); args.push(Number(q.child_id)); }
    if (q.status) {
      const statuses = String(q.status).split(',').filter((s) => ['pending', 'approved', 'rejected', 'paid'].includes(s));
      if (statuses.length) { where.push(`e.status IN (${statuses.map(() => '?').join(',')})`); args.push(...statuses); }
    }
    if (q.category) { where.push('e.category = ?'); args.push(String(q.category)); }
    if (q.from) { where.push('e.spent_on >= ?'); args.push(isoDate(q.from, 'From')); }
    if (q.to) { where.push('e.spent_on <= ?'); args.push(isoDate(q.to, 'To')); }
    if (q.q) { where.push('(e.description LIKE ? OR e.notes LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`); }
    const order = q.status === 'pending' ? 'e.created_at ASC, e.id ASC' : 'e.spent_on DESC, e.id DESC';
    const rows = db.prepare(`${expenseSelect} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 1000`).all(...args);
    res.json(rows.map(shapeExpense));
  });

  app.get('/api/expenses/:id', requireUser, (req, res) => res.json(shapeExpense(loadExpense(req, req.params.id))));

  app.post('/api/expenses', requireUser, asyncRoute(async (req, res) => {
    const b = req.body || {};
    const childId = req.user.role === 'child' ? req.user.id : getChild(req.user.family_id, b.child_id).id;
    const description = str(b.description, 'What you bought', { max: 120 });
    const original = pence(b.amount, 'Amount', 1_000_000_000);
    const category = CATEGORIES.includes(b.category) ? b.category : 'Other';
    const spentOn = isoDate(b.spent_on || today(), 'Date');
    if (spentOn > today()) throw bad("The date can't be in the future");
    const notes = str(b.notes, 'Notes', { max: 1000, required: false });
    const price = await priceClaim(req.user.currency, { currency: b.currency || req.user.currency, original, spentOn, manualRate: b.fx_rate });
    const receiptFile = b.receipt ? saveReceipt(b.receipt) : null;
    const r = db.prepare(`INSERT INTO expenses (family_id, child_id, description, amount_pence, category, spent_on, notes, receipt_file,
        currency, original_amount_pence, fx_rate, fx_date, fx_source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.user.family_id, childId, description, price.home, category, spentOn, notes, receiptFile,
      price.currency, price.original, price.rate, price.fxDate, price.source);
    db.prepare('UPDATE users SET last_currency = ? WHERE id = ?').run(price.currency, req.user.id);
    const created = loadExpense(req, r.lastInsertRowid);
    fireAndForget(notifier.claimCreated(created, req.user));
    res.status(201).json(shapeExpense(created));
  }));

  app.patch('/api/expenses/:id', requireUser, asyncRoute(async (req, res) => {
    const e = loadExpense(req, req.params.id);
    if (req.user.role === 'child' && e.status !== 'pending') throw bad('You can only change claims that are still waiting for approval');
    if (e.status === 'paid') throw bad('This claim has been paid. Undo the payment first to change it.');
    const b = req.body || {};
    const description = b.description !== undefined ? str(b.description, 'What you bought', { max: 120 }) : e.description;
    const original = b.amount !== undefined ? pence(b.amount, 'Amount', 1_000_000_000) : (e.original_amount_pence ?? e.amount_pence);
    const currency = b.currency !== undefined ? b.currency : (e.currency || req.user.currency);
    const category = b.category !== undefined ? (CATEGORIES.includes(b.category) ? b.category : 'Other') : e.category;
    const spentOn = b.spent_on !== undefined ? isoDate(b.spent_on, 'Date') : e.spent_on;
    if (spentOn > today()) throw bad("The date can't be in the future");
    const notes = b.notes !== undefined ? str(b.notes, 'Notes', { max: 1000, required: false }) : e.notes;
    // Keep a manual rate unless it's replaced; re-look-up an automatic one if the currency or date changed.
    let manualRate = b.fx_rate;
    if (manualRate === undefined && e.fx_source === 'manual' && currency === e.currency) manualRate = e.fx_rate;
    let price;
    if (manualRate === undefined && currency === e.currency && spentOn === e.spent_on && e.fx_rate) {
      price = { currency, original, rate: e.fx_rate, fxDate: e.fx_date, source: e.fx_source, home: Math.round(original * e.fx_rate) };
      if (price.home < 1) throw bad('That amount is too small once converted');
    } else {
      price = await priceClaim(req.user.currency, { currency, original, spentOn, manualRate: manualRate === null ? undefined : manualRate });
    }
    let receiptFile = e.receipt_file;
    if (b.receipt === null) receiptFile = null;
    else if (b.receipt) receiptFile = saveReceipt(b.receipt);
    db.prepare(`UPDATE expenses SET description = ?, amount_pence = ?, category = ?, spent_on = ?, notes = ?, receipt_file = ?,
      currency = ?, original_amount_pence = ?, fx_rate = ?, fx_date = ?, fx_source = ?,
      approved_amount_pence = CASE WHEN approved_amount_pence > ? THEN ? ELSE approved_amount_pence END,
      updated_at = datetime('now') WHERE id = ?`).run(description, price.home, category, spentOn, notes, receiptFile,
      price.currency, price.original, price.rate, price.fxDate, price.source, price.home, price.home, e.id);
    if (receiptFile !== e.receipt_file) removeReceipt(e.receipt_file);
    res.json(shapeExpense(loadExpense(req, e.id)));
  }));

  app.delete('/api/expenses/:id', requireUser, (req, res) => {
    const e = loadExpense(req, req.params.id);
    if (req.user.role === 'child' && e.status !== 'pending') throw bad('You can only delete claims that are still waiting for approval');
    if (e.status === 'paid') throw bad('This claim has been paid. Undo the payment first to delete it.');
    db.prepare('DELETE FROM expenses WHERE id = ?').run(e.id);
    removeReceipt(e.receipt_file);
    res.json({ ok: true });
  });

  app.post('/api/expenses/:id/decision', requireParent, (req, res) => {
    const e = loadExpense(req, req.params.id);
    const b = req.body || {};
    if (e.status === 'paid') throw bad('This claim has already been paid');
    const note = str(b.note, 'Note', { max: 500, required: false });
    if (b.decision === 'approve') {
      const approved = b.amount !== undefined && b.amount !== null && b.amount !== '' ? pence(b.amount, 'Approved amount') : e.amount_pence;
      if (approved > e.amount_pence) throw bad("You can't approve more than was claimed");
      db.prepare(`UPDATE expenses SET status = 'approved', approved_amount_pence = ?, decision_note = ?, decided_by = ?,
        decided_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(approved, note, req.user.id, e.id);
    } else if (b.decision === 'reject') {
      db.prepare(`UPDATE expenses SET status = 'rejected', approved_amount_pence = NULL, decision_note = ?, decided_by = ?,
        decided_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(note, req.user.id, e.id);
    } else if (b.decision === 'reset') {
      db.prepare(`UPDATE expenses SET status = 'pending', approved_amount_pence = NULL, decision_note = NULL, decided_by = NULL,
        decided_at = NULL, updated_at = datetime('now') WHERE id = ?`).run(e.id);
    } else {
      throw bad('Decision must be approve, reject or reset');
    }
    const updated = loadExpense(req, e.id);
    notifier.decisionMade(updated);
    res.json(shapeExpense(updated));
  });

  app.get('/api/receipts/:file', requireUser, (req, res) => {
    const file = path.basename(req.params.file);
    const e = db.prepare('SELECT child_id FROM expenses WHERE receipt_file = ? AND family_id = ?').get(file, req.user.family_id);
    if (!e || (req.user.role === 'child' && e.child_id !== req.user.id)) throw new HttpError(404, 'Not found');
    res.set('Cache-Control', 'private, max-age=86400');
    res.sendFile(path.join(receiptDir, file));
  });

  // ---------- balances & payments ----------
  app.get('/api/balances', requireUser, (req, res) => {
    const rows = db.prepare(`
      SELECT u.id, u.name, u.active,
        COALESCE(SUM(CASE WHEN e.status = 'pending' THEN 1 END), 0) AS pending_count,
        COALESCE(SUM(CASE WHEN e.status = 'pending' THEN e.amount_pence END), 0) AS pending_pence,
        COALESCE(SUM(CASE WHEN e.status = 'approved' THEN 1 END), 0) AS owed_count,
        COALESCE(SUM(CASE WHEN e.status = 'approved' THEN e.approved_amount_pence END), 0) AS owed_pence,
        COALESCE(SUM(CASE WHEN e.status = 'paid' THEN e.approved_amount_pence END), 0) AS paid_pence
      FROM users u LEFT JOIN expenses e ON e.child_id = u.id
      WHERE u.family_id = ? AND u.role = 'child' ${req.user.role === 'child' ? 'AND u.id = ?' : ''}
      GROUP BY u.id ORDER BY u.active DESC, u.name`).all(...[req.user.family_id, ...(req.user.role === 'child' ? [req.user.id] : [])]);
    res.json(rows.map((r) => ({
      child_id: r.id, name: r.name, active: !!r.active,
      pending_count: r.pending_count, pending: r.pending_pence / 100,
      owed_count: r.owed_count, owed: r.owed_pence / 100, paid: r.paid_pence / 100,
    })));
  });

  app.get('/api/payments', requireUser, (req, res) => {
    const where = ['p.family_id = ?'];
    const args = [req.user.family_id];
    if (req.user.role === 'child') { where.push('p.child_id = ?'); args.push(req.user.id); }
    else if (req.query.child_id) { where.push('p.child_id = ?'); args.push(Number(req.query.child_id)); }
    const rows = db.prepare(`
      SELECT p.*, c.name AS child_name, r.name AS recorded_by_name,
        (SELECT COUNT(*) FROM expenses e WHERE e.payment_id = p.id) AS item_count
      FROM payments p JOIN users c ON c.id = p.child_id JOIN users r ON r.id = p.recorded_by
      WHERE ${where.join(' AND ')} ORDER BY p.paid_on DESC, p.id DESC LIMIT 500`).all(...args);
    res.json(rows.map((p) => ({
      id: p.id, child_id: p.child_id, child_name: p.child_name, amount: p.amount_pence / 100,
      method: p.method, reference: p.reference, paid_on: p.paid_on, recorded_by_name: p.recorded_by_name,
      item_count: p.item_count, created_at: p.created_at,
    })));
  });

  app.post('/api/payments', requireParent, (req, res) => {
    const b = req.body || {};
    const child = getChild(req.user.family_id, b.child_id);
    const ids = Array.isArray(b.expense_ids) ? [...new Set(b.expense_ids.map(Number).filter(Number.isInteger))] : [];
    if (!ids.length) throw bad('Pick at least one approved claim to pay');
    const method = PAYMENT_METHODS.includes(b.method) ? b.method : 'Other';
    const reference = str(b.reference, 'Reference', { max: 120, required: false });
    const paidOn = isoDate(b.paid_on || today(), 'Payment date');
    const id = tx(db, () => {
      const rows = db.prepare(`SELECT id, approved_amount_pence FROM expenses
        WHERE id IN (${ids.map(() => '?').join(',')}) AND family_id = ? AND child_id = ? AND status = 'approved'`)
        .all(...ids, req.user.family_id, child.id);
      if (rows.length !== ids.length) throw bad('Some of those claims are not approved or belong to someone else');
      const total = rows.reduce((s, r) => s + r.approved_amount_pence, 0);
      const pid = db.prepare(`INSERT INTO payments (family_id, child_id, amount_pence, method, reference, paid_on, recorded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(req.user.family_id, child.id, total, method, reference, paidOn, req.user.id).lastInsertRowid;
      const upd = db.prepare("UPDATE expenses SET status = 'paid', payment_id = ?, updated_at = datetime('now') WHERE id = ?");
      for (const r of rows) upd.run(pid, r.id);
      return Number(pid);
    });
    const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
    fireAndForget(notifier.paymentRecorded(p, ids.length));
    res.status(201).json({ id, child_id: child.id, amount: p.amount_pence / 100, method, reference, paid_on: paidOn, item_count: ids.length });
  });

  app.delete('/api/payments/:id', requireParent, (req, res) => {
    const p = db.prepare('SELECT id FROM payments WHERE id = ? AND family_id = ?').get(Number(req.params.id), req.user.family_id);
    if (!p) throw new HttpError(404, 'Payment not found');
    tx(db, () => {
      db.prepare("UPDATE expenses SET status = 'approved', payment_id = NULL, updated_at = datetime('now') WHERE payment_id = ?").run(p.id);
      db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
    });
    res.json({ ok: true });
  });

  // ---------- exchange rates ----------
  app.get('/api/fx', requireUser, asyncRoute(async (req, res) => {
    const from = String(req.query.from || '');
    const date = isoDate(req.query.date || today(), 'Date');
    if (!CURRENCIES.includes(from)) throw bad('Unsupported currency');
    try {
      const r = await fx.getRate(from, req.user.currency, date > today() ? today() : date);
      res.json({ from, to: req.user.currency, ...r });
    } catch (err) {
      if (!(err instanceof FxError)) throw err;
      throw new HttpError(503, `Couldn't look up the ${from} → ${req.user.currency} rate right now. You can type the rate in yourself.`);
    }
  }));

  // ---------- notifications ----------

  app.get('/api/push/config', requireUser, (req, res) => {
    const devices = db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?').get(req.user.id).n;
    res.json({ publicKey: vapid.publicKey, devices, prefs: notifier.prefs(req.user.id) });
  });

  app.post('/api/push/subscribe', requireUser, (req, res) => {
    const sub = (req.body || {}).subscription || {};
    const endpoint = String(sub.endpoint || '');
    const { p256dh, auth: authKey } = sub.keys || {};
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !authKey) throw bad('Invalid push subscription');
    db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
      user_agent = excluded.user_agent`).run(req.user.id, endpoint, String(p256dh), String(authKey), String(req.headers['user-agent'] || '').slice(0, 300));
    res.status(201).json({ ok: true });
  });

  app.post('/api/push/unsubscribe', requireUser, (req, res) => {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(String((req.body || {}).endpoint || ''), req.user.id);
    res.json({ ok: true });
  });

  app.post('/api/push/test', requireUser, asyncRoute(async (req, res) => {
    const r = await notifier.sendToUsers([req.user.id], {
      title: '🔔 Bank of Dad notifications are on',
      body: req.user.role === 'parent' ? "You'll hear about new claims and money you still owe." : "You'll hear when your claims are approved and paid.",
      url: '/#/account', tag: 'test',
    });
    if (!r.sent) throw bad(r.failed ? 'Could not reach this device. Try turning notifications off and on again.' : 'No devices are set up for notifications yet');
    res.json(r);
  }));

  app.patch('/api/me/notifications', requireUser, (req, res) => {
    const cur = notifier.prefs(req.user.id);
    const b = req.body || {};
    const next = Object.fromEntries(PREF_KEYS.map((k) => [k, b[k] !== undefined ? (b[k] ? 1 : 0) : (cur[k] ? 1 : 0)]));
    db.prepare(`INSERT INTO notify_prefs (user_id, new_claims, decisions, payments, reminders) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET new_claims = excluded.new_claims, decisions = excluded.decisions,
      payments = excluded.payments, reminders = excluded.reminders`).run(req.user.id, next.new_claims, next.decisions, next.payments, next.reminders);
    res.json(notifier.prefs(req.user.id));
  });

  app.post('/api/reminders/send', requireParent, asyncRoute(async (req, res) => {
    res.json(await notifier.sendReminders(req.user.family_id));
  }));

  // ---------- receipt reading ----------
  app.post('/api/receipts/scan', requireUser, asyncRoute(async (req, res) => {
    if (!ocrEnabled) throw new HttpError(503, 'Receipt reading is switched off on this server');
    const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String((req.body || {}).image || ''));
    if (!m) throw bad('Send a JPEG, PNG or WebP photo');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length > MAX_RECEIPT_BYTES) throw bad('Photo is too large (max 5 MB)');
    let text;
    try {
      text = await readReceiptText(buf);
    } catch (err) {
      log.error?.('Receipt OCR failed', err);
      throw new HttpError(502, "Couldn't read that photo. You can still type the details in.");
    }
    const fields = receipt.parseReceipt(text, { monthFirst: req.user.currency === 'USD' });
    res.json({ ...fields, text: text.slice(0, 4000) });
  }));

  // ---------- analytics ----------
  app.get('/api/analytics', requireUser, (req, res) => {
    const where = ['e.family_id = ?'];
    const args = [req.user.family_id];
    if (req.user.role === 'child') { where.push('e.child_id = ?'); args.push(req.user.id); }
    else if (req.query.child_id) { where.push('e.child_id = ?'); args.push(Number(req.query.child_id)); }
    if (req.query.from) { where.push('e.spent_on >= ?'); args.push(isoDate(req.query.from, 'From')); }
    if (req.query.to) { where.push('e.spent_on <= ?'); args.push(isoDate(req.query.to, 'To')); }
    const W = where.join(' AND ');
    // "Spend" = what was actually approved (approved + paid). Pending/rejected are reported separately.
    const SPEND = "CASE WHEN e.status IN ('approved','paid') THEN e.approved_amount_pence ELSE 0 END";
    const totals = db.prepare(`SELECT
        COUNT(*) AS claims,
        COALESCE(SUM(e.amount_pence), 0) AS claimed,
        COALESCE(SUM(${SPEND}), 0) AS approved,
        COALESCE(SUM(CASE WHEN e.status = 'paid' THEN e.approved_amount_pence END), 0) AS paid,
        COALESCE(SUM(CASE WHEN e.status = 'approved' THEN e.approved_amount_pence END), 0) AS owed,
        COALESCE(SUM(CASE WHEN e.status = 'pending' THEN e.amount_pence END), 0) AS pending,
        COALESCE(SUM(CASE WHEN e.status = 'rejected' THEN e.amount_pence END), 0) AS rejected,
        COUNT(CASE WHEN e.status IN ('approved','paid') THEN 1 END) AS approved_count,
        COUNT(CASE WHEN e.status = 'rejected' THEN 1 END) AS rejected_count,
        MIN(e.spent_on) AS first_date, MAX(e.spent_on) AS last_date
      FROM expenses e WHERE ${W}`).get(...args);
    const byCategory = db.prepare(`SELECT e.category, COUNT(*) AS count, SUM(${SPEND}) AS approved, SUM(e.amount_pence) AS claimed
      FROM expenses e WHERE ${W} AND e.status != 'rejected' GROUP BY e.category ORDER BY approved DESC, claimed DESC`).all(...args);
    const byMonth = db.prepare(`SELECT substr(e.spent_on, 1, 7) AS month, COUNT(*) AS count, SUM(${SPEND}) AS approved, SUM(e.amount_pence) AS claimed
      FROM expenses e WHERE ${W} AND e.status != 'rejected' GROUP BY month ORDER BY month`).all(...args);
    const byChild = db.prepare(`SELECT e.child_id, c.name, COUNT(*) AS count, SUM(${SPEND}) AS approved, SUM(e.amount_pence) AS claimed
      FROM expenses e JOIN users c ON c.id = e.child_id WHERE ${W} AND e.status != 'rejected' GROUP BY e.child_id ORDER BY c.name`).all(...args);
    const topItems = db.prepare(`${expenseSelect} WHERE ${W} AND e.status IN ('approved','paid')
      ORDER BY e.approved_amount_pence DESC LIMIT 5`).all(...args);
    const p = (v) => (v || 0) / 100;
    const decided = totals.approved_count + totals.rejected_count;
    res.json({
      totals: {
        claims: totals.claims, claimed: p(totals.claimed), approved: p(totals.approved), paid: p(totals.paid),
        owed: p(totals.owed), pending: p(totals.pending), rejected: p(totals.rejected),
        approval_rate: decided ? totals.approved_count / decided : null,
        average_claim: totals.claims ? p(totals.claimed) / totals.claims : 0,
        first_date: totals.first_date, last_date: totals.last_date,
      },
      byCategory: byCategory.map((r) => ({ category: r.category, count: r.count, approved: p(r.approved), claimed: p(r.claimed) })),
      byMonth: byMonth.map((r) => ({ month: r.month, count: r.count, approved: p(r.approved), claimed: p(r.claimed) })),
      byChild: byChild.map((r) => ({ child_id: r.child_id, name: r.name, count: r.count, approved: p(r.approved), claimed: p(r.claimed) })),
      topItems: topItems.map(shapeExpense),
    });
  });

  app.get('/api/export.csv', requireUser, (req, res) => {
    const where = ['e.family_id = ?'];
    const args = [req.user.family_id];
    if (req.user.role === 'child') { where.push('e.child_id = ?'); args.push(req.user.id); }
    else if (req.query.child_id) { where.push('e.child_id = ?'); args.push(Number(req.query.child_id)); }
    if (req.query.from) { where.push('e.spent_on >= ?'); args.push(isoDate(req.query.from, 'From')); }
    if (req.query.to) { where.push('e.spent_on <= ?'); args.push(isoDate(req.query.to, 'To')); }
    const rows = db.prepare(`${expenseSelect} WHERE ${where.join(' AND ')} ORDER BY e.spent_on, e.id`).all(...args);
    const cell = (v) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['Date', 'Child', 'Description', 'Category', `Claimed (${req.user.currency})`, `Approved (${req.user.currency})`, 'Status', 'Paid on', 'Payment method', 'Notes', 'Parent note',
      'Spent in currency', 'Amount spent', 'Exchange rate', 'Rate date', 'Rate source'];
    const lines = [header.join(',')].concat(rows.map((e) => [
      e.spent_on, e.child_name, e.description, e.category, (e.amount_pence / 100).toFixed(2),
      e.approved_amount_pence == null ? '' : (e.approved_amount_pence / 100).toFixed(2),
      e.status, e.paid_on, e.payment_method, e.notes, e.decision_note,
      e.currency || req.user.currency, ((e.original_amount_pence ?? e.amount_pence) / 100).toFixed(2), e.fx_rate ?? 1, e.fx_date,
      e.fx_source === 'auto' ? 'ECB reference rate' : e.fx_source === 'manual' ? 'Entered manually' : '',
    ].map(cell).join(',')));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="bank-of-dad-${today()}.csv"`);
    res.send('\uFEFF' + lines.join('\r\n') + '\r\n');
  });

  app.use('/api', (req, res, next) => next(new HttpError(404, 'Not found')));

  // ---------- static front end ----------
  const pub = path.join(__dirname, '..', 'public');
  app.use(express.static(pub, { index: 'index.html', maxAge: 0 }));
  app.get('*', (req, res) => res.sendFile(path.join(pub, 'index.html')));

  // ---------- errors ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That upload is too big' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 && !err.expose ? 'Something went wrong' : err.message });
  });

  app.locals.db = db;
  app.locals.notifier = notifier;
  app.locals.close = async () => { notifier.stop(); await receipt.shutdown(); };
  return app;
}

module.exports = { createApp, CATEGORIES, PAYMENT_METHODS };
