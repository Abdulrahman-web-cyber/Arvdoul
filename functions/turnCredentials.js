// Short-lived coturn REST credentials.
//
// A TURN credential baked into a public Vite variable is a relay for anyone
// who views the bundle. Credentials are minted per call from a server-only
// shared secret; the username carries an expiry that coturn enforces.
const crypto = require('crypto');

const DEFAULT_TTL_MS = 10 * 60 * 1000;

function buildTurnCredentials({ urls, secret, uid, now = Date.now(), ttlMs = DEFAULT_TTL_MS }) {
  const list = Array.isArray(urls) ? urls.filter(Boolean) : String(urls || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (!list.length || !secret || !uid) return null;
  const expiresAtSeconds = Math.floor((now + ttlMs) / 1000);
  const username = `${expiresAtSeconds}:${uid}`;
  const credential = crypto.createHmac('sha1', String(secret)).update(username).digest('base64');
  return { urls: list, username, credential, expiresAt: expiresAtSeconds * 1000 };
}

module.exports = { buildTurnCredentials, DEFAULT_TTL_MS };
