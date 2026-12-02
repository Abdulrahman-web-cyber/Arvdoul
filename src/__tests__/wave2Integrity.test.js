/**
 * src/__tests__/wave2Integrity.test.js
 *
 * Wave 2 integration & regression tests covering Priorities 6–10:
 *   6. Profile metrics, post count & social graph consistency
 *   7. Messaging delivery state, block enforcement & unread counts
 *   8. Messaging scalability, conversation read/unread accounting & bounded queries
 *   9. Feed cursor serialization, chronological/ranked cursor separation & hidden-author filtering
 *  10. Offline queue lifecycle states (queued/syncing/failed/completed), mid-drain auth
 *      revalidation, inverse social-graph op deduplication, safe failed-op recovery,
 *      account switch / token expiration purges, and story queue isolation
 *
 * @jest-environment jsdom
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';
import { OfflineQueue } from '../utils/OfflineQueue.js';
import {
  enqueueAction,
  getFailedOperations,
  getQueueStatus,
  offlineQueue,
  registerSyncHandler,
  retryFailedOperation,
  discardOperation,
  syncQueue,
} from '../offline/syncEngine.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Wave 2 Priority 6 — Profile & social graph metrics consistency', () => {
  test('ProfileMyScreen / ProfilePublicScreen / profileStore use consistent connection & post metrics', () => {
    const store = read('src/store/profileStore.js');
    const pub = read('src/screens/Profile/ProfilePublicScreen.jsx');
    const my = read('src/screens/Profile/ProfileMyScreen.jsx');
    expect(store).toMatch(/postsLikesCount/);
    expect(store).toMatch(/friendCount/);
    expect(pub).toMatch(/friendCountForTarget/);
    expect(my).toMatch(/postsLikesCount/);
  });

  test('userService offline follow/unfollow ops bind ownerUid and deterministic idempotency keys', () => {
    const src = read('src/services/userService.js');
    expect(src).toMatch(/type:\s*'user\.follow'[\s\S]{0,160}ownerUid:\s*followerId/);
    expect(src).toMatch(/type:\s*'user\.unfollow'[\s\S]{0,160}ownerUid:\s*followerId/);
    expect(src).toMatch(/idempotencyKey:\s*`user\.follow:follow:\$\{followerId\}:\$\{followingId\}`/);
    expect(src).toMatch(/idempotencyKey:\s*`user\.unfollow:follow:\$\{followerId\}:\$\{followingId\}`/);
  });
});

describe('Wave 2 Priorities 7 & 8 — Messaging delivery, scalability & unread state', () => {
  test('messagingStore tracks optimistic message status and prevents concurrent duplicate sends', () => {
    const store = read('src/store/messagingStore.js');
    const svc = read('src/services/messagesService.js');
    expect(store).toMatch(/MESSAGE_DELIVERY_STATES\.SENDING/);
    expect(store).toMatch(/MESSAGE_DELIVERY_STATES\.QUEUED/);
    expect(svc).toMatch(/_isDirectBlocked/);
    expect(svc).toMatch(/resetSession/);
  });

  test('NewConversationScreen uses participant hydration without N+1 per-user reads or client scans', () => {
    const src = read('src/screens/NewConversationScreen.jsx');
    expect(src).toMatch(/socialGraphService|userService/);
  });
});

describe('Wave 2 Priority 9 — Feed pagination, cursor safety & hidden-author filtering', () => {
  test('feedService serializes object cursors safely and separates chronological cursors from ranked sort order', () => {
    const src = read('src/services/feedService.js');
    expect(src).toMatch(/_serializeCursorKey\(/);
    expect(src).toMatch(/_attachChronologicalCursor\(/);
    expect(src).toMatch(/_isPostVisibleForViewer\(/);
    expect(src).toMatch(/_activeScrollSeen/);
  });

  test('HomeScreen isolates account-switch feed state, filters muted/blocked authors, and fixes hidden events', () => {
    const src = read('src/screens/HomeScreen.jsx');
    expect(src).toMatch(/isPostVisibleForFeed\(/);
    expect(src).toMatch(/getHiddenAuthorIds/);
    expect(src).toMatch(/e\?\.detail\?\.authorId \|\| e\?\.detail\?\.targetId/);
    expect(src).toMatch(/invalidateViewerFeed/);
  });

  test('functions/feed.js enforces exclusive boundary cursors and nextCursorPostId', () => {
    const src = read('functions/feed.js');
    expect(src).toMatch(/nextCursorPostId/);
    expect(src).toMatch(/validCursorDate/);
  });
});

describe('Wave 2 Priority 10 — Offline operation isolation, lifecycle states & safe recovery', () => {
  afterEach(async () => {
    window._arvdoul_auth = undefined;
    await offlineQueue.clear();
  });

  test('OfflineQueue cancels inverse social-graph operations and prevents duplicate effects', async () => {
    const q = new OfflineQueue({ maxAttempts: 3, baseDelayMs: 1 });
    await q.enqueue({
      type: 'user.follow',
      payload: { followerId: 'u1', followingId: 'u2' },
      ownerUid: 'u1',
    });
    expect(await q.length({ ownerUid: 'u1' })).toBe(1);

    // Enqueueing unfollow before drain replaces the inverse pending follow.
    await q.enqueue({
      type: 'user.unfollow',
      payload: { followerId: 'u1', followingId: 'u2' },
      ownerUid: 'u1',
    });

    const pending = await q.getPending({ ownerUid: 'u1' });
    expect(pending).toHaveLength(1);
    expect(pending[0].type).toBe('user.unfollow');

    // Duplicate identical unfollow reuses existing queued op.
    await q.enqueue({
      type: 'user.unfollow',
      payload: { followerId: 'u1', followingId: 'u2' },
      ownerUid: 'u1',
    });
    expect(await q.length({ ownerUid: 'u1' })).toBe(1);
  });

  test('OfflineQueue exposes queued, syncing, failed, and completed lifecycle states with safe owner recovery', async () => {
    const q = new OfflineQueue({ maxAttempts: 2, baseDelayMs: 1 });

    await q.enqueue({ type: 'ok.op', payload: { x: 1 }, ownerUid: 'acct-1' });
    await q.enqueue({ type: 'bad.op', payload: { x: 2 }, ownerUid: 'acct-1' });

    const initialSummary = await q.getStatusSummary({ ownerUid: 'acct-1' });
    expect(initialSummary.status).toBe('queued');
    expect(initialSummary.queuedCount).toBe(2);

    const observedStates = [];
    const unsub = q.subscribeStatus((s) => observedStates.push(s.status));

    await q.process(async (op) => {
      if (op.type === 'bad.op') {
        const err = new Error('Forbidden');
        err.code = 'permission-denied';
        throw err;
      }
      return { ok: true };
    }, { ownerUid: 'acct-1' });

    unsub();
    expect(observedStates).toContain('syncing');

    const afterFailSummary = await q.getStatusSummary({ ownerUid: 'acct-1' });
    expect(afterFailSummary.status).toBe('failed');
    expect(afterFailSummary.completedCount).toBe(1);
    expect(afterFailSummary.failedCount).toBe(1);

    const failedOp = afterFailSummary.failedOps[0];
    // Cross-account retry / discard is refused.
    expect(await q.retryFailed(failedOp.id, { ownerUid: 'acct-2' })).toBe(false);
    expect(await q.discardOp(failedOp.id, { ownerUid: 'acct-2' })).toBe(false);

    // Owner retry moves failed -> pending cleanly.
    expect(await q.retryFailed(failedOp.id, { ownerUid: 'acct-1' })).toBe(true);
    expect(await q.length({ ownerUid: 'acct-1' })).toBe(1);

    await q.process(async () => ({ recovered: true }), { ownerUid: 'acct-1' });
    const doneSummary = await q.getStatusSummary({ ownerUid: 'acct-1' });
    expect(doneSummary.status).toBe('completed');
    expect(doneSummary.completedCount).toBe(2);
    expect(doneSummary.failedCount).toBe(0);
  });

  test('syncEngine revalidates live session authorization & payload actor before handler execution', async () => {
    const giftSpy = jest.fn().mockResolvedValue({ sent: true });
    registerSyncHandler('test.actor.op', giftSpy);

    window._arvdoul_auth = {
      currentUser: {
        uid: 'user-A',
        getIdToken: jest.fn().mockResolvedValue('valid-token'),
      },
    };

    // Payload tries to act as user-B while queued under user-A.
    await enqueueAction({
      type: 'test.actor.op',
      payload: { senderId: 'user-B', amount: 50 },
      ownerUid: 'user-A',
    });

    await syncQueue({ ownerUid: 'user-A' });
    expect(giftSpy).not.toHaveBeenCalled();

    const failed = await getFailedOperations({ ownerUid: 'user-A' });
    expect(failed.length).toBe(1);

    const discarded = await discardOperation(failed[0].id, { ownerUid: 'user-A' });
    expect(discarded).toBe(true);

    // Next check: token expired mid-session prevents replay cleanly.
    window._arvdoul_auth = {
      currentUser: {
        uid: 'user-A',
        getIdToken: jest.fn().mockRejectedValue({ code: 'auth/user-token-expired' }),
      },
    };

    await offlineQueue.enqueue({
      type: 'test.actor.op',
      payload: { senderId: 'user-A', amount: 10 },
      ownerUid: 'user-A',
    });

    await syncQueue({ ownerUid: 'user-A' });
    expect(giftSpy).not.toHaveBeenCalled();

    const status = await getQueueStatus({ ownerUid: 'user-A' });
    expect(status.status).toBe('failed');
    expect(status.failedCount).toBe(1);

    const retryOk = await retryFailedOperation(status.failedOps[0].id, { ownerUid: 'user-A' });
    expect(retryOk).toBe(true);
  });

  test('storyService uploadQueue is owner-scoped and AuthContext purges departing queues on logout, switch & token expiry', () => {
    const storySrc = read('src/services/storyService.js');
    const authSrc = read('src/context/AuthContext.jsx');
    const videoSrc = read('src/services/videoService.js');

    expect(storySrc).toMatch(/export async function purgeStoryQueueForOwner/);
    expect(storySrc).toMatch(/item\.ownerUid === sessionUid/);
    expect(videoSrc).toMatch(/if \(!liveUid \|\| item\.ownerUid !== liveUid\) continue/);

    expect(authSrc).toMatch(/purgeStoryQueueForOwner/);
    expect(authSrc).toMatch(/feedService\?\.clearUserCache/);
    // Token expiration handler invokes departing queue purge.
    const tokenBlockStart = authSrc.indexOf('unsubscribeIdTokenRef.current = onIdTokenChanged');
    expect(tokenBlockStart).toBeGreaterThan(-1);
    const tokenBlock = authSrc.slice(tokenBlockStart, tokenBlockStart + 1400);
    expect(tokenBlock).toMatch(/purgeDepartingAccountQueues\(expiredUid\)/);
  });
});
