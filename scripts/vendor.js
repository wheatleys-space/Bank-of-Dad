// Build step: copy the receipt-reading engine (Tesseract OCR, WebAssembly) and its English language
// data into public/vendor so phones load it from this site, not a third-party CDN.
// Run automatically by `wrangler deploy` (see wrangler.jsonc) and before `npm start`.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'public', 'vendor', 'tesseract');
const pkgDir = (name) => path.dirname(require.resolve(`${name}/package.json`));

const files = [
  [path.join(pkgDir('tesseract.js'), 'dist', 'tesseract.esm.min.js'), 'tesseract.esm.min.js'],
  [path.join(pkgDir('tesseract.js'), 'dist', 'worker.min.js'), 'worker.min.js'],
  // LSTM-only builds (we only use the LSTM engine): plain, SIMD and relaxed-SIMD; the browser picks one.
  ...['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']
    .map((f) => [path.join(pkgDir('tesseract.js-core'), f), path.join('core', f)]),
  [path.join(pkgDir('@tesseract.js-data/eng'), '4.0.0_best_int', 'eng.traineddata.gz'), path.join('lang', 'eng.traineddata.gz')],
];

let bytes = 0;
for (const [from, to] of files) {
  const dest = path.join(out, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(from, dest);
  bytes += fs.statSync(dest).size;
}
console.log(`Copied ${files.length} OCR files (${(bytes / 1048576).toFixed(1)} MB) to public/vendor/tesseract`);
