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
const REFERRAL_CODE_RE = /^[A-Z0-9]{6,12}$/;
const CODE_CACHE_PREFIX = 'arvdoul_referral_code_v1:';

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
      // `referrerId` is retained for old links and old tests. `referralCode`
      // is the stable code new links use; the server resolves either form.
      referrerId,
      referralCode: REFERRAL_CODE_RE.test(referrerId.toUpperCase()) ? referrerId.toUpperCase() : null,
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

/** Build the canonical invite link for a referrer (stable code when available). */
export function buildReferralLink(referrer, { origin, code = null } = {}) {
  const base = getReferralUrl(referrer, { origin, code });
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}utm_source=referral`;
}

/**
 * Resolve (and lazily create) the caller's stable referral code. The code is
 * generated server-side so it is unique and never derived from the raw uid.
 * A failed call returns null; the caller can still share a legacy uid link.
 */
export async function ensureReferralCode(profileOrUid) {
  const uid = typeof profileOrUid === 'string'
    ? profileOrUid.trim()
    : String(profileOrUid?.uid || profileOrUid?.id || '').trim();
  if (!uid) return null;
  const cacheKey = `${CODE_CACHE_PREFIX}${uid}`;
  try {
    const cached = typeof window !== 'undefined' ? window.localStorage?.getItem(cacheKey) : null;
    if (cached && REFERRAL_CODE_RE.test(cached)) return cached;
  } catch (error) {
    logger.debug('Referral code cache read failed', { error: error?.message });
  }
  try {
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const result = await callFunction(FUNCTIONS.GET_REFERRAL_CODE);
    const code = String(result?.code || '').toUpperCase();
    if (!REFERRAL_CODE_RE.test(code)) return null;
    try {
      if (typeof window !== 'undefined') window.localStorage?.setItem(cacheKey, code);
    } catch (error) {
      logger.debug('Referral code cache write failed', { error: error?.message });
    }
    return code;
  } catch (error) {
    logger.debug('Referral code unavailable', { error: error?.message });
    return null;
  }
}

/** Owner-scoped referral activity. Link opens are deliberately not claimed. */
export async function getMyReferralSummary() {
  try {
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    return await callFunction(FUNCTIONS.GET_REFERRAL_SUMMARY);
  } catch (error) {
    logger.debug('Referral summary unavailable', { error: error?.message });
    return null;
  }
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
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const result = await callFunction(FUNCTIONS.RECORD_REFERRAL, {
      // Send both forms: a new code resolves first; a legacy uid is the
      // backwards-compatible fallback on the server.
      referralCode: stored.referralCode || null,
      referrerId: stored.referrerId,
      source: stored.source,
    });
    if (
      result?.success ||
      result?.alreadyAttributed ||
      result?.attributed ||
      ['referrer_not_found', 'referrer_inactive', 'attribution_window_expired'].includes(result?.reason)
    ) {
      clearStoredReferral();
    }
    return result;
  } catch (error) {
    logger.debug('Referral attribution deferred', { error: error?.message });
    return null;
  }
}
