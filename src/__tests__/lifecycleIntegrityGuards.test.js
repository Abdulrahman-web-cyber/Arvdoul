/**
 * Lifecycle integrity guards (N536-N547).
 *
 * Each test pins a defect that was invisible at runtime: a cursor that stops a
 * scheduled aggregator after one pass, a page cursor that skips messages, an
 * unread counter that can go negative, a notification a client can forge, a
 * private post that stays searchable, or a feed that silently resets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const messages = read('src/services/messagesService.js');
const chat = read('src/screens/ChatScreen.jsx');
const notifWriter = read('functions/notificationWriter.js');
const notifications = read('functions/notifications.js');
const messagingFn = read('functions/messaging.js');
const videoFn = read('functions/video.js');
const storyFn = read('functions/stories.js');
const searchFn = read('functions/search.js');
const searchService = read('src/services/searchService.js');
const videoService = read('src/services/videoService.js');
const feedFn = read('functions/feed.js');
const feedService = read('src/services/feedService.js');
const sparksHook = read('src/hooks/useSparksFeed.js');
const storyService = read('src/services/storyService.js');

describe('message pagination (N536)', () => {
  test('the message fetch reports whether more rows exist', () => {
    // One bounded page on the canonical collection (N634 removed month shards).
    expect(messages).toMatch(/return \{ messages, hasMore: rawMessages\.length > limit \};/);
  });

  test('the page boundary is inclusive so same-millisecond messages are not skipped', () => {
    expect(messages).toMatch(/this\.fs\.startAt\(this\.fs\.Timestamp\.fromDate\(startAfterDate\)\)/);
  });

  test('hasMore comes from the raw page, not the post-filter array', () => {
    expect(messages).toMatch(/hasMore:\s*fetched\.hasMore/);
    expect(messages).not.toMatch(/hasMore:\s*liveMessages\.length ===/);
  });

  test('the chat screen stops paging when a page carried nothing new', () => {
    expect(chat).toMatch(/setHasMoreOlder\(Boolean\(res\.hasMore\) && added > 0\)/);
  });
});

describe('chat realtime subscription teardown (N537)', () => {
  test('a listener created after the await is released when the effect was torn down', () => {
    expect(chat).toMatch(/if \(cancelled\) \{\s*unsubscribe\(\);\s*unsubscribe = \(\) => \{\};/);
  });
});

describe('notification writes are idempotent (N538)', () => {
  test('the record and the unread bump commit in one transaction and skip a replay', () => {
    expect(notifWriter).toMatch(/runTransaction/);
    // A replay of a non-aggregatable notification is a no-op before any write.
    expect(notifWriter).toMatch(/if \(existing\.exists\) \{/);
    expect(notifWriter).toMatch(/if \(!canAggregate \|\| data\.actorCount === undefined\) return;/);
    // An aggregated replay counts a distinct actor once, never twice.
    expect(notifWriter).toMatch(/alreadyCounted/);
    // The unread bump lives in the same transaction as the record.
    expect(notifWriter).toMatch(/bumpUnread\(tx\)/);
    expect(notifWriter).toMatch(/tx\.set\(\s*db\.collection\('notification_counters'\)/);
  });

  test('a message notification requires both parties to be conversation participants', () => {
    expect(notifications).toMatch(/Sender and recipient must be participants of the conversation/);
    expect(notifications).toMatch(/participants\.includes\(senderId\)/);
  });

  test('the send is deduped on the event id before the push is queued', () => {
    expect(notifications).toMatch(/const deterministicId = dedupeTarget/);
    expect(notifications).toMatch(/duplicate: true/);
  });

  test('mark-all removes exactly what it marked, inside a transaction', () => {
    expect(notifications).toMatch(/const take = Math\.min\(current, toRemove\)/);
    expect(notifications).not.toMatch(/count:\s*i === 0 \? remaining : 0/);
  });
});

describe('unread counters cannot go negative (N539)', () => {
  test('the delete path compares the message time against the lastRead watermark', () => {
    expect(messagingFn).toMatch(/const lastRead = conv\.lastRead \|\| \{\};/);
    expect(messagingFn).toMatch(/readMs >= messageMs/);
  });
});

describe('scheduled aggregators sweep (N540)', () => {
  test('the video cursor clears at the end of a pass', () => {
    expect(videoFn).toMatch(/lastId: swept \? null : lastProcessedId/);
    expect(videoFn).toMatch(/if \(lastProcessedId\) \{\s*await cursorRef\.set\(\{ lastId: null/);
  });

  test('the story stats cursor clears at the end of a pass', () => {
    expect(storyFn).toMatch(/if \(!hasMore\) lastStoryId = null;/);
  });
});

describe('private content is not searchable (N541)', () => {
  test('the index predicate rejects private authors and stores the flag', () => {
    expect(searchFn).toMatch(/data\.authorIsPrivate === false/);
    expect(searchFn).toMatch(/authorIsPrivate: data\.authorIsPrivate === true/);
  });

  test('stale records are filtered out of client results too', () => {
    expect(searchService).toMatch(/_filterPrivateAuthors\(resultsByType\)/);
  });
});

describe('video ranking and pagination (N542, N543)', () => {
  test('an unscored spark is not given a fabricated mid score', () => {
    expect(videoService).toMatch(/Number\(item\.rankingScore \?\? 0\)/);
    expect(videoService).not.toMatch(/rankingScore \|\| 0\.5/);
  });

  test('the next cursor is the last doc actually served', () => {
    expect(videoService).toMatch(/const servedIds = new Set\(pageItems\.map\(\(item\) => item\.id\)\)/);
    expect(videoService).toMatch(/const servedPostDocs = postDocs\.filter\(\(d\) => servedIds\.has\(d\.id\)\)/);
    expect(videoService).toMatch(/const lastServedPostDoc = servedPostDocs\[servedPostDocs\.length - 1\]/);
    expect(videoService).toMatch(/const lastServedVideoDoc = servedVideoDocs\[servedVideoDocs\.length - 1\]/);
    // Both anchors are passed; an unordered axis is explicitly nulled so the
    // composite token never advances a query that was not ordered.
    expect(videoService).toMatch(/encodeVideoCursor\(/);
    expect(videoService).toMatch(/usedUnorderedPosts \? null : lastServedPostDoc\?\.id/);
    expect(videoService).toMatch(/usedUnorderedLegacy \? null : lastServedVideoDoc\?\.id/);
  });
});

describe('Sparks feed keeps a stable loader (N544)', () => {
  test('loadFeed does not depend on the item count', () => {
    expect(sparksHook).toMatch(/const itemsRef = useRef\(items\)/);
    expect(sparksHook).not.toMatch(/\}, \[feedType, items\.length,/);
  });
});

describe('ML feed serves real posts and pages (N545)', () => {
  test('it does not order on a field ordinary posts never store', () => {
    expect(feedFn).not.toMatch(/orderBy\('personalizationScore'/);
    expect(feedFn).toMatch(/orderBy\('createdAt', 'desc'\)/);
  });

  test('it reports hasMore so the client can page', () => {
    expect(feedFn).toMatch(/hasMore,\s*personalized: true/);
    expect(feedService).toMatch(/mlFeed\.hasMore \?\? Boolean\(mlFeed\.nextCursor\)/);
  });
});

describe('story views are counted once per viewer (N546)', () => {
  test('the viewer claim is transactional and the shard bump is gated on it', () => {
    expect(storyService).toMatch(/await this\.fs\.runTransaction\(this\.firestore, async \(tx\) => \{/);
    expect(storyService).toMatch(/if \(existingView\.exists\(\)\) return false;/);
    // One blind increment, only after a successful claim: the old
    // read-modify-write on a shard contending with every concurrent open.
    expect(storyService).toMatch(/if \(claim !== false\) \{[\s\S]{0,220}count: this\.fs\.increment\(1\)/);
    expect(storyService).not.toMatch(/shardSnap\.data\(\)\.count \|\| 0/);
  });
});

describe('cross-surface reliability fixes', () => {
  const messagingScreen = read('src/screens/MessagingScreen.jsx');
  const userServiceSrc = read('src/services/userService.js');
  const socialGraph = read('src/services/socialGraphService.js');
  const callable = read('src/services/callableService.js');
  const profileStore = read('src/store/profileStore.js');
  const notificationsScreen = read('src/screens/NotificationsScreen.jsx');

  test('a late unread trigger does not re-arm a message the recipient already read', () => {
    expect(messagingFn).toMatch(/const messageMs = toMillis\(createdAt\);/);
    expect(messagingFn).toMatch(/const hasRead = \(uid\) => \{[\s\S]{0,140}readMs >= messageMs/);
    expect(messagingFn).toMatch(/if \(hasRead\(userId\)\) continue;/);
  });

  test('the live inbox snapshot merges into a paged list instead of replacing it', () => {
    expect(messagingScreen).toMatch(/const preservePagination = merge\s*&& existing\.length > mapped\.length/);
    expect(messagingScreen).toMatch(/nextHasMore !== false/);
    expect(messagingScreen).toMatch(/merge: true,/);
  });

  test('profile follow status resolves the follow-back edge', () => {
    expect(userServiceSrc).toMatch(/getFollowStatus\(followerId, followingId, options = \{\}\)/);
    expect(userServiceSrc).toMatch(/const includeReverse = options\.includeReverse === true;/);
    expect(profileStore).toMatch(/includeReverse: true/);
    // A pending outgoing request must not erase the reverse edge.
    expect(userServiceSrc).toMatch(/result\.requestStatus = 'pending';/);
    expect(userServiceSrc).not.toMatch(/result = \{ isFollowing: false, requestStatus: 'pending' \};/);
  });

  test('mutual friends keep the server total and truncation flag', () => {
    expect(socialGraph).toMatch(/async getMutualConnectionsDetailed\(/);
    expect(userServiceSrc).toMatch(/totalCount: result\.totalCount,/);
    expect(userServiceSrc).toMatch(/truncated: result\.truncated,/);
  });

  test('the Following feed reads follows newest-first, matching the server callable', () => {
    expect(socialGraph).toMatch(/async listFollowingIdsByRecency\(/);
    expect(feedService).toMatch(/listFollowingIdsByRecency\(userId, \{ limit: followingLimit \}\)/);
    // The caller-supplied limit must be clamped to the server's 300 cap so a
    // request cannot ask for a larger (unbounded) newest-first slice.
    expect(feedService).toMatch(/const followingLimit = options\.followingLimit/);
    expect(feedService).toMatch(/Math\.min\(Math\.max\(1, Number\(options\.followingLimit\) \|\| 300\), 300\)/);
  });

  test('the Vibes strip consumes the pull-model callable for skipped accounts', () => {
    expect(callable).toMatch(/GET_PERSONALIZED_VIBES: 'personalizeFeed'/);
    expect(storyService).toMatch(/_fetchPersonalizedVibes/);
  });

  test('the typing listener has a failure callback', () => {
    expect(messages).toMatch(/typing listener failed/);
  });

  test('a follow request routes to the approval tab, not the requester profile', () => {
    expect(notificationsScreen).toMatch(/if \(notif\.type === 'follow_request'\)[\s\S]{0,220}\/notifications\?tab=network/);
    expect(userServiceSrc).toMatch(/actionUrl: '\/notifications\?tab=network&networkTab=follow_requests'/);
  });
});

describe('graph mutations invalidate the viewer feed (N548, N549)', () => {
  const userService = read('src/services/userService.js');

  test('a block drops the cached pages, not only the hidden-author set', () => {
    expect(feedService).toMatch(/invalidateBlockCache\(userId\) \{[\s\S]*this\._dropUserPages\(userId\);/);
  });

  test('every graph mutation routes through the superset invalidation', () => {
    expect(userService).toMatch(/invalidateViewerFeed\?\.\(userId\)/);
    expect(feedService).toMatch(/invalidateViewerFeed: \(userId\) =>/);
  });

  test('the ranking scorer reads a real 0 as 0 and parses Timestamp dates', () => {
    expect(feedService).toMatch(/Number\.isFinite\(p\._score\) \? p\._score : 1\.0/);
    expect(feedService).toMatch(/_toMillis\(value\) \{/);
    expect(feedService).toMatch(/const qualityScore = Math\.min\(1\.0, \(interactions \/ audience\)/);
  });
});
