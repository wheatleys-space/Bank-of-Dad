'use strict';
// Web Push notifications: new claims (to parents), decisions and payments (to kids),
// and scheduled "balances outstanding" reminders (to everyone with something outstanding).

const PREF_KEYS = ['new_claims', 'decisions', 'payments', 'reminders'];
const DECISION_DEBOUNCE_MS = 4000;

function money(pence, currency) {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(pence / 100);
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const listNames = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Local (server time zone) date + hour + weekday, so reminders follow the TZ the server runs in. */
function localParts(now) {
  const pad = (n) => String(n).padStart(2, '0');
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    hour: now.getHours(),
    weekday: now.getDay(), // 0 = Sunday
  };
}

function createNotifier({ db, sender, log = console }) {
  const pendingDecisions = new Map(); // childId -> { timer, items: [] }

  const prefsStmt = db.prepare('SELECT * FROM notify_prefs WHERE user_id = ?');
  function prefs(userId) {
    const p = prefsStmt.get(userId);
    return Object.fromEntries(PREF_KEYS.map((k) => [k, p ? !!p[k] : true]));
  }

  /** Send one payload to every device of the given users who have `prefKey` switched on. */
  async function sendToUsers(userIds, payload, prefKey) {
    const ids = [...new Set(userIds)].filter((id) => !prefKey || prefs(id)[prefKey]);
    if (!ids.length) return { sent: 0, failed: 0 };
    const subs = db.prepare(`SELECT s.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id
      WHERE u.active = 1 AND s.user_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    let sent = 0;
    let failed = 0;
    await Promise.all(subs.map(async (s) => {
      try {
        await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload));
        sent++;
        db.prepare("UPDATE push_subscriptions SET last_success_at = datetime('now') WHERE id = ?").run(s.id);
      } catch (err) {
        failed++;
        if (err.statusCode === 404 || err.statusCode === 410) {
          // The browser has dropped this subscription; forget it.
          db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
        } else {
          log.warn?.(`Push to subscription ${s.id} failed: ${err.statusCode || ''} ${err.message}`);
        }
      }
    }));
    return { sent, failed };
  }

  const familyOf = (familyId) => db.prepare('SELECT * FROM families WHERE id = ?').get(familyId);
  const parentsOf = (familyId) => db.prepare("SELECT id FROM users WHERE family_id = ? AND role = 'parent' AND active = 1").all(familyId).map((r) => r.id);

  function pendingCount(familyId) {
    return db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE family_id = ? AND status = 'pending'").get(familyId).n;
  }

  // ---------- events ----------
  function claimCreated(e, createdBy) {
    if (createdBy.role !== 'child') return Promise.resolve();
    const fam = familyOf(e.family_id);
    return sendToUsers(parentsOf(e.family_id), {
      title: `New claim from ${e.child_name}`,
      body: `${e.currency && e.currency !== fam.currency
        ? `${money(e.original_amount_pence, e.currency)} (${money(e.amount_pence, fam.currency)})`
        : money(e.amount_pence, fam.currency)} · ${e.description}`,
      url: '/#/review',
      tag: 'new-claims',
      badge: pendingCount(e.family_id),
    }, 'new_claims');
  }

  function decisionMade(e) {
    // Debounced per child so "Approve all" sends one summary instead of a burst.
    let entry = pendingDecisions.get(e.child_id);
    if (!entry) {
      entry = { items: [] };
      pendingDecisions.set(e.child_id, entry);
    }
    entry.items = entry.items.filter((x) => x.id !== e.id).concat([e]);
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => flushDecisions(e.child_id), DECISION_DEBOUNCE_MS);
    entry.timer.unref?.();
  }

  function flushDecisions(childId) {
    const entry = pendingDecisions.get(childId);
    if (!entry) return Promise.resolve();
    clearTimeout(entry.timer);
    pendingDecisions.delete(childId);
    const items = entry.items.filter((x) => x.status === 'approved' || x.status === 'rejected');
    if (!items.length) return Promise.resolve();
    const fam = familyOf(items[0].family_id);
    const approved = items.filter((x) => x.status === 'approved');
    const rejected = items.filter((x) => x.status === 'rejected');
    let title;
    let body;
    if (items.length === 1) {
      const x = items[0];
      const amt = x.status === 'approved' ? x.approved_amount_pence : x.amount_pence;
      title = x.status === 'approved' ? `✔ Approved: ${x.description}` : `Not approved: ${x.description}`;
      body = x.status === 'approved' && x.approved_amount_pence !== x.amount_pence
        ? `${money(amt, fam.currency)} approved (you claimed ${money(x.amount_pence, fam.currency)})`
        : money(amt, fam.currency);
      if (x.decision_note) body += ` · “${x.decision_note}”`;
    } else {
      const total = approved.reduce((s, x) => s + x.approved_amount_pence, 0);
      title = approved.length ? `✔ ${plural(approved.length, 'claim')} approved` : `${plural(rejected.length, 'claim')} not approved`;
      body = [approved.length ? `${money(total, fam.currency)} on its way` : '', approved.length && rejected.length ? `${rejected.length} not approved` : '']
        .filter(Boolean).join(' · ');
    }
    return sendToUsers([childId], { title, body, url: '/#/home', tag: 'decisions' }, 'decisions');
  }

  function paymentRecorded(p, itemCount) {
    const fam = familyOf(p.family_id);
    return sendToUsers([p.child_id], {
      title: `💷 You've been paid ${money(p.amount_pence, fam.currency)}`,
      body: `${p.method}${p.reference ? ` · ${p.reference}` : ''} · covers ${plural(itemCount, 'claim')}`,
      url: '/#/payments',
      tag: `payment-${p.id}`,
    }, 'payments');
  }

  // ---------- reminders ----------
  async function sendReminders(familyId) {
    const fam = familyOf(familyId);
    const kids = db.prepare(`
      SELECT u.id, u.name,
        COALESCE(SUM(CASE WHEN e.status = 'approved' THEN e.approved_amount_pence END), 0) AS owed,
        COUNT(CASE WHEN e.status = 'approved' THEN 1 END) AS owed_count,
        COUNT(CASE WHEN e.status = 'pending' THEN 1 END) AS pending
      FROM users u LEFT JOIN expenses e ON e.child_id = u.id
      WHERE u.family_id = ? AND u.role = 'child' AND u.active = 1 GROUP BY u.id ORDER BY u.name`).all(familyId);
    const owedKids = kids.filter((k) => k.owed > 0);
    const totalOwed = owedKids.reduce((s, k) => s + k.owed, 0);
    const totalPending = kids.reduce((s, k) => s + k.pending, 0);
    const results = { parents: 0, kids: 0 };

    if (totalOwed > 0 || totalPending > 0) {
      const parts = [];
      if (totalOwed > 0) {
        parts.push(`You owe ${money(totalOwed, fam.currency)}: ${listNames(owedKids.map((k) => `${k.name} ${money(k.owed, fam.currency)}`))}`);
      }
      if (totalPending > 0) parts.push(`${plural(totalPending, 'claim')} waiting for review`);
      const r = await sendToUsers(parentsOf(familyId), {
        title: 'Bank of Dad: balances outstanding',
        body: parts.join(' · '),
        url: totalPending > 0 ? '/#/review' : '/#/pay',
        tag: 'reminder',
        badge: totalPending,
      }, 'reminders');
      results.parents = r.sent;
    }
    for (const k of owedKids) {
      const r = await sendToUsers([k.id], {
        title: `You're owed ${money(k.owed, fam.currency)}`,
        body: `${plural(k.owed_count, 'approved claim')} not paid yet. We've reminded your parents too.`,
        url: '/#/home',
        tag: 'reminder',
      }, 'reminders');
      results.kids += r.sent;
    }
    return results;
  }

  /** Called periodically: sends each family's reminder once in its chosen hour (with a 3h catch-up window). */
  async function tick(now = new Date()) {
    const { date, hour, weekday } = localParts(now);
    const fams = db.prepare("SELECT * FROM families WHERE reminder_frequency != 'off'").all();
    for (const f of fams) {
      if (f.last_reminder_on === date) continue;
      if (hour < f.reminder_hour || hour >= f.reminder_hour + 3) continue;
      if (f.reminder_frequency === 'weekly' && weekday !== f.reminder_weekday) continue;
      db.prepare('UPDATE families SET last_reminder_on = ? WHERE id = ?').run(date, f.id);
      try { await sendReminders(f.id); } catch (err) { log.error?.('Reminder failed', err); }
    }
  }

  let interval;
  function start(everyMs = 5 * 60 * 1000) {
    interval = setInterval(() => tick().catch((e) => log.error?.(e)), everyMs);
    interval.unref?.();
    setTimeout(() => tick().catch((e) => log.error?.(e)), 10_000).unref?.();
  }
  function stop() {
    clearInterval(interval);
    for (const e of pendingDecisions.values()) clearTimeout(e.timer);
    pendingDecisions.clear();
  }
  async function flushAll() {
    await Promise.all([...pendingDecisions.keys()].map(flushDecisions));
  }

  return { prefs, sendToUsers, claimCreated, decisionMade, flushAll, paymentRecorded, sendReminders, tick, start, stop, PREF_KEYS };
}

module.exports = { createNotifier, PREF_KEYS, localParts };
