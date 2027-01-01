// A restricted account must still see why it cannot enter the app after the
// banned session is signed out. This is a UX state only; authorization remains
// the server's responsibility.
import { logIgnored } from './logIgnored.js';

const KEY = 'arvdoul_account_restriction';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function setAccountRestriction(status, reason = '', uid = null) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ status, reason, uid, at: Date.now() }));
  } catch (error) {
    // Storage can be blocked in private/embedded contexts; the live auth state
    // still gates the app, the explanation just cannot survive the sign-out.
    logIgnored('src/utils/accountRestriction.js:16')(error);
  }
}

export function getAccountRestriction() {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || (parsed.status !== 'banned' && parsed.status !== 'suspended')) return null;
    if (Number(parsed.at) && Date.now() - Number(parsed.at) > MAX_AGE_MS) {
      sessionStorage.removeItem(KEY);
      return null;
    }
    return parsed;
  } catch (error) {
    logIgnored('src/utils/accountRestriction.js:35')(error);
    return null;
  }
}

export function clearAccountRestriction() {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.removeItem(KEY);
  } catch (error) {
    logIgnored('src/utils/accountRestriction.js:50')(error);
  }
}
