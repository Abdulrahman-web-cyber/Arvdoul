// src/services/referralService.js
//
// Referral capture and attribution. The invite is captured before signup and
// only attributed after a real profile exists. The server is authoritative:
// it rejects self-referrals, verifies the referrer exists, rate-limits the
// call, and writes `referrals/{newUserId}` once. No XP, coins or rewards are
// granted here.
import { logger } from '../utils/Logger.js';
import { getReferralUrl } from '../utils/shareUtils.js';

export const REFERRAL_STORAGE_KEY = 'arvdoul_referral_v1';
export const REFERRAL_ATTRIBUTION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const REFERRER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function readStorage() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(REFERRAL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    logger.debug('Referral storage read failed', { error: error?.message });
    return null;
  }
}

function writeStorage(value) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    window.localStorage.setItem(REFERRAL_STORAGE_KEY, JSON.stringify(value));
    return true;
  } catch (error) {
    logger.debug('Referral storage write failed', { error: error?.message });
    return false;
  }
}

export function clearStoredReferral() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(REFERRAL_STORAGE_KEY);
    }
  } catch (error) {
    logger.debug('Referral storage clear failed', { error: error?.message });
  }
}

/** Capture `?ref=<referrer uid>` once, before the new account exists. */
export function captureReferralFromLocation(locationLike = typeof window !== 'undefined' ? window.location : null) {
  try {
    if (!locationLike?.search) return null;
    const params = new URLSearchParams(locationLike.search);
    const referrerId = String(params.get('ref') || params.get('referral') || '').trim();
    if (!REFERRER_ID_RE.test(referrerId)) return null;
    const source = String(params.get('utm_source') || 'link').trim().slice(0, 40) || 'link';
    const now = Date.now();
    const entry = {
      referrerId,
      source,
      capturedAt: now,
      expiresAt: now + REFERRAL_ATTRIBUTION_TTL_MS,
    };
    writeStorage(entry);
    return entry;
  } catch (error) {
    logger.debug('Referral capture failed', { error: error?.message });
    return null;
  }
}

export function getStoredReferral(now = Date.now()) {
  const entry = readStorage();
  if (!entry || !REFERRER_ID_RE.test(String(entry.referrerId || ''))) {
    clearStoredReferral();
    return null;
  }
  if (!Number.isFinite(entry.expiresAt) || entry.expiresAt <= now) {
    clearStoredReferral();
    return null;
  }
  return entry;
}

/** Build the canonical invite link for a referrer. */
export function buildReferralLink(referrer, { origin } = {}) {
  const profile = typeof referrer === 'string' ? referrer : referrer;
  const base = getReferralUrl(profile, { origin });
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}utm_source=referral`;
}

/**
 * Attribute the captured referral to a newly-created profile.
 * The call is idempotent server-side; a terminal response clears local state so
 * a deleted/expired referrer cannot be retried forever.
 */
export async function recordReferralIfEligible(newUserId, { force = false } = {}) {
  if (!newUserId) return null;
  const stored = getStoredReferral();
  if (!stored) return null;
  if (stored.referrerId === newUserId) {
    clearStoredReferral();
    return { success: false, reason: 'self_referral' };
  }
  if (!force && stored.attributionAttemptedAt && Date.now() - stored.attributionAttemptedAt < 60_000) {
    return null;
  }
  writeStorage({ ...stored, attributionAttemptedAt: Date.now() });
  try {
    const [{ callFunction, FUNCTIONS }] = await Promise.all([
      import('./callableService.js'),
    ]);
    const result = await callFunction(FUNCTIONS.RECORD_REFERRAL, {
      referrerId: stored.referrerId,
      source: stored.source,
    });
    if (result?.success || result?.alreadyAttributed || result?.attributed) {
      clearStoredReferral();
    } else if (result?.reason === 'referrer_not_found') {
      clearStoredReferral();
    }
    return result;
  } catch (error) {
    logger.debug('Referral attribution deferred', { error: error?.message });
    return null;
  }
}
