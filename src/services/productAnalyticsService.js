// src/services/productAnalyticsService.js
//
// Client-side request for an authoritative product event. The Edge handler
// re-reads the underlying Firestore document before writing anything; a client
// cannot mint an event by naming a user, timestamp or engagement claim.
//
// This is deliberately fire-and-forget. Analytics is never allowed to fail a
// like, post, message or follow.
import { logger } from '../utils/Logger.js';

export const PRODUCT_EVENT_TYPES = Object.freeze([
  'registration_completed',
  'profile_completed',
  'referral_attributed',
  'referral_received',
  'post_created',
  'vibe_created',
  'comment_created',
  'conversation_started',
  'meaningful_message_sent',
  'community_joined',
  'live_session_attended',
  'creator_followed',
  'content_saved',
  'creator_interaction',
]);

const CLIENT_EVENT_TYPES = new Set([
  'registration_completed',
  'profile_completed',
  'post_created',
  'comment_created',
  'conversation_started',
  'meaningful_message_sent',
  'creator_followed',
  'content_saved',
  'creator_interaction',
]);

const recent = new Map();
const DEDUPE_MS = 5000;
const MAX_KEYS = 200;

function currentUid() {
  try {
    return typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid || null : null;
  } catch (error) {
    logger.debug('Product analytics auth lookup failed', { error: error?.message });
    return null;
  }
}

function prune(now) {
  if (recent.size <= MAX_KEYS) return;
  for (const [key, expiresAt] of recent) {
    if (expiresAt <= now) recent.delete(key);
  }
}

/**
 * Ask the server to verify and record one event.
 * Returns `null` (never throws) when the action or the analytics sink is
 * unavailable.
 */
export async function recordProductEvent(eventType, { targetId = null, parentId = null } = {}) {
  if (!CLIENT_EVENT_TYPES.has(eventType)) return null;
  const uid = currentUid();
  if (!uid) return null;
  const key = `${uid}:${eventType}:${targetId || ''}:${parentId || ''}`;
  const now = Date.now();
  if (recent.get(key) > now) return null;
  recent.set(key, now + DEDUPE_MS);
  prune(now);

  try {
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const result = await callFunction(FUNCTIONS.RECORD_PRODUCT_EVENT, {
      eventType,
      targetId: targetId || undefined,
      parentId: parentId || undefined,
    });
    return result || null;
  } catch (error) {
    logger.debug('Product event request skipped', { eventType, error: error?.message });
    return null;
  }
}

export default { recordProductEvent };
