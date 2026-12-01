/**
 * Regression suite for Phase 2-6 engineering directive fixes:
 * - OfflineQueue strict ownerUid partitioning & permanent error fast-fail
 * - messagingStore revisit cursor reset, loadMore deduplication, and requestSeq cancellation
 * - feedService.subscribeToFeedUpdates teardown guard before init resolves
 * - storyService._fetchStoriesBatch chunking, permission-denied fallback, and preloadStories deduplication
 *
 * @jest-environment jsdom
 */

import { jest } from '@jest/globals';
import { OfflineQueue, isPermanentQueueError } from '../utils/OfflineQueue.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('OfflineQueue partitioning & permanent error fast-fail', () => {
  test('enforces strict ownerUid isolation for authenticated and anonymous drains', async () => {
    const q = new OfflineQueue({ maxAttempts: 3, baseDelayMs: 1 });
    await q.enqueue({ type: 'a.op', payload: { id: 1 }, ownerUid: 'user-A' });
    await q.enqueue({ type: 'b.op', payload: { id: 2 }, ownerUid: null });

    const seenByB = [];
    const resB = await q.process(async (op) => {
      seenByB.push(op.payload.id);
    }, { ownerUid: 'user-B' });

    expect(seenByB).toEqual([]);
    expect(resB.processed).toBe(0);
    expect(resB.skipped).toBe(2);

    const seenByAnon = [];
    const resAnon = await q.process(async (op) => {
      seenByAnon.push(op.payload.id);
    }, { ownerUid: null });

    expect(seenByAnon).toEqual([2]);
    expect(resAnon.processed).toBe(1);
    expect(resAnon.skipped).toBe(1);
  });

  test('fails permanent Firestore/callable errors immediately without retry loops', async () => {
    const q = new OfflineQueue({ maxAttempts: 5, baseDelayMs: 500 });
    await q.enqueue({ type: 'perm.op', payload: { id: 99 }, ownerUid: 'user-1' });

    expect(isPermanentQueueError({ code: 'permission-denied' })).toBe(true);
    expect(isPermanentQueueError({ code: 'functions/invalid-argument' })).toBe(true);
    expect(isPermanentQueueError({ code: 'unavailable' })).toBe(false);

    const handler = jest.fn(async () => {
      const err = new Error('Denied by rules');
      err.code = 'permission-denied';
      throw err;
    });

    const start = Date.now();
    const res = await q.process(handler, { ownerUid: 'user-1' });
    const elapsed = Date.now() - start;

    expect(handler).toHaveBeenCalledTimes(1);
    expect(res.failed).toBe(1);
    expect(elapsed).toBeLessThan(250);
  });
});

describe('feedService.subscribeToFeedUpdates teardown guard', () => {
  test('never attaches onSnapshot if unsubscribed before _ensureInitialized settles', async () => {
    const { getFeedService } = await import('../services/feedService.js');
    const svc = getFeedService();
    let resolveInit;
    const origInit = svc._ensureInitialized;
    const onSnapshotSpy = jest.fn(() => jest.fn());
    svc._ensureInitialized = () => new Promise((resolve) => {
      resolveInit = resolve;
    });
    svc.firestoreMethods = {
      collection: jest.fn(() => ({})),
      query: jest.fn(() => ({})),
      orderBy: jest.fn(() => ({})),
      limit: jest.fn(() => ({})),
      onSnapshot: onSnapshotSpy,
    };
    svc.firestore = {};

    try {
      const unsub = svc.subscribeToFeedUpdates('user-fast', jest.fn());
      unsub();
      resolveInit();
      await flush();

      expect(onSnapshotSpy).not.toHaveBeenCalled();
    } finally {
      svc._ensureInitialized = origInit;
    }
  });
});

