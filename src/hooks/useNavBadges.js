// src/hooks/useNavBadges.js
//
// Live navigation badge counts for the bottom navigation.
//
// The counts come from the real counters, not from a store slice:
//   messages      -> messagesService.getTotalUnreadCount  (user_unread_totals shards)
//   notifications -> notificationsService.getNotificationStats (notification_counters shards)
//   network       -> userService.getFriendRequests        (friend_requests, pending)
//
// `appStore.unreadCounts` used to back these badges, but nothing ever wrote
// that key, so the Chat and Alerts badges rendered 0 forever. This hook reads
// the real sources and refreshes on the events that change them.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContextValue.js';
import { readWarmNavBadges, writeWarmNavBadges } from '../utils/localContentCache.js';
import { logger } from '../utils/Logger.js';

const INITIAL = { messages: 0, notifications: 0, network: 0 };
const BADGE_FOCUS_COOLDOWN_MS = 30000;

let sharedState = { uid: null, counts: INITIAL, fetchedAt: 0 };
let sharedInFlight = { uid: null, promise: null };
const badgeListeners = new Set();

function normalizeCount(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function getSeedCounts(uid) {
  if (!uid) return INITIAL;
  if (sharedState.uid === uid) return sharedState.counts;
  const warm = readWarmNavBadges(uid);
  if (warm) {
    sharedState = { uid, counts: warm, fetchedAt: 0 };
    return warm;
  }
  return INITIAL;
}

function publishCounts(uid, nextCounts) {
  const normalized = {
    messages: normalizeCount(nextCounts?.messages),
    notifications: normalizeCount(nextCounts?.notifications),
    network: normalizeCount(nextCounts?.network),
  };
  sharedState = { uid, counts: normalized, fetchedAt: Date.now() };
  if (uid) writeWarmNavBadges(uid, normalized);
  for (const listener of badgeListeners) {
    listener(uid, normalized);
  }
}

async function fetchBadgesShared(uid, force = false) {
  if (!uid) return INITIAL;
  const now = Date.now();
  if (sharedInFlight.uid === uid && sharedInFlight.promise) {
    return sharedInFlight.promise;
  }
  if (
    !force &&
    sharedState.uid === uid &&
    sharedState.fetchedAt > 0 &&
    now - sharedState.fetchedAt < BADGE_FOCUS_COOLDOWN_MS
  ) {
    return sharedState.counts;
  }

  const prev = getSeedCounts(uid);

  const promise = (async () => {
    try {
      const { getMessagingService } = await import('../services/messagesService.js');
      const { getNotificationsService } = await import('../services/notificationsService.js');
      const { getUserService } = await import('../services/userService.js');

      const msgSvc = getMessagingService();
      const notifSvc = getNotificationsService();
      const userSvc = getUserService();

      const [messagesRes, statsRes, requestsRes, followRequestsRes] = await Promise.allSettled([
        msgSvc.getTotalUnreadCount(uid),
        notifSvc.getNotificationStats(uid, { force }),
        userSvc.getFriendRequests(uid, 'received', { hydrateProfiles: false }),
        typeof userSvc.getFollowRequests === 'function'
          ? userSvc.getFollowRequests(uid, { hydrateProfiles: false })
          : Promise.resolve({ requests: [] }),
      ]);

      [
        ['messages', messagesRes],
        ['notifications', statsRes],
        ['friend requests', requestsRes],
        ['follow requests', followRequestsRes],
      ].forEach(([source, result]) => {
        if (result.status === 'rejected') {
          logger.warn('[useNavBadges] badge source failed; keeping the previous count', {
            source,
            error: result.reason?.message,
          });
        }
      });

      const nextMessages =
        messagesRes.status === 'fulfilled' && Number.isFinite(Number(messagesRes.value))
          ? normalizeCount(messagesRes.value)
          : prev.messages;

      let nextNotifications = prev.notifications;
      if (statsRes.status === 'fulfilled') {
        const rawUnread = statsRes.value?.stats?.unread ?? statsRes.value?.unread;
        if (rawUnread !== undefined && rawUnread !== null && Number.isFinite(Number(rawUnread))) {
          nextNotifications = normalizeCount(rawUnread);
        }
      }

      const bothRequestsSettled =
        requestsRes.status === 'fulfilled' || followRequestsRes.status === 'fulfilled';
      let nextNetwork = prev.network;
      if (bothRequestsSettled) {
        const friendReqCount =
          requestsRes.status === 'fulfilled' && Array.isArray(requestsRes.value?.requests)
            ? requestsRes.value.requests.length
            : 0;
        const followReqCount =
          followRequestsRes.status === 'fulfilled' && Array.isArray(followRequestsRes.value?.requests)
            ? followRequestsRes.value.requests.length
            : 0;
        if (requestsRes.status === 'fulfilled' && followRequestsRes.status === 'fulfilled') {
          nextNetwork = friendReqCount + followReqCount;
        } else if (requestsRes.status === 'fulfilled') {
          nextNetwork = Math.max(friendReqCount, prev.network);
        } else {
          nextNetwork = Math.max(followReqCount, prev.network);
        }
      }

      const nextCounts = {
        messages: nextMessages,
        notifications: nextNotifications,
        network: nextNetwork,
      };
      publishCounts(uid, nextCounts);
      return nextCounts;
    } catch (err) {
      logger.warn('[useNavBadges] badge refresh failed; keeping the previous counts', {
        error: err?.message,
      });
      return prev;
    } finally {
      if (sharedInFlight.uid === uid) {
        sharedInFlight = { uid: null, promise: null };
      }
    }
  })();

  sharedInFlight = { uid, promise };
  return promise;
}

let lastEventRefreshAt = 0;
let activeEventSubscription = { uid: null, teardown: null };

function requestSharedRefresh(uid, force = false) {
  if (!uid) return Promise.resolve(INITIAL);
  if (!force && lastEventRefreshAt > 0 && Date.now() - lastEventRefreshAt < BADGE_FOCUS_COOLDOWN_MS) {
    return Promise.resolve(getSeedCounts(uid));
  }
  lastEventRefreshAt = Date.now();
  return fetchBadgesShared(uid, force);
}

function teardownGlobalBadgeEvents() {
  if (activeEventSubscription.teardown) {
    activeEventSubscription.teardown();
    activeEventSubscription = { uid: null, teardown: null };
  }
}

function syncGlobalBadgeEvents(uid) {
  if (!uid || badgeListeners.size === 0 || typeof window === 'undefined') {
    teardownGlobalBadgeEvents();
    if (badgeListeners.size === 0) lastEventRefreshAt = 0;
    return;
  }
  if (activeEventSubscription.uid === uid && activeEventSubscription.teardown) {
    return;
  }
  teardownGlobalBadgeEvents();

  const onFocus = () => requestSharedRefresh(uid, false);
  const onVisible = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      requestSharedRefresh(uid, false);
    }
  };
  const onMessageEvent = (e) => {
    if (e?.type === 'arvdoul:notification-incoming') {
      const baseCounts = getSeedCounts(uid);
      const delta = Number(e?.detail?.delta);
      publishCounts(uid, {
        ...baseCounts,
        notifications: baseCounts.notifications + (Number.isFinite(delta) && delta > 0 ? delta : 1),
      });
    }
    if (sharedState.uid === uid) {
      sharedState = { ...sharedState, fetchedAt: 0 };
    }
    requestSharedRefresh(uid, true);
  };
  const onNotificationsHeaderState = (e) => {
    const detail = e?.detail;
    if (!detail || typeof detail.unreadCount !== 'number') return;
    const baseCounts = getSeedCounts(uid);
    const nextUnread = detail.unreadHydrated === false
      ? baseCounts.notifications
      : normalizeCount(detail.unreadCount);
    const nextNetwork = detail.networkHydrated !== false && typeof detail.pendingNetworkCount === 'number'
      ? normalizeCount(detail.pendingNetworkCount)
      : baseCounts.network;
    if (baseCounts.notifications !== nextUnread || baseCounts.network !== nextNetwork) {
      publishCounts(uid, {
        ...baseCounts,
        notifications: nextUnread,
        network: nextNetwork,
      });
    }
  };
  const onUnreadMessagesChanged = (e) => {
    const detail = e?.detail || {};
    const baseCounts = getSeedCounts(uid);
    if (typeof detail.totalUnread === 'number' && Number.isFinite(detail.totalUnread)) {
      const nextMsg = normalizeCount(detail.totalUnread);
      if (baseCounts.messages !== nextMsg) {
        publishCounts(uid, { ...baseCounts, messages: nextMsg });
      }
      return;
    }
    if (sharedState.uid === uid) {
      sharedState = { ...sharedState, fetchedAt: 0 };
    }
    requestSharedRefresh(uid, true);
  };
  const onSwMessage = (event) => {
    if (event?.data?.type !== 'PUSH_RECEIVED') return;
    const pushType = event.data?.pushType || '';
    const baseCounts = getSeedCounts(uid);
    if (['message', 'group_message', 'message_request'].includes(pushType)) {
      publishCounts(uid, { ...baseCounts, messages: baseCounts.messages + 1 });
    } else {
      publishCounts(uid, { ...baseCounts, notifications: baseCounts.notifications + 1 });
    }
    if (sharedState.uid === uid) {
      sharedState = { ...sharedState, fetchedAt: 0 };
    }
    requestSharedRefresh(uid, true);
  };

  window.addEventListener('focus', onFocus);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisible);
  }
  window.addEventListener('arvdoul:messages-read', onMessageEvent);
  window.addEventListener('arvdoul:message-sent', onMessageEvent);
  window.addEventListener('arvdoul:unread-messages-changed', onUnreadMessagesChanged);
  window.addEventListener('arvdoul:conversation_deleted', onUnreadMessagesChanged);
  window.addEventListener('arvdoul:conversation-deleted', onUnreadMessagesChanged);
  window.addEventListener('arvdoul:notification-read', onMessageEvent);
  window.addEventListener('arvdoul:notification-incoming', onMessageEvent);
  window.addEventListener('arvdoul:notification-deleted', onMessageEvent);
  window.addEventListener('arvdoul:notifications_header_state', onNotificationsHeaderState);
  window.addEventListener('arvdoul:friend-request-changed', onMessageEvent);
  window.addEventListener('arvdoul:follow-request-changed', onMessageEvent);
  const swContainer = typeof navigator !== 'undefined' ? navigator.serviceWorker : null;
  swContainer?.addEventListener?.('message', onSwMessage);

  activeEventSubscription = {
    uid,
    teardown: () => {
      window.removeEventListener('focus', onFocus);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
      window.removeEventListener('arvdoul:messages-read', onMessageEvent);
      window.removeEventListener('arvdoul:message-sent', onMessageEvent);
      window.removeEventListener('arvdoul:unread-messages-changed', onUnreadMessagesChanged);
      window.removeEventListener('arvdoul:conversation_deleted', onUnreadMessagesChanged);
      window.removeEventListener('arvdoul:conversation-deleted', onUnreadMessagesChanged);
      window.removeEventListener('arvdoul:notification-read', onMessageEvent);
      window.removeEventListener('arvdoul:notification-incoming', onMessageEvent);
      window.removeEventListener('arvdoul:notification-deleted', onMessageEvent);
      window.removeEventListener('arvdoul:notifications_header_state', onNotificationsHeaderState);
      window.removeEventListener('arvdoul:friend-request-changed', onMessageEvent);
      window.removeEventListener('arvdoul:follow-request-changed', onMessageEvent);
      swContainer?.removeEventListener?.('message', onSwMessage);
    },
  };
}

