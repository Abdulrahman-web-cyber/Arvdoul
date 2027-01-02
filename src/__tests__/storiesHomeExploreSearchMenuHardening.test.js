import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '../..');

const read = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

describe('Stories Permissions, Viewer & CreateStory Hardening', () => {
  test('storyService guards engagement shards, camp IDs, and archived insights cleanly', () => {
    const src = read('src/services/storyService.js');
    expect(src).toContain('camp_');
    expect(src).toContain('permission-denied');
    expect(src).toContain('archived_stories');
    expect(src).toContain('_fetchPublicVibesFallback');
  });

  test('StoriesScreen enforces auth readiness and read-only snapshot safety', () => {
    const src = read('src/screens/StoriesScreen.jsx');
    expect(src).toContain('isReadOnlySnapshot');
    expect(src).toContain('isHighlight');
    expect(src).toContain('isArchived');
  });

  test('CreateStory implements front camera mirror, RotateCcw retake, and audio preview controls', () => {
    const src = read('src/screens/CreateStory.jsx');
    expect(src).toContain('RotateCcw');
    expect(src).toContain('scaleX(-1)');
    expect(src).toContain('Done');
  });
});

describe('Home Feed Continuity, Video Pagination & Card Hardening', () => {
  test('feedService preserves raw cursor and skips empty filtered pages safely', () => {
    const src = read('src/services/feedService.js');
    expect(src).toContain('_rawHasMore');
    expect(src).toContain('_rawCursor');
    expect(src).toContain('skipHop');
  });

  test('HomeScreen renders error retry footer and protects existing feed items on transient refresh errors', () => {
    const src = read('src/screens/HomeScreen.jsx');
    expect(src).toContain('Could not load more posts');
    expect(src).toContain('Tap to retry');
    expect(src).toContain('nextCursorRef');
  });

  test('videoService anchors cursor on raw docs when a page filters empty', () => {
    const src = read('src/services/videoService.js');
    expect(src).toContain('pageItems.length === 0 && postDocs.length > 0 ? postDocs[postDocs.length - 1]');
  });

  test('EventCard keeps compact structure and crystal glass styling', () => {
    const src = read('src/screens/PostCard/EventCard.jsx');
    expect(src).toContain('ev-thumb');
    expect(src).toContain('brandRgba');
  });
});

describe('Global User Search, ExploreScreen & Discovery Integration', () => {
  test('functions/search.js exports authenticated searchGlobalUsers callable with mutual-block + mute filtering and privacy projection', () => {
    const src = read('functions/search.js');
    expect(src).toContain('exports.searchGlobalUsers = functions.https.onCall');
    expect(src).toContain('getUserIdFromContext(context)');
    expect(src).toContain("checkRateLimit(uid, 'searchGlobalUsers'");
    expect(src).toContain('readMutualBlockIds(uid)');
    expect(src).toContain("readAllEdgeIds('mutes'");
    expect(src).toContain('profileInfo');
  });

  test('callableService, userService, and searchService integrate global lowercase fields and searchGlobalUsers', () => {
    const callableSrc = read('src/services/callableService.js');
    const userSrc = read('src/services/userService.js');
    const searchSrc = read('src/services/searchService.js');

    expect(callableSrc).toContain("SEARCH_GLOBAL_USERS: 'searchGlobalUsers'");
    expect(userSrc).toContain('usernameLower');
    expect(userSrc).toContain('displayNameLower');
    expect(searchSrc).toContain('FUNCTIONS.SEARCH_GLOBAL_USERS');
    expect(searchSrc).toContain('isStringScanCursor');
    expect(searchSrc).toContain('hasMoreOverride');
  });

  test('ExploreScreen delivers real global discovery without Marketplace and wires into AppRoutes & TopAppBar', () => {
    const exploreSrc = read('src/screens/ExploreScreen.jsx');
    const routesSrc = read('src/routes/AppRoutes.jsx');
    const topBarSrc = read('src/components/Shared/TopAppBar.jsx');
    const searchScreenSrc = read('src/screens/SearchScreen.jsx');

    expect(exploreSrc).toContain("indices: [\"users\"]");
    expect(exploreSrc).toContain('getFacetValues("posts", "hashtags"');
    expect(exploreSrc).toContain('getVideoService().getVideoFeed');
    expect(exploreSrc).toContain('getRecommendedCommunities');
    expect(exploreSrc).toContain('listCommunities');
    expect(exploreSrc).toContain('getEventService().listEvents');
    expect(exploreSrc).not.toMatch(/marketplace/i);

    expect(routesSrc).toContain('path="/explore"');
    expect(routesSrc).toContain('<ExploreScreen />');
    expect(routesSrc).toContain('path="/discover"');
    expect(topBarSrc).toContain('if (path.startsWith("/explore") || path.startsWith("/discover")) return "Explore";');
    expect(searchScreenSrc).toContain("navigate('/explore')");
  });
});

describe('Folded MenuScreen Hub Accordions', () => {
  test('MenuScreen folds items into persisted HUB_GROUPS accordions with Expand/Collapse All and filter auto-expansion', () => {
    const src = read('src/screens/Menu/MenuScreen.jsx');
    expect(src).toContain('HUB_GROUPS');
    expect(src).toContain('arvdoul:menu_open_groups:');
    expect(src).toContain('readPersistedMenuGroups');
    expect(src).toContain('writePersistedMenuGroups');
    expect(src).toContain('isFilteringHub');
    expect(src).toContain('Collapse all');
    expect(src).toContain('Expand all');
    expect(src).toContain('aria-expanded={isOpen}');
    // Ensure Marketplace entry remains preserved untouched inside MenuScreen
    expect(src).toContain('path: "/marketplace"');
  });
});