describe('messagingStore cursor reset & concurrency guards', () => {
  test('loadMessages resets stale cursor on non-loadMore reopen and ignores stale out-of-order responses', async () => {
    const messagesServiceMod = await import('../services/messagesService.js');
    const messagesService = messagesServiceMod.default;
    const { useMessagingStore } = await import('../store/messagingStore.js');

    let resolveFirst;
    const getMessagesSpy = jest.spyOn(messagesService, 'getMessages')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(async (_cid, opts) => ({
        success: true,
        hasMore: true,
        messages: [{ id: 'm-fresh', content: 'fresh', createdAt: '2026-01-02T00:00:00.000Z', startCursorEcho: opts.startAfter ?? null }],
      }))
      .mockImplementationOnce(async (_cid, opts) => ({
        success: true,
        hasMore: false,
        messages: [
          { id: 'm-older', content: 'older', createdAt: '2026-01-01T00:00:00.000Z', cursorUsed: opts.startAfter },
          { id: 'm-fresh', content: 'dup-should-dedupe', createdAt: '2026-01-02T00:00:00.000Z' },
        ],
      }));

    const store = useMessagingStore.getState();
    store.reset();
    // Seed a stale cursor from an earlier visit
    useMessagingStore.setState({
      messagesNextCursor: { conv1: '1999-01-01T00:00:00.000Z' },
    });

    try {
      const firstPromise = useMessagingStore.getState().loadMessages('conv1', { markAsRead: false });
      const secondPromise = useMessagingStore.getState().loadMessages('conv1', { force: true, markAsRead: false });
      await secondPromise;

      // Now resolve stale first call — it must be ignored.
      resolveFirst({
        success: true,
        hasMore: false,
        messages: [{ id: 'm-stale', content: 'stale', createdAt: '2020-01-01T00:00:00.000Z' }],
      });
      await firstPromise;

      expect(getMessagesSpy.mock.calls[1][1].startAfter).toBeNull();
      expect(useMessagingStore.getState().messages.conv1.map((m) => m.id)).toEqual(['m-fresh']);

      // Explicit loadMore uses cursor and deduplicates overlapping IDs
      await useMessagingStore.getState().loadMessages('conv1', { loadMore: true, markAsRead: false });
      expect(getMessagesSpy.mock.calls[2][1].startAfter).toBe('2026-01-02T00:00:00.000Z');
      expect(useMessagingStore.getState().messages.conv1.map((m) => m.id)).toEqual(['m-older', 'm-fresh']);
    } finally {
      getMessagesSpy.mockRestore();
      useMessagingStore.getState().reset();
    }
  });
});

describe('storyService batch fetch & preload deduplication', () => {
  test('_fetchStoriesBatch batches with documentId() in and falls back cleanly on rule denial', async () => {
    const storyMod = await import('../services/storyService.js');
    const { getSocialGraphService } = await import('../services/socialGraphService.js');
    const svc = storyMod.getStoryService();

    svc.storyCache.clear();
    svc.firestore = {};
    svc.auth = { currentUser: { uid: 'viewer-1' } };
    svc.initialized = true;

    const getEdgeSetSpy = jest.spyOn(getSocialGraphService(), 'getEdgeSet').mockResolvedValue(
      new Map([['author-1', { isBlocking: false, isBlockedBy: false, isFollowing: true }]])
    );
    const futureExpiry = new Date(Date.now() + 3600_000).toISOString();

    const getDocsMock = jest.fn()
      // Batch 1 succeeds
      .mockResolvedValueOnce({
        docs: [
          {
            id: 's1',
            data: () => ({ userId: 'author-1', visibility: 'public', expiresAt: futureExpiry, isDeleted: false }),
          },
          {
            id: 's2',
            data: () => ({ userId: 'author-1', visibility: 'followers', expiresAt: futureExpiry, isDeleted: false }),
          },
        ],
      });

    svc.fs = {
      collection: jest.fn(() => 'stories-col'),
      query: jest.fn((...args) => args),
      where: jest.fn((...args) => args),
      limit: jest.fn((n) => n),
      documentId: jest.fn(() => '__name__'),
      getDocs: getDocsMock,
    };

    try {
      const res = await svc._fetchStoriesBatch(['s1', 's2', 's1'], 'viewer-1');
      expect(getDocsMock).toHaveBeenCalledTimes(1);
      expect(res.map((s) => s.id)).toEqual(['s1', 's2']);

      // Verify fallback when a chunk throws permission-denied
      svc.storyCache.clear();
      getDocsMock.mockRejectedValueOnce(Object.assign(new Error('permission-denied'), { code: 'permission-denied' }));
      const getStorySpy = jest.spyOn(svc, 'getStory')
        .mockResolvedValueOnce({ success: true, story: { id: 's3', userId: 'viewer-1', visibility: 'public', expiresAt: futureExpiry } })
        .mockResolvedValueOnce({ success: false, error: 'Access denied' });

      const fallbackRes = await svc._fetchStoriesBatch(['s3', 's4'], 'viewer-1');
      expect(fallbackRes.map((s) => s.id)).toEqual(['s3']);
      getStorySpy.mockRestore();
    } finally {
      getEdgeSetSpy.mockRestore();
    }
  });

  test('preloadStories deduplicates link[rel="preload"] tags across repeated calls', async () => {
    const storyMod = await import('../services/storyService.js');
    const svc = storyMod.getStoryService();
    document.head.innerHTML = '';
    svc._preloadedMediaUrls = new Set();

    const stories = [
      { id: 'st1', type: 'image', media: { url: 'https://cdn.example.com/a.jpg' } },
      { id: 'st2', type: 'video', media: { url: 'https://cdn.example.com/b.mp4' } },
    ];
    svc.preloadStories(stories);
    svc.preloadStories(stories);

    const links = document.head.querySelectorAll('link[rel="preload"]');
    expect(links).toHaveLength(2);
  });
});
