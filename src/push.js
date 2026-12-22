// Sends Web Push messages. web-push builds the encrypted, VAPID-signed request; we send it with
// fetch() so the same code works on Cloudflare Workers and in Node.
import * as webpush from 'web-push';

export const generateVAPIDKeys = () => webpush.generateVAPIDKeys();

export function pushSender({ getVapid, subject }) {
  return async (subscription, payload) => {
    const vapid = await getVapid();
    const d = webpush.generateRequestDetails(subscription, payload, {
      TTL: 24 * 3600, urgency: 'normal',
      vapidDetails: { subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    });
    const headers = { ...d.headers };
    delete headers['Content-Length'];
    const res = await fetch(d.endpoint, { method: d.method, headers, body: d.body, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const err = new Error(`Push service answered ${res.status}`);
      err.statusCode = res.status;
      throw err;
    }
  };
}
