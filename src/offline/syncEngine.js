import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
/**
 * Coordinates between IndexedDB (OfflineQueue), online network transitions,
 * server APIs, and reactive UI sync status indicators.
 */

import { offlineQueue } from '../utils/OfflineQueue';
import { settingsService } from '../services/settingsService';

// Re-export the canonical queue singleton. A second OfflineQueue instance
// would keep its own in-memory fallback and drain state, so operations queued
// through the service layer could never be drained by this engine.
export { offlineQueue };

let isSyncing = false;
let currentSyncPromise = null;
let lastSyncTime = null;
const syncListeners = new Set();

/**
 * Dispatch sync state changes to all subscribers. `subscribeSyncStatus` is the
 * single consumption path; the old `window` CustomEvent had no listener.
 */
function notifyListeners(state) {
  syncListeners.forEach((listener) => {
    try {
      listener(state);
    } catch (err) {
      __log.warn('Sync listener error:', err);
    }
  });
}

const sessionOwnerUid = () =>
  (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid || null : null);

/**
 * Subscribe to sync engine status changes
 */
export function subscribeSyncStatus(listener) {
  syncListeners.add(listener);
  // Emit current state immediately
  getQueueStatus().then(listener);
  return () => syncListeners.delete(listener);
}

/**
 * Fetch current offline queue count and full lifecycle status
 */
export async function getQueueStatus({ ownerUid = sessionOwnerUid() } = {}) {
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  if (typeof offlineQueue.getStatusSummary === 'function') {
    const summary = await offlineQueue.getStatusSummary({ ownerUid });
    const status = isSyncing ? 'syncing' : summary.status;
    return {
      isOnline,
      isSyncing: isSyncing || summary.syncingCount > 0,
      status,
      pendingCount: summary.queuedCount,
      queuedCount: summary.queuedCount,
      syncingCount: summary.syncingCount,
      failedCount: summary.failedCount,
      completedCount: summary.completedCount,
      failedOps: summary.failedOps,
      lastSyncTime,
    };
  }
  const pending = await offlineQueue.getPendingCount({ ownerUid });
  return {
    isOnline,
    isSyncing,
    status: isSyncing ? 'syncing' : pending > 0 ? 'queued' : 'idle',
    pendingCount: pending,
    queuedCount: pending,
    syncingCount: isSyncing ? pending : 0,
    failedCount: 0,
    completedCount: 0,
    failedOps: [],
    lastSyncTime,
  };
}

export async function getFailedOperations({ ownerUid = sessionOwnerUid() } = {}) {
  if (typeof offlineQueue.getFailed === 'function') {
    return offlineQueue.getFailed({ ownerUid });
  }
  return [];
}

export async function retryFailedOperation(id, { ownerUid = sessionOwnerUid() } = {}) {
  if (typeof offlineQueue.retryFailed !== 'function') return false;
  const requeued = await offlineQueue.retryFailed(id, { ownerUid });
  notifyListeners(await getQueueStatus({ ownerUid }));
  if (requeued && typeof navigator !== 'undefined' && navigator.onLine) {
    syncQueue({ ownerUid }).catch(logIgnored('src/offline/syncEngine.js:94'));
  }
  return requeued;
}

export async function discardOperation(id, { ownerUid = sessionOwnerUid() } = {}) {
  if (typeof offlineQueue.discardOp === 'function') {
    const removed = await offlineQueue.discardOp(id, { ownerUid });
    notifyListeners(await getQueueStatus({ ownerUid }));
    return removed;
  }
  await offlineQueue.remove(id);
  notifyListeners(await getQueueStatus({ ownerUid }));
  return true;
}

/**
 * Registry of handlers for different operation types
 */
const operationHandlers = new Map();

/**
 * Register a handler for a specific operation type
 * @param {string} type - e.g. 'post.like', 'message.send'
 * @param {Function} handler - async function(payload)
 */
export function registerSyncHandler(type, handler) {
  operationHandlers.set(type, handler);
}

// Built-in handlers for common social actions
registerSyncHandler('post.like', async (payload) => {
  const { feedService } = await import('../services/feedService');
  return feedService.likePost(payload.postId, payload.userId);
});

registerSyncHandler('post.unlike', async (payload) => {
  const { feedService } = await import('../services/feedService');
  return feedService.unlikePost(payload.postId, payload.userId);
});

registerSyncHandler('post.save', async (payload) => {
  const { getFirestoreService } = await import('../services/firestoreService');
  return getFirestoreService().savePost(payload.postId, payload.userId);
});

registerSyncHandler('post.unsave', async (payload) => {
  const { getFirestoreService } = await import('../services/firestoreService');
  return getFirestoreService().unsavePost(payload.postId, payload.userId);
});

registerSyncHandler('post.reaction', async (payload) => {
  const { getFirestoreService } = await import('../services/firestoreService');
  return getFirestoreService().addReaction(payload.postId, payload.userId, payload.reaction);
});

