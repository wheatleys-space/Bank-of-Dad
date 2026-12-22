// Server side of password checks. The browser sends a PBKDF2-stretched key (see public/kdf.js);
// we store SHA-256(key) with the salt and iteration count, and compare in constant time.
import { KDF_ITERATIONS, b64url } from '../public/kdf.js';

const SCHEME = 'pbkdf2c';
const SALT_RE = /^[A-Za-z0-9_-]{16,64}$/;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url

function fromB64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
async function sha256Hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const isKey = (k) => typeof k === 'string' && KEY_RE.test(k);

/** Turn a { salt, key } credential from the browser into the stored form. Returns null if malformed. */
export async function hashCredential(cred) {
  if (!cred || typeof cred !== 'object' || !SALT_RE.test(String(cred.salt)) || !isKey(cred.key)) return null;
  return `${SCHEME}$${KDF_ITERATIONS}$${cred.salt}$${await sha256Hex(fromB64url(cred.key))}`;
}

export function saltOf(stored) {
  const [scheme, iterations, salt] = String(stored).split('$');
  return scheme === SCHEME ? { salt, iterations: Number(iterations) } : null;
}

export async function verifyKey(key, stored) {
  const [scheme, , , hash] = String(stored).split('$');
  if (scheme !== SCHEME || !hash || !isKey(key)) return false;
  return sameString(await sha256Hex(fromB64url(key)), hash);
}

/** A stable made-up salt for usernames that don't exist, so the salt lookup doesn't reveal who has an account. */
export async function decoySalt(secret, username) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(String(username).toLowerCase())));
  return b64url(sig.slice(0, 16));
}

export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));
