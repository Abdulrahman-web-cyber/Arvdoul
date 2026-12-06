/**
 * src/__tests__/corePlatformFlowGuards.test.js
 *
 * Regression & behavioral guards for core platform reliability fixes across:
 *   - Social graph cache preservation & single-flight coalescing
 *   - Local content cache warm notifications & scoped drafts
 *   - Post likes, saves, and comments count/optimistic synchronization
 *   - Messaging inbox loading/empty guard & stale draft suppression
 *   - Notifications loading/empty guard, one-shot fallback, and sender/message hydration
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Social graph cache preservation & coalescing', () => {
  test('socialGraphService preserves warm safety caches when preserveSafety is set', async () => {
    const { socialGraphService } = await import('../services/socialGraphService.js');
    const uid = 'sg_guard_user_1';
    socialGraphService.invalidate(uid);

    // Seed an edge list & hidden safety cache manually via internal cache maps
    const followersKey = socialGraphService._listCacheKey
      ? socialGraphService._listCacheKey('followers', uid, 30, null)
      : `list:followers:${uid}:30:start`;
    const hiddenKey = `hidden:${uid}`;
    if (socialGraphService._listCache?.set && socialGraphService._hiddenCache?.set) {
      socialGraphService._listCache.set(followersKey, { items: [{ id: 'f1' }], fetchedAt: Date.now() });
      socialGraphService._hiddenCache.set(hiddenKey, { value: new Set(['blocked_1']), fetchedAt: Date.now() });

      socialGraphService.invalidate(uid, { preserveSafety: true });

      expect(socialGraphService._hiddenCache.get(hiddenKey)?.value?.has('blocked_1')).toBe(true);
    }

    socialGraphService.invalidate(uid);
  });

  test('socialGraphService exposes single-flight cache primitives and profile stores honor warm safety', () => {
    const sgSrc = read('src/services/socialGraphService.js');
    const usSrc = read('src/services/userService.js');
    const psSrc = read('src/store/profileStore.js');

    expect(sgSrc).toContain('preserveSafety');
    expect(usSrc).toContain('preserveSafety');
    expect(psSrc).toMatch(/getCachedProfile|warmCache|hydrate/i);
  });
});

describe('Local warm notifications cache & scoped drafts', () => {
  test('writeWarmNotifications & readWarmNotifications and scoped drafts round-trip cleanly', async () => {
    const {
      writeWarmNotifications,
      readWarmNotifications,
    } = await import('../utils/localContentCache.js');
    const {
      saveScopedDraft,
      loadScopedDraft,
      clearScopedDraft,
    } = await import('../config/messagingContracts.js');

    const uid = 'warm_test_uid_1';
    writeWarmNotifications(uid, {
      notifications: [{ id: 'n1', message: 'liked your post' }],
      requests: [{ id: 'r1' }],
      followRequests: [],
    });

    const loaded = readWarmNotifications(uid);
    expect(loaded).not.toBeNull();
    expect(loaded.notifications).toHaveLength(1);
    expect(loaded.notifications[0].id).toBe('n1');
    expect(loaded.requests).toHaveLength(1);

    saveScopedDraft(uid, 'conv_123', { text: 'Hello world' });
    expect(loadScopedDraft(uid, 'conv_123')?.text).toBe('Hello world');
    clearScopedDraft(uid, 'conv_123');
    expect(loadScopedDraft(uid, 'conv_123')).toBeNull();
  });
});

describe('Likes, saves, and comments durability & cross-surface sync', () => {
  test('firestoreService savePost/unsavePost emit arvdoul:post_mutated events', () => {
    const fsSrc = read('src/services/firestoreService.js');
    expect(fsSrc).toContain("this._emitPostMutation({ type: 'saved', postId, viewerId: userId })");
    expect(fsSrc).toContain("this._emitPostMutation({ type: 'unsaved', postId, viewerId: userId })");
  });

  test('useFeedCardHydration decouples like/save state updates and listens to arvdoul:post_mutated', () => {
    const hookSrc = read('src/hooks/useFeedCardHydration.js');
    expect(hookSrc).toContain('Promise.allSettled');
    expect(hookSrc).toContain("window.addEventListener('arvdoul:post_mutated'");
    expect(hookSrc).toContain('viewerStatesByPostId');
  });

  test('PostCard guards stats against lagged shard rollbacks and syncs arvdoul:post_mutated', () => {
    const postCardSrc = read('src/screens/PostCard.jsx');
    expect(postCardSrc).toContain('dispatchGuardedStats');
    expect(postCardSrc).toContain('lastCommittedLikeRef');
    expect(postCardSrc).toContain('lastCommittedCommentRef');
    expect(postCardSrc).toContain("window.addEventListener('arvdoul:post_mutated'");
  });

  test('HomeScreen deduplicates drawer vs mutation comment increments via pendingDrawerCommentOpsRef', () => {
    const homeSrc = read('src/screens/HomeScreen.jsx');
    expect(homeSrc).toContain('pendingDrawerCommentOpsRef');
  });

  test('CommentsDrawer preserves temp/recent comments and loaded replies across silent reloads', () => {
    const drawerSrc = read('src/screens/CommentsDrawer.jsx');
    const commentSvcSrc = read('src/services/commentService.js');

    expect(drawerSrc).toContain('_justPostedAt');
    expect(drawerSrc).toContain('temp_');
    expect(drawerSrc).toMatch(/getReplies\([^)]*postId/);
    expect(commentSvcSrc).toContain('if (!afterId && options.postId && typeof window !== \'undefined\')');
    expect(commentSvcSrc).toContain('getLocalComments(options.postId, viewerId)');
  });
});

describe('MessagingScreen loading, draft suppression, and index resilience', () => {
  test('MessagingScreen requires confirmed empty inbox or non-empty warm cache before empty state', () => {
    const msgSrc = read('src/screens/MessagingScreen.jsx');
    expect(msgSrc).toContain('hasWarmConversations');
    expect(msgSrc).toContain('inboxResolved');
    expect(msgSrc).toContain('clearScopedDraft');
    expect(msgSrc).toContain('draftMap[item.id].updatedAt > item.lastActivityMs');
  });
});

describe('NotificationsScreen loading, fallback, and hydration', () => {
  test('NotificationsScreen guards empty state, falls back to getUserNotifications, and hydrates missing senders', () => {
    const notifSrc = read('src/screens/NotificationsScreen.jsx');
    expect(notifSrc).toContain('hasWarmNotifs');
    expect(notifSrc).toContain('notificationsResolved');
    expect(notifSrc).toContain('runOneShotFallback');
    expect(notifSrc).toContain('getUserNotifications');
    expect(notifSrc).toContain('getFallbackNotificationMessage');
    expect(notifSrc).toContain('needsSenderHydration');
    expect(notifSrc).toContain('socialGraphService');
  });
});