registerSyncHandler('post.removeReaction', async (payload) => {
  const { getFirestoreService } = await import('../services/firestoreService');
  return getFirestoreService().removeReaction(payload.postId, payload.userId);
});

registerSyncHandler('user.follow', async (payload) => {
  // Canonical follow implementation lives on userService; the previous
  // `followService` module never existed and the payload key was wrong, so the
  // queued op could not be replayed at all.
  const { getUserService } = await import('../services/userService');
  return getUserService().followUser(payload.followerId, payload.followingId);
});

registerSyncHandler('user.unfollow', async (payload) => {
  const { getUserService } = await import('../services/userService');
  return getUserService().unfollowUser(payload.followerId, payload.followingId);
});

registerSyncHandler('user.cancelFollowRequest', async (payload) => {
  const { getUserService } = await import('../services/userService');
  return getUserService().cancelFollowRequest(
    payload.followerId || payload.fromUserId,
    payload.followingId || payload.toUserId
  );
});

registerSyncHandler('message.send', async (payload) => {
  const { default: messagesService } = await import('../services/messagesService');
  return messagesService.sendMessage(payload.conversationId, payload.message, payload.options || {});
});

registerSyncHandler('notification.markRead', async (payload) => {
  const { getNotificationsService } = await import('../services/notificationsService');
  return getNotificationsService().markNotificationAsRead(payload.notificationId, payload.userId);
});

// Comment/reel/analytics ops are produced by the service layer (commentService
// enqueues offline comments, CreatePost queues posts under its own draft store).
registerSyncHandler('comment.create', async (payload) => {
  const { getCommentService } = await import('../services/commentService');
  return getCommentService().createComment(
    payload.postId,
    payload.userId,
    payload.content,
    payload.options || {}
  );
});

registerSyncHandler('settings.update', async (payload) => {
  return settingsService.updateSetting(payload.userId, payload.path, payload.value);
});

registerSyncHandler('live.join', async (payload) => {
  const { getLiveService } = await import('../services/liveService');
  return getLiveService().joinLiveStream(payload.streamId, payload.viewerId);
});

registerSyncHandler('live.leave', async (payload) => {
  const { getLiveService } = await import('../services/liveService');
  return getLiveService().leaveLiveStream(payload.streamId, payload.viewerId);
});

registerSyncHandler('live.gift', async (payload) => {
  const { getLiveService } = await import('../services/liveService');
  return getLiveService().sendLiveGift(
    payload.streamId,
    payload.senderId,
    payload.recipientId,
    payload.giftType
  );
});

// `live_gift` / `sendLiveGift` are legacy aliases for the same live-gift op.
registerSyncHandler('live_gift', operationHandlers.get('live.gift'));
registerSyncHandler('sendLiveGift', operationHandlers.get('live.gift'));

registerSyncHandler('notification.welcome', async (payload) => {
  const { getNotificationsService } = await import('../services/notificationsService');
  return getNotificationsService().sendNotification({
    type: 'welcome',
    recipientId: payload.userId,
    title: 'Welcome to Arvdoul!',
    message: `Hi ${payload.userName || 'there'}! Start exploring, connect with friends, and enjoy the experience.`,
    priority: 'normal',
    channel: 'in_app',
  });
});

// Analytics is best-effort: consume the op instead of retrying it forever.
registerSyncHandler('search.analytics', async () => ({ skipped: true, reason: 'best-effort' }));

/**
 * Register many handlers at once. The App shell owns the wiring so the op-type
 * → service map lives in one place (this engine) instead of a second switch.
 * @param {Record<string, (payload: object) => Promise<any>>} map
 */
export function registerSyncHandlers(map) {
  for (const [type, handler] of Object.entries(map)) {
    registerSyncHandler(type, handler);
  }
}

function buildAuthMismatchError(message) {
  const err = new Error(message);
  err.code = 'permission-denied';
  err.permanent = true;
  return err;
}

async function revalidateOperationAuth(op) {
  const liveAuth = typeof window !== 'undefined' ? window._arvdoul_auth : null;
  if (liveAuth) {
    const liveUid = liveAuth.currentUser?.uid || null;
    if (op.ownerUid && liveUid !== op.ownerUid) {
      throw buildAuthMismatchError('Session changed or signed out before offline replay');
    }
    if (op.ownerUid && typeof liveAuth.currentUser?.getIdToken === 'function') {
      try {
        await liveAuth.currentUser.getIdToken(false);
      } catch (tokenErr) {
        const code = String(tokenErr?.code || '').toLowerCase();
        if (
          code.includes('token-expired') ||
          code.includes('id-token-revoked') ||
          code.includes('user-disabled') ||
          code.includes('user-not-found')
        ) {
          throw buildAuthMismatchError('Auth token expired before offline replay');
        }
        // Network/offline error fetching token is transient; let retry handle it
      }
    }
  }

  // Verify payload actor fields cannot impersonate a different account when ownerUid is set
  if (op.ownerUid && op.payload && typeof op.payload === 'object') {
    const actor =
      op.payload.followerId ||
      op.payload.senderId ||
      op.payload.viewerId ||
      op.payload.userId ||
      null;
    if (actor && actor !== op.ownerUid) {
      throw buildAuthMismatchError('Queued payload actor does not match operation owner');
    }
  }
}

