// Reads a receipt photo on the phone itself (Tesseract OCR compiled to WebAssembly), so the photo's
// text never goes to a third party and the server isn't asked to do heavy work.
// The engine (~4 MB) and English data (~3 MB) are fetched from this site the first time, then cached.
import { parseReceipt } from './receipt-parse.js';

const BASE = '/vendor/tesseract';
let workerPromise = null;

async function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { default: Tesseract } = await import(`${BASE}/tesseract.esm.min.js`);
      return Tesseract.createWorker('eng', 1, {
        workerPath: `${BASE}/worker.min.js`,
        corePath: `${BASE}/core`,
        langPath: `${BASE}/lang`,
        workerBlobURL: false, // keeps the page's strict Content-Security-Policy happy
        gzip: true,
        logger: (m) => onProgress?.(m),
      });
    })().catch((err) => { workerPromise = null; throw err; });
  }
  return workerPromise;
}

/** Returns { merchant, amount, amount_sure, date, category, currency } guessed from the photo. */
export async function scanReceipt(image, { monthFirst = false, onProgress, timeoutMs = 60_000 } = {}) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Reading the receipt took too long')), timeoutMs);
  });
  try {
    const worker = await Promise.race([getWorker(onProgress), timeout]);
    const { data } = await Promise.race([worker.recognize(image), timeout]);
    return { ...parseReceipt(data.text || '', { monthFirst }), text: (data.text || '').slice(0, 4000) };
  } finally {
    clearTimeout(timer);
  }
}

/** Start downloading the engine in the background (e.g. when the claim form opens in photo mode). */
export function warmUp() {
  getWorker().catch(() => {});
}
