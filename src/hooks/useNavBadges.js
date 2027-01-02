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

import { logIgnored } from '../utils/logIgnored.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContextValue.js';
import { readWarmNavBadges, writeWarmNavBadges } from '../utils/localContentCache.js';
import { logger } from '../utils/Logger.js';
import { playNotificationSoundForType } from './useSound.js';

const INITIAL = { messages: 0, notifications: 0, network: 0, home: 0, vibes: 0, profile: 0 };
const BADGE_FOCUS_COOLDOWN_MS = 45000;
const SECONDARY_BADGE_COOLDOWN_MS = 120000;
const SEEN_PROFILE_VIEWS_PREFIX = 'arvdoul_seen_profile_views_';

let sharedState = { uid: null, counts: INITIAL, fetchedAt: 0 };
let sharedInFlight = { uid: null, promise: null };
const badgeListeners = new Set();

function normalizeCount(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function readSeenProfileViews(uid) {
  if (!uid || typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(`${SEEN_PROFILE_VIEWS_PREFIX}${uid}`);
    if (raw === null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  } catch {
    return null;
  }
}

export function markProfileViewsSeen(uid, totalViews) {
  if (!uid || typeof window === 'undefined') return;
  try {
    if (window.localStorage && Number.isFinite(Number(totalViews))) {
      window.localStorage.setItem(`${SEEN_PROFILE_VIEWS_PREFIX}${uid}`, String(Math.max(0, Math.floor(Number(totalViews)))));
    }
    window.dispatchEvent(new CustomEvent('arvdoul:profile_updates_changed', {
      detail: { userId: uid, unseenProfileViews: 0 },
    }));
  } catch (error) { logIgnored('src/hooks/useNavBadges.js:53')(error);
    /* ignore storage errors */
  }
}

function getSeedCounts(uid) {
  if (!uid) return INITIAL;
  if (sharedState.uid === uid) return sharedState.counts;
  const warm = readWarmNavBadges(uid);
  if (warm) {
    sharedState = { uid, counts: { ...INITIAL, ...warm }, fetchedAt: 0 };
    return sharedState.counts;
  }
  return INITIAL;
}

function publishCounts(uid, nextCounts) {
  const normalized = {
    messages: normalizeCount(nextCounts?.messages),
    notifications: normalizeCount(nextCounts?.notifications),
    network: normalizeCount(nextCounts?.network),
    home: normalizeCount(nextCounts?.home),
    vibes: normalizeCount(nextCounts?.vibes),
    profile: normalizeCount(nextCounts?.profile),
  };
  sharedState = { uid, counts: normalized, fetchedAt: Date.now() };
  if (uid) writeWarmNavBadges(uid, normalized);
  for (const listener of badgeListeners) {
    listener(uid, normalized);
  }
}

let secondaryInFlight = { uid: null, promise: null };
let secondaryFetchedAt = 0;

async function refreshSecondaryBadges(uid, followReqCountHint = null, force = false) {
  if (!uid || badgeListeners.size === 0) return null;
  if (secondaryInFlight.uid === uid && secondaryInFlight.promise) {
    return secondaryInFlight.promise;
  }
  const now = Date.now();
  if (!force && secondaryFetchedAt > 0 && now - secondaryFetchedAt < SECONDARY_BADGE_COOLDOWN_MS) {
    return null;
  }

  const promise = (async () => {
    try {
      const [storyMod, analyticsMod, userMod] = await Promise.all([
        import('../services/storyService.js').catch(() => null),
        import('../services/analyticsService.js').catch(() => null),
        followReqCountHint === null ? import('../services/userService.js').catch(() => null) : Promise.resolve(null),
      ]);
      if (badgeListeners.size === 0) return null;

      const storySvc = storyMod?.getStoryService?.() || storyMod?.default || null;
      const analyticsSvc = analyticsMod?.getAnalyticsService?.() || analyticsMod?.default || null;
      const userSvc = userMod?.getUserService?.() || null;

      const [vibesRes, analyticsRes, followRequestsRes] = await Promise.allSettled([
        storySvc && typeof storySvc.getStoriesFeed === 'function'
          ? storySvc.getStoriesFeed(uid, { cacheFirst: true, limit: 12 })
          : Promise.resolve(null),
        analyticsSvc && typeof analyticsSvc.getFastProfileViewsTotal === 'function'
          ? analyticsSvc.getFastProfileViewsTotal(uid)
          : (analyticsSvc && typeof analyticsSvc.getUserAnalytics === 'function'
            ? analyticsSvc.getUserAnalytics(uid, '30d')
            : Promise.resolve(null)),
        followReqCountHint === null && userSvc && typeof userSvc.getFollowRequests === 'function'
          ? userSvc.getFollowRequests(uid, { hydrateProfiles: false })
          : Promise.resolve(null),
      ]);

      if (badgeListeners.size === 0) return null;
      secondaryFetchedAt = Date.now();

      const liveSeed = getSeedCounts(uid);
      let nextVibes = liveSeed.vibes;
      if (vibesRes.status === 'fulfilled' && Array.isArray(vibesRes.value?.groups)) {
        nextVibes = vibesRes.value.groups.filter((g) => {
          if (!g?.userId || g.userId === uid) return false;
          const list = Array.isArray(g.stories) ? g.stories : [];
          return list.some((s) => s && !s.isDeleted && s.seen !== true && s.viewed !== true);
        }).length;
      }

      const followReqCount = followReqCountHint !== null
        ? normalizeCount(followReqCountHint)
        : (followRequestsRes.status === 'fulfilled' && Array.isArray(followRequestsRes.value?.requests)
          ? followRequestsRes.value.requests.length
          : 0);

      let nextProfile = liveSeed.profile;
      if (analyticsRes.status === 'fulfilled' && typeof analyticsRes.value?.totalViews === 'number') {
        const totalViews = Math.max(0, Math.floor(analyticsRes.value.totalViews));
        const seenBaseline = readSeenProfileViews(uid);
        let unseenViews = 0;
        if (seenBaseline === null) {
          try {
            if (typeof window !== 'undefined' && window.localStorage) {
              window.localStorage.setItem(`${SEEN_PROFILE_VIEWS_PREFIX}${uid}`, String(totalViews));
            }
          } catch (error) { logIgnored('src/hooks/useNavBadges.js:152')(error);
            /* ignore storage quota errors */
          }
          unseenViews = 0;
        } else {
          unseenViews = Math.max(0, totalViews - seenBaseline);
        }
        nextProfile = normalizeCount(unseenViews + followReqCount);
      } else if (followReqCountHint !== null || followRequestsRes.status === 'fulfilled') {
        nextProfile = normalizeCount(followReqCount);
      }

      const latest = getSeedCounts(uid);
      if (latest.vibes !== nextVibes || latest.profile !== nextProfile) {
        publishCounts(uid, {
          ...latest,
          vibes: nextVibes,
          profile: nextProfile,
        });
      }
      return { vibes: nextVibes, profile: nextProfile };
    } catch (err) {
      logger.warn('[useNavBadges] secondary badge refresh failed', { error: err?.message });
      return null;
    } finally {
      if (secondaryInFlight.uid === uid) {
        secondaryInFlight = { uid: null, promise: null };
      }
    }
  })();

  secondaryInFlight = { uid, promise };
  return promise;
}

async function fetchBadgesShared(uid, force = false) {
  if (!uid) return INITIAL;
  const now = Date.now();
  if (sharedInFlight.uid === uid && sharedInFlight.promise) {
    // A forced refresh (new message/notification event) must not reuse a read
    // that may have started before the event. Mark it to re-read once settled.
    if (force) sharedInFlight.refetchAfter = true;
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
      const [msgMod, notifMod, userMod] = await Promise.all([
        import('../services/messagesService.js'),
        import('../services/notificationsService.js'),
        import('../services/userService.js'),
      ]);

      const msgSvc = msgMod.getMessagingService();
      const notifSvc = notifMod.getNotificationsService();
      const userSvc = userMod.getUserService();

      const [messagesRes, statsRes, requestsRes, followRequestsRes] = await Promise.allSettled([
        msgSvc.getTotalUnreadCount(uid, { force }),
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

      const followReqCount =
        followRequestsRes.status === 'fulfilled' && Array.isArray(followRequestsRes.value?.requests)
          ? followRequestsRes.value.requests.length
          : 0;
      const friendReqCount =
        requestsRes.status === 'fulfilled' && Array.isArray(requestsRes.value?.requests)
          ? requestsRes.value.requests.length
          : 0;

      const bothRequestsSettled =
        requestsRes.status === 'fulfilled' || followRequestsRes.status === 'fulfilled';
      let nextNetwork = prev.network;
      if (bothRequestsSettled) {
        if (requestsRes.status === 'fulfilled' && followRequestsRes.status === 'fulfilled') {
          nextNetwork = friendReqCount + followReqCount;
        } else if (requestsRes.status === 'fulfilled') {
          nextNetwork = Math.max(friendReqCount, prev.network);
        } else {
          nextNetwork = Math.max(followReqCount, prev.network);
        }
      }

      // Preserve live Home, Vibes, and Profile counts while fast core shards publish immediately
      const liveSeed = getSeedCounts(uid);
      const nextCounts = {
        messages: nextMessages,
        notifications: nextNotifications,
        network: nextNetwork,
        home: liveSeed.home,
        vibes: liveSeed.vibes,
        profile: Math.max(liveSeed.profile, followReqCount),
      };
      publishCounts(uid, nextCounts);

      // Hydrate Vibes unseen count and Profile unseen views asynchronously without blocking core badges
      void refreshSecondaryBadges(uid, followReqCount, false);

      return nextCounts;
    } catch (err) {
      logger.warn('[useNavBadges] badge refresh failed; keeping the previous counts', {
        error: err?.message,
      });
      return prev;
    } finally {
      if (sharedInFlight.uid === uid) {
        const refetchAfter = sharedInFlight.refetchAfter === true;
        sharedInFlight = { uid: null, promise: null };
        if (refetchAfter) void fetchBadgesShared(uid, true);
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
  const onHomeFeedNewPosts = (e) => {
    const count = normalizeCount(e?.detail?.count);
    const baseCounts = getSeedCounts(uid);
    if (baseCounts.home !== count) {
      publishCounts(uid, { ...baseCounts, home: count });
    }
  };
  const onVibesChanged = () => {
    void refreshSecondaryBadges(uid, null, true);
  };
  const onProfileUpdatesChanged = (e) => {
    const detail = e?.detail || {};
    if (detail.userId && detail.userId !== uid) return;
    if (typeof detail.unseenProfileViews === 'number') {
      const baseCounts = getSeedCounts(uid);
      if (detail.unseenProfileViews === 0 && baseCounts.profile > 0) {
        publishCounts(uid, { ...baseCounts, profile: Math.max(0, normalizeCount(detail.followRequests)) });
      }
    }
    void refreshSecondaryBadges(uid, null, true);
  };
  const onSwMessage = (event) => {
    if (event?.data?.type !== 'PUSH_RECEIVED') return;
    const pushType = event.data?.pushType || '';
    playNotificationSoundForType(pushType || 'notification');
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
  window.addEventListener('arvdoul:home_feed_new_posts', onHomeFeedNewPosts);
  window.addEventListener('arvdoul:vibes_updated', onVibesChanged);
  window.addEventListener('arvdoul:vibes_viewed', onVibesChanged);
  window.addEventListener('arvdoul:vibes_seen', onVibesChanged);
  window.addEventListener('arvdoul:profile_updates_changed', onProfileUpdatesChanged);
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
      window.removeEventListener('arvdoul:home_feed_new_posts', onHomeFeedNewPosts);
      window.removeEventListener('arvdoul:vibes_updated', onVibesChanged);
      window.removeEventListener('arvdoul:vibes_viewed', onVibesChanged);
      window.removeEventListener('arvdoul:vibes_seen', onVibesChanged);
      window.removeEventListener('arvdoul:profile_updates_changed', onProfileUpdatesChanged);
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
    refresh(false);

    return () => {
      badgeListeners.delete(listener);
      syncGlobalBadgeEvents(badgeListeners.size > 0 ? uid : null);
    };
  }, [uid, refresh]);

  return counts;
}

export default useNavBadges;
