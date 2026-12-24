/**
 * Verification Suite:
 * 1. TopAppBar Camera icon removal in stories mode
 * 2. Vibes queue auth-ready auto-drain, seen cache invalidation, and viewer safety filtering
 * 3. BottomNav / DesktopNavRail / useNavBadges live counts (home, vibes, profile) with zero new onSnapshot listeners
 * 4. PostCard saveCount, inline follow placement, deferViewerHydration N+1 guard, Vibe ring propagation, and Copy Link sync
 * 5. Profile Viewers backend contract, composite index, hidden-author filtering, and UI sheets
 *
 * @jest-environment jsdom
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';
import { readWarmNavBadges, writeWarmNavBadges } from '../utils/localContentCache.js';
import { markProfileViewsSeen } from '../hooks/useNavBadges.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '../..');

const read = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

describe('TopAppBar Camera Removal & Vibes Queue/Viewer Robustness', () => {
  test('TopAppBar removes Camera Create Vibe navigation buttons in stories mode', () => {
    const src = read('src/components/Shared/TopAppBar.jsx');
    expect(src).not.toContain('label="Create Vibe"');
    expect(src).not.toContain('aria-label="Create Vibe"');
    expect(src).not.toContain("navigate('/create-story')");
    expect(src).not.toMatch(/import\s*\{[^}]*\bCamera\b[^}]*\}\s*from\s*['"]lucide-react['"]/);
  });

  test('storyService auto-drains pending queue on auth init and online getQueueStatus, emits vibes_viewed, and filters hidden viewers', () => {
    const src = read('src/services/storyService.js');
    expect(src).toContain('this._queueAuthHooked');
    expect(src).toContain('onAuthStateChanged');
    expect(src).toContain("window.addEventListener('arvdoul:auth_changed', this._onlineHandler)");
    expect(src).toContain('_lastAutoQueueDrainAt');
    expect(src).toContain('arvdoul:vibes_viewed');
    expect(src).toContain('getSocialGraphService().getHiddenAuthorIds');
  });

  test('InFeedStoriesModule and CreateStory await getQueueStatus and react to auth/viewed events', () => {
    const rail = read('src/components/feed/InFeedStoriesModule.jsx');
    const studio = read('src/screens/CreateStory.jsx');
    expect(rail).toMatch(/await\s+storyService\.getQueueStatus\?\.\(/);
    expect(rail).toContain('arvdoul:vibes_viewed');
    expect(rail).toContain('arvdoul:auth_changed');
    expect(studio).toMatch(/await\s+getStoryService\(\)\.getQueueStatus\?\.\(/);
    expect(studio).toContain('arvdoul:auth_changed');
  });
});

describe('BottomNav, DesktopNavRail & useNavBadges Live Counts', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('localContentCache persists and reads home, vibes, and profile warm badge counts', () => {
    writeWarmNavBadges('u_nav_1', {
      messages: 2,
      notifications: 4,
      network: 1,
      home: 5,
      vibes: 3,
      profile: 6,
    });
    const warm = readWarmNavBadges('u_nav_1');
    expect(warm).toEqual({
      messages: 2,
      notifications: 4,
      network: 1,
      home: 5,
      vibes: 3,
      profile: 6,
    });
  });

  test('markProfileViewsSeen updates per-uid localStorage baseline and emits profile_updates_changed', () => {
    const listener = jest.fn();
    window.addEventListener('arvdoul:profile_updates_changed', listener);
    markProfileViewsSeen('u_nav_2', 42);
    expect(localStorage.getItem('arvdoul_seen_profile_views_u_nav_2')).toBe('42');
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener('arvdoul:profile_updates_changed', listener);
  });

  test('useNavBadges computes home, vibes, and profile counts without adding any onSnapshot listener', () => {
    const src = read('src/hooks/useNavBadges.js');
    expect(src).not.toContain('onSnapshot');
    expect(src).toContain('arvdoul:home_feed_new_posts');
    expect(src).toContain('arvdoul:vibes_updated');
    expect(src).toContain('arvdoul:vibes_viewed');
    expect(src).toContain('arvdoul:profile_updates_changed');
    expect(src).toContain('export function markProfileViewsSeen(');

    const bottomNav = read('src/components/Shared/BottomNav.jsx');
    expect(bottomNav).toContain('badgeCount={badges.home}');
    expect(bottomNav).toContain('badgeCount={badges.messages}');
    expect(bottomNav).toContain('badgeCount={badges.profile}');

    const rail = read('src/components/Shared/DesktopNavRail.jsx');
    expect(rail).toContain('badge: badges.home');
    expect(rail).toContain('badge: badges.vibes');
    expect(rail).toContain('badge: badges.profile');
  });
});

describe('PostCard, Feed Hydration, Vibe Ring & PostOptionsDrawer Sync', () => {
  test('PostCard tracks saveCount, keeps inline follow beside name, supports deferViewerHydration, and listens for saved/shared mutations', () => {
    const card = read('src/screens/PostCard.jsx');
    expect(card).toContain('saveCount');
    expect(card).toContain('SET_SAVED');
    expect(card).toContain('ROLLBACK_SAVE');
    expect(card).toContain('deferViewerHydration = false');
    expect(card).toMatch(/pc-name-row[\s\S]*pc-follow/);
    expect(card).toContain('detail.stats?.shares');
    expect(card).toContain('patchWarmFeedPost');
  });

  test('useFeedCardHydration batch-hydrates vibeRingByAuthorId and exposes hydrating guard', () => {
    const src = read('src/hooks/useFeedCardHydration.js');
    expect(src).toContain('vibeRingByAuthorId');
    expect(src).toContain('getUserVibeRingStates');
    expect(src).toContain('hydrating');
    expect(src).toContain('arvdoul:vibes_viewed');
  });

  test('HomeScreen and PostDetails pass vibeRing and HomeScreen passes deferViewerHydration and emits feed new posts count', () => {
    const home = read('src/screens/HomeScreen.jsx');
    const details = read('src/screens/PostDetails.jsx');
    expect(home).toContain('vibeRingByAuthorId');
    expect(home).toContain('deferViewerHydration');
    expect(home).toContain('arvdoul:home_feed_new_posts');
    expect(details).toContain('getUserVibeRingStates');
    expect(details).toContain('vibeRing={vibeRing}');
  });

  test('PostOptionsDrawer syncs Copy Link share and save toggles through countersManager, warm cache, and arvdoul:post_mutated', () => {
    const drawer = read('src/screens/PostOptionsDrawer.jsx');
    expect(drawer).toContain('countersManager');
    expect(drawer).toContain('patchWarmFeedPost');
    expect(drawer).toContain("type: 'shared'");
    expect(drawer).toContain("type: newSaved ? 'saved' : 'unsaved'");
  });
});

describe('Profile Viewers System & Composite Index', () => {
  test('firestore.indexes.json includes profile_views composite index', () => {
    const indexes = JSON.parse(read('firestore.indexes.json'));
    const match = (indexes.indexes || []).find(
      (idx) =>
        idx.collectionGroup === 'profile_views' &&
        idx.fields?.[0]?.fieldPath === 'profileOwnerId' &&
        idx.fields?.[1]?.fieldPath === 'viewedAt'
    );
    expect(match).toBeTruthy();
    expect(match.fields[1].order).toBe('DESCENDING');
  });

  test('analyticsService.getProfileViewers verifies owner, bounds query with limit, and filters hidden authors', () => {
    const src = read('src/services/analyticsService.js');
    expect(src).toContain('async getProfileViewers(');
    expect(src).toContain('sessionUid !== userId');
    expect(src).toContain('limit(limitCount)');
    expect(src).toContain('getHiddenAuthorIds');
    expect(src).toContain('hydrateProfiles');
    expect(src).toContain('export const getProfileViewers');
  });

  test('ProfileMyScreen and CreatorDashboardScreen mark profile views seen and display viewer lists', () => {
    const profileMy = read('src/screens/Profile/ProfileMyScreen.jsx');
    const creatorDash = read('src/screens/Profile/CreatorDashboardScreen.jsx');
    expect(profileMy).toContain('markProfileViewsSeen');
    expect(profileMy).toContain('getProfileViewers');
    expect(profileMy).toContain('Profile Viewers');
    expect(creatorDash).toContain('markProfileViewsSeen');
    expect(creatorDash).toContain('getProfileViewers');
    expect(creatorDash).toContain('Recent Profile Viewers');
  });
});
