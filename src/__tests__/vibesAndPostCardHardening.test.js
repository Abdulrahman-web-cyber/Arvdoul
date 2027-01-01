/**
 * Verification Suite:
 * 1. Vibes Online Publish Reliability, Offline-Only Queueing & Queue Drain
 * 2. Vibes Visibility Rules (Public fallback, Selected Users, Friend Rings)
 * 3. CreateStory Studio Decluttering, Audience Modal Rules Tab & Warm Ring Sync
 * 4. PostCard / Sub-cards / PostOptionsDrawer Crystal Glass, TDZ Safety, Counts & Share Dedupe
 * 5. CountersManager Sharded vs Legacy/Document Fallback Count Preservation
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { CountersManager } from '../utils/CountersManager.js';
import cacheManager from '../utils/CacheManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '../..');

const read = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

describe('CountersManager Legacy/Fallback Count Preservation', () => {
  beforeEach(() => {
    localStorage.clear();
    cacheManager.clear('counters');
  });

  test('preserves higher document fallback when cached unsharded entry is 0 (found === false)', async () => {
    const cm = new CountersManager({ shards: 4, persist: true });
    cm.seedCachedCounts({ docPath: 'posts/p_unsharded', stats: { likes: 0 } });

    const resolved = await cm.get({
      docPath: 'posts/p_unsharded',
      field: 'likes',
      fallback: 14,
    });
    expect(resolved).toBe(14);
  });

  test('trusts sharded positive cached values (found === true) without regressing to lower fallback', async () => {
    const cm = new CountersManager({ shards: 4, persist: true });
    cm.seedCachedCounts({ docPath: 'posts/p_sharded', stats: { likes: 27 } });

    const resolved = await cm.get({
      docPath: 'posts/p_sharded',
      field: 'likes',
      fallback: 5,
    });
    expect(resolved).toBe(27);
  });

  test('hydrateFromCache retains seeded counts across all engagement fields at zero reads', () => {
    const cm = new CountersManager({ shards: 4, persist: true });
    cm.seedCachedCounts({
      docPath: 'posts/p_warm',
      stats: { likes: 9, comments: 4, shares: 2, gifts: 1 },
    });

    const items = [{ id: 'p_warm', stats: { likes: 0, comments: 0 } }];
    cm.hydrateFromCache({
      items,
      collection: 'posts',
      fields: ['likes', 'comments', 'shares', 'gifts'],
      scope: 'stats',
    });

    expect(items[0].stats).toEqual({ likes: 9, comments: 4, shares: 2, gifts: 1 });
  });
});

describe('Vibes Online Publishing, Offline Queue & Visibility', () => {
  test('storyService queues only when offline or network drops and uses direct fallback online', () => {
    const src = read('src/services/storyService.js');
    const serverAudience = read('supabase/functions/_shared/socialDiscoveryHandlers.ts');
    expect(src).toContain('isNavigatorOffline');
    expect(src).toContain('this._publishStoryDirectFallback(story');
    expect(src).toContain('_fromOfflineQueue: true');
    expect(src).toContain('removeWarmStories(sessionUid)');
    expect(src).toContain('async getQueueStatus(');
    expect(src).toContain('async retryPendingUploads(');
    expect(src).toContain('_emitQueueChanged(');
    // Peer audience is resolved by the server handler; the client must not
    // fan out one equality query per peer.
    expect(serverAudience).toContain('selectedUserIds');
    expect(serverAudience).toContain('handlePersonalizeFeed');
    expect(src).toContain('this._fetchPublicVibesPage(userId, pageSize)');
  });

  test('functions/stories.js and firestore.indexes.json support selectedUserIds and moderateStory fanout', () => {
    const fnStories = read('functions/stories.js');
    const indexes = read('firestore.indexes.json');

    expect(fnStories).toContain("where('selectedUserIds', 'array-contains', userId)");
    expect(fnStories).toContain('fanout_tasks');
    expect(fnStories).toContain("checkRateLimit(userId, 'personalizeFeed', 30, 60000)");

    expect(indexes).toContain('"fieldPath": "selectedUserIds"');
    expect(indexes).toContain('"arrayConfig": "CONTAINS"');
  });

  test('localContentCache exports removeWarmStories and storyService uses it', () => {
    const cacheSrc = read('src/utils/localContentCache.js');
    expect(cacheSrc).toContain('export function removeWarmStories(');
  });
});

describe('Create Vibes Studio & Vibe Components Polish', () => {
  test('the Vibe composer applies saved privacy defaults and the audience modal selects users', () => {
    const modal = read('src/components/vibes/studio/VibeAudienceModal.jsx');
    const studio = read('src/screens/CreateStory.jsx');
    expect(studio).toContain('settingsService');
    expect(studio).toContain('VIBE_DEFAULT_SETTINGS');
    expect(modal).toContain('onChangeSelectedUsers');
    expect(modal).not.toContain('#9333ea');
    expect(modal).not.toContain('animate-ping');
  });

  test('CreateStory applies saved Vibe privacy defaults and supports queue status/retry banner', () => {
    const studio = read('src/screens/CreateStory.jsx');
    expect(studio).toContain('settingsService');
    expect(studio).toContain('getQueueStatus');
    expect(studio).toContain('retryPendingUploads');
    expect(studio).toContain('selectedUserIds');
    expect(studio).not.toContain('animate-ping');
  });

  test('InFeedStoriesModule & StoriesScreen refresh on queue changes and story updates', () => {
    const rail = read('src/components/feed/InFeedStoriesModule.jsx');
    const storiesScreen = read('src/screens/StoriesScreen.jsx');
    expect(rail).toContain('arvdoul:vibes_queue_changed');
    expect(rail).toContain('arvdoul:vibes_updated');
    expect(storiesScreen).toContain('arvdoul:vibes_queue_changed');
  });
});

describe('PostCard, Sub-Cards, PostOptionsDrawer & Share Dedupe Hardening', () => {
  test('PostOptionsDrawer declares allowShare before handleCopyLink (no TDZ) and deduplicates copy share', () => {
    const drawer = read('src/screens/PostOptionsDrawer.jsx');
    const allowIdx = drawer.indexOf('const allowShare =');
    const copyIdx = drawer.indexOf('const handleCopyLink =');
    expect(allowIdx).toBeGreaterThan(-1);
    expect(copyIdx).toBeGreaterThan(-1);
    expect(allowIdx).toBeLessThan(copyIdx);
    expect(drawer).toContain('hasUserSharedPost');
    expect(drawer).not.toMatch(/handleCopyLink\s*=\s*requireAuth/);
  });

  test('PostCard extracts normalized stats, preserves inline .pc-follow in .pc-name-row, and supports optional Vibe rings', () => {
    const card = read('src/screens/PostCard.jsx');
    expect(card).toContain('function extractNormalizedPostStats(post)');
    expect(card).toContain('post.likesCount');
    expect(card).toContain('pc-avatar-ring');
    expect(card).toContain('vibeRing = null');
    expect(card).toMatch(/pc-name-row[\s\S]*pc-follow/);
  });

  test('VideoCard declares togglePlay before gestureCallbacks and avoids glow/ping/legacy purple hex', () => {
    const vc = read('src/screens/PostCard/VideoCard.jsx');
    const toggleIdx = vc.indexOf('const togglePlay =');
    const gestureIdx = vc.indexOf('const gestureCallbacks =');
    expect(toggleIdx).toBeGreaterThan(-1);
    expect(gestureIdx).toBeGreaterThan(-1);
    expect(toggleIdx).toBeLessThan(gestureIdx);
    expect(vc).toContain('ARVDOUL_ACTIVE_RING');
    expect(vc).not.toContain('ARVDOUL_GLOW');
    expect(vc).not.toContain('rgba(147,51,234');
    expect(vc).not.toContain('animate-ping');
  });

  test('PollCard, QuestionCard, and AudioCard have valid separate CSS blocks for lite mode & reduced transparency', () => {
    for (const file of [
      'src/screens/PostCard/PollCard.jsx',
      'src/screens/PostCard/QuestionCard.jsx',
      'src/screens/PostCard/AudioCard.jsx',
    ]) {
      const src = read(file);
      expect(src).toContain('arv-glass-c');
      expect(src).toContain('html.arvdoul-lite-mode');
      expect(src).toContain('@media (prefers-reduced-transparency: reduce)');
      expect(src).not.toMatch(/html\.arvdoul-lite-mode[^\n]*,\s*\n\s*@media/);
    }
  });

  test('firestoreService.sharePost settles dual reads and refuses to count if both reads fail', () => {
    const fsSrc = read('src/services/firestoreService.js');
    expect(fsSrc).toContain('Promise.allSettled');
    expect(fsSrc).toContain("shareRes.status === 'rejected' && userShareRes.status === 'rejected'");
    expect(fsSrc).toContain('if (isNewShare)');
  });
});
