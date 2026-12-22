// Exchange rates from the European Central Bank's daily reference rates, served by the free,
// key-less Frankfurter API (https://frankfurter.dev). Historical rates are used so a claim is
// converted at the rate for the day the money was spent. Rates are cached in the database.

// Currencies the ECB publishes rates for. Home-currency candidates come first.
export const CURRENCIES = [
  'AUD', 'NZD', 'USD', 'GBP', 'EUR', 'CAD', 'SGD', 'JPY',
  'BGN', 'BRL', 'CHF', 'CNY', 'CZK', 'DKK', 'HKD', 'HUF', 'IDR', 'ILS', 'INR', 'ISK',
  'KRW', 'MXN', 'MYR', 'NOK', 'PHP', 'PLN', 'RON', 'SEK', 'THB', 'TRY', 'ZAR',
];
export const DEFAULT_CURRENCY = 'AUD';
export const SOURCE = 'European Central Bank (via Frankfurter)';
const TODAY_TTL_MS = 6 * 3600 * 1000;

export class FxError extends Error {}

export function frankfurter(apiUrl = 'https://api.frankfurter.dev/v1') {
  const api = apiUrl.replace(/\/$/, '');
  return async (from, to, date) => {
    const res = await fetch(`${api}/${date}?base=${encodeURIComponent(from)}&symbols=${encodeURIComponent(to)}`,
      { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new FxError(`Rate service answered ${res.status}`);
    const data = await res.json();
    const rate = data?.rates?.[to];
    if (typeof rate !== 'number' || !(rate > 0)) throw new FxError('Rate service gave no rate');
    return { rate, date: data.date || date };
  };
}

export function createFx({ db, fetcher = frankfurter(), enabled = true, now = () => new Date() }) {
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
    const cached = await db.prepare('SELECT rate, rate_date, fetched_at FROM fx_rates WHERE day = ? AND base = ? AND quote = ?')
      .bind(day, from, to).first();
    const fresh = cached && (day < todayIso || now() - new Date(`${cached.fetched_at}Z`) < TODAY_TTL_MS);
    if (fresh) return { rate: cached.rate, date: cached.rate_date, source: SOURCE };
    if (!enabled) throw new FxError('Automatic exchange rates are switched off');
    try {
      const got = await fetcher(from, to, day);
      await db.prepare(`INSERT INTO fx_rates (day, base, quote, rate, rate_date, fetched_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(day, base, quote) DO UPDATE SET rate = excluded.rate, rate_date = excluded.rate_date, fetched_at = excluded.fetched_at`)
        .bind(day, from, to, got.rate, got.date).run();
      return { rate: got.rate, date: got.date, source: SOURCE };
    } catch (err) {
      if (cached) return { rate: cached.rate, date: cached.rate_date, source: SOURCE }; // stale beats nothing
      throw err instanceof FxError ? err : new FxError(`Couldn't reach the exchange rate service (${err.message})`);
    }
  }

  return { getRate, enabled };
}
