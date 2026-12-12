/**
 * Cross-surface cache/reliability guard for the profile, connections,
 * messaging inbox and Vibe strip.
 *
 * These invariants are easy to regress because they span a writer and its
 * cache reader: a live page-1 snapshot that appends every missing row
 * resurrects deleted threads, a paginated list that is not written back to the
 * warm cache disappears on remount, and a seen-marker write must not suppress
 * the authoritative story view.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('profile and connection cache invariants', () => {
  test('profile lifetime likes are refined after the first page paints', () => {
    const src = read('src/store/profileStore.js');
    expect(src).toContain('minimumExpected: loadedLikesTotal');
    expect(src).toMatch(/resolvedLikesCount = nextLikesCount \?\? previousLikesCount/);
    expect(src).toMatch(/writeWarmProfilePosts\(viewerNow \|\| 'anon'/);
    expect(src).toMatch(/syncActiveSwrCache\(userId, \{\s*posts: updatedState\.posts,/);
  });

  test('profile grid prefers the sharded stats overlay', () => {
    const src = read('src/components/profile/ProfileFeedGrid.jsx');
    expect(src).toMatch(/item\?\.stats\?\.likes \?\? item\?\.likes/);
    expect(src).toMatch(/item\?\.stats\?\.comments \?\? item\?\.comments/);
    expect(src).toMatch(/item\?\.stats\?\.shares \?\? item\?\.shares/);
  });

  test('connections load-more writes the merged page to the warm cache', () => {
    const src = read('src/screens/Profile/ConnectionsScreen.jsx');
    expect(src).toMatch(/persistWarmPatch\(\{ followers: merged, capabilities \}, resolvedUid\)/);
    expect(src).toMatch(/viewerUidRef\.current !== requestedViewerId/);
  });
});

describe('messaging inbox live-merge invariants', () => {
  test('page-one deletions are not resurrected while later pages are preserved', () => {
    const src = read('src/screens/MessagingScreen.jsx');
    expect(src).toContain('pageOneIdsRef');
    expect(src).toMatch(/!firstPageIds\.has\(c\.id\) && !previousPageOneIds\.has\(c\.id\)/);
    expect(src).toMatch(/nextHasMore !== false/);
  });

  test('load-more is sequenced, viewer-scoped and cached', () => {
    const src = read('src/screens/MessagingScreen.jsx');
    expect(src).toContain('loadMoreSeqRef');
    expect(src).toMatch(/uidRef\.current !== requestedUid/);
    expect(src).toMatch(/writeWarmConversations\(requestedUid/);
  });
});

describe('Vibe seen-state invariants', () => {
  test('seen-status chunks fail open', async () => {
    const { getStoryService } = await import('../services/storyService.js');
    const svc = getStoryService();
    const orig = { fs: svc.fs, firestore: svc.firestore, ensure: svc.ensureInitialized };
    svc.ensureInitialized = async () => true;
    svc.firestore = {};
    svc.fs = {
      collection: () => ({}),
      where: () => ({}),
      limit: () => ({}),
      query: () => ({}),
      getDocs: async () => { throw new Error('permission-denied'); },
    };
    try {
      await expect(svc._getSeenStatus('u1', ['s1', 's2'])).resolves.toEqual({});
    } finally {
      svc.fs = orig.fs;
      svc.firestore = orig.firestore;
      svc.ensureInitialized = orig.ensure;
    }
  });

  test('a failed seen-marker write still records the view', async () => {
    const { getStoryService } = await import('../services/storyService.js');
    const svc = getStoryService();
    const orig = {
      ensure: svc.ensureInitialized,
      auth: svc.auth,
      markSeen: svc._markStorySeen,
      record: svc.recordVibeEngagement,
    };
    svc.ensureInitialized = async () => true;
    svc.auth = { currentUser: { uid: 'viewer' } };
    svc._markStorySeen = async () => { throw new Error('offline'); };
    svc.recordVibeEngagement = async () => ({ success: true });
    try {
      await expect(svc.reportStoryView('story-1', 'viewer')).resolves.toEqual({ success: true });
    } finally {
      svc.ensureInitialized = orig.ensure;
      svc.auth = orig.auth;
      svc._markStorySeen = orig.markSeen;
      svc.recordVibeEngagement = orig.record;
    }
  });

  test('marking seen invalidates the cached feed and the strip resets per viewer', () => {
    const service = read('src/services/storyService.js');
    expect(service).toMatch(/_markStorySeen\(userId, storyId\)[\s\S]*_invalidateFeedCache\(userId\)/);
    const screen = read('src/screens/StoriesScreen.jsx');
    expect(screen).toMatch(/viewedIdsRef\.current\.clear\(\);\s*\}, \[user\?\.uid\]\)/);
    expect(screen).toMatch(/writeWarmStories\(user\.uid, sorted, 'directory'\)/);
  });
});