/**
 * Drains the offline queue by executing pending operations against their handlers.
 * Includes conflict resolution, auth revalidation, exponential backoff, and retry handling.
 */
export async function syncQueue({ ownerUid = undefined } = {}) {
  const effectiveOwnerUid = ownerUid !== undefined ? ownerUid : sessionOwnerUid();
  if (currentSyncPromise) {
    return currentSyncPromise;
  }
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  if (!isOnline) {
    notifyListeners(await getQueueStatus({ ownerUid: effectiveOwnerUid }));
    return;
  }

  currentSyncPromise = (async () => {
    isSyncing = true;
    notifyListeners(await getQueueStatus({ ownerUid: effectiveOwnerUid }));
    let stats = { processed: 0, failed: 0, skipped: 0 };

    try {
      // Process items in the queue
      stats = await offlineQueue.drain(async (op) => {
        const handler = operationHandlers.get(op.type);
        if (!handler) {
          __log.warn(`[SyncEngine] No handler registered for op type: "${op.type}". Marking resolved.`);
          return { skipped: true, reason: 'no-handler' };
        }

        // Conflict detection: if payload contains a clientTimestamp older than 7 days, drop or resolve
        if (op.payload?.clientTimestamp) {
          const ageMs = Date.now() - new Date(op.payload.clientTimestamp).getTime();
          const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
          if (ageMs > SEVEN_DAYS_MS) {
            __log.warn(`[SyncEngine] Op ${op.id} (${op.type}) expired due to conflict window. Dropping.`);
            return { expired: true };
          }
        }

        await revalidateOperationAuth(op);

        const payload =
          op.idempotencyKey && op.payload && !op.payload.idempotencyKey
            ? { ...op.payload, idempotencyKey: op.idempotencyKey }
            : op.payload;

        return await handler(payload);
      }, { ownerUid: effectiveOwnerUid });

      lastSyncTime = Date.now();
    } catch (err) {
      __log.warn('[SyncEngine] Error during queue drain:', err);
    } finally {
      isSyncing = false;
      currentSyncPromise = null;
      notifyListeners(await getQueueStatus({ ownerUid: effectiveOwnerUid }));
    }
    return stats;
  })();

  return currentSyncPromise;
}

/**
 * Enqueues an action for guaranteed delivery (optimistic + persistent).
 * Immediately attempts to drain if online.
 */
export async function enqueueAction({ type, payload = {}, priority = 'medium', idempotencyKey = null, ownerUid = null }) {
  const effectiveOwnerUid = ownerUid || sessionOwnerUid();
  const opId = await offlineQueue.enqueue({
    type,
    payload: {
      clientTimestamp: new Date().toISOString(),
      ...payload,
    },
    priority,
    idempotencyKey,
    ownerUid: effectiveOwnerUid,
  });

  notifyListeners(await getQueueStatus({ ownerUid: effectiveOwnerUid }));

  // If online, trigger a background drain scoped to the owning account so a
  // queued op is never executed on behalf of a different session.
  if (typeof navigator !== 'undefined' && navigator.onLine) {
    syncQueue({ ownerUid: effectiveOwnerUid }).catch((e) => {
      __log.warn('Offline queue drain failed', e?.message);
    });
  }

  return opId;
}

// Auto-wire online/offline listeners
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    const uid = sessionOwnerUid();
    // Only drain the signed-in account's queue; never replay another
    // account's pending writes.
    if (!uid) return;
    __log.info('🌐 App went online. Draining offline mutation queue...');
    syncQueue({ ownerUid: uid });
  });

  window.addEventListener('offline', () => {
    __log.info('📴 App went offline. Operations will be queued in IndexedDB.');
    getQueueStatus({ ownerUid: sessionOwnerUid() }).then(notifyListeners);
  });
}

/**
 * Purge queued operations on account change. Ops owned by the departing
 * account are dropped so a later session cannot replay them.
 * @param {string|null} uid
 */
export async function purgeQueueForOwner(uid) {
  const removed = await offlineQueue.purgeOwner(uid);
  notifyListeners(await getQueueStatus({ ownerUid: sessionOwnerUid() }));
  return removed;
}

export default {
  offlineQueue,
  syncQueue,
  enqueueAction,
  getQueueStatus,
  getFailedOperations,
  retryFailedOperation,
  discardOperation,
  subscribeSyncStatus,
  registerSyncHandler,
  registerSyncHandlers,
  purgeQueueForOwner,
};