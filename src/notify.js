// Web Push notifications: new claims (to parents), decisions and payments (to kids),
// and scheduled "balances outstanding" reminders (to everyone with something outstanding).

export const PREF_KEYS = ['new_claims', 'decisions', 'payments', 'reminders', 'bookings', 'shopping'];
export const DECISION_DELAY_MS = 4000;

/** "$12.50" in the family's currency; a foreign "$" currency shows its code instead ("USD 12.50"). */
function money(pence, currency, { foreign = false } = {}) {
  const fmt = (display) => new Intl.NumberFormat('en-AU', { style: 'currency', currency, currencyDisplay: display }).format(pence / 100);
  const narrow = fmt('narrowSymbol');
  return foreign && narrow.includes('$') ? fmt('code').replace(/\u00a0/g, ' ') : narrow;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const listNames = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Date, hour and weekday in the family's time zone (Cloudflare runs on UTC). */
export function localParts(now, timeZone = 'UTC') {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short',
    }).formatToParts(now);
  } catch {
    return localParts(now, 'UTC');
  }
  const get = (t) => parts.find((p) => p.type === t).value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')), // 0 = Sunday
  };
}

export function createNotifier({ db, sender, log = console, now = () => Date.now() }) {
  const one = (sql, ...a) => db.prepare(sql).bind(...a).first();
  const all = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
  const run = (sql, ...a) => db.prepare(sql).bind(...a).run();

  async function prefs(userId) {
    const p = await one('SELECT * FROM notify_prefs WHERE user_id = ?', userId);
    return Object.fromEntries(PREF_KEYS.map((k) => [k, p ? !!p[k] : true]));
  }

  /** Send one payload to every device of the given users who have `prefKey` switched on. */
  async function sendToUsers(userIds, payload, prefKey) {
    let ids = [...new Set(userIds)];
    if (prefKey) ids = (await Promise.all(ids.map(async (id) => ((await prefs(id))[prefKey] ? id : null)))).filter(Boolean);
    if (!ids.length) return { sent: 0, failed: 0 };
    const subs = await all(`SELECT s.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id
      WHERE u.active = 1 AND s.user_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    let sent = 0;
    let failed = 0;
    await Promise.all(subs.map(async (s) => {
      try {
        await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload));
        sent++;
        await run("UPDATE push_subscriptions SET last_success_at = datetime('now') WHERE id = ?", s.id);
      } catch (err) {
        failed++;
        if (err.statusCode === 404 || err.statusCode === 410) {
          // The browser has dropped this subscription; forget it.
          await run('DELETE FROM push_subscriptions WHERE id = ?', s.id);
        } else {
          log.warn?.(`Push to subscription ${s.id} failed: ${err.statusCode || ''} ${err.message}`);
        }
      }
    }));
    return { sent, failed };
  }

  const familyOf = (familyId) => one('SELECT * FROM families WHERE id = ?', familyId);
  const parentsOf = async (familyId) => (await all("SELECT id FROM users WHERE family_id = ? AND role = 'parent' AND active = 1", familyId)).map((r) => r.id);
  const pendingCount = async (familyId) => (await one("SELECT COUNT(*) AS n FROM expenses WHERE family_id = ? AND status = 'pending'", familyId)).n;

  // ---------- events ----------
  async function claimCreated(e, createdBy) {
    if (createdBy.role !== 'child') return;
    const fam = await familyOf(e.family_id);
    await sendToUsers(await parentsOf(e.family_id), {
      title: `New claim from ${e.child_name}`,
      body: `${e.currency !== fam.currency
        ? `${money(e.original_amount_pence, e.currency, { foreign: true })} (${money(e.amount_pence, fam.currency)})`
        : money(e.amount_pence, fam.currency)} · ${e.description}`,
      url: '/#/review',
      tag: 'new-claims',
      badge: await pendingCount(e.family_id),
    }, 'new_claims');
  }

  /**
   * Decisions are queued, then sent a few seconds later as one summary per child, so "Approve all"
   * doesn't send a burst. The queue lives in the database because each request may run in a different
   * Worker instance. Resolves once this decision's flush has had its turn.
   */
  async function decisionMade(e, delayMs = DECISION_DELAY_MS) {
    await run('INSERT INTO notify_queue (child_id, expense_id, queued_at) VALUES (?, ?, ?)', e.child_id, e.id, now());
    await new Promise((resolve) => {
      const t = setTimeout(resolve, delayMs + 250);
      t.unref?.();
    });
    await flushDecisions(e.child_id, delayMs);
  }

  /** Send the queued decisions for a child, unless a newer one arrived within `quietMs` (its own flush will). */
  async function flushDecisions(childId, quietMs = 0, at = now()) {
    const newest = await one('SELECT MAX(queued_at) AS t FROM notify_queue WHERE child_id = ?', childId);
    if (!newest?.t || at - newest.t < quietMs) return;
    const taken = await all('DELETE FROM notify_queue WHERE child_id = ? RETURNING expense_id', childId);
    if (!taken.length) return; // another flush got there first
    const ids = [...new Set(taken.map((r) => r.expense_id))];
    const items = (await all(`SELECT * FROM expenses WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, ...ids))
      .filter((x) => x.status === 'approved' || x.status === 'rejected');
    if (!items.length) return;
    const fam = await familyOf(items[0].family_id);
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
    await sendToUsers([childId], { title, body, url: '/#/home', tag: 'decisions' }, 'decisions');
  }

  /** Send everything still queued (quietMs = 0), or only what has sat for a while (the scheduled sweep). */
  async function flushAll(quietMs = 0, at = now()) {
    const kids = await all('SELECT DISTINCT child_id FROM notify_queue');
    for (const k of kids) await flushDecisions(k.child_id, quietMs, at);
  }

  async function paymentRecorded(p, itemCount) {
    const fam = await familyOf(p.family_id);
    await sendToUsers([p.child_id], {
      title: `💸 You've been paid ${money(p.amount_pence, fam.currency)}`,
      body: `${p.method}${p.reference ? ` · ${p.reference}` : ''} · covers ${plural(itemCount, 'claim')}`,
      url: '/#/payments',
      tag: `payment-${p.id}`,
    }, 'payments');
  }

  // ---------- reminders ----------
  async function sendReminders(familyId) {
    const fam = await familyOf(familyId);
    const kids = await all(`
      SELECT u.id, u.name,
        COALESCE(SUM(CASE WHEN e.status = 'approved' THEN e.approved_amount_pence END), 0) AS owed,
        COUNT(CASE WHEN e.status = 'approved' THEN 1 END) AS owed_count,
        COUNT(CASE WHEN e.status = 'pending' THEN 1 END) AS pending
      FROM users u LEFT JOIN expenses e ON e.child_id = u.id
      WHERE u.family_id = ? AND u.role = 'child' AND u.active = 1 GROUP BY u.id ORDER BY u.name`, familyId);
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
      const r = await sendToUsers(await parentsOf(familyId), {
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

  /**
   * Run by the scheduler (a Cloudflare Cron Trigger every 10 minutes, or a timer under Node):
   * sends each family's reminder once, in its chosen hour in its own time zone (3-hour catch-up window),
   * and sends any decision summaries that were left queued.
   */
  async function tick(at = new Date(now())) {
    const fams = await all("SELECT * FROM families WHERE reminder_frequency != 'off'");
    for (const f of fams) {
      const { date, hour, weekday } = localParts(at, f.time_zone);
      if (f.last_reminder_on === date) continue;
      if (hour < f.reminder_hour || hour >= f.reminder_hour + 3) continue;
      if (f.reminder_frequency === 'weekly' && weekday !== f.reminder_weekday) continue;
      // Claim today's slot first so overlapping runs can't both send.
      const claimed = await run('UPDATE families SET last_reminder_on = ? WHERE id = ? AND (last_reminder_on IS NULL OR last_reminder_on != ?)', date, f.id, date);
      if (!claimed.meta.changes) continue;
      try { await sendReminders(f.id); } catch (err) { log.error?.('Reminder failed', err); }
    }
    await flushAll(60_000, at.getTime());
  }

  return { prefs, sendToUsers, parentsOf, claimCreated, decisionMade, flushDecisions, flushAll, paymentRecorded, sendReminders, tick };
}
