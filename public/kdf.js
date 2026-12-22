// Password stretching, done in the browser so the server stays fast (Cloudflare's free plan allows
// only ~10 ms of CPU per request: far too little for a slow password hash). The server stores a hash
// of the stretched key, never the password itself. Also used by the tests and demo script under Node.

export const KDF_ITERATIONS = 300_000;

export function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const newSalt = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

export async function deriveKey(password, salt, iterations = KDF_ITERATIONS) {
  if (!globalThis.crypto?.subtle) throw new Error('This page must be opened over https:// for logging in to work.');
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(String(password).normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(`bank-of-dad:${salt}`), iterations }, base, 256);
  return b64url(new Uint8Array(bits));
}

/** A brand-new password: random salt + stretched key, ready to send to the server. */
export async function newCredential(password) {
  const salt = newSalt();
  return { salt, key: await deriveKey(password, salt) };
}
