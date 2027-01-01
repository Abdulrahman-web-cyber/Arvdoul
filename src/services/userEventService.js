// src/services/userEventService.js
//
// Product/engagement events used by the server-side feed personalizer.
// `functions/feed.js` reads `user_events` for author affinity and topic
// weights, but nothing wrote that collection, so personalization always
// started from an empty signal set. These are owner-scoped, append-only
// records: the client may only write its own `userId`, and no business
// metric is derived from a client-supplied event.
import { logger } from '../utils/Logger.js';

export const USER_EVENT_TYPES = Object.freeze([
  'like',
  'save',
  'share',
  'comment',
  'follow',
  'post_created',
  'vibe_created',
  'community_join',
  'message_sent',
  'account_created',
]);

const ALLOWED_EVENT_TYPES = new Set(USER_EVENT_TYPES);
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TOPICS = 5;
const MAX_TOPIC_LENGTH = 32;
const DEDUPE_WINDOW_MS = 2000;
const MAX_DEDUPE_KEYS = 200;

export function normalizeId(value) {
  return typeof value === 'string' && ID_RE.test(value) ? value : null;
}

export function normalizeTopics(topics) {
  if (!Array.isArray(topics)) return [];
  const seen = new Set();
  for (const raw of topics) {
    const topic = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/^#+/, '')
      .slice(0, MAX_TOPIC_LENGTH);
    if (topic) seen.add(topic);
    if (seen.size >= MAX_TOPICS) break;
  }
  return [...seen];
}

export function buildUserEventPayload(uid, type, data = {}) {
  if (!uid || !ALLOWED_EVENT_TYPES.has(type)) return null;
  if (data.userId && data.userId !== uid) return null;
  const targetId = normalizeId(data.postId) || normalizeId(data.targetId);
  const payload = { userId: uid, type, source: 'client' };
  if (targetId) {
    payload.targetId = targetId;
    if (['like', 'save', 'share', 'comment', 'post_created'].includes(type)) {
      payload.postId = targetId;
    }
  }
  const authorId = normalizeId(data.authorId);
  if (authorId) payload.authorId = authorId;
  const topics = normalizeTopics(data.topics);
  if (topics.length > 0) payload.topics = topics;
  return payload;
}

class UserEventService {
  constructor() {
    this._recent = new Map();
  }

  _currentUid() {
    try {
      return typeof window !== 'undefined'
        ? window._arvdoul_auth?.currentUser?.uid || null
        : null;
    } catch (error) {
      logger.debug('User event auth lookup failed', { error: error?.message });
      return null;
    }
  }

  _pruneDedupe(now) {
    if (this._recent.size <= MAX_DEDUPE_KEYS) return;
    for (const [key, expiresAt] of this._recent) {
      if (expiresAt <= now) this._recent.delete(key);
    }
  }

  /**
   * Record one real, already-committed user action.
   * Returns false (never throws) when telemetry is unavailable; a failed
   * event must not fail the user's like/save/comment.
   */
  async record(type, data = {}) {
    if (!ALLOWED_EVENT_TYPES.has(type)) return false;
    const uid = this._currentUid();
    if (!uid) return false;
    if (data.userId && data.userId !== uid) return false;

    const payload = buildUserEventPayload(uid, type, data);
    if (!payload) return false;
    const dedupeKey = `${uid}:${type}:${payload.targetId || ''}`;
    const now = Date.now();
    const previous = this._recent.get(dedupeKey);
    if (previous && previous > now) return false;
    this._recent.set(dedupeKey, now + DEDUPE_WINDOW_MS);
    this._pruneDedupe(now);

    try {
      const [{ getFirestoreInstance }, { addDoc, collection, serverTimestamp }] = await Promise.all([
        import('../firebase/firebase.js'),
        import('firebase/firestore'),
      ]);
      const db = await getFirestoreInstance();
      if (!db) return false;
      payload.timestamp = serverTimestamp();
      await addDoc(collection(db, 'user_events'), payload);
      return true;
    } catch (error) {
      logger.debug('User event write skipped', { type, error: error?.message });
      return false;
    }
  }
}

let serviceInstance = null;

export function getUserEventService() {
  if (!serviceInstance) serviceInstance = new UserEventService();
  return serviceInstance;
}

export const userEventService = {
  record: (type, data) => getUserEventService().record(type, data),
};

export default userEventService;
