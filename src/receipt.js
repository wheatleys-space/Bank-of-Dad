'use strict';
// Reads a receipt photo on this server (no cloud service) and guesses the shop, total, date and category.
const path = require('node:path');

let workerPromise = null;
let queue = Promise.resolve();

function getWorker() {
  if (!workerPromise) {
    const { createWorker } = require('tesseract.js');
    const langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
    workerPromise = createWorker('eng', 1, { langPath, gzip: true, cacheMethod: 'none' }).catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

/** OCR an image buffer. Jobs run one at a time on a single shared worker. */
function ocr(buffer, timeoutMs = 45_000) {
  const job = queue.then(async () => {
    const worker = await getWorker();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Reading the receipt took too long')), timeoutMs);
    });
    try {
      const { data } = await Promise.race([worker.recognize(buffer), timeout]);
      return data.text || '';
    } finally {
      clearTimeout(timer);
    }
  });
  queue = job.catch(() => {});
  return job;
}

async function shutdown() {
  if (workerPromise) {
    const w = await workerPromise.catch(() => null);
    workerPromise = null;
    await w?.terminate();
  }
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------
const MONEY_RE = /(?:[£$€¥₹₩฿₱]\s?)?(\d{1,4}(?:,\d{3})*[.,]\d{2})(?!\d)/g;
const toNumber = (s) => Number(s.replace(/,(?=\d{3}\b)/g, '').replace(',', '.'));

const TOTAL_RE = /\b(grand\s*total|total\s*(?:due|to\s*pay|paid|gbp|eur|usd)?|amount\s*(?:due|paid)|balance\s*(?:due)?|to\s*pay|you\s*paid|sale\s*total)\b/i;
const NOT_TOTAL_RE = /\b(sub\s*-?\s*total|savings?|discount|vat|tax|points|change|tendered|items?\s*sold|qty)\b/i;

function findAmount(lines) {
  const candidates = [];
  lines.forEach((line, i) => {
    if (!TOTAL_RE.test(line) || NOT_TOTAL_RE.test(line)) return;
    let nums = [...line.matchAll(MONEY_RE)].map((m) => toNumber(m[1]));
    // "TOTAL" on one line, the figure on the next.
    if (!nums.length && lines[i + 1]) nums = [...lines[i + 1].matchAll(MONEY_RE)].map((m) => toNumber(m[1]));
    if (nums.length) candidates.push({ value: nums.at(-1), grand: /grand|to\s*pay|due/i.test(line) });
  });
  const pick = candidates.find((c) => c.grand) || candidates.at(-1);
  if (pick && pick.value > 0) return { amount: pick.value, sure: true };
  // Fallback: the largest sensible money value, ignoring change/cash-tendered lines.
  const all = lines.filter((l) => !/\b(change|cash|tendered|vat\s*no|tel)\b/i.test(l))
    .flatMap((l) => [...l.matchAll(MONEY_RE)].map((m) => toNumber(m[1])))
    .filter((n) => n > 0 && n < 5000);
  return all.length ? { amount: Math.max(...all), sure: false } : { amount: null, sure: false };
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function findDate(text, { monthFirst = false, today = new Date() } = {}) {
  const found = [];
  const push = (y, m, d) => {
    if (y < 100) y += 2000;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return;
    const iso = dt.toISOString().slice(0, 10);
    const todayIso = today.toISOString().slice(0, 10);
    const yearAgo = new Date(today.getTime() - 400 * 864e5).toISOString().slice(0, 10);
    if (iso <= todayIso && iso >= yearAgo) found.push(iso);
  };
  for (const m of text.matchAll(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) push(+m[1], +m[2], +m[3]);
  for (const m of text.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\b/g)) {
    const [a, b, y] = [+m[1], +m[2], +m[3]];
    if (monthFirst && a <= 12) push(y, a, b);
    else if (b <= 12) push(y, b, a);
    else push(y, a, b);
  }
  for (const m of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?,?\s+(\d{2,4})\b/gi)) {
    push(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  }
  for (const m of text.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi)) {
    push(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
  }
  return found[0] || null;
}

const NOT_MERCHANT_RE = /\b(receipt|invoice|vat|tel|phone|www|http|\.com|\.co\.uk|date|time|till|store\s*#?\d|welcome|customer|copy|order|table|served|cashier|street|road|st\.|rd\.|ave|lane|high\s+st)\b/i;

function findMerchant(lines) {
  for (const raw of lines.slice(0, 8)) {
    const line = raw.replace(/[^A-Za-z0-9&'’ .-]/g, ' ').replace(/\s+/g, ' ').trim();
    const letters = (line.match(/[A-Za-z]/g) || []).length;
    if (line.length < 3 || line.length > 40 || letters < 3 || letters / line.length < 0.6) continue;
    if (NOT_MERCHANT_RE.test(line) || /\d[.,]\d{2}(?!\d)/.test(line) || /^\d/.test(line)) continue;
    // Title-case SHOUTY names: "GREGGS" -> "Greggs".
    return line === line.toUpperCase() ? line.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : line;
  }
  return null;
}

const CATEGORY_HINTS = [
  ['Food & snacks', /greggs|mcdonald|burger|kfc|subway|nando|costa|starbucks|caff?e|coffee|pret|pizza|domino|chicken|bakery|tesco express|sainsbury'?s local|co-?op|spar|meal deal|sandwich|crisps|chocolate|sweets|food|restaurant|lunch|drink|juice|smoothie|bubble tea|wagamama|five guys|taco|ice cream|deliveroo|just eat|uber eats/i],
  ['Transport', /\btfl\b|oyster|bus\b|coach|rail|train|national express|stagecoach|arriva|first bus|uber(?! eats)|bolt|taxi|cab|metro|tram|parking|fuel|petrol|trainline|ticket office|lime/i],
  ['School', /stationery|whsmith|w h smith|ryman|waterstones|books?\b|notebook|calculator|pens?\b|pencil|exercise book|uniform shop|school/i],
  ['Clothes', /primark|h&m|h & m|zara|next\b|new look|river island|uniqlo|tk ?maxx|clothing|fashion|shoes?\b|trainers|jd sports|schuh|asos|matalan|footwear/i],
  ['Entertainment', /cinema|odeon|vue\b|cineworld|showcase|bowling|hollywood bowl|theatre|concert|ticketmaster|see tickets|arcade|trampoline|escape room|museum|zoo|theme park|laser/i],
  ['Toiletries', /boots|superdrug|pharmacy|chemist|shampoo|deodorant|toothpaste|skincare|cosmetics|lush/i],
  ['Tech & games', /\bgame\b|steam|playstation|psn|xbox|nintendo|currys|argos|apple|app store|google play|cex|phone case|charger|headphones|robux|fortnite|electronics/i],
  ['Hobbies & sport', /sports direct|decathlon|swim|leisure cent|gym|football|tennis|music shop|guitar|hobbycraft|craft|art shop|lesson|club subs/i],
  ['Gifts', /card factory|clintons|gift|present|moonpig|flowers|florist/i],
];

function guessCategory(text) {
  for (const [cat, re] of CATEGORY_HINTS) if (re.test(text)) return cat;
  return null;
}

// Only symbols/codes that point at one currency; "$" alone is ambiguous (AUD, USD, NZD, ...).
const CURRENCY_HINTS = [
  ['EUR', /€|\bEUR\b/], ['GBP', /£|\bGBP\b/], ['JPY', /¥|\bJPY\b|円/], ['INR', /₹|\bINR\b/], ['KRW', /₩|\bKRW\b/],
  ['THB', /฿|\bTHB\b/], ['PHP', /₱|\bPHP\b/], ['USD', /\bUSD\b|US\$/], ['NZD', /\bNZD\b|NZ\$/], ['AUD', /\bAUD\b|A\$/],
  ['CAD', /\bCAD\b|C\$/], ['SGD', /\bSGD\b|S\$/], ['HKD', /\bHKD\b|HK\$/], ['CHF', /\bCHF\b/], ['SEK', /\bSEK\b/],
  ['NOK', /\bNOK\b/], ['DKK', /\bDKK\b/], ['PLN', /\bPLN\b|zł/i], ['CZK', /\bCZK\b|Kč/], ['MYR', /\bMYR\b|\bRM\s?\d/],
  ['IDR', /\bIDR\b|\bRp\.?\s?\d/], ['CNY', /\bCNY\b|\bRMB\b/], ['ZAR', /\bZAR\b/],
];
function findCurrency(text) {
  const hits = CURRENCY_HINTS.filter(([, re]) => re.test(text)).map(([c]) => c);
  return hits.length === 1 ? hits[0] : null;
}

/** Turn raw OCR text into suggested claim fields. */
function parseReceipt(text, opts = {}) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const merchant = findMerchant(lines);
  const { amount, sure } = findAmount(lines);
  const date = findDate(text, opts);
  const category = guessCategory(`${merchant || ''}\n${text}`);
  return { merchant, amount, amount_sure: sure, date, category, currency: findCurrency(text) };
}

module.exports = { ocr, parseReceipt, shutdown };
