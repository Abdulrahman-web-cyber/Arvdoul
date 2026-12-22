/**
 * Device-local warm snapshots for the community directory/detail, event
 * discovery/detail, relationship state, wallet and search trending rails.
 *
 * These caches are display seeds only: they must be uid-scoped, compact enough
 * for localStorage, and never persist a secret community to a non-member.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  purgeDeviceLocalContent,
  readWarmCommunities,
  readWarmCommunity,
  readWarmEconomy,
  readWarmEvent,
  readWarmMarketplace,
  readWarmRelationship,
  readWarmSaved,
  readWarmSearch,
  readWarmSpaces,
  invalidateWarmRelationshipsForUser,
  patchWarmSaved,
  writeWarmCommunities,
  writeWarmCommunity,
  writeWarmEconomy,
  writeWarmEvent,
  writeWarmMarketplace,
  writeWarmRelationship,
  writeWarmSaved,
  writeWarmSearch,
  writeWarmSpaces,
} from '../utils/localContentCache.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('platform warm snapshots', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test('community snapshot keeps viewer role/posts but never the members map', () => {
    writeWarmCommunity('viewer-1', 'comm-1', {
      id: 'comm-1',
      name: 'Design Guild',
      privacy: 'private',
      members: {
        'viewer-1': { role: 'moderator', joinedAt: new Date('2024-01-01T00:00:00Z') },
        'other-user': { role: 'owner' },
      },
      stats: { memberCount: 12, postCount: 3, eventCount: 1 },
      posts: [{ id: 'post-1', authorId: 'author-1', content: 'Hello', likes: 2 }],
    });

    const warm = readWarmCommunity('viewer-1', 'comm-1');
    expect(warm).toMatchObject({
      id: 'comm-1',
      name: 'Design Guild',
      privacy: 'private',
      viewerIsMember: true,
      viewerMembership: { role: 'moderator' },
      stats: { memberCount: 12, postCount: 3, eventCount: 1 },
    });
    expect(warm.members).toBeUndefined();
    expect(warm.posts).toHaveLength(1);
    expect(warm.posts[0]).toMatchObject({ id: 'post-1', authorId: 'author-1' });

    const raw = window.localStorage.getItem('arvdoul_community_warm_viewer-1_comm-1');
    expect(raw).not.toContain('other-user');
  });

  test('a secret community is never persisted for a non-member', () => {
    writeWarmCommunity('viewer-1', 'secret-1', {
      id: 'secret-1',
      name: 'Hidden',
      privacy: 'secret',
      members: { 'other-user': { role: 'owner' } },
    });
    expect(readWarmCommunity('viewer-1', 'secret-1')).toBeNull();
  });

  test('directory and event lists are viewer-scoped and round-trip pagination', () => {
    writeWarmCommunities('viewer-1', 'dir_popular_all__p1', {
      communities: [{ id: 'c1', name: 'One', privacy: 'public', stats: { memberCount: 4 } }],
      hasMore: true,
      nextCursor: 'c1',
    });
    expect(readWarmCommunities('viewer-1', 'dir_popular_all__p1')).toMatchObject({
      hasMore: true,
      nextCursor: 'c1',
      communities: [{ id: 'c1', name: 'One' }],
    });
    expect(readWarmCommunities('viewer-2', 'dir_popular_all__p1')).toBeNull();

    writeWarmEvent('viewer-1', 'event-1', {
      id: 'event-1',
      title: 'Launch',
      status: 'published',
      startDate: new Date('2024-05-01T12:00:00Z'),
      attendees: { 'viewer-1': { status: 'going', ticketId: 't1' } },
      stats: { attendeeCount: 8 },
    });
    const event = readWarmEvent('viewer-1', 'event-1');
    expect(event).toMatchObject({
      id: 'event-1',
      title: 'Launch',
      viewerRsvp: { status: 'going', ticketId: 't1' },
      stats: { attendeeCount: 8 },
    });
    expect(event.attendees).toBeUndefined();
  });

  test('relationship, wallet and trending snapshots are uid-scoped', () => {
    writeWarmRelationship('viewer-1', 'target-1', {
      isFollowing: true,
      isFollower: false,
      isMutualFriend: false,
      isBlocking: false,
      isBlockedBy: false,
      isBlocked: false,
      isMuted: false,
      isRestricted: false,
      requestStatus: null,
    });
    expect(readWarmRelationship('viewer-1', 'target-1')).toMatchObject({
      uid: 'target-1',
      isFollowing: true,
    });
    expect(readWarmRelationship('viewer-2', 'target-1')).toBeNull();

    writeWarmEconomy('viewer-1', 'wallet', { wallet: { coins: 42 }, transactions: [] });
    expect(readWarmEconomy('viewer-1', 'wallet')).toMatchObject({ wallet: { coins: 42 } });
    expect(readWarmEconomy('viewer-2', 'wallet')).toBeNull();

    writeWarmSearch('viewer-1', 'trending', { hashtags: ['#design'], creators: [] });
    expect(readWarmSearch('viewer-1', 'trending')).toMatchObject({ hashtags: ['#design'] });
    expect(readWarmSearch('viewer-2', 'trending')).toBeNull();
  });

  test('a graph mutation invalidates every warm relationship for the user', () => {
    writeWarmRelationship('viewer-1', 'target-1', { isFollowing: true });
    writeWarmRelationship('target-2', 'viewer-1', { isFollower: true });
    writeWarmRelationship('other-viewer', 'target-1', { isFollowing: true });

    invalidateWarmRelationshipsForUser('viewer-1');

    expect(readWarmRelationship('viewer-1', 'target-1')).toBeNull();
    expect(readWarmRelationship('target-2', 'viewer-1')).toBeNull();
    expect(readWarmRelationship('other-viewer', 'target-1')).not.toBeNull();
  });

  test('saved, marketplace and spaces snapshots are uid/category scoped and compact', () => {
    writeWarmSaved('viewer-1', {
      items: [
        {
          id: 'p1',
          source: 'post',
          title: 'Saved post',
          author: { name: 'Ada', username: 'ada', avatar: 'a.jpg' },
          tags: ['design'],
          content: 'x'.repeat(10_000),
        },
        { id: 'v1', source: 'video', title: 'Saved spark', videoId: 'v1', videoUrl: 'https://cdn/v.mp4' },
      ],
      hasMore: true,
    });
    const saved = readWarmSaved('viewer-1');
    expect(saved).toMatchObject({ hasMore: true });
    expect(saved.items.map((item) => item.id)).toEqual(['p1', 'v1']);
    expect(saved.items[0].content).toBeUndefined();
    expect(saved.items[1].videoUrl).toBeUndefined();
    expect(readWarmSaved('viewer-2')).toBeNull();

    patchWarmSaved('viewer-1', ['p1']);
    expect(readWarmSaved('viewer-1').items.map((item) => item.id)).toEqual(['v1']);

    writeWarmMarketplace('viewer-1', 'Audio & Sounds', [
      { id: 'prod-1', title: 'Pack', priceCoins: 20, creator: { name: 'Ada' }, description: 'd'.repeat(2000) },
    ]);
    expect(readWarmMarketplace('viewer-1', 'Audio & Sounds')).toHaveLength(1);
    expect(readWarmMarketplace('viewer-1', 'Audio & Sounds')[0].description.length).toBe(400);
    expect(readWarmMarketplace('viewer-2', 'Audio & Sounds')).toBeNull();
    expect(readWarmMarketplace('viewer-1', 'All')).toBeNull();

    writeWarmSpaces('viewer-1', 'Music & Audio', [
      { id: 'space-1', title: 'Live', host: { id: 'h1', name: 'Ada' }, speakers: [], listeners: [] },
    ]);
    expect(readWarmSpaces('viewer-1', 'Music & Audio')).toMatchObject([{ id: 'space-1', title: 'Live' }]);
    expect(readWarmSpaces('viewer-2', 'Music & Audio')).toBeNull();
  });

  test('sign-out purge removes every new warm namespace', () => {
    writeWarmCommunity('viewer-1', 'comm-1', { id: 'comm-1', name: 'C', privacy: 'public' });
    writeWarmEvent('viewer-1', 'event-1', { id: 'event-1', title: 'E' });
    writeWarmRelationship('viewer-1', 'target-1', { isFollowing: true });
    writeWarmEconomy('viewer-1', 'wallet', { wallet: { coins: 1 } });
    writeWarmSearch('viewer-1', 'trending', { hashtags: [] });
    writeWarmSaved('viewer-1', { items: [{ id: 'p1', title: 'Saved' }], hasMore: false });
    writeWarmMarketplace('viewer-1', 'All', [{ id: 'prod-1', title: 'Pack' }]);
    writeWarmSpaces('viewer-1', 'All', [{ id: 'space-1', title: 'Live' }]);

    purgeDeviceLocalContent();

    expect(readWarmCommunity('viewer-1', 'comm-1')).toBeNull();
    expect(readWarmEvent('viewer-1', 'event-1')).toBeNull();
    expect(readWarmRelationship('viewer-1', 'target-1')).toBeNull();
    expect(readWarmEconomy('viewer-1', 'wallet')).toBeNull();
    expect(readWarmSearch('viewer-1', 'trending')).toBeNull();
    expect(readWarmSaved('viewer-1')).toBeNull();
    expect(readWarmMarketplace('viewer-1', 'All')).toBeNull();
    expect(readWarmSpaces('viewer-1', 'All')).toBeNull();
  });

  test('sign-out purge also clears uid-scoped helper keys (not just warm namespaces)', () => {
    const keys = [
      'arvdoul_coins_viewer-1',
      'arvdoul_daily_login_viewer-1',
      'arvdoul_hidden_ads_viewer-1',
      'arvdoul_shared_posts_viewer-1',
      'arvdoul:chat:recent_emojis:viewer-1',
      'arvdoul_composer_post-1',
      'lastAdImpression_viewer-1',
    ];
    for (const key of keys) window.localStorage.setItem(key, '1');
    // Session/auth keys must survive: they belong to the device, not the account.
    window.localStorage.setItem('arvdoul_uid', 'viewer-1');
    window.localStorage.setItem('rememberMe', '1');

    purgeDeviceLocalContent();

    for (const key of keys) expect(window.localStorage.getItem(key)).toBeNull();
    expect(window.localStorage.getItem('arvdoul_uid')).toBe('viewer-1');
    expect(window.localStorage.getItem('rememberMe')).toBe('1');
  });
});

describe('warm snapshot wiring', () => {
  test('detail/discovery screens seed their first render from the cache', () => {
    expect(read('src/screens/Community/CommunityDetailScreen.jsx')).toMatch(/readWarmCommunity/);
    expect(read('src/screens/Community/CommunityDirectoryScreen.jsx')).toMatch(/readWarmCommunities/);
    expect(read('src/screens/Event/EventDiscoveryScreen.jsx')).toMatch(/readWarmEvents/);
    expect(read('src/screens/Event/EventDetailScreen.jsx')).toMatch(/readWarmEvent/);
    expect(read('src/screens/Economy/WalletScreen.jsx')).toMatch(/readWarmEconomy/);
    expect(read('src/hooks/useSearch.js')).toMatch(/readWarmSearch/);
    expect(read('src/screens/SavedScreen.jsx')).toMatch(/readWarmSaved/);
    expect(read('src/screens/Marketplace/MarketplaceScreen.jsx')).toMatch(/readWarmMarketplace/);
    expect(read('src/screens/Spaces/SpacesScreen.jsx')).toMatch(/readWarmSpaces/);
  });

  test('services persist authoritative reads and invalidate on mutation', () => {
    const community = read('src/services/communityService.js');
    expect(community).toMatch(/writeWarmCommunity/);
    expect(community).toMatch(/_invalidateCommunity\(communityId, userId\)/);

    const event = read('src/services/eventService.js');
    expect(event).toMatch(/writeWarmEvent/);
    expect(event).toMatch(/_invalidateEvent\(eventId, userId\)/);

    const graph = read('src/services/socialGraphService.js');
    expect(graph).toMatch(/readWarmRelationship/);
    expect(graph).toMatch(/writeWarmRelationship/);
    expect(graph).toMatch(/invalidateWarmRelationshipsForUser/);

    const user = read('src/services/userService.js');
    expect(user).toMatch(/removeWarmSaved/);
    expect(user).toMatch(/removeWarmMarketplace/);
    expect(user).toMatch(/removeWarmSpaces/);
    expect(read('src/services/firestoreService.js')).toMatch(/removeWarmSaved\(userId\)/);
    expect(read('src/services/videoService.js')).toMatch(/removeWarmSaved\(userId\)/);
  });
});
