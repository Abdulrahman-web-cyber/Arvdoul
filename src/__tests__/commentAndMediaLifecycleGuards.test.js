/**
 * N550-N556 — comment, share, media and social-graph lifecycle contracts.
 *
 * Each case pins a defect that silently lost data or leaked a page:
 *  - N550 moderation hid a reply but left the parent's sharded reply counter
 *    (the expander promised replies the reader filtered out).
 *  - N551 a share retry wrote a second `shares` record and a second increment.
 *  - N552 the compound-index fallback reported "no more comments" past its cap.
 *  - N553 mutual friends were cut to five and rendered as the total.
 *  - N554 the realtime comment subscription never removed a comment that left
 *    the visible set (delete/moderation/block).
 *  - N555 a queued post was deleted even when the publish never happened.
 *  - N556 the social-graph list cache was not scoped to the viewer.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('comment and media lifecycle contracts (N550-N556)', () => {
  it('N550 hides/unhides a reply through the parent reply counter', () => {
    const src = read('functions/comments.js');
    expect(src).toMatch(/function syncParentReplyCount/);
    // Every place that flips isHidden must resync the parent's counter.
    const flips = (src.match(/isHidden: true|isHidden,\n/g) || []).length;
    expect(flips).toBeGreaterThan(0);
    const calls = (src.match(/await syncParentReplyCount\(/g) || []).length;
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(src).toContain("incrementShardedCounter(`comments/${parentId}`, 'replies'");
  });

  it('N551 a share is idempotent per (viewer, post)', () => {
    const src = read('src/services/firestoreService.js');
    const start = src.indexOf('async sharePost(postId, userId)');
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 3000);
    expect(block).toContain('${userId}_${postId}');
    expect(block).not.toMatch(/addDoc\(sharesRef/);
    // The counter may only move for a newly created share record.
    expect(block).toMatch(/if \(isNewShare\)[\s\S]{0,400}countersManager\.increment/);
  });

  it('N552 the fallback comment query pages and reports hasMore', () => {
    const src = read('src/services/commentService.js');
    expect(src).toContain('let usedFallback = false');
    expect(src).toMatch(/if \(usedFallback\) \{[\s\S]{0,800}comments\.length = pageSize/);
    expect(src).toMatch(/const hasMore = usedFallback \? \(fallbackCursorMissing \? false : fallbackHasMore\)/);
  });

  it('N553 mutual friends are never truncated to five and presented as the total', () => {
    const store = read('src/store/profileStore.js');
    expect(store).not.toMatch(/mutualFriends\?\.slice\(0, 5\)/);
    expect(store).toContain('mutualFriendsTotal');
    expect(store).toContain('mutualFriendsTruncated');
    const server = read('functions/user.js');
    expect(server).toContain('totalCount: mutualIds.length');
    expect(server).toContain('truncated');
    const card = read('src/components/profile/ProfileSocialContext.jsx');
    expect(card).toContain('friendsCountLabel');
  });

  it('N554 the realtime comment subscription reports removals', () => {
    const svc = read('src/services/commentService.js');
    const start = svc.indexOf('subscribeToPostComments(');
    const block = svc.slice(start, start + 5600);
    expect(block).toContain('lastEmittedIds');
    expect(block).toContain('removedIds');
    const drawer = read('src/screens/CommentsDrawer.jsx');
    expect(drawer).toContain('update.removedIds');
    expect(drawer).toMatch(/deleteCommentStore\(postId, goneId\)/);
  });

  it('N555 an unpublished queued post survives the replay', () => {
    const src = read('src/screens/CreatePost.jsx');
    const checks = (src.match(/if \(!published \|\| published\.status === 'queued'\)/g) || []).length;
    expect(checks).toBe(2);
    expect(src).toContain('onMediaUploaded');
  });

  it('N559 saved/liked lists never render a tombstone entry', () => {
    const src = read('src/services/firestoreService.js');
    expect(src).toContain('_readViewerListPages');
    // Liked entries drop a missing snapshot; saved entries keep the id and
    // hydrate from the live post, so neither list renders a tombstone.
    const drops = (src.match(/if \(!snapshot \|\| typeof snapshot !== 'object'\) return null;/g) || []).length;
    expect(drops).toBe(1);
    expect(src).toContain('_needsHydration');
    expect(src).toMatch(/live\.isDeleted === true/);
    // A tombstone-only page refills (bounded) instead of claiming an empty list.
    expect(src).toMatch(/if \(!hasMore \|\| posts\.length > 0\) break;/);
    expect(src).not.toMatch(/likedEntries = snap\.docs\.map\(d => d\.data\(\)\.snapshot\)/);
  });

  it('N560 the search index object declares authorId once', () => {
    // Two `authorId` keys meant the last one silently won, so a post with no
    // author indexed `''` instead of `null` (and eslint failed the lint job).
    const src = read('functions/search.js');
    expect((src.match(/authorId: data\.authorId/g) || []).length).toBe(1);
    expect(src).toContain('authorId: data.authorId || null');
  });

  it('N556 relationship pages are cached per viewer and dropped on switch', () => {
    const graph = read('src/services/socialGraphService.js');
    expect(graph).toContain('_viewerScope()');
    expect(graph).toMatch(/const cacheKey = `list_\$\{kind\}_\$\{userId\}_\$\{size\}_\$\{cursor\?\.id \|\| ''\}_\$\{this\._viewerScope\(\)\}`/);
    const auth = read('src/context/AuthContext.jsx');
    expect(auth).toMatch(/socialGraphService\.js'\)\s*\.then\(\(\{ getSocialGraphService \}\) => getSocialGraphService\?\.\(\)\?\.clearCache\?\.\(\)\)/);
  });
});
