'use strict';
// Exchange rates from the European Central Bank's daily reference rates, served by the free,
// key-less Frankfurter API (https://frankfurter.dev). Historical rates are used so a claim is
// converted at the rate for the day the money was spent. Rates are cached in the database.

// Currencies the ECB publishes rates for. Home-currency candidates come first.
const CURRENCIES = [
  'AUD', 'NZD', 'USD', 'GBP', 'EUR', 'CAD', 'SGD', 'JPY',
  'BGN', 'BRL', 'CHF', 'CNY', 'CZK', 'DKK', 'HKD', 'HUF', 'IDR', 'ILS', 'INR', 'ISK',
  'KRW', 'MXN', 'MYR', 'NOK', 'PHP', 'PLN', 'RON', 'SEK', 'THB', 'TRY', 'ZAR',
];
const DEFAULT_CURRENCY = 'AUD';
const SOURCE = 'European Central Bank (via Frankfurter)';
const API = (process.env.FX_API_URL || 'https://api.frankfurter.dev/v1').replace(/\/$/, '');
const TODAY_TTL_MS = 6 * 3600 * 1000;

class FxError extends Error {}

async function defaultFetcher(from, to, date) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`${API}/${date}?base=${encodeURIComponent(from)}&symbols=${encodeURIComponent(to)}`, { signal: ctrl.signal });
    if (!res.ok) throw new FxError(`Rate service answered ${res.status}`);
    const data = await res.json();
    const rate = data?.rates?.[to];
    if (typeof rate !== 'number' || !(rate > 0)) throw new FxError('Rate service gave no rate');
    return { rate, date: data.date || date };
  } finally {
    clearTimeout(timer);
  }
}

function createFx({ db, fetcher = defaultFetcher, now = () => new Date() }) {
  const enabled = process.env.FX_RATES !== 'off';

  /**
   * Rate to convert 1 unit of `from` into `to` for the given day.
   * Returns { rate, date, source } where date is the publication date actually used
   * (the ECB doesn't publish at weekends, so a Saturday uses Friday's rate).
   */
  async function getRate(from, to, date) {
    if (from === to) return { rate: 1, date, source: 'same currency' };
    if (!CURRENCIES.includes(from) || !CURRENCIES.includes(to)) throw new FxError(`No rates for ${from}`);
    const todayIso = now().toISOString().slice(0, 10);
    const day = date > todayIso ? todayIso : date;
    const cached = db.prepare('SELECT rate, rate_date, fetched_at FROM fx_rates WHERE day = ? AND base = ? AND quote = ?').get(day, from, to);
    const fresh = cached && (day < todayIso || now() - new Date(`${cached.fetched_at}Z`) < TODAY_TTL_MS);
    if (fresh) return { rate: cached.rate, date: cached.rate_date, source: SOURCE };
    if (!enabled) throw new FxError('Automatic exchange rates are switched off');
    try {
      const got = await fetcher(from, to, day);
      db.prepare(`INSERT INTO fx_rates (day, base, quote, rate, rate_date, fetched_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(day, base, quote) DO UPDATE SET rate = excluded.rate, rate_date = excluded.rate_date, fetched_at = excluded.fetched_at`)
        .run(day, from, to, got.rate, got.date);
      return { rate: got.rate, date: got.date, source: SOURCE };
    } catch (err) {
      if (cached) return { rate: cached.rate, date: cached.rate_date, source: SOURCE }; // stale beats nothing
      throw err instanceof FxError ? err : new FxError(`Couldn't reach the exchange rate service (${err.message})`);
    }
  }

  return { getRate, enabled };
}

module.exports = { createFx, CURRENCIES, DEFAULT_CURRENCY, FxError, SOURCE };
