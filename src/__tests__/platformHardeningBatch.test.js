/**
 * Regression pins for the platform-wide hardening batch.
 *
 * These are contract checks between a writer and its reader — the class of bug
 * a mocked unit test cannot see. Each assertion points at a real field/route,
 * not at an implementation detail.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const stories = read('functions/stories.js');
const videoFunctions = read('functions/video.js');
const notificationsFunctions = read('functions/notifications.js');
const notificationsService = read('src/services/notificationsService.js');
const videoService = read('src/services/videoService.js');
const liveFunctions = read('functions/live.js');
const marketplace = read('src/services/marketplaceService.js');
const wallet = read('src/services/walletService.js');
const reels = read('src/screens/ReelsScreen.jsx');
const pinned = read('src/components/profile/ProfilePinnedPosts.jsx');
const featured = read('src/components/profile/ProfileFeaturedSection.jsx');
const notificationScreen = read('src/screens/NotificationsScreen.jsx');
const indexes = JSON.parse(read('firestore.indexes.json'));

describe('story view aggregation reads the live writer', () => {
  test('counts stories/{id}/views, not only the legacy viewers collection', () => {
    expect(stories).toContain("doc.ref.collection('views').count()");
    expect(stories).toContain('const finalViews = Math.max(');
    expect(stories).toContain('Number(existingStats.views) || 0');
  });
});

describe('video aggregates never collapse a stored total', () => {
  test('likes and views take max(stored, shard sum)', () => {
    const likes = videoFunctions.slice(
      videoFunctions.indexOf('exports.aggregateVideoLikes'),
      videoFunctions.indexOf('exports.aggregateVideoComments'),
    );
    expect(likes).toContain('Math.max(stored, totalLikes)');
    const views = videoFunctions.slice(
      videoFunctions.indexOf('exports.aggregateVideoViews'),
      videoFunctions.indexOf('exports.aggregateVideoLikes'),
    );
    expect(views).toContain('Math.max(stored, totalViews)');
  });

  test('feed cursor always carries both source anchors', () => {
    const encode = videoService.slice(
      videoService.indexOf('function encodeVideoCursor'),
      videoService.indexOf('function decodeVideoCursor'),
    );
    expect(encode).toContain('p: postId || null, v: videoId || null');
  });

  test('a failed signed playback URL is not cached', () => {
    expect(videoService).toContain("return { success: false, error: 'Playback URL unavailable', retryable: true };");
  });
});

describe('notification counters are repaired relatively', () => {
  test('the stats repair is transactional and never writes an absolute reset', () => {
    const block = notificationsFunctions.slice(
      notificationsFunctions.indexOf('if (unread !== actualUnread)'),
      notificationsFunctions.indexOf('unread = Math.max(0, unread)'),
    );
    expect(block).toContain('runTransactionWithRetry');
    expect(block).toContain('Math.min(current, remaining)');
    expect(block).not.toMatch(/count:\s*actualUnread/);
    expect(block).not.toMatch(/count:\s*0/);
  });

  test('client mark-read consumes exactly one local offset', () => {
    expect(notificationsService).toContain('_consumeUnreadAdjustment(userId)');
    expect(notificationsService).toContain('Number(adj.delta) - 1');
    expect(notificationsService).not.toContain('Number(adj.baselineTotal) - 1');
  });

  test('an offline mark-read is reflected locally immediately', () => {
    const offline = notificationsService.slice(
      notificationsService.indexOf("if (!isOnline()) {\n      await this.offlineQueue.add('markAsRead'"),
      notificationsService.indexOf("await this.cfMarkRead({ notificationId, userId })"),
    );
    expect(offline).toContain('delta: (prev.delta || 0) + 1');
  });

  test('a notification with no destination surfaces its text instead of a dead tap', () => {
    expect(notificationScreen).toContain("toast.info(fallbackText)");
  });
});

describe('live lifecycle writes the field readers use', () => {
  test('the stale sweep writes endTime, not only endedAt', () => {
    const sweep = liveFunctions.slice(
      liveFunctions.indexOf('exports.expireStaleLiveStreams'),
      liveFunctions.indexOf('endedReason: \'stale_timeout\''),
    );
    expect(sweep).toContain('endTime: admin.firestore.FieldValue.serverTimestamp()');
  });
});

describe('marketplace reads are ordered and block-aware', () => {
  test('category pages keep createdAt order', () => {
    expect(marketplace).toContain("q = query(colRef, where('category', '==', category), orderBy('createdAt', 'desc'));");
    expect(marketplace).toContain('q = query(q, limit(pageSize));');
  });

  test('a direct product read honours the viewer hidden set and removal', () => {
    expect(marketplace).toContain('async getProductById(id, viewerId = null)');
    expect(marketplace).toContain('const hidden = await this._getHiddenAuthors(viewerId);');
    expect(marketplace).toContain("data.isDeleted === true || data.status === 'removed'");
  });

  test('the category/createdAt composite index is declared', () => {
    expect(indexes.indexes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        collectionGroup: 'marketplace_items',
        fields: expect.arrayContaining([
          expect.objectContaining({ fieldPath: 'category' }),
          expect.objectContaining({ fieldPath: 'createdAt' }),
        ]),
      }),
    ]));
  });
});

describe('monetization shows the balance the server will spend', () => {
  test('wallet exposes purchased coin allocations', () => {
    expect(wallet).toContain('purchasedCoins');
    expect(wallet).toContain("collection(db, 'coin_allocations')");
    expect(wallet).toContain("where('remainingCoins', '>', 0)");
  });

  test('a gift receipt never invents an 80% share rate', () => {
    const fn = read('functions/monetization.js');
    expect(fn).not.toContain('creatorShareRate: settlement.creatorShareRate || 0.8');
  });
});

describe('paywalls only appear for a server-confirmed price', () => {
  test('the Reels unlock overlay requires a positive price', () => {
    expect(reels).toContain('hls.error && reelPaywall && Number(reelPaywall.price) > 0');
  });
});

describe('profile like counts prefer the sharded overlay', () => {
  test('pinned and featured cards read stats.likes before legacy top-level counts', () => {
    expect(pinned).toContain('const rawLikes = p.stats?.likes ?? p.likesCount');
    expect(featured).toContain('const rawLikes = p.stats?.likes ?? p.likesCount');
  });
});
