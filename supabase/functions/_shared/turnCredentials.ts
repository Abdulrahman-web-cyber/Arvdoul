// Short-lived coturn REST credentials for the Edge call path.
//
// A static TURN username/credential returned to the browser is a relay for
// anyone who reads the response. Credentials are minted per call from the
// server-only shared secret; coturn enforces the expiry encoded in the username.
import { createHmac } from 'node:crypto';

export const DEFAULT_TURN_TTL_MS = 10 * 60 * 1000;

export function buildTurnCredentials({
  urls,
  secret,
  uid,
  now = Date.now(),
  ttlMs = DEFAULT_TURN_TTL_MS,
}: {
  urls: string | string[] | null | undefined;
  secret: string | null | undefined;
  uid: string | null | undefined;
  now?: number;
  ttlMs?: number;
}) {
  const list = (Array.isArray(urls) ? urls : String(urls || '').split(','))
    .map((url) => String(url || '').trim())
    .filter(Boolean);
  if (!list.length || !secret || !uid) return null;
  const expiresAtSeconds = Math.floor((now + ttlMs) / 1000);
  const username = `${expiresAtSeconds}:${uid}`;
  const credential = createHmac('sha1', String(secret)).update(username).digest('base64');
  return { urls: list, username, credential, expiresAt: expiresAtSeconds * 1000 };
}