export function useNavBadges() {
  const { user } = useAuth();
  const uid = user?.uid || null;
  const [counts, setCounts] = useState(() => getSeedCounts(uid));
  const lastEventRefreshRef = useRef(0);

  const refresh = useCallback(async (force = false) => {
    if (!uid) return;
    if (!force && lastEventRefreshRef.current > 0 && Date.now() - lastEventRefreshRef.current < BADGE_FOCUS_COOLDOWN_MS) {
      return;
    }
    lastEventRefreshRef.current = Date.now();
    const next = await requestSharedRefresh(uid, force);
    setCounts(next);
  }, [uid]);

  useEffect(() => {
    if (!uid) {
      setCounts(INITIAL);
      syncGlobalBadgeEvents(null);
      return undefined;
    }
    const seed = getSeedCounts(uid);
    setCounts(seed);

    const listener = (targetUid, nextCounts) => {
      if (targetUid === uid) setCounts(nextCounts);
    };
    badgeListeners.add(listener);
    syncGlobalBadgeEvents(uid);
    refresh(true);

    return () => {
      badgeListeners.delete(listener);
      syncGlobalBadgeEvents(badgeListeners.size > 0 ? uid : null);
    };
  }, [uid, refresh]);

  return counts;
}

export default useNavBadges;
