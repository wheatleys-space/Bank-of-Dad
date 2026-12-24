// Bank of Dad API. Runs on Cloudflare Workers (D1 database, KV for receipt photos) and, for local use
// and tests, on Node with an SQLite file. Everything platform-specific is passed in: see worker.js and server.js.
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { Buffer } from 'node:buffer';
import { ensureSchema } from './schema.js';
import { hashCredential, verifyKey, saltOf, decoySalt, randomToken, isKey } from './passwords.js';
import { createNotifier, PREF_KEYS, localParts } from './notify.js';
import { createFx, frankfurter, CURRENCIES, DEFAULT_CURRENCY, FxError } from './fx.js';
import { pushSender, generateVAPIDKeys } from './push.js';
import { KDF_ITERATIONS } from '../public/kdf.js';

export const CATEGORIES = [
  'Food & snacks', 'Transport', 'School', 'Clothes', 'Entertainment',
  'Gifts', 'Hobbies & sport', 'Tech & games', 'Toiletries', 'Other',
];
export const PAYMENT_METHODS = ['Bank transfer', 'Cash', 'Added to pocket money', 'Other'];
export const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
  + "worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': CSP,
};
const RECEIPT_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const COOKIE = 'bod_session';
const SESSION_DAYS = 30;
const LOGIN_MAX_FAILS = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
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
function username(v) {
  const s = str(v, 'Username', { max: 40 }).toLowerCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(s)) throw bad('Username can only use letters, numbers, dots, dashes and underscores');
  return s;
}
async function credential(v) {
  const hash = await hashCredential(v);
  if (!hash) throw bad('Please choose a password');
  return hash;
}
function timeZone(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const tz = String(v);
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { throw bad('Unknown time zone'); }
  return tz;
}
const escHtml = (v) => String(v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const intId = (v) => (Number.isInteger(Number(v)) ? Number(v) : -1);

/**
 * @param {object} o
 * @param {D1Database} o.db
 * @param {{ put(name, bytes, type), get(name), delete(name) }} o.receipts  where receipt photos are kept
 * @param {object} [o.env]  settings: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, FX_RATES, FX_API_URL, SETUP_CODE
 */
export function createApp({ db, receipts, env = {}, fxFetcher, pushSender: sendOverride, log = console, now = () => Date.now() }) {
  const q = (sql, ...a) => db.prepare(sql).bind(...a);
  const one = (sql, ...a) => q(sql, ...a).first();
  const all = async (sql, ...a) => (await q(sql, ...a).all()).results;
  const run = (sql, ...a) => q(sql, ...a).run();

  let schemaReady = null;
  const ready = () => (schemaReady ??= ensureSchema(db).catch((err) => { schemaReady = null; throw err; }));

  /** A value generated once and kept in app_settings (first writer wins if two instances race). */
  async function setting(key, make) {
    const row = await one('SELECT value FROM app_settings WHERE key = ?', key);
    if (row) return JSON.parse(row.value);
    await run('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', key, JSON.stringify(make()));
    return JSON.parse((await one('SELECT value FROM app_settings WHERE key = ?', key)).value);
  }
  let vapidCache;
  const getVapid = async () => (vapidCache ??= env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
    ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
    : await setting('vapid', generateVAPIDKeys));
  const serverSecret = () => setting('secret', () => randomToken(32));

  const fx = createFx({
    db, enabled: env.FX_RATES !== 'off',
    fetcher: fxFetcher || frankfurter(env.FX_API_URL || undefined),
  });
  const notifier = createNotifier({
    db, log, now,
    sender: sendOverride || pushSender({ getVapid, subject: env.VAPID_SUBJECT || 'mailto:bank-of-dad@example.com' }),
  });

  const today = (user) => localParts(new Date(now()), user.time_zone).date;

  /** Keep working after the response is sent (Cloudflare needs waitUntil; Node just lets it run). */
  function later(c, task) {
    const p = Promise.resolve().then(task).catch((err) => log.error?.('Background task failed', err));
    try { c.executionCtx.waitUntil(p); } catch { /* not on Workers */ }
    return p;
  }

  const app = new Hono();

  app.use('*', async (c, next) => {
    await next();
    const own = c.res.headers.get('X-Own-Policy');
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (own && (k === 'Content-Security-Policy' || k === 'X-Frame-Options')) continue;
      c.header(k, v);
    }
    if (own) c.res.headers.delete('X-Own-Policy');
  });
  app.use('/api/*', bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => c.json({ error: 'That upload is too big' }, 413) }));
  const session = async (c, next) => {
    // Only accept JSON bodies on writes (blocks simple cross-site form posts).
    const type = c.req.header('content-type');
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(c.req.method) && type && !/^application\/json\b/i.test(type)) {
      throw new HttpError(415, 'Expected JSON');
    }
    await ready();
    const token = getCookie(c, COOKIE);
    c.set('token', token);
    c.set('user', token ? await one(`
      SELECT u.id, u.family_id, u.role, u.name, u.username, u.last_currency, u.avatar,
             f.name AS family_name, f.currency, f.time_zone, f.shopping_approver_id, f.cabana_check_in, f.cabana_check_out, f.shop_order_by, f.shop_delivery, f.shop_delivery_time, f.shop_settled
      FROM sessions s JOIN users u ON u.id = s.user_id JOIN families f ON f.id = u.family_id
      WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`, token, new Date(now()).toISOString()) : null);
    await next();
  };
  app.use('/api/*', session);
  app.use('/trip/*', session);

  const body = async (c) => {
    if (!c.req.header('content-type')) return {};
    try { return (await c.req.json()) || {}; } catch { throw bad('Invalid JSON'); }
  };
  const requireUser = async (c, next) => {
    if (!c.get('user')) throw new HttpError(401, 'Please log in');
    await next();
  };
  const requireParent = async (c, next) => {
    const u = c.get('user');
    if (!u) throw new HttpError(401, 'Please log in');
    if (u.role !== 'parent') throw new HttpError(403, 'Only parents can do that');
    await next();
  };

  async function startSession(c, userId) {
    const token = randomToken(32);
    const expires = new Date(now() + SESSION_DAYS * 864e5);
    await run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', token, userId, expires.toISOString());
    setCookie(c, COOKIE, token, {
      httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:', maxAge: SESSION_DAYS * 86400, path: '/',
    });
    return token;
  }
  const sessionUser = (token) => one(`
    SELECT u.id, u.family_id, u.role, u.name, u.username, u.last_currency, u.avatar, f.name AS family_name, f.currency, f.time_zone, f.shopping_approver_id, f.cabana_check_in, f.cabana_check_out, f.shop_order_by, f.shop_delivery, f.shop_delivery_time, f.shop_settled
    FROM sessions s JOIN users u ON u.id = s.user_id JOIN families f ON f.id = u.family_id WHERE s.token = ?`, token);

  async function publicMe(u) {
    const shopper = await shoppingApprover(u);
    return {
      avatar: avatarOf(u),
      shopping: {
        approver_id: shopper?.id ?? null, approver_name: shopper?.name ?? null, can_decide: canDecideShopping(u, shopper),
        order_by: u.shop_order_by ?? null, delivery: u.shop_delivery ?? null, delivery_time: u.shop_delivery_time ?? null, delivered: !!u.shop_delivery && u.shop_settled === u.shop_delivery,
      },
      id: u.id, role: u.role, name: u.name, username: u.username,
      family: { name: u.family_name, currency: u.currency, time_zone: u.time_zone, cabana: cabanaTimes(u) },
      // New claims default to the currency this person used last.
      last_currency: CURRENCIES.includes(u.last_currency) ? u.last_currency : u.currency,
    };
  }

  // ---------- avatars ----------
  // Everyone gets an animal. Until one is chosen, a few names have their own, and everyone else
  // gets one picked from their id so it stays the same.
  const AVATARS = ['giraffe', 'elephant', 'koala', 'rabbit', 'fox', 'panda', 'lion', 'bear',
    'blonde-long', 'blonde-ponytail', 'strawberry-long', 'strawberry-braid', 'clubhouse-cap', 'cap-sunnies', 'dark-long', 'dark-shoulder'];
  const NAMED = { mel: 'giraffe', mum: 'giraffe', mom: 'giraffe', dave: 'elephant', david: 'elephant', dad: 'elephant', lana: 'koala', izzy: 'rabbit', isabel: 'rabbit', isabella: 'rabbit' };
  const SPARE = ['fox', 'panda', 'lion', 'bear'];
  // A family's own photo, kept with the receipts and only served to that family.
  const PHOTO_RE = /^photo:(av-[A-Za-z0-9_-]+\.(?:jpg|png|webp))(?:~[0-9a-f]{6})?$/;
  function avatarOf(u) {
    if (AVATARS.includes(u.avatar) || PHOTO_RE.test(u.avatar || '')) return u.avatar;
    const first = String(u.name || '').trim().split(/\s+/)[0].toLowerCase();
    return NAMED[first] || SPARE[(Number(u.id) || 0) % SPARE.length];
  }
  const avatarKey = async (v, familyId) => {
    const photo = PHOTO_RE.exec(String(v));
    if (photo) {
      if (!(await one('SELECT 1 AS ok FROM avatar_photos WHERE file = ? AND family_id = ?', photo[1], familyId))) throw bad('Unknown photo');
      return v;
    }
    if (!AVATARS.includes(v)) throw bad('Unknown avatar');
    return v;
  };

  // ---------- shopping list: who decides ----------
  // The family can name the parent who runs Mum's Shopping List. If nobody is chosen, a parent
  // called Mel or Mum is assumed; failing that, any parent can decide.
  async function shoppingApprover(u) {
    const parents = await all("SELECT id, name FROM users WHERE family_id = ? AND role = 'parent' AND active = 1 ORDER BY id", u.family_id);
    const chosen = parents.find((p) => p.id === u.shopping_approver_id);
    if (chosen) return chosen;
    const guess = parents.filter((p) => /^(mel|mum|mom|mummy|mommy)\b/i.test(p.name.trim()));
    return guess.length === 1 ? guess[0] : null;
  }
  const cabanaTimes = (u) => ({ check_in: u.cabana_check_in ?? 18, check_out: u.cabana_check_out ?? 8 });
  const canDecideShopping = (u, approver) => (approver ? approver.id === u.id : u.role === 'parent');

  // ---------- helpers ----------
  async function getChild(familyId, childId) {
    const c = await one("SELECT id, name FROM users WHERE id = ? AND family_id = ? AND role = 'child'", intId(childId), familyId);
    if (!c) throw bad('Unknown child');
    return c;
  }
  const expenseSelect = `
    SELECT e.*, c.name AS child_name, d.name AS decided_by_name,
           p.paid_on, p.method AS payment_method, p.reference AS payment_reference
    FROM expenses e
    JOIN users c ON c.id = e.child_id
    LEFT JOIN users d ON d.id = e.decided_by
    LEFT JOIN payments p ON p.id = e.payment_id`;
  async function loadExpense(user, id) {
    const e = await one(`${expenseSelect} WHERE e.id = ? AND e.family_id = ?`, intId(id), user.family_id);
    if (!e || (user.role === 'child' && e.child_id !== user.id)) throw new HttpError(404, 'Expense not found');
    return e;
  }
  function shapeExpense(e) {
    return {
      id: e.id, child_id: e.child_id, child_name: e.child_name,
      description: e.description, category: e.category, spent_on: e.spent_on, notes: e.notes,
      amount: e.amount_pence / 100,
      currency: e.currency,
      original_amount: e.original_amount_pence / 100,
      fx_rate: e.fx_rate, fx_date: e.fx_date, fx_source: e.fx_source,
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

  async function saveReceipt(dataUrl) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m) throw bad('Receipt must be a JPEG, PNG or WebP image');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > MAX_RECEIPT_BYTES) throw bad('Receipt image is too large (max 5 MB)');
    const name = `${randomToken(16)}.${RECEIPT_TYPES[m[1]]}`;
    await receipts.put(name, new Uint8Array(bytes), m[1]);
    return name;
  }
  const removeReceipt = (c, name) => name && later(c, () => receipts.delete(name));

  // ---------- setup & auth ----------
  app.get('/api/status', async (c) => {
    const { n } = await one('SELECT COUNT(*) AS n FROM families');
    return c.json({
      needsSetup: n === 0, setupCodeRequired: n === 0 && !!env.SETUP_CODE, loggedIn: !!c.get('user'),
      currencies: CURRENCIES, defaultCurrency: DEFAULT_CURRENCY,
    });
  });

  app.post('/api/setup', async (c) => {
    if (await one('SELECT 1 AS x FROM families')) throw new HttpError(409, 'Bank of Dad is already set up');
    const b = await body(c);
    if (env.SETUP_CODE && String(b.setupCode || '') !== String(env.SETUP_CODE)) throw new HttpError(403, 'That setup code is wrong');
    const familyName = str(b.familyName, 'Family name', { max: 80 });
    const currency = CURRENCIES.includes(b.currency) ? b.currency : DEFAULT_CURRENCY;
    const tz = timeZone(b.timeZone, 'Australia/Sydney');
    const name = str(b.name, 'Your name', { max: 60 });
    const user = username(b.username);
    const hash = await credential(b.password);
    // Both inserts happen only if there's still no family, so two simultaneous setups can't both win.
    const [fam, parent] = await db.batch([
      q('INSERT INTO families (name, currency, time_zone) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM families)', familyName, currency, tz),
      q(`INSERT INTO users (family_id, role, name, username, password_hash)
         SELECT last_insert_rowid(), 'parent', ?, ?, ? WHERE changes() = 1`, name, user, hash),
    ]);
    if (fam.meta.changes !== 1 || parent.meta.changes !== 1) throw new HttpError(409, 'Bank of Dad is already set up');
    const token = await startSession(c, parent.meta.last_row_id);
    return c.json({ me: await publicMe(await sessionUser(token)) }, 201);
  });

  // Step 1 of logging in: the browser fetches the salt, stretches the password with it, then sends the key.
  app.post('/api/login/salt', async (c) => {
    const name = String((await body(c)).username || '').trim().toLowerCase();
    const u = name ? await one('SELECT password_hash FROM users WHERE username = ? AND active = 1', name) : null;
    const s = u && saltOf(u.password_hash);
    return c.json(s || { salt: await decoySalt(await serverSecret(), name), iterations: KDF_ITERATIONS });
  });

  app.post('/api/login', async (c) => {
    const b = await body(c);
    const name = String(b.username || '').trim().toLowerCase();
    const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0].trim() || 'local';
    const key = `${ip}|${name}`;
    const t = now();
    const hits = await one('SELECT fails, first_at FROM login_attempts WHERE key = ?', key);
    if (hits && t - hits.first_at < LOGIN_WINDOW_MS && hits.fails >= LOGIN_MAX_FAILS) {
      throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
    }
    const u = await one('SELECT id, password_hash FROM users WHERE username = ? AND active = 1', name);
    if (!u || !(await verifyKey(b.key, u.password_hash))) {
      await run(`INSERT INTO login_attempts (key, fails, first_at) VALUES (?, 1, ?)
        ON CONFLICT(key) DO UPDATE SET fails = CASE WHEN ? - first_at > ? THEN 1 ELSE fails + 1 END,
          first_at = CASE WHEN ? - first_at > ? THEN ? ELSE first_at END`, key, t, t, LOGIN_WINDOW_MS, t, LOGIN_WINDOW_MS, t);
      throw new HttpError(401, 'Wrong username or password');
    }
    await run('DELETE FROM login_attempts WHERE key = ?', key);
    const token = await startSession(c, u.id);
    return c.json({ me: await publicMe(await sessionUser(token)) });
  });

  app.post('/api/logout', async (c) => {
    const token = c.get('token');
    if (token) await run('DELETE FROM sessions WHERE token = ?', token);
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.get('/api/me', requireUser, async (c) => c.json({
    me: await publicMe(c.get('user')), categories: CATEGORIES, paymentMethods: PAYMENT_METHODS, currencies: CURRENCIES,
  }));

  app.patch('/api/me', requireUser, async (c) => {
    const me = c.get('user');
    const b = await body(c);
    if (b.avatar !== undefined) await run('UPDATE users SET avatar = ? WHERE id = ?', await avatarKey(b.avatar, me.family_id), me.id);
    return c.json({ me: await publicMe(await one(`SELECT u.*, f.name AS family_name, f.currency, f.time_zone, f.shopping_approver_id, f.cabana_check_in,
      f.cabana_check_out, f.shop_order_by, f.shop_delivery, f.shop_delivery_time, f.shop_settled FROM users u JOIN families f ON f.id = u.family_id WHERE u.id = ?`, me.id)) });
  });

  // Everyone in the family, for names and avatars.
  app.get('/api/people', requireUser, async (c) => {
    const me = c.get('user');
    const rows = await all('SELECT id, role, name, avatar FROM users WHERE family_id = ? AND active = 1 ORDER BY role DESC, name', me.family_id);
    return c.json(rows.map((r) => ({ id: r.id, role: r.role, name: r.name, avatar: avatarOf(r) })));
  });

  // Recent goings-on for the Home screen. Kids see their own claims, payments and lifts, plus the shared
  // shopping list and Cabana; parents see everything.
  app.get('/api/activity', requireUser, async (c) => {
    const me = c.get('user');
    const kid = me.role === 'child';
    const since = new Date(now() - 21 * 864e5).toISOString().replace('T', ' ').slice(0, 19);
    const mine = (col) => (kid ? `AND ${col} = ${Number(me.id)}` : '');
    const rows = await all(`
      SELECT 'claim' AS kind, e.created_at AS at, e.child_id AS actor, e.description AS what, e.amount_pence AS pence, e.id AS ref, NULL AS extra
        FROM expenses e WHERE e.family_id = ?1 AND e.created_at >= ?2 ${mine('e.child_id')}
      UNION ALL SELECT CASE e.status WHEN 'rejected' THEN 'declined' ELSE 'approved' END, e.decided_at, e.decided_by, e.description,
          COALESCE(e.approved_amount_pence, e.amount_pence), e.id, (SELECT name FROM users WHERE id = e.child_id)
        FROM expenses e WHERE e.family_id = ?1 AND e.decided_at >= ?2 AND e.decided_by IS NOT NULL ${mine('e.child_id')}
      UNION ALL SELECT 'payment', p.created_at, p.recorded_by, p.method, p.amount_pence, p.id, (SELECT name FROM users WHERE id = p.child_id)
        FROM payments p WHERE p.family_id = ?1 AND p.created_at >= ?2 ${mine('p.child_id')}
      UNION ALL SELECT 'shopping', s.created_at, s.added_by, s.item, NULL, s.id, s.quantity
        FROM shopping_items s WHERE s.family_id = ?1 AND s.created_at >= ?2
      UNION ALL SELECT 'lift', t.created_at, t.created_by, t.from_place || ' → ' || t.to_place, NULL, t.id, (SELECT name FROM users WHERE id = t.child_id)
        FROM taxi_bookings t WHERE t.family_id = ?1 AND t.created_at >= ?2 ${mine('t.child_id')}
      UNION ALL SELECT 'cabana', k.created_at, k.created_by, k.start_date, NULL, k.id, (SELECT name FROM users WHERE id = k.user_id)
        FROM cabana_bookings k WHERE k.family_id = ?1 AND k.created_at >= ?2 AND k.status = 'active'
      ORDER BY at DESC LIMIT 15`, me.family_id, since);
    return c.json(rows.map((r) => ({
      kind: r.kind, at: `${String(r.at).replace(' ', 'T')}Z`, actor_id: r.actor, what: r.what,
      amount: r.pence == null ? null : r.pence / 100, ref: r.ref, other: r.extra,
    })));
  });

  app.post('/api/me/password', requireUser, async (c) => {
    const b = await body(c);
    const me = c.get('user');
    const u = await one('SELECT password_hash FROM users WHERE id = ?', me.id);
    if (!(await verifyKey(b.current, u.password_hash))) throw bad('Current password is wrong');
    const hash = await credential(b.password);
    await db.batch([
      q('UPDATE users SET password_hash = ? WHERE id = ?', hash, me.id),
      q('DELETE FROM sessions WHERE user_id = ? AND token != ?', me.id, c.get('token')),
    ]);
    return c.json({ ok: true });
  });

  // ---------- family & members (parents) ----------
  /** A date of birth as YYYY-MM-DD, or null to clear it. */
  const birthDate = (v) => {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const s = String(v);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) throw bad('Date of birth must be a real date');
    if (s < '1900-01-01' || s > new Date(now()).toISOString().slice(0, 10)) throw bad('Date of birth must be in the past');
    return s;
  };
  /** The day someone turns `years`. A 29 February birthday counts from 1 March in other years. */
  const birthdayAt = (dob, years) => {
    const y = Number(dob.slice(0, 4)) + years;
    const md = dob.slice(5);
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return md === '02-29' && !leap ? `${y}-03-01` : `${y}-${md}`;
  };
  app.get('/api/family', requireUser, async (c) => {
    const me = c.get('user');
    const members = await all(`SELECT id, role, name, username, active, avatar, birth_date, created_at FROM users
      WHERE family_id = ? ${me.role === 'child' ? "AND role = 'parent' AND active = 1" : ''}
      ORDER BY role DESC, name`, me.family_id);
    const f = await one('SELECT reminder_frequency, reminder_hour, reminder_weekday FROM families WHERE id = ?', me.family_id);
    return c.json({
      name: me.family_name, currency: me.currency, time_zone: me.time_zone,
      shopping_approver_id: me.shopping_approver_id ?? null,
      cabana: cabanaTimes(me),
      members: members.map((m) => ({ ...m, active: !!m.active, avatar: avatarOf(m) })),
      reminders: { frequency: f.reminder_frequency, hour: f.reminder_hour, weekday: f.reminder_weekday },
      has_claims: !!(await one('SELECT 1 AS x FROM expenses WHERE family_id = ? LIMIT 1', me.family_id)),
    });
  });

  app.patch('/api/family', requireParent, async (c) => {
    const b = await body(c);
    const me = c.get('user');
    const name = b.name !== undefined ? str(b.name, 'Family name', { max: 80 }) : me.family_name;
    const currency = b.currency !== undefined ? b.currency : me.currency;
    if (!CURRENCIES.includes(currency)) throw bad('Unsupported currency');
    if (currency !== me.currency && await one('SELECT 1 AS x FROM expenses WHERE family_id = ? LIMIT 1', me.family_id)) {
      throw bad("The home currency can't be changed once there are claims, because every balance is kept in it. Claims can still be made in any currency.");
    }
    const tz = timeZone(b.time_zone, me.time_zone);
    const cur = await one('SELECT reminder_frequency, reminder_hour, reminder_weekday FROM families WHERE id = ?', me.family_id);
    const rem = b.reminders || {};
    const frequency = rem.frequency !== undefined ? rem.frequency : cur.reminder_frequency;
    if (!['off', 'daily', 'weekly'].includes(frequency)) throw bad('Reminders must be off, daily or weekly');
    const hour = rem.hour !== undefined ? Number(rem.hour) : cur.reminder_hour;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw bad('Reminder hour must be 0–23');
    const weekday = rem.weekday !== undefined ? Number(rem.weekday) : cur.reminder_weekday;
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw bad('Reminder day must be 0–6');
    const cab = { ...cabanaTimes(me), ...(b.cabana || {}) };
    for (const k of ['check_in', 'check_out']) {
      cab[k] = Number(cab[k]);
      if (!Number.isInteger(cab[k]) || cab[k] < 0 || cab[k] > 23) throw bad('Cabana times must be whole hours');
    }
    if (cab.check_out >= cab.check_in) throw bad('Cabana check-out (in the morning) must be earlier in the day than check-in');
    let approverId = me.shopping_approver_id ?? null;
    if (b.shopping_approver_id !== undefined) {
      approverId = b.shopping_approver_id === null || b.shopping_approver_id === '' ? null : intId(b.shopping_approver_id);
      if (approverId && !await one("SELECT 1 AS x FROM users WHERE id = ? AND family_id = ? AND role = 'parent' AND active = 1", approverId, me.family_id)) {
        throw bad('The shopping list must be run by a parent');
      }
    }
    const scheduleChanged = frequency !== cur.reminder_frequency || hour !== cur.reminder_hour
      || weekday !== cur.reminder_weekday || tz !== me.time_zone;
    await run(`UPDATE families SET name = ?, currency = ?, time_zone = ?, reminder_frequency = ?, reminder_hour = ?, reminder_weekday = ?,
      shopping_approver_id = ?, cabana_check_in = ?, cabana_check_out = ? ${scheduleChanged ? ', last_reminder_on = NULL' : ''} WHERE id = ?`,
    name, currency, tz, frequency, hour, weekday, approverId, cab.check_in, cab.check_out, me.family_id);
    return c.json({ name, currency, time_zone: tz, shopping_approver_id: approverId, cabana: cab, reminders: { frequency, hour, weekday } });
  });

  app.post('/api/members', requireParent, async (c) => {
    const b = await body(c);
    const me = c.get('user');
    const role = b.role === 'parent' ? 'parent' : 'child';
    const name = str(b.name, 'Name', { max: 60 });
    const user = username(b.username);
    const hash = await credential(b.password);
    const dob = birthDate(b.birth_date) ?? null;
    if (await one('SELECT 1 AS x FROM users WHERE username = ?', user)) throw new HttpError(409, 'That username is taken');
    const r = await run('INSERT INTO users (family_id, role, name, username, password_hash, birth_date) VALUES (?, ?, ?, ?, ?, ?)',
      me.family_id, role, name, user, hash, dob);
    return c.json({ id: r.meta.last_row_id, role, name, username: user, active: true, birth_date: dob }, 201);
  });

  app.patch('/api/members/:id', requireParent, async (c) => {
    const me = c.get('user');
    const m = await one('SELECT * FROM users WHERE id = ? AND family_id = ?', intId(c.req.param('id')), me.family_id);
    if (!m) throw new HttpError(404, 'Member not found');
    const b = await body(c);
    const name = b.name !== undefined ? str(b.name, 'Name', { max: 60 }) : m.name;
    const user = b.username !== undefined ? username(b.username) : m.username;
    if (user !== m.username && await one('SELECT 1 AS x FROM users WHERE username = ? AND id != ?', user, m.id)) {
      throw new HttpError(409, 'That username is taken');
    }
    let { active } = m;
    if (b.active !== undefined) {
      active = b.active ? 1 : 0;
      if (!active && m.id === me.id) throw bad("You can't deactivate yourself");
      if (!active && m.role === 'parent') {
        const { n } = await one("SELECT COUNT(*) AS n FROM users WHERE family_id = ? AND role = 'parent' AND active = 1 AND id != ?", me.family_id, m.id);
        if (n === 0) throw bad('There must be at least one active parent');
      }
    }
    const hash = b.password ? await credential(b.password) : m.password_hash;
    const av = b.avatar !== undefined ? await avatarKey(b.avatar, me.family_id) : m.avatar;
    const dob = b.birth_date !== undefined ? birthDate(b.birth_date) : m.birth_date;
    const stmts = [q('UPDATE users SET name = ?, username = ?, active = ?, password_hash = ?, avatar = ?, birth_date = ? WHERE id = ?', name, user, active, hash, av, dob, m.id)];
    if (b.password || !active) stmts.push(q('DELETE FROM sessions WHERE user_id = ? AND token != ?', m.id, c.get('token') || ''));
    await db.batch(stmts);
    return c.json({ id: m.id, role: m.role, name, username: user, active: !!active, birth_date: dob ?? null });
  });

  // ---------- expenses ----------
  app.get('/api/expenses', requireUser, async (c) => {
    const me = c.get('user');
    const where = ['e.family_id = ?'];
    const args = [me.family_id];
    const qp = c.req.query();
    if (me.role === 'child') { where.push('e.child_id = ?'); args.push(me.id); }
    else if (qp.child_id) { where.push('e.child_id = ?'); args.push(intId(qp.child_id)); }
    if (qp.status) {
      const statuses = String(qp.status).split(',').filter((s) => ['pending', 'approved', 'rejected', 'paid'].includes(s));
      if (statuses.length) { where.push(`e.status IN (${statuses.map(() => '?').join(',')})`); args.push(...statuses); }
    }
    if (qp.category) { where.push('e.category = ?'); args.push(String(qp.category)); }
    if (qp.from) { where.push('e.spent_on >= ?'); args.push(isoDate(qp.from, 'From')); }
    if (qp.to) { where.push('e.spent_on <= ?'); args.push(isoDate(qp.to, 'To')); }
    if (qp.q) { where.push('(e.description LIKE ? OR e.notes LIKE ?)'); args.push(`%${qp.q}%`, `%${qp.q}%`); }
    const order = qp.status === 'pending' ? 'e.created_at ASC, e.id ASC' : 'e.spent_on DESC, e.id DESC';
    const rows = await all(`${expenseSelect} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 1000`, ...args);
    return c.json(rows.map(shapeExpense));
  });

  app.get('/api/expenses/:id', requireUser, async (c) => c.json(shapeExpense(await loadExpense(c.get('user'), c.req.param('id')))));

  app.post('/api/expenses', requireUser, async (c) => {
    const b = await body(c);
    const me = c.get('user');
    const childId = me.role === 'child' ? me.id : (await getChild(me.family_id, b.child_id)).id;
    const description = str(b.description, 'What you bought', { max: 120 });
    const original = pence(b.amount, 'Amount', 1_000_000_000);
    const category = CATEGORIES.includes(b.category) ? b.category : 'Other';
    const spentOn = isoDate(b.spent_on || today(me), 'Date');
    if (spentOn > today(me)) throw bad("The date can't be in the future");
    const notes = str(b.notes, 'Notes', { max: 1000, required: false });
    const price = await priceClaim(me.currency, { currency: b.currency || me.currency, original, spentOn, manualRate: b.fx_rate });
    const receiptFile = b.receipt ? await saveReceipt(b.receipt) : null;
    const [ins] = await db.batch([
      q(`INSERT INTO expenses (family_id, child_id, description, amount_pence, category, spent_on, notes, receipt_file,
          currency, original_amount_pence, fx_rate, fx_date, fx_source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, me.family_id, childId, description, price.home, category, spentOn, notes, receiptFile,
      price.currency, price.original, price.rate, price.fxDate, price.source),
      q('UPDATE users SET last_currency = ? WHERE id = ?', price.currency, me.id),
    ]);
    const created = await loadExpense(me, ins.meta.last_row_id);
    later(c, () => notifier.claimCreated(created, me));
    return c.json(shapeExpense(created), 201);
  });

  app.patch('/api/expenses/:id', requireUser, async (c) => {
    const me = c.get('user');
    const e = await loadExpense(me, c.req.param('id'));
    if (me.role === 'child' && e.status !== 'pending') throw bad('You can only change claims that are still waiting for approval');
    if (e.status === 'paid') throw bad('This claim has been paid. Undo the payment first to change it.');
    const b = await body(c);
    const description = b.description !== undefined ? str(b.description, 'What you bought', { max: 120 }) : e.description;
    const original = b.amount !== undefined ? pence(b.amount, 'Amount', 1_000_000_000) : e.original_amount_pence;
    const currency = b.currency !== undefined ? b.currency : e.currency;
    const category = b.category !== undefined ? (CATEGORIES.includes(b.category) ? b.category : 'Other') : e.category;
    const spentOn = b.spent_on !== undefined ? isoDate(b.spent_on, 'Date') : e.spent_on;
    if (spentOn > today(me)) throw bad("The date can't be in the future");
    const notes = b.notes !== undefined ? str(b.notes, 'Notes', { max: 1000, required: false }) : e.notes;
    // Keep a manual rate unless it's replaced; re-look-up an automatic one if the currency or date changed.
    let manualRate = b.fx_rate;
    if (manualRate === undefined && e.fx_source === 'manual' && currency === e.currency) manualRate = e.fx_rate;
    let price;
    if (manualRate === undefined && currency === e.currency && spentOn === e.spent_on) {
      price = { currency, original, rate: e.fx_rate, fxDate: e.fx_date, source: e.fx_source, home: Math.round(original * e.fx_rate) };
      if (price.home < 1) throw bad('That amount is too small once converted');
    } else {
      price = await priceClaim(me.currency, { currency, original, spentOn, manualRate: manualRate === null ? undefined : manualRate });
    }
    let receiptFile = e.receipt_file;
    if (b.receipt === null) receiptFile = null;
    else if (b.receipt) receiptFile = await saveReceipt(b.receipt);
    await run(`UPDATE expenses SET description = ?, amount_pence = ?, category = ?, spent_on = ?, notes = ?, receipt_file = ?,
      currency = ?, original_amount_pence = ?, fx_rate = ?, fx_date = ?, fx_source = ?,
      approved_amount_pence = CASE WHEN approved_amount_pence > ? THEN ? ELSE approved_amount_pence END,
      updated_at = datetime('now') WHERE id = ?`, description, price.home, category, spentOn, notes, receiptFile,
    price.currency, price.original, price.rate, price.fxDate, price.source, price.home, price.home, e.id);
    if (receiptFile !== e.receipt_file) removeReceipt(c, e.receipt_file);
    return c.json(shapeExpense(await loadExpense(me, e.id)));
  });

  app.delete('/api/expenses/:id', requireUser, async (c) => {
    const me = c.get('user');
    const e = await loadExpense(me, c.req.param('id'));
    if (me.role === 'child' && e.status !== 'pending') throw bad('You can only delete claims that are still waiting for approval');
    if (e.status === 'paid') throw bad('This claim has been paid. Undo the payment first to delete it.');
    await run("DELETE FROM expenses WHERE id = ? AND status != 'paid'", e.id);
    removeReceipt(c, e.receipt_file);
    return c.json({ ok: true });
  });

  app.post('/api/expenses/:id/decision', requireParent, async (c) => {
    const me = c.get('user');
    const e = await loadExpense(me, c.req.param('id'));
    const b = await body(c);
    if (e.status === 'paid') throw bad('This claim has already been paid');
    const note = str(b.note, 'Note', { max: 500, required: false });
    if (b.decision === 'approve') {
      const approved = b.amount !== undefined && b.amount !== null && b.amount !== '' ? pence(b.amount, 'Approved amount') : e.amount_pence;
      if (approved > e.amount_pence) throw bad("You can't approve more than was claimed");
      await run(`UPDATE expenses SET status = 'approved', approved_amount_pence = ?, decision_note = ?, decided_by = ?,
        decided_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status != 'paid'`, approved, note, me.id, e.id);
    } else if (b.decision === 'reject') {
      await run(`UPDATE expenses SET status = 'rejected', approved_amount_pence = NULL, decision_note = ?, decided_by = ?,
        decided_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status != 'paid'`, note, me.id, e.id);
    } else if (b.decision === 'reset') {
      await run(`UPDATE expenses SET status = 'pending', approved_amount_pence = NULL, decision_note = NULL, decided_by = NULL,
        decided_at = NULL, updated_at = datetime('now') WHERE id = ? AND status != 'paid'`, e.id);
    } else {
      throw bad('Decision must be approve, reject or reset');
    }
    const updated = await loadExpense(me, e.id);
    if (updated.status !== 'pending') later(c, () => notifier.decisionMade(updated));
    return c.json(shapeExpense(updated));
  });

  // Photo avatars: anyone can upload one (then choose it for themselves, or a parent for anyone).
  app.post('/api/avatar-photos', requireUser, async (c) => {
    const me = c.get('user');
    const b = await body(c);
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image));
    if (!m) throw bad('Photo must be a JPEG, PNG or WebP image');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > 1024 * 1024) throw bad('Photo is too large (max 1 MB)');
    const file = `av-${randomToken(16)}.${RECEIPT_TYPES[m[1]]}`;
    await receipts.put(file, new Uint8Array(bytes), m[1]);
    await run('INSERT INTO avatar_photos (file, family_id, uploaded_by) VALUES (?, ?, ?)', file, me.family_id, me.id);
    return c.json({ avatar: `photo:${file}` }, 201);
  });

  // ---------- trips ----------
  // A trip is a planner page (uploaded by a parent, kept private in storage) plus a shared saved state.
  // The page's own browser storage is swapped for the shared state, so everyone sees the same plan
  // and signs in with their Bank of Dad login.
  const MAX_TRIP_PAGE = 2 * 1024 * 1024;
  const MAX_TRIP_STATE = 1024 * 1024;
  const tripOf = async (c) => {
    const me = c.get('user');
    const t = await one('SELECT * FROM trips WHERE id = ? AND family_id = ?', intId(c.req.param('id')), me.family_id);
    if (!t) throw new HttpError(404, 'Trip not found');
    return t;
  };
  const tripOut = (t) => ({ id: t.id, name: t.name, has_page: !!t.page_file, updated_at: t.updated_at, updated_by_name: t.updated_by_name || null });

  app.get('/api/trips', requireUser, async (c) => {
    const me = c.get('user');
    const rows = await all(`SELECT t.*, u.name AS updated_by_name FROM trips t LEFT JOIN users u ON u.id = t.updated_by
      WHERE t.family_id = ? ORDER BY t.created_at DESC, t.id DESC`, me.family_id);
    return c.json(rows.map(tripOut));
  });

  app.post('/api/trips', requireParent, async (c) => {
    const me = c.get('user');
    const b = await body(c);
    const name = str(b.name, 'Trip name', { max: 80 });
    const r = await run('INSERT INTO trips (family_id, name, created_by, updated_by) VALUES (?, ?, ?, ?)', me.family_id, name, me.id, me.id);
    return c.json(tripOut({ id: Number(r.meta?.last_row_id ?? r.lastInsertRowid), name, page_file: null, updated_at: new Date(now()).toISOString() }), 201);
  });

  app.patch('/api/trips/:id', requireParent, async (c) => {
    const t = await tripOf(c);
    const b = await body(c);
    const name = str(b.name, 'Trip name', { max: 80 });
    await run("UPDATE trips SET name = ?, updated_at = datetime('now') WHERE id = ?", name, t.id);
    return c.json({ id: t.id, name });
  });

  app.delete('/api/trips/:id', requireParent, async (c) => {
    const t = await tripOf(c);
    await run('DELETE FROM trips WHERE id = ?', t.id);
    if (t.page_file) later(c, () => receipts.delete(t.page_file));
    return c.json({ ok: true });
  });

  app.put('/api/trips/:id/page', requireParent, async (c) => {
    const me = c.get('user');
    const t = await tripOf(c);
    const b = await body(c);
    const html = String(b.html || '');
    if (!/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) throw bad('That doesn’t look like a web page (.html file)');
    const bytes = new TextEncoder().encode(html);
    if (bytes.length > MAX_TRIP_PAGE) throw bad('That page is too big (max 2 MB)');
    const file = `trip-${randomToken(16)}.html`;
    await receipts.put(file, bytes, 'text/html');
    await run("UPDATE trips SET page_file = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?", file, me.id, t.id);
    if (t.page_file) later(c, () => receipts.delete(t.page_file));
    return c.json({ ok: true });
  });

  app.get('/api/trips/:id/state', requireUser, async (c) => {
    const me = c.get('user');
    const t = await tripOf(c);
    let state = {};
    try { state = JSON.parse(t.state) || {}; } catch { /* start fresh */ }
    return c.json({ state, rev: t.rev, can_edit: me.role === 'parent', name: t.name });
  });

  // Merge changed keys, so two people editing different parts of the plan don't undo each other.
  app.put('/api/trips/:id/state', requireParent, async (c) => {
    const me = c.get('user');
    const t = await tripOf(c);
    const b = await body(c);
    const set = b.set && typeof b.set === 'object' ? b.set : {};
    const del = Array.isArray(b.del) ? b.del : [];
    let state = {};
    try { state = JSON.parse(t.state) || {}; } catch { /* start fresh */ }
    for (const [k, v] of Object.entries(set)) {
      if (typeof k !== 'string' || k.length > 200 || typeof v !== 'string') throw bad('Invalid trip data');
      state[k] = v;
    }
    for (const k of del) delete state[String(k)];
    const text = JSON.stringify(state);
    if (text.length > MAX_TRIP_STATE) throw bad('This trip has too much saved data');
    await run("UPDATE trips SET state = ?, rev = rev + 1, updated_by = ?, updated_at = datetime('now') WHERE id = ?", text, me.id, t.id);
    return c.json({ ok: true, rev: t.rev + 1 });
  });

  // The trip's page itself, for family members only. Its inline script gets a one-time nonce,
  // and its browser storage is swapped for the shared trip state (see public/trip-bridge.js).
  // Old links from inside Bank of Dad.
  app.get('/api/trips/:id/view', (c) => c.redirect(`/trip/${intId(c.req.param('id'))}`, 302));

  // Each trip is its own little web app at /trip/:id, with its own name and Home Screen icon,
  // signed in with the same Bank of Dad login (same site, so one sign-in covers both).
  app.get('/trip/:id/manifest.webmanifest', async (c) => {
    if (!c.get('user')) throw new HttpError(401, 'Please log in');
    const t = await tripOf(c);
    return c.json({
      id: `/trip/${t.id}`, name: t.name, short_name: t.name.slice(0, 20), start_url: `/trip/${t.id}`, scope: '/',
      display: 'standalone', background_color: '#0d4a6b', theme_color: '#0d4a6b',
      icons: [{ src: '/trip-icon-192.png?v=2', sizes: '192x192', type: 'image/png' }, { src: '/trip-icon-512.png?v=2', sizes: '512x512', type: 'image/png' }],
    }, 200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' });
  });

  app.get('/trip/:id', async (c) => {
    if (!c.get('user')) {
      const id = intId(c.req.param('id'));
      return c.redirect(`/?next=${encodeURIComponent(`/trip/${id}`)}#/login`, 302);
    }
    const t = await tripOf(c);
    if (!t.page_file) throw new HttpError(404, 'This trip has no planner page yet');
    const got = await receipts.get(t.page_file);
    if (!got) throw new HttpError(404, 'Trip page not found');
    let html = await new Response(got.body).text();
    const nonce = randomToken(16);
    html = html
      .replace(/\blocalStorage\b/g, '__tripStorage')
      .replace(/<script(?![^>]*\bsrc=)([^>]*)>/gi, `<script nonce="${nonce}"$1>`)
      .replace(/<head([^>]*)>/i, `<head$1>\n<script src="/trip-bridge.js?v=4" data-trip="${t.id}"></script>
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${escHtml(t.name)}"><meta name="theme-color" content="#0d4a6b">
<link rel="apple-touch-icon" href="/trip-icon-180.png?v=2"><link rel="icon" href="/trip-icon-192.png?v=2">
<link rel="manifest" href="/trip/${t.id}/manifest.webmanifest" crossorigin="use-credentials">`);
    const csp = `default-src 'self'; manifest-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; `
      + "font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': csp,
        'X-Frame-Options': 'DENY', 'X-Own-Policy': '1',
      },
    });
  });

  app.get('/api/avatar-photos/:file', requireUser, async (c) => {
    const me = c.get('user');
    const file = c.req.param('file');
    if (!/^av-[A-Za-z0-9_-]+\.(jpg|png|webp)$/.test(file)) throw new HttpError(404, 'Not found');
    if (!(await one('SELECT 1 AS ok FROM avatar_photos WHERE file = ? AND family_id = ?', file, me.family_id))) throw new HttpError(404, 'Not found');
    const got = await receipts.get(file);
    if (!got) throw new HttpError(404, 'Not found');
    return new Response(got.body, {
      headers: { 'Content-Type': got.type || 'application/octet-stream', 'Cache-Control': 'private, max-age=604800, immutable', ...SECURITY_HEADERS },
    });
  });

  app.get('/api/receipts/:file', requireUser, async (c) => {
    const me = c.get('user');
    const file = c.req.param('file');
    if (!/^[A-Za-z0-9_-]+\.(jpg|png|webp)$/.test(file)) throw new HttpError(404, 'Not found');
    const e = await one('SELECT child_id FROM expenses WHERE receipt_file = ? AND family_id = ?', file, me.family_id);
    if (!e || (me.role === 'child' && e.child_id !== me.id)) throw new HttpError(404, 'Not found');
    const got = await receipts.get(file);
    if (!got) throw new HttpError(404, 'Not found');
    return new Response(got.body, {
      headers: { 'Content-Type': got.type || 'application/octet-stream', 'Cache-Control': 'private, max-age=86400', ...SECURITY_HEADERS },
    });
  });

  // ---------- balances & payments ----------
  app.get('/api/balances', requireUser, async (c) => {
    const me = c.get('user');
    const rows = await all(`
      SELECT u.id, u.name, u.active,
        COALESCE(SUM(CASE WHEN e.status = 'pending' THEN 1 END), 0) AS pending_count,
        COALESCE(SUM(CASE WHEN e.status = 'pending' THEN e.amount_pence END), 0) AS pending_pence,
        COALESCE(SUM(CASE WHEN e.status = 'approved' THEN 1 END), 0) AS owed_count,
        COALESCE(SUM(CASE WHEN e.status = 'approved' THEN e.approved_amount_pence END), 0) AS owed_pence,
        COALESCE(SUM(CASE WHEN e.status = 'paid' THEN e.approved_amount_pence END), 0) AS paid_pence
      FROM users u LEFT JOIN expenses e ON e.child_id = u.id
      WHERE u.family_id = ? AND u.role = 'child' ${me.role === 'child' ? 'AND u.id = ?' : ''}
      GROUP BY u.id ORDER BY u.active DESC, u.name`, ...[me.family_id, ...(me.role === 'child' ? [me.id] : [])]);
    return c.json(rows.map((r) => ({
      child_id: r.id, name: r.name, active: !!r.active,
      pending_count: r.pending_count, pending: r.pending_pence / 100,
      owed_count: r.owed_count, owed: r.owed_pence / 100, paid: r.paid_pence / 100,
    })));
  });

  app.get('/api/payments', requireUser, async (c) => {
    const me = c.get('user');
    const where = ['p.family_id = ?'];
    const args = [me.family_id];
    if (me.role === 'child') { where.push('p.child_id = ?'); args.push(me.id); }
    else if (c.req.query('child_id')) { where.push('p.child_id = ?'); args.push(intId(c.req.query('child_id'))); }
    const rows = await all(`
      SELECT p.*, c.name AS child_name, r.name AS recorded_by_name,
        (SELECT COUNT(*) FROM expenses e WHERE e.payment_id = p.id) AS item_count
      FROM payments p JOIN users c ON c.id = p.child_id JOIN users r ON r.id = p.recorded_by
      WHERE ${where.join(' AND ')} ORDER BY p.paid_on DESC, p.id DESC LIMIT 500`, ...args);
    return c.json(rows.map((p) => ({
      id: p.id, child_id: p.child_id, child_name: p.child_name, amount: p.amount_pence / 100,
      method: p.method, reference: p.reference, paid_on: p.paid_on, recorded_by_name: p.recorded_by_name,
      item_count: p.item_count, created_at: p.created_at,
    })));
  });

  app.post('/api/payments', requireParent, async (c) => {
    const me = c.get('user');
    const b = await body(c);
    const child = await getChild(me.family_id, b.child_id);
    const ids = Array.isArray(b.expense_ids) ? [...new Set(b.expense_ids.map(Number).filter(Number.isInteger))] : [];
    if (!ids.length) throw bad('Pick at least one approved claim to pay');
    if (ids.length > 500) throw bad('That is too many claims for one payment');
    const method = PAYMENT_METHODS.includes(b.method) ? b.method : 'Other';
    const reference = str(b.reference, 'Reference', { max: 120, required: false });
    const paidOn = isoDate(b.paid_on || today(me), 'Payment date');
    const marks = ids.map(() => '?').join(',');
    // One atomic batch: the payment is only created if every claim is still approved and belongs to this child,
    // and the claims are only marked paid if the payment was created.
    const [ins, upd] = await db.batch([
      q(`INSERT INTO payments (family_id, child_id, amount_pence, method, reference, paid_on, recorded_by)
         SELECT ?, ?, SUM(approved_amount_pence), ?, ?, ?, ? FROM expenses
         WHERE id IN (${marks}) AND family_id = ? AND child_id = ? AND status = 'approved'
         HAVING COUNT(*) = ?`, me.family_id, child.id, method, reference, paidOn, me.id, ...ids, me.family_id, child.id, ids.length),
      q(`UPDATE expenses SET status = 'paid', payment_id = last_insert_rowid(), updated_at = datetime('now')
         WHERE changes() = 1 AND id IN (${marks}) AND status = 'approved'`, ...ids),
    ]);
    if (ins.meta.changes !== 1 || upd.meta.changes !== ids.length) {
      if (ins.meta.changes === 1) { // can't happen inside one batch, but never leave a half-made payment behind
        await db.batch([
          q("UPDATE expenses SET status = 'approved', payment_id = NULL WHERE payment_id = ?", ins.meta.last_row_id),
          q('DELETE FROM payments WHERE id = ?', ins.meta.last_row_id),
        ]);
      }
      throw bad('Some of those claims are not approved or belong to someone else');
    }
    const p = await one('SELECT * FROM payments WHERE id = ?', ins.meta.last_row_id);
    later(c, () => notifier.paymentRecorded(p, ids.length));
    return c.json({ id: p.id, child_id: child.id, amount: p.amount_pence / 100, method, reference, paid_on: paidOn, item_count: ids.length }, 201);
  });

  app.delete('/api/payments/:id', requireParent, async (c) => {
    const me = c.get('user');
    const p = await one('SELECT id FROM payments WHERE id = ? AND family_id = ?', intId(c.req.param('id')), me.family_id);
    if (!p) throw new HttpError(404, 'Payment not found');
    await db.batch([
      q("UPDATE expenses SET status = 'approved', payment_id = NULL, updated_at = datetime('now') WHERE payment_id = ?", p.id),
      q('DELETE FROM payments WHERE id = ?', p.id),
    ]);
    return c.json({ ok: true });
  });

  // ---------- exchange rates ----------
  app.get('/api/fx', requireUser, async (c) => {
    const me = c.get('user');
    const from = String(c.req.query('from') || '');
    const date = isoDate(c.req.query('date') || today(me), 'Date');
    if (!CURRENCIES.includes(from)) throw bad('Unsupported currency');
    try {
      const r = await fx.getRate(from, me.currency, date > today(me) ? today(me) : date);
      return c.json({ from, to: me.currency, ...r });
    } catch (err) {
      if (!(err instanceof FxError)) throw err;
      throw new HttpError(503, `Couldn't look up the ${from} → ${me.currency} rate right now. You can type the rate in yourself.`);
    }
  });

  // ---------- notifications ----------
  app.get('/api/push/config', requireUser, async (c) => {
    const me = c.get('user');
    const { n } = await one('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', me.id);
    return c.json({ publicKey: (await getVapid()).publicKey, devices: n, prefs: await notifier.prefs(me.id) });
  });

  app.post('/api/push/subscribe', requireUser, async (c) => {
    const sub = (await body(c)).subscription || {};
    const endpoint = String(sub.endpoint || '');
    const { p256dh, auth } = sub.keys || {};
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth) throw bad('Invalid push subscription');
    await run(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
      user_agent = excluded.user_agent`, c.get('user').id, endpoint, String(p256dh).slice(0, 200), String(auth).slice(0, 100),
    String(c.req.header('user-agent') || '').slice(0, 300));
    return c.json({ ok: true }, 201);
  });

  app.post('/api/push/unsubscribe', requireUser, async (c) => {
    await run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', String((await body(c)).endpoint || ''), c.get('user').id);
    return c.json({ ok: true });
  });

  app.post('/api/push/test', requireUser, async (c) => {
    const me = c.get('user');
    const r = await notifier.sendToUsers([me.id], {
      title: 'Bank of Dad notifications are on',
      body: me.role === 'parent' ? "You'll hear about new claims and money you still owe." : "You'll hear when your claims are approved and paid.",
      url: '/#/account', tag: 'test',
    });
    if (!r.sent) throw bad(r.failed ? 'Could not reach this device. Try turning notifications off and on again.' : 'No devices are set up for notifications yet');
    return c.json(r);
  });

  app.patch('/api/me/notifications', requireUser, async (c) => {
    const me = c.get('user');
    const cur = await notifier.prefs(me.id);
    const b = await body(c);
    const next = Object.fromEntries(PREF_KEYS.map((k) => [k, b[k] !== undefined ? (b[k] ? 1 : 0) : (cur[k] ? 1 : 0)]));
    await run(`INSERT INTO notify_prefs (user_id, new_claims, decisions, payments, reminders, bookings, shopping) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET new_claims = excluded.new_claims, decisions = excluded.decisions,
      payments = excluded.payments, reminders = excluded.reminders, bookings = excluded.bookings, shopping = excluded.shopping`,
    me.id, next.new_claims, next.decisions, next.payments, next.reminders, next.bookings, next.shopping);
    return c.json(await notifier.prefs(me.id));
  });

  app.post('/api/reminders/send', requireParent, async (c) => c.json(await notifier.sendReminders(c.get('user').family_id)));

  // ---------- bookings: Dad's Taxi and the Cabana ----------
  const nowLocal = (user) => {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: user.time_zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(now()));
    const g = (t) => p.find((x) => x.type === t).value;
    return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;
  };
  function localDateTime(v, field) {
    const s = String(v ?? '');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}:00Z`))) throw bad(`${field} needs a date and time`);
    return s;
  }
  const dayName = (iso) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const timeName = (iso) => {
    const [h, m] = iso.slice(11, 16).split(':').map(Number);
    return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
  };
  const when = (iso) => `${dayName(iso)}, ${timeName(iso)}`;
  /** "18:00" → "6pm" */
  const clock = (hhmm) => timeName(`0000-00-00T${hhmm}`);
  const dayRange = (a, b) => (a === b ? dayName(a) : `${dayName(a)} – ${dayName(b)}`);
  const notify = (c, userIds, payload) => later(c, () => notifier.sendToUsers(userIds, payload, 'bookings'));

  const taxiSelect = `SELECT t.*, c.name AS child_name, d.name AS decided_by_name, x.name AS cancelled_by_name
    FROM taxi_bookings t JOIN users c ON c.id = t.child_id LEFT JOIN users d ON d.id = t.decided_by LEFT JOIN users x ON x.id = t.cancelled_by`;
  const shapeTaxi = (t) => ({
    id: t.id, child_id: t.child_id, child_name: t.child_name, pickup_at: t.pickup_at, return_at: t.return_at,
    from_place: t.from_place, to_place: t.to_place, notes: t.notes, status: t.status, asap: !!t.asap,
    decided_by_name: t.decided_by_name, decision_note: t.decision_note, cancelled_by_name: t.cancelled_by_name,
    created_by: t.created_by, created_at: t.created_at,
  });
  async function loadTaxi(me, id) {
    const t = await one(`${taxiSelect} WHERE t.id = ? AND t.family_id = ?`, intId(id), me.family_id);
    if (!t || (me.role === 'child' && t.child_id !== me.id)) throw new HttpError(404, 'Booking not found');
    return t;
  }
  const liftText = (t) => `${t.asap ? `ASAP (asked ${timeName(t.pickup_at)})` : when(t.pickup_at)} · ${t.from_place} → ${t.to_place}${t.return_at ? ` (back ${timeName(t.return_at)})` : ''}`;

  app.get('/api/taxi', requireUser, async (c) => {
    const me = c.get('user');
    const where = ['t.family_id = ?'];
    const args = [me.family_id];
    if (me.role === 'child') { where.push('t.child_id = ?'); args.push(me.id); }
    const scope = c.req.query('scope') || 'upcoming';
    const cutoff = nowLocal(me);
    // A trip is finished once its return (or pick-up) time has gone; an ASAP lift counts as on its way for 2 hours.
    // Waiting requests stay "coming up" for the rest of the day so a parent can still answer them.
    const ends = "CASE WHEN t.asap = 1 AND t.return_at IS NULL THEN strftime('%Y-%m-%dT%H:%M', t.pickup_at, '+2 hours') ELSE COALESCE(t.return_at, t.pickup_at) END";
    const live = `(${ends} >= ? OR (t.status = 'pending' AND t.pickup_at >= ?))`;
    if (scope === 'pending') { where.push("t.status = 'pending'", 't.pickup_at >= ?'); args.push(cutoff.slice(0, 10)); }
    else if (scope === 'past') { where.push(`NOT ${live}`); args.push(cutoff, cutoff.slice(0, 10)); }
    else if (scope === 'done') {
      // Finished in the last 7 days and not cleared; older trips drop off by themselves.
      const weekAgo = new Date(Date.parse(`${cutoff.slice(0, 10)}T00:00:00Z`) - 7 * 864e5).toISOString().slice(0, 10);
      where.push(`NOT ${live}`, `${ends} >= ?`, 't.cleared_at IS NULL'); args.push(cutoff, cutoff.slice(0, 10), weekAgo);
    } else { where.push(live); args.push(cutoff, cutoff.slice(0, 10)); }
    const newest = scope === 'past' || scope === 'done';
    const rows = await all(`${taxiSelect} WHERE ${where.join(' AND ')} ORDER BY t.pickup_at ${newest ? 'DESC' : 'ASC'} LIMIT 200`, ...args);
    return c.json(rows.map(shapeTaxi));
  });

  // Parents tidy away finished trips (like clearing ticked shopping).
  app.post('/api/taxi/clear-done', requireParent, async (c) => {
    const me = c.get('user');
    const cutoff = nowLocal(me);
    const ends = "CASE WHEN asap = 1 AND return_at IS NULL THEN strftime('%Y-%m-%dT%H:%M', pickup_at, '+2 hours') ELSE COALESCE(return_at, pickup_at) END";
    const r = await run(`UPDATE taxi_bookings SET cleared_at = datetime('now') WHERE family_id = ? AND cleared_at IS NULL
      AND ${ends} < ? AND NOT (status = 'pending' AND pickup_at >= ?)`, me.family_id, cutoff, cutoff.slice(0, 10));
    return c.json({ cleared: r.meta.changes });
  });

  app.post('/api/taxi', requireUser, async (c) => {
    const me = c.get('user');
    const b = await body(c);
    const child = me.role === 'child' ? { id: me.id, name: me.name } : await getChild(me.family_id, b.child_id);
    // "ASAP" lifts are stamped with the time they were asked for.
    const asap = b.asap === true;
    const pickup = asap ? nowLocal(me) : localDateTime(b.pickup_at, 'Pick-up');
    if (!asap && pickup < nowLocal(me)) throw bad('That pick-up time has already passed');
    const ret = b.return_at ? localDateTime(b.return_at, 'Return') : null;
    if (ret && ret <= pickup) throw bad('The return trip must be after the pick-up');
    const from = str(b.from_place, 'Pick-up place', { max: 120 });
    const to = str(b.to_place, 'Drop-off place', { max: 120 });
    const notes = str(b.notes, 'Notes', { max: 500, required: false });
    const byParent = me.role === 'parent';
    const r = await run(`INSERT INTO taxi_bookings (family_id, child_id, created_by, pickup_at, asap, from_place, to_place, return_at, notes, status, decided_by, decided_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${byParent ? "datetime('now')" : 'NULL'})`,
    me.family_id, child.id, me.id, pickup, asap ? 1 : 0, from, to, ret, notes, byParent ? 'confirmed' : 'pending', byParent ? me.id : null);
    const t = await loadTaxi(me, r.meta.last_row_id);
    if (byParent) notify(c, [child.id], { title: `Lift booked for you`, body: liftText(t), url: '/#/taxi', tag: `taxi-${t.id}` });
    else notify(c, await notifier.parentsOf(me.family_id), { title: `${asap ? 'ASAP lift' : 'Lift'} request from ${me.name}`, body: liftText(t), url: '/#/taxi', tag: `taxi-${t.id}` });
    return c.json(shapeTaxi(t), 201);
  });

  app.post('/api/taxi/:id/decision', requireParent, async (c) => {
    const me = c.get('user');
    const t = await loadTaxi(me, c.req.param('id'));
    const b = await body(c);
    if (!['confirm', 'decline'].includes(b.decision)) throw bad('Decision must be confirm or decline');
    if (t.status !== 'pending') throw bad('This lift has already been answered');
    const note = str(b.note, 'Note', { max: 300, required: false });
    const status = b.decision === 'confirm' ? 'confirmed' : 'declined';
    await run(`UPDATE taxi_bookings SET status = ?, decided_by = ?, decision_note = ?, decided_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ? AND status = 'pending'`, status, me.id, note, t.id);
    const updated = await loadTaxi(me, t.id);
    notify(c, [t.child_id], {
      title: status === 'confirmed' ? `Lift confirmed by ${me.name}` : 'Sorry, no lift this time',
      body: `${liftText(t)}${note ? ` · “${note}”` : ''}`, url: '/#/taxi', tag: `taxi-${t.id}`,
    });
    return c.json(shapeTaxi(updated));
  });

  app.post('/api/taxi/:id/cancel', requireUser, async (c) => {
    const me = c.get('user');
    const t = await loadTaxi(me, c.req.param('id'));
    if (!['pending', 'confirmed'].includes(t.status)) throw bad('This lift is already declined or cancelled');
    await run(`UPDATE taxi_bookings SET status = 'cancelled', cancelled_by = ?, updated_at = datetime('now') WHERE id = ?`, me.id, t.id);
    const to = me.role === 'child' ? await notifier.parentsOf(me.family_id) : [t.child_id];
    notify(c, to.filter((id) => id !== me.id), { title: `Lift cancelled by ${me.name}`, body: liftText(t), url: '/#/taxi', tag: `taxi-${t.id}` });
    return c.json(shapeTaxi(await loadTaxi(me, t.id)));
  });

  // Mum & Dad's Driving School: learners ask for lessons, log their drives, and the supervising parent signs them off.
  // NSW learners need 120 logbook hours, 20 of them at night.
  const DRIVING_TARGET = { minutes: 120 * 60, night_minutes: 20 * 60 };
  // Learners can drive from their 16th birthday.
  const DRIVING_AGE = 16;
  async function checkDrivingAge(familyId, learnerId, onDay) {
    const l = await one('SELECT name, birth_date FROM users WHERE id = ? AND family_id = ?', learnerId, familyId);
    if (!l?.birth_date) throw bad(`Add ${l?.name || 'the learner'}’s date of birth on the Family page first`);
    const from = birthdayAt(l.birth_date, DRIVING_AGE);
    if (onDay < from) throw bad(`${l.name} can drive from ${DRIVING_AGE} (${dayName(from)} ${from.slice(0, 4)})`);
  }
  const drivingSelect = `SELECT g.*, l.name AS learner_name, s.name AS supervisor_name, d.name AS decided_by_name, v.name AS signed_by_name
    FROM driving_lessons g JOIN users l ON l.id = g.learner_id LEFT JOIN users s ON s.id = g.supervisor_id
    LEFT JOIN users d ON d.id = g.decided_by LEFT JOIN users v ON v.id = g.signed_by`;
  const shapeDrive = (g) => ({
    id: g.id, learner_id: g.learner_id, learner_name: g.learner_name, supervisor_id: g.supervisor_id, supervisor_name: g.supervisor_name,
    start_at: g.start_at, minutes: g.minutes, night_minutes: g.night_minutes, route: g.route, skills: g.skills, notes: g.notes,
    status: g.status, decided_by_name: g.decided_by_name, decision_note: g.decision_note, signed_by_name: g.signed_by_name,
    signed_at: g.signed_at, created_by: g.created_by,
  });
  async function loadDrive(me, id) {
    const g = await one(`${drivingSelect} WHERE g.id = ? AND g.family_id = ?`, intId(id), me.family_id);
    if (!g || (me.role === 'child' && g.learner_id !== me.id)) throw new HttpError(404, 'Lesson not found');
    return g;
  }
  async function familyParent(me, id, { required = false } = {}) {
    if (id === undefined || id === null || id === '') { if (required) throw bad('Choose who is supervising'); return null; }
    const u = await one("SELECT id, name FROM users WHERE id = ? AND family_id = ? AND role = 'parent' AND active = 1", intId(id), me.family_id);
    if (!u) throw bad('Choose Mum or Dad to supervise');
    return u;
  }
  const mins = (v, label, { min = 0, max = 600 } = {}) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw bad(`${label} must be between ${min} and ${max} minutes`);
    return n;
  };
  const hm = (m) => (m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`).replace(/^0h /, '');
  const lessonText = (g) => `${when(g.start_at)} · ${hm(g.minutes)}${g.supervisor_name ? ` with ${g.supervisor_name}` : ''}`;
  const driveText = (g) => `${dayName(g.start_at)} · ${hm(g.minutes)}${g.night_minutes ? ` (${hm(g.night_minutes)} at night)` : ''}`;
  const parentsOrOne = async (me, g) => (g.supervisor_id ? [g.supervisor_id] : notifier.parentsOf(me.family_id));

  app.get('/api/driving', requireUser, async (c) => {
    const me = c.get('user');
    const mine = me.role === 'child' ? ' AND g.learner_id = ?' : '';
    const args = me.role === 'child' ? [me.family_id, me.id] : [me.family_id];
    const day = today(me);
    const [upcoming, toSign, log, totals] = await Promise.all([
      all(`${drivingSelect} WHERE g.family_id = ?${mine} AND g.status IN ('requested','booked') AND g.start_at >= ? ORDER BY g.start_at LIMIT 100`, ...args, day),
      all(`${drivingSelect} WHERE g.family_id = ?${mine} AND (g.status = 'logged' OR (g.status = 'booked' AND g.start_at < ?)) ORDER BY g.start_at LIMIT 100`, ...args, day),
      all(`${drivingSelect} WHERE g.family_id = ?${mine} AND g.status = 'signed' ORDER BY g.start_at DESC LIMIT 300`, ...args),
      all(`SELECT u.id AS learner_id, u.name, u.birth_date, COALESCE(SUM(CASE WHEN g.status = 'signed' THEN g.minutes END), 0) AS minutes,
          COALESCE(SUM(CASE WHEN g.status = 'signed' THEN g.night_minutes END), 0) AS night_minutes,
          COALESCE(SUM(CASE WHEN g.status = 'logged' THEN g.minutes END), 0) AS waiting_minutes,
          COUNT(CASE WHEN g.status = 'signed' THEN 1 END) AS drives
        FROM users u LEFT JOIN driving_lessons g ON g.learner_id = u.id AND g.family_id = u.family_id
        WHERE u.family_id = ? AND u.role = 'child' AND u.active = 1${me.role === 'child' ? ' AND u.id = ?' : ''}
        GROUP BY u.id ORDER BY u.name`, ...args),
    ]);
    // When each learner can start: from their 16th birthday (unknown without a date of birth).
    const learners = totals.map(({ birth_date: dob, ...k }) => {
      const from = dob ? birthdayAt(dob, DRIVING_AGE) : null;
      return { ...k, has_birth_date: !!dob, lessons_from: from, can_drive: !!from && from <= day };
    });
    return c.json({ target: DRIVING_TARGET, min_age: DRIVING_AGE, upcoming: upcoming.map(shapeDrive), to_sign: toSign.map(shapeDrive), log: log.map(shapeDrive), totals: learners });
  });

  // Ask for (or, as a parent, book) a lesson.
  app.post('/api/driving', requireUser, async (c) => {
    const me = c.get('user');
    const b = await body(c);
    const learner = me.role === 'child' ? { id: me.id, name: me.name } : await getChild(me.family_id, b.learner_id);
    const start = localDateTime(b.start_at, 'Lesson time');
    if (start < nowLocal(me)) throw bad('That time has already passed');
    await checkDrivingAge(me.family_id, learner.id, start.slice(0, 10));
    const minutes = mins(b.minutes ?? 60, 'Lesson length', { min: 15 });
    const byParent = me.role === 'parent';
    const sup = await familyParent(me, b.supervisor_id ?? (byParent ? me.id : null));
    const notes = str(b.notes, 'Notes', { max: 500, required: false });
    const r = await run(`INSERT INTO driving_lessons (family_id, learner_id, created_by, supervisor_id, start_at, minutes, notes, status, decided_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, me.family_id, learner.id, me.id, sup?.id ?? null, start, minutes, notes, byParent ? 'booked' : 'requested', byParent ? me.id : null);
    const g = await loadDrive(me, r.meta.last_row_id);
    if (byParent) notify(c, [learner.id], { title: 'Driving lesson booked', body: lessonText(g), url: '/#/driving', tag: `drive-${g.id}` });
    else notify(c, await parentsOrOne(me, g), { title: `Driving lesson request from ${me.name}`, body: lessonText(g), url: '/#/driving', tag: `drive-${g.id}` });
    return c.json(shapeDrive(g), 201);
  });

  app.post('/api/driving/:id/decision', requireParent, async (c) => {
    const me = c.get('user');
    const g = await loadDrive(me, c.req.param('id'));
    const b = await body(c);
    if (!['confirm', 'decline'].includes(b.decision)) throw bad('Decision must be confirm or decline');
    if (g.status !== 'requested') throw bad('This lesson has already been answered');
    const note = str(b.note, 'Note', { max: 300, required: false });
    const ok = b.decision === 'confirm';
    await run(`UPDATE driving_lessons SET status = ?, decided_by = ?, decision_note = ?, supervisor_id = COALESCE(supervisor_id, ?), updated_at = datetime('now')
      WHERE id = ? AND status = 'requested'`, ok ? 'booked' : 'declined', me.id, note, ok ? me.id : null, g.id);
    const updated = await loadDrive(me, g.id);
    notify(c, [g.learner_id], { title: ok ? `Driving lesson confirmed by ${me.name}` : 'Sorry, no driving lesson then',
      body: `${lessonText(updated)}${note ? ` · “${note}”` : ''}`, url: '/#/driving', tag: `drive-${g.id}` });
    return c.json(shapeDrive(updated));
  });

  app.post('/api/driving/:id/cancel', requireUser, async (c) => {
    const me = c.get('user');
    const g = await loadDrive(me, c.req.param('id'));
    if (g.status === 'signed' && me.role !== 'parent') throw bad('Only a parent can remove a signed drive');
    if (['declined', 'cancelled'].includes(g.status)) throw bad('This lesson is already declined or cancelled');
    await run(`UPDATE driving_lessons SET status = 'cancelled', cancelled_by = ?, updated_at = datetime('now') WHERE id = ?`, me.id, g.id);
    if (['requested', 'booked'].includes(g.status)) {
      const to = me.role === 'child' ? await parentsOrOne(me, g) : [g.learner_id];
      notify(c, to.filter((id) => id !== me.id), { title: `Driving lesson cancelled by ${me.name}`, body: lessonText(g), url: '/#/driving', tag: `drive-${g.id}` });
    }
    return c.json(shapeDrive(await loadDrive(me, g.id)));
  });

  // Log a drive in the logbook, from a booked lesson or on its own. A parent's entry is signed straight away.
  app.post('/api/driving/log', requireUser, async (c) => {
    const me = c.get('user');
    const b = await body(c);
    const byParent = me.role === 'parent';
    const lesson = b.lesson_id ? await loadDrive(me, b.lesson_id) : null;
    if (lesson && !['booked', 'requested', 'logged'].includes(lesson.status)) throw bad('This lesson can’t be logged');
    const learner = lesson ? { id: lesson.learner_id } : me.role === 'child' ? { id: me.id } : await getChild(me.family_id, b.learner_id);
    const start = localDateTime(b.start_at, 'Drive time');
    if (start > nowLocal(me)) throw bad('You can only log a drive once it has happened');
    await checkDrivingAge(me.family_id, learner.id, start.slice(0, 10));
    const minutes = mins(b.minutes, 'Drive length', { min: 1 });
    const night = mins(b.night_minutes ?? 0, 'Night driving');
    if (night > minutes) throw bad('Night driving can’t be longer than the whole drive');
    const sup = await familyParent(me, b.supervisor_id ?? (byParent ? me.id : lesson?.supervisor_id), { required: true });
    const route = str(b.route, 'Route', { max: 200, required: false });
    const skills = str(b.skills, 'Skills', { max: 300, required: false });
    const notes = str(b.notes, 'Notes', { max: 500, required: false });
    const status = byParent ? 'signed' : 'logged';
    let id;
    if (lesson) {
      await run(`UPDATE driving_lessons SET start_at = ?, minutes = ?, night_minutes = ?, supervisor_id = ?, route = ?, skills = ?, notes = COALESCE(?, notes),
        status = ?, signed_by = ?, signed_at = ${byParent ? "datetime('now')" : 'NULL'}, updated_at = datetime('now') WHERE id = ?`,
      start, minutes, night, sup.id, route, skills, notes, status, byParent ? me.id : null, lesson.id);
      id = lesson.id;
    } else {
      const r = await run(`INSERT INTO driving_lessons (family_id, learner_id, created_by, supervisor_id, start_at, minutes, night_minutes, route, skills, notes, status, signed_by, signed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${byParent ? "datetime('now')" : 'NULL'})`,
      me.family_id, learner.id, me.id, sup.id, start, minutes, night, route, skills, notes, status, byParent ? me.id : null);
      id = r.meta.last_row_id;
    }
    const g = await loadDrive(me, id);
    if (byParent) notify(c, [g.learner_id], { title: 'Drive added to your logbook', body: driveText(g), url: '/#/driving', tag: `drive-${g.id}` });
    else notify(c, [sup.id], { title: `${me.name} logged a drive: please sign it`, body: driveText(g), url: '/#/driving', tag: `drive-${g.id}` });
    return c.json(shapeDrive(g), lesson ? 200 : 201);
  });

  app.post('/api/driving/:id/sign', requireParent, async (c) => {
    const me = c.get('user');
    const g = await loadDrive(me, c.req.param('id'));
    if (g.status !== 'logged') throw bad('Only a logged drive can be signed');
    await run(`UPDATE driving_lessons SET status = 'signed', signed_by = ?, signed_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status = 'logged'`, me.id, g.id);
    const updated = await loadDrive(me, g.id);
    notify(c, [g.learner_id], { title: `${me.name} signed your drive`, body: driveText(updated), url: '/#/driving', tag: `drive-${g.id}` });
    return c.json(shapeDrive(updated));
  });

  // The Cabana is booked by the night: check in on the first evening, check out on the
  // morning after the last night. start_date/end_date are the first and last nights.
  const cabanaSelect = `SELECT k.*, u.name AS user_name, x.name AS cancelled_by_name, l.name AS late_decided_by_name
    FROM cabana_bookings k JOIN users u ON u.id = k.user_id LEFT JOIN users x ON x.id = k.cancelled_by
    LEFT JOIN users l ON l.id = k.late_decided_by`;
  const hh = (h) => `${String(h).padStart(2, '0')}:00`;
  const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
  const shapeCabana = (k, fam) => {
    const t = cabanaTimes(fam);
    const out = nextDay(k.end_date);
    return {
      id: k.id, user_id: k.user_id, user_name: k.user_name, created_by: k.created_by,
      start_date: k.start_date, end_date: k.end_date, check_out_date: out, nights: Math.round((Date.parse(out) - Date.parse(k.start_date)) / 864e5),
      check_in_at: `${k.start_date}T${hh(t.check_in)}`,
      check_out_at: `${out}T${k.late_status === 'approved' && k.late_checkout ? k.late_checkout : hh(t.check_out)}`,
      late_checkout: k.late_checkout, late_status: k.late_status, late_note: k.late_note, late_decided_by_name: k.late_decided_by_name,
      note: k.note, status: k.status, cancelled_by_name: k.cancelled_by_name, morning_only: !!k.morning_only,
    };
  };
  const stayText = (k, fam) => {
    const t = cabanaTimes(fam);
    return `${dayName(k.start_date)} ${clock(hh(t.check_in))} → ${dayName(nextDay(k.end_date))} ${clock(
      k.late_status === 'approved' && k.late_checkout ? k.late_checkout : hh(t.check_out))}`;
  };
  /** A late checkout must be after the usual check-out and before the next check-in. */
  function lateTime(v, fam) {
    const t = cabanaTimes(fam);
    const s = String(v ?? '');
    const m = /^(\d{2}):(\d{2})$/.exec(s);
    const mins = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
    if (!m || Number(m[2]) > 59 || mins <= t.check_out * 60 || mins > (t.check_in - 1) * 60) {
      throw bad(`A late checkout must be after ${clock(hh(t.check_out))} and no later than ${clock(hh(t.check_in - 1))}`);
    }
    return s;
  }
  async function loadCabana(me, id) {
    const k = await one(`${cabanaSelect} WHERE k.id = ? AND k.family_id = ?`, intId(id), me.family_id);
    if (!k) throw new HttpError(404, 'Booking not found');
    return k;
  }
  const ownsBooking = (me, k) => me.role === 'parent' || k.user_id === me.id || k.created_by === me.id;
  const cabanaNotify = (c, ids, k, payload) => notify(c, ids, { url: '/#/cabana', tag: `cabana-${k.id}`, ...payload });

  app.get('/api/cabana', requireUser, async (c) => {
    const me = c.get('user');
    // The Cabana calendar is shared: everyone in the family sees who has it when.
    const from = c.req.query('from') ? isoDate(c.req.query('from'), 'From') : today(me);
    const to = c.req.query('to') ? isoDate(c.req.query('to'), 'To') : '9999-12-31';
    const rows = await all(`${cabanaSelect} WHERE k.family_id = ? AND k.status = 'active' AND k.end_date >= ? AND k.start_date <= ?
      ORDER BY k.start_date LIMIT 500`, me.family_id, from, to);
    return c.json(rows.map((k) => shapeCabana(k, me)));
  });

  app.post('/api/cabana', requireUser, async (c) => {
    const me = c.get('user');
    const b = await body(c);
    let who = { id: me.id, name: me.name };
    if (me.role === 'parent' && b.user_id !== undefined && intId(b.user_id) !== me.id) {
      who = await one('SELECT id, name FROM users WHERE id = ? AND family_id = ? AND active = 1', intId(b.user_id), me.family_id);
      if (!who) throw bad('Unknown family member');
    }
    const start = isoDate(b.start_date, 'Check-in day');
    let end;
    if (b.check_out_date !== undefined) {
      const out = isoDate(b.check_out_date, 'Check-out day');
      if (out <= start) throw bad('Check-out must be at least the morning after check-in');
      end = new Date(Date.parse(`${out}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
    } else {
      end = isoDate(b.end_date || b.start_date, 'Last night');
    }
    if (start < today(me)) throw bad("You can't book nights that have already gone");
    if (end < start) throw bad('The last night must be on or after the first night');
    if ((Date.parse(end) - Date.parse(start)) / 864e5 >= 60) throw bad('A booking can be at most 60 nights');
    const note = str(b.note, 'Note', { max: 300, required: false });
    const late = b.late_checkout ? lateTime(b.late_checkout, me) : null;
    // Morning use (e.g. the trainer): the night before is held so nobody sleeps there, but it's only used in the morning.
    const morning = b.morning_only ? 1 : 0;
    const lateStatus = late ? (me.role === 'parent' ? 'approved' : 'pending') : null;
    // First come, first served: the insert only happens if no active booking overlaps.
    const r = await run(`INSERT INTO cabana_bookings (family_id, user_id, created_by, start_date, end_date, note, late_checkout, late_status, late_decided_by, morning_only)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM cabana_bookings
        WHERE family_id = ? AND status = 'active' AND start_date <= ? AND end_date >= ?)`,
    me.family_id, who.id, me.id, start, end, note, late, lateStatus, lateStatus === 'approved' ? me.id : null, morning, me.family_id, end, start);
    if (r.meta.changes !== 1) {
      const clash = await one(`${cabanaSelect} WHERE k.family_id = ? AND k.status = 'active' AND k.start_date <= ? AND k.end_date >= ? ORDER BY k.start_date LIMIT 1`,
        me.family_id, end, start);
      throw new HttpError(409, clash ? `Sorry, ${clash.user_name} already has the Cabana ${stayText(clash, me)}.` : 'Those nights are already booked.');
    }
    const k = await loadCabana(me, r.meta.last_row_id);
    const others = (await all('SELECT id FROM users WHERE family_id = ? AND active = 1 AND id != ?', me.family_id, me.id)).map((u) => u.id);
    const parents = await notifier.parentsOf(me.family_id);
    // Parents hear about every booking; whoever it's for hears if someone else booked it for them.
    const toNotify = others.filter((id) => parents.includes(id) || id === who.id);
    cabanaNotify(c, toNotify, k, {
      title: `${who.id === me.id ? me.name : `${me.name} booked ${who.name}`} ${who.id === me.id ? 'booked' : 'into'} the Cabana${morning ? ' for the morning' : ''}`,
      body: `${stayText(k, me)}${lateStatus === 'pending' ? ` · asking for a late checkout at ${clock(late)}` : ''}${note ? ` · ${note}` : ''}`,
    });
    return c.json(shapeCabana(k, me), 201);
  });

  app.post('/api/cabana/:id/cancel', requireUser, async (c) => {
    const me = c.get('user');
    const k = await loadCabana(me, c.req.param('id'));
    if (!ownsBooking(me, k)) throw new HttpError(403, 'You can only cancel your own bookings');
    if (k.status !== 'active') throw bad('This booking is already cancelled');
    await run(`UPDATE cabana_bookings SET status = 'cancelled', cancelled_by = ?, cancelled_at = datetime('now') WHERE id = ?`, me.id, k.id);
    if (k.user_id !== me.id) {
      cabanaNotify(c, [k.user_id], k, { title: `${me.name} cancelled your Cabana booking`, body: stayText(k, me) });
    } else if (me.role === 'child') {
      cabanaNotify(c, await notifier.parentsOf(me.family_id), k, { title: `${me.name} cancelled their Cabana booking`, body: stayText(k, me) });
    }
    return c.json(shapeCabana(await loadCabana(me, k.id), me));
  });

  // Ask for (or withdraw) a late checkout. A parent's request is approved straight away.
  app.post('/api/cabana/:id/late-checkout', requireUser, async (c) => {
    const me = c.get('user');
    const k = await loadCabana(me, c.req.param('id'));
    if (!ownsBooking(me, k)) throw new HttpError(403, 'You can only change your own bookings');
    if (k.status !== 'active') throw bad('This booking is cancelled');
    const b = await body(c);
    if (b.time === null || b.time === '') {
      await run('UPDATE cabana_bookings SET late_checkout = NULL, late_status = NULL, late_note = NULL, late_decided_by = NULL WHERE id = ?', k.id);
      return c.json(shapeCabana(await loadCabana(me, k.id), me));
    }
    const late = lateTime(b.time, me);
    if (nextDay(k.end_date) < today(me)) throw bad('This stay is already over');
    const auto = me.role === 'parent';
    await run('UPDATE cabana_bookings SET late_checkout = ?, late_status = ?, late_note = NULL, late_decided_by = ? WHERE id = ?',
      late, auto ? 'approved' : 'pending', auto ? me.id : null, k.id);
    const updated = await loadCabana(me, k.id);
    const leaving = `${dayName(nextDay(k.end_date))}, ${clock(late)}`;
    if (auto) {
      if (k.user_id !== me.id) cabanaNotify(c, [k.user_id], k, { title: `Late checkout: ${leaving}`, body: `${me.name} gave you a late checkout from the Cabana.` });
    } else {
      cabanaNotify(c, (await notifier.parentsOf(me.family_id)), k, { title: `${me.name} asks for a late checkout`, body: `Leaving the Cabana at ${leaving} instead of ${clock(hh(cabanaTimes(me).check_out))}` });
    }
    return c.json(shapeCabana(updated, me));
  });

  app.post('/api/cabana/:id/late-checkout/decision', requireParent, async (c) => {
    const me = c.get('user');
    const k = await loadCabana(me, c.req.param('id'));
    if (k.late_status !== 'pending') throw bad('There is no late checkout waiting for an answer');
    const b = await body(c);
    if (!['approve', 'decline'].includes(b.decision)) throw bad('Decision must be approve or decline');
    const note = str(b.note, 'Note', { max: 200, required: false });
    const status = b.decision === 'approve' ? 'approved' : 'declined';
    await run(`UPDATE cabana_bookings SET late_status = ?, late_note = ?, late_decided_by = ? WHERE id = ? AND late_status = 'pending'`, status, note, me.id, k.id);
    const leaving = `${dayName(nextDay(k.end_date))}, ${clock(k.late_checkout)}`;
    cabanaNotify(c, [k.user_id], k, {
      title: status === 'approved' ? `Late checkout approved: ${leaving}` : 'No late checkout this time',
      body: note || (status === 'approved' ? `${me.name} said yes.` : `Check-out is at ${clock(hh(cabanaTimes(me).check_out))} as usual.`),
    });
    return c.json(shapeCabana(await loadCabana(me, k.id), me));
  });

  // ---------- calendar feed (Taxi + Cabana) for iPhone/Google calendars ----------
  // Each person gets a private subscription link. Kids see their own lifts and the shared Cabana; parents see everything.
  app.get('/api/calendar/link', requireUser, async (c) => {
    const me = c.get('user');
    let row = await one('SELECT calendar_token FROM users WHERE id = ?', me.id);
    if (!row.calendar_token || c.req.query('reset') === '1') {
      row = { calendar_token: randomToken(24) };
      await run('UPDATE users SET calendar_token = ? WHERE id = ?', row.calendar_token, me.id);
    }
    const url = new URL(c.req.url);
    const https = `${url.protocol}//${url.host}/api/calendar/${row.calendar_token}.ics`;
    return c.json({ https, webcal: https.replace(/^https?:/, 'webcal:') });
  });
  app.post('/api/calendar/reset', requireUser, async (c) => {
    const me = c.get('user');
    await run('UPDATE users SET calendar_token = ? WHERE id = ?', randomToken(24), me.id);
    return c.json({ ok: true });
  });

  app.get('/api/calendar/:file', async (c) => {
    await ready();
    const token = c.req.param('file').replace(/\.ics$/, '');
    const u = token.length >= 20 ? await one(`SELECT u.id, u.role, u.name, u.family_id, f.name AS family_name, f.time_zone, f.cabana_check_in, f.cabana_check_out, f.shop_order_by, f.shop_delivery, f.shop_delivery_time, f.shop_settled
      FROM users u JOIN families f ON f.id = u.family_id WHERE u.calendar_token = ? AND u.active = 1`, token) : null;
    if (!u) throw new HttpError(404, 'Not found');
    const since = new Date(now() - 60 * 864e5).toISOString().slice(0, 10);
    const lifts = await all(`${taxiSelect} WHERE t.family_id = ? AND t.status IN ('pending','confirmed') AND t.pickup_at >= ?
      ${u.role === 'child' ? 'AND t.child_id = ?' : ''} ORDER BY t.pickup_at`, ...[u.family_id, since, ...(u.role === 'child' ? [u.id] : [])]);
    const stays = await all(`${cabanaSelect} WHERE k.family_id = ? AND k.status = 'active' AND k.end_date >= ? ORDER BY k.start_date`, u.family_id, since);
    const ics = calendarFeed({ user: u, lifts, stays, host: new URL(c.req.url).host });
    return c.body(ics, 200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="bank-of-dad.ics"',
      'Cache-Control': 'private, max-age=300',
    });
  });

  /** Convert a wall-clock time in a time zone ("2026-12-23T18:00") to a UTC Date. */
  function zonedToUtc(local, tz) {
    const [d, t] = local.split('T');
    const [y, mo, da] = d.split('-').map(Number);
    const [h, mi] = t.split(':').map(Number);
    const want = Date.UTC(y, mo - 1, da, h, mi);
    let guess = want;
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
    for (let i = 0; i < 2; i++) {
      const p = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((x) => [x.type, Number(x.value)]));
      guess += want - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    }
    return new Date(guess);
  }
  const icsTime = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const icsText = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  function fold(line) {
    // Lines longer than 75 octets are folded (RFC 5545); fold by characters, leaving room for multi-byte ones.
    const out = [];
    let rest = line;
    while ([...rest].length > 60) { const chars = [...rest]; out.push(chars.slice(0, 60).join('')); rest = ` ${chars.slice(60).join('')}`; }
    out.push(rest);
    return out.join('\r\n');
  }
  function calendarFeed({ user, lifts, stays, host }) {
    const tz = user.time_zone;
    const stamp = icsTime(new Date(now()));
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Bank of Dad//Bookings//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      `X-WR-CALNAME:${icsText(`${user.family_name}: Taxi & Cabana`)}`, `X-WR-TIMEZONE:${tz}`,
      'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
    const event = ({ uid, start, end, summary, description, location, tentative }) => {
      lines.push('BEGIN:VEVENT', `UID:${uid}@${host}`, `DTSTAMP:${stamp}`, `DTSTART:${icsTime(start)}`, `DTEND:${icsTime(end)}`,
        `SUMMARY:${icsText(summary)}`, `STATUS:${tentative ? 'TENTATIVE' : 'CONFIRMED'}`);
      if (description) lines.push(`DESCRIPTION:${icsText(description)}`);
      if (location) lines.push(`LOCATION:${icsText(location)}`);
      lines.push('END:VEVENT');
    };
    for (const t of lifts) {
      const waiting = t.status === 'pending';
      const who = user.role === 'parent' ? ` (${t.child_name})` : '';
      const start = zonedToUtc(t.pickup_at, tz);
      event({
        uid: `taxi-${t.id}`, start, end: new Date(start.getTime() + 30 * 6e4), location: t.from_place, tentative: waiting,
        summary: `${t.asap ? 'ASAP: ' : ''}${t.from_place} → ${t.to_place}${who}${waiting ? ' (waiting)' : ''}`,
        description: [waiting ? 'Waiting for a parent to confirm.' : `Confirmed${t.decided_by_name ? ` by ${t.decided_by_name}` : ''}.`, t.notes, t.decision_note && `${t.decided_by_name}: ${t.decision_note}`].filter(Boolean).join('\n'),
      });
      if (t.return_at) {
        const back = zonedToUtc(t.return_at, tz);
        event({ uid: `taxi-${t.id}-return`, start: back, end: new Date(back.getTime() + 30 * 6e4), location: t.to_place, tentative: waiting,
          summary: `${t.to_place} → ${t.from_place}${who}${waiting ? ' (waiting)' : ''}`, description: 'Return trip' });
      }
    }
    for (const k of stays) {
      const s = shapeCabana(k, user);
      event({
        uid: `cabana-${k.id}`, start: zonedToUtc(s.check_in_at, tz), end: zonedToUtc(s.check_out_at, tz),
        summary: `Cabana: ${k.user_name}${k.user_id === user.id ? ' (you)' : ''}${k.morning_only ? ' (morning use)' : ''}`,
        description: [k.note, k.late_status === 'approved' ? `Late checkout at ${clock(k.late_checkout)}` : k.late_status === 'pending' ? `Late checkout at ${clock(k.late_checkout)} asked for` : ''].filter(Boolean).join('\n'),
      });
    }
    lines.push('END:VCALENDAR');
    return `${lines.map(fold).join('\r\n')}\r\n`;
  }

  // Counts for the menu badges.
  app.get('/api/counts', requireUser, async (c) => {
    const me = c.get('user');
    const parent = me.role === 'parent';
    const shopper = await shoppingApprover(me);
    const [lifts, late, shop] = await Promise.all([
      parent ? one("SELECT COUNT(*) AS n FROM taxi_bookings WHERE family_id = ? AND status = 'pending' AND pickup_at >= ?", me.family_id, today(me)) : { n: 0 },
      parent ? one("SELECT COUNT(*) AS n FROM cabana_bookings WHERE family_id = ? AND status = 'active' AND late_status = 'pending' AND end_date >= ?", me.family_id, today(me)) : { n: 0 },
      canDecideShopping(me, shopper) ? one("SELECT COUNT(*) AS n FROM shopping_items WHERE family_id = ? AND status = 'pending'", me.family_id) : { n: 0 },
    ]);
    const claims = parent ? await one("SELECT COUNT(*) AS n FROM expenses WHERE family_id = ? AND status = 'pending'", me.family_id) : { n: 0 };
    const driving = parent ? await one("SELECT COUNT(*) AS n FROM driving_lessons WHERE family_id = ? AND (status = 'logged' OR (status = 'requested' AND start_at >= ?))", me.family_id, today(me)) : { n: 0 };
    return c.json({ claims: claims.n, taxi: lifts.n, cabana: late.n, bookings: lifts.n + late.n, shopping: shop.n, driving: driving.n });
  });

  // ---------- Mum's Shopping List ----------
  const shopSelect = `SELECT s.*, a.name AS added_by_name, d.name AS decided_by_name, b.name AS bought_by_name
    FROM shopping_items s JOIN users a ON a.id = s.added_by LEFT JOIN users d ON d.id = s.decided_by LEFT JOIN users b ON b.id = s.bought_by`;
  // Delivered items keep status 'included' in the table and are marked by delivered_on.
  const shapeShop = (s) => ({
    id: s.id, item: s.item, quantity: s.quantity, note: s.note, status: s.delivered_on ? 'delivered' : s.status,
    included_on: s.included_on, delivered_on: s.delivered_on,
    added_by: s.added_by, added_by_name: s.added_by_name, decided_by_name: s.decided_by_name, decision_note: s.decision_note,
    bought_by_name: s.bought_by_name, created_at: s.created_at, decided_at: s.decided_at, bought_at: s.bought_at,
  });
  async function loadShop(me, id) {
    const s = await one(`${shopSelect} WHERE s.id = ? AND s.family_id = ?`, intId(id), me.family_id);
    if (!s) throw new HttpError(404, 'Item not found');
    return s;
  }
  const itemText = (s) => `${s.item}${s.quantity ? ` (${s.quantity})` : ''}`;
  const shopNotify = (c, ids, payload) => later(c, () => notifier.sendToUsers(ids, { url: '/#/shopping', ...payload }, 'shopping'));

  /**
   * Once the delivery day has gone by, everything that was on the list by the order-by day
   * moves to "Delivered". Items added later stay on the list for the next order.
   */
  async function settleShopping(me) {
    const f = await one('SELECT shop_order_by, shop_delivery, shop_settled FROM families WHERE id = ?', me.family_id);
    if (!f.shop_delivery || f.shop_delivery >= today(me) || f.shop_settled === f.shop_delivery) return;
    const cutoff = f.shop_order_by || f.shop_delivery;
    await db.batch([
      db.prepare(`UPDATE shopping_items SET delivered_on = ? WHERE family_id = ? AND status = 'included' AND delivered_on IS NULL
        AND COALESCE(included_on, date(decided_at), date(created_at)) <= ?`).bind(f.shop_delivery, me.family_id, cutoff),
      db.prepare('UPDATE families SET shop_settled = ? WHERE id = ?').bind(f.shop_delivery, me.family_id),
    ]);
  }

  app.get('/api/shopping', requireUser, async (c) => {
    const me = c.get('user');
    await settleShopping(me);
    // One shared list. Declined, bought and delivered items stay visible for two weeks.
    const rows = await all(`${shopSelect} WHERE s.family_id = ? AND ((s.status IN ('pending','included') AND s.delivered_on IS NULL)
        OR COALESCE(s.delivered_on, s.bought_at, s.decided_at) >= date(?, '-14 days'))
      ORDER BY CASE s.status WHEN 'pending' THEN 0 WHEN 'included' THEN 1 WHEN 'bought' THEN 2 ELSE 3 END, s.created_at DESC LIMIT 300`, me.family_id, today(me));
    return c.json(rows.map(shapeShop));
  });

  app.post('/api/shopping', requireUser, async (c) => {
    const me = c.get('user');
    const b = await body(c);
    const item = str(b.item, 'Item', { max: 80 });
    const quantity = str(b.quantity, 'How many', { max: 30, required: false });
    const note = str(b.note, 'Note', { max: 200, required: false });
    const approver = await shoppingApprover(me);
    const decider = canDecideShopping(me, approver);
    await settleShopping(me);
    const dup = await one(`SELECT id, status FROM shopping_items WHERE family_id = ? AND status IN ('pending','included') AND delivered_on IS NULL
      AND item = ? COLLATE NOCASE`, me.family_id, item);
    if (dup) throw new HttpError(409, dup.status === 'pending' ? `${item} is already on the list, waiting to be confirmed` : `${item} is already on the list`);
    const r = await run(`INSERT INTO shopping_items (family_id, added_by, item, quantity, note, status, decided_by, decided_at, included_on)
      VALUES (?, ?, ?, ?, ?, ?, ?, ${decider ? "datetime('now')" : 'NULL'}, ?)`,
    me.family_id, me.id, item, quantity, note, decider ? 'included' : 'pending', decider ? me.id : null, decider ? today(me) : null);
    const s = await loadShop(me, r.meta.last_row_id);
    if (!decider) {
      const to = approver ? [approver.id] : await notifier.parentsOf(me.family_id);
      shopNotify(c, to.filter((id) => id !== me.id), { title: `${me.name} added to the shopping list`, body: `${itemText(s)}${note ? ` · ${note}` : ''}`, tag: 'shopping-new' });
    }
    return c.json(shapeShop(s), 201);
  });

  app.post('/api/shopping/:id/decision', requireUser, async (c) => {
    const me = c.get('user');
    const approver = await shoppingApprover(me);
    if (!canDecideShopping(me, approver)) throw new HttpError(403, `Only ${approver?.name || 'a parent'} can confirm shopping list items`);
    const s = await loadShop(me, c.req.param('id'));
    const b = await body(c);
    if (!['include', 'decline'].includes(b.decision)) throw bad('Decision must be include or decline');
    if (!['pending', 'included', 'declined'].includes(s.status)) throw bad('This item has already been bought');
    if (s.delivered_on) throw bad('This item has already been delivered');
    const note = str(b.note, 'Note', { max: 200, required: false });
    const status = b.decision === 'include' ? 'included' : 'declined';
    await run(`UPDATE shopping_items SET status = ?, decided_by = ?, decision_note = ?, decided_at = datetime('now'), included_on = ? WHERE id = ?`,
      status, me.id, note, status === 'included' ? (s.status === 'included' ? s.included_on : today(me)) : null, s.id);
    if (s.added_by !== me.id && s.status !== status) {
      shopNotify(c, [s.added_by], {
        title: status === 'included' ? `${me.name} added ${s.item} to the shop` : `Not this time: ${s.item}`,
        body: note || (status === 'included' ? 'It’s on the shopping list.' : `${me.name} won’t be getting this one.`), tag: `shopping-${s.id}`,
      });
    }
    return c.json(shapeShop(await loadShop(me, s.id)));
  });

  app.post('/api/shopping/:id/bought', requireParent, async (c) => {
    const me = c.get('user');
    const s = await loadShop(me, c.req.param('id'));
    const b = await body(c);
    const bought = b.bought !== false;
    if (bought && (s.status !== 'included' || s.delivered_on)) throw bad('Only items on the list can be ticked off');
    if (!bought && s.status !== 'bought') throw bad('This item is not ticked off');
    await run(`UPDATE shopping_items SET status = ?, bought_by = ?, bought_at = ${bought ? "datetime('now')" : 'NULL'} WHERE id = ?`,
      bought ? 'bought' : 'included', bought ? me.id : null, s.id);
    return c.json(shapeShop(await loadShop(me, s.id)));
  });

  app.delete('/api/shopping/:id', requireUser, async (c) => {
    const me = c.get('user');
    const s = await loadShop(me, c.req.param('id'));
    const mineAndWaiting = s.added_by === me.id && s.status === 'pending';
    if (me.role !== 'parent' && !mineAndWaiting) throw new HttpError(403, 'You can only remove your own items while they are waiting');
    await run('DELETE FROM shopping_items WHERE id = ?', s.id);
    return c.json({ ok: true });
  });

  app.post('/api/shopping/clear-bought', requireParent, async (c) => {
    const me = c.get('user');
    const r = await run("DELETE FROM shopping_items WHERE family_id = ? AND status = 'bought'", me.family_id);
    return c.json({ removed: r.meta.changes });
  });
  app.post('/api/shopping/clear-delivered', requireParent, async (c) => {
    const me = c.get('user');
    const r = await run('DELETE FROM shopping_items WHERE family_id = ? AND delivered_on IS NOT NULL', me.family_id);
    return c.json({ removed: r.meta.changes });
  });

  // The order-by and delivery dates for the next shop, set by whoever runs the list.
  app.put('/api/shopping/schedule', requireUser, async (c) => {
    const me = c.get('user');
    const approver = await shoppingApprover(me);
    if (!canDecideShopping(me, approver)) throw new HttpError(403, `Only ${approver?.name || 'a parent'} can set the shopping dates`);
    await settleShopping(me);
    const b = await body(c);
    const orderBy = b.order_by ? isoDate(b.order_by, 'Order by') : null;
    const delivery = b.delivery ? isoDate(b.delivery, 'Delivery') : null;
    const time = delivery && b.delivery_time ? String(b.delivery_time) : null;
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw bad('Choose a delivery time');
    if (orderBy && !delivery) throw bad('Add the delivery date too');
    if (delivery && delivery < today(me)) throw bad('The delivery date has already passed');
    if (orderBy && delivery && orderBy > delivery) throw bad('The order-by date must be on or before the delivery date');
    await run('UPDATE families SET shop_order_by = ?, shop_delivery = ?, shop_delivery_time = ? WHERE id = ?', orderBy, delivery, time, me.family_id);
    if (delivery && (delivery !== me.shop_delivery || orderBy !== me.shop_order_by || time !== (me.shop_delivery_time ?? null))) {
      const everyone = (await all('SELECT id FROM users WHERE family_id = ? AND active = 1 AND id != ?', me.family_id, me.id)).map((u) => u.id);
      shopNotify(c, everyone, {
        title: `Shopping arrives ${dayName(delivery)}${time ? `, ${clock(time)}` : ''}`,
        body: orderBy ? `Add anything you need by ${dayName(orderBy)}.` : 'Add anything you need to the list before then.', tag: 'shopping-dates',
      });
    }
    return c.json({ order_by: orderBy, delivery, delivery_time: time });
  });

  // ---------- analytics ----------
  function filters(c) {
    const me = c.get('user');
    const where = ['e.family_id = ?'];
    const args = [me.family_id];
    if (me.role === 'child') { where.push('e.child_id = ?'); args.push(me.id); }
    else if (c.req.query('child_id')) { where.push('e.child_id = ?'); args.push(intId(c.req.query('child_id'))); }
    if (c.req.query('from')) { where.push('e.spent_on >= ?'); args.push(isoDate(c.req.query('from'), 'From')); }
    if (c.req.query('to')) { where.push('e.spent_on <= ?'); args.push(isoDate(c.req.query('to'), 'To')); }
    return { W: where.join(' AND '), args };
  }

  app.get('/api/analytics', requireUser, async (c) => {
    const { W, args } = filters(c);
    // "Spend" = what was actually approved (approved + paid). Pending/rejected are reported separately.
    const SPEND = "CASE WHEN e.status IN ('approved','paid') THEN e.approved_amount_pence ELSE 0 END";
    const [totalsR, byCategoryR, byMonthR, byChildR, topItemsR] = await db.batch([
      q(`SELECT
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
        FROM expenses e WHERE ${W}`, ...args),
      q(`SELECT e.category, COUNT(*) AS count, SUM(${SPEND}) AS approved, SUM(e.amount_pence) AS claimed
        FROM expenses e WHERE ${W} AND e.status != 'rejected' GROUP BY e.category ORDER BY approved DESC, claimed DESC`, ...args),
      q(`SELECT substr(e.spent_on, 1, 7) AS month, COUNT(*) AS count, SUM(${SPEND}) AS approved, SUM(e.amount_pence) AS claimed
        FROM expenses e WHERE ${W} AND e.status != 'rejected' GROUP BY month ORDER BY month`, ...args),
      q(`SELECT e.child_id, c.name, COUNT(*) AS count, SUM(${SPEND}) AS approved, SUM(e.amount_pence) AS claimed
        FROM expenses e JOIN users c ON c.id = e.child_id WHERE ${W} AND e.status != 'rejected' GROUP BY e.child_id ORDER BY c.name`, ...args),
      q(`${expenseSelect} WHERE ${W} AND e.status IN ('approved','paid') ORDER BY e.approved_amount_pence DESC LIMIT 5`, ...args),
    ]);
    const totals = totalsR.results[0];
    const p = (v) => (v || 0) / 100;
    const decided = totals.approved_count + totals.rejected_count;
    return c.json({
      totals: {
        claims: totals.claims, claimed: p(totals.claimed), approved: p(totals.approved), paid: p(totals.paid),
        owed: p(totals.owed), pending: p(totals.pending), rejected: p(totals.rejected),
        approval_rate: decided ? totals.approved_count / decided : null,
        average_claim: totals.claims ? p(totals.claimed) / totals.claims : 0,
        first_date: totals.first_date, last_date: totals.last_date,
      },
      byCategory: byCategoryR.results.map((r) => ({ category: r.category, count: r.count, approved: p(r.approved), claimed: p(r.claimed) })),
      byMonth: byMonthR.results.map((r) => ({ month: r.month, count: r.count, approved: p(r.approved), claimed: p(r.claimed) })),
      byChild: byChildR.results.map((r) => ({ child_id: r.child_id, name: r.name, count: r.count, approved: p(r.approved), claimed: p(r.claimed) })),
      topItems: topItemsR.results.map(shapeExpense),
    });
  });

  app.get('/api/export.csv', requireUser, async (c) => {
    const me = c.get('user');
    const { W, args } = filters(c);
    const rows = await all(`${expenseSelect} WHERE ${W} ORDER BY e.spent_on, e.id`, ...args);
    const cell = (v) => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['Date', 'Child', 'Description', 'Category', `Claimed (${me.currency})`, `Approved (${me.currency})`, 'Status', 'Paid on', 'Payment method', 'Notes', 'Parent note',
      'Spent in currency', 'Amount spent', 'Exchange rate', 'Rate date', 'Rate source'];
    const lines = [header.join(',')].concat(rows.map((e) => [
      e.spent_on, e.child_name, e.description, e.category, (e.amount_pence / 100).toFixed(2),
      e.approved_amount_pence == null ? '' : (e.approved_amount_pence / 100).toFixed(2),
      e.status, e.paid_on, e.payment_method, e.notes, e.decision_note,
      e.currency, (e.original_amount_pence / 100).toFixed(2), e.fx_rate, e.fx_date,
      e.fx_source === 'auto' ? 'ECB reference rate' : e.fx_source === 'manual' ? 'Entered manually' : '',
    ].map(cell).join(',')));
    return c.body(`\uFEFF${lines.join('\r\n')}\r\n`, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="bank-of-dad-${today(me)}.csv"`,
    });
  });

  app.all('/api/*', () => { throw new HttpError(404, 'Not found'); });

  // ---------- errors ----------
  app.onError((err, c) => {
    const status = err instanceof HttpError ? err.status : (err.status || 500);
    if (status >= 500) log.error?.(err);
    const res = c.json({ error: err instanceof HttpError || status < 500 ? err.message : 'Something went wrong' }, status);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
    return res;
  });

  /** The scheduled job: reminders, left-over decision summaries, and tidying up old rows. */
  async function scheduled(at = new Date(now())) {
    await ready();
    await notifier.tick(at);
    await db.batch([
      q('DELETE FROM sessions WHERE expires_at <= ?', at.toISOString()),
      q('DELETE FROM login_attempts WHERE first_at < ?', at.getTime() - LOGIN_WINDOW_MS),
    ]);
  }

  return { app, notifier, scheduled, ready };
}
