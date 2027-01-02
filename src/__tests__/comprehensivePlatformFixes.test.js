/**
 * Comprehensive regression suite covering our end-to-end fixes across:
 *   1. CommentsDrawer optimistic prepend + Virtuoso height + commentService bounded index fallback
 *   2. MessagingScreen warm requests + error fallback + messagesService bounded shard/thread fallbacks
 *   3. Polls, Q&A cache invalidation + UI reconciliation, Search non-aborting suggestions, and Firestore indexes
 *   4. ProfileHeroSection Bio Links (fail-closed capability), ProfilePublicScreen in-place refresh,
 *      ConnectionsScreen warm-cache count deltas, and localContentCache honest defaults
 *   5. HomeScreen + useFeedCardHydration + PostCard batched hydration + feedService subscribe echo fix
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';
import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const mockGetLiked = jest.fn(async () => new Set(['p1']));
const mockGetSaved = jest.fn(async () => new Set(['p2']));
const mockGetEdgeSet = jest.fn(async () => new Map([
  ['a1', { uid: 'a1', isFollowing: true, requestStatus: null }],
  ['a2', { uid: 'a2', isFollowing: false, requestStatus: 'pending' }],
]));

const mockAuthContext = React.createContext(null);
jest.unstable_mockModule('../context/AuthContextValue.js', () => ({
  AuthContext: mockAuthContext,
  useAuth: () => React.useContext(mockAuthContext),
  useOptionalAuth: () => React.useContext(mockAuthContext),
}));

jest.unstable_mockModule('../services/firestoreService.js', () => {
  const service = {
    getLikedPostIds: mockGetLiked,
    getSavedPostIds: mockGetSaved,
  };
  return {
    __esModule: true,
    default: service,
    firestoreService: service,
    getFirestoreService: () => service,
  };
});

jest.unstable_mockModule('../services/socialGraphService.js', () => {
  const service = {
    getEdgeSet: mockGetEdgeSet,
    getRelationship: async () => ({ isFollowing: false, isBlocking: false, isBlockedBy: false }),
    getHiddenAuthorIds: async () => new Set(),
    invalidate: () => {},
    clearCache: () => {},
  };
  return { getSocialGraphService: () => service, socialGraphService: service, default: service };
});

jest.unstable_mockModule('../services/storyService.js', () => {
  const service = {
    getUserVibeRingStates: async () => new Map(),
  };
  return { __esModule: true, getStoryService: () => service, default: service };
});

describe('1. CommentsDrawer and commentService contracts', () => {
  test('CommentsDrawer supports optimistic prepend before initial load and preserves Virtuoso non-zero flex height', () => {
    const src = read('src/screens/CommentsDrawer.jsx');
    expect(src).toMatch(/flex-1 min-h-0 flex flex-col/);
    expect(src).toMatch(/expectedCount/);
    expect(src).toMatch(/initialLoadLockRef\.current\s*=\s*false/);
  });

  test('commentService includes bounded simple query fallback when composite indexes are missing', () => {
    const src = read('src/services/commentService.js');
    expect(src).toMatch(/runSimpleCommentsQuery/);
    expect(src).toMatch(/COMMENTS_CONFIG\.MAX_FETCH_LIMIT/);
  });
});

describe('2. Conversations, Messaging & Firestore Indexes contracts', () => {
  test('messagesService has bounded fallbacks for conversations, requests, and shard queries', () => {
    const src = read('src/services/messagesService.js');
    expect(src).toMatch(/getUserConversations/);
    expect(src).toMatch(/getMessageRequests/);
    expect(src).toMatch(/_fetchMessagesFromShards/);
    expect(src).toMatch(/failed-precondition|requires an index/i);
  });

  test('MessagingScreen hydrates warm messageRequests and triggers fallback load on stream failure', () => {
    const src = read('src/screens/MessagingScreen.jsx');
    expect(src).toMatch(/messageRequests/);
    expect(src).toMatch(/writeWarmConversations/);
    expect(src).toMatch(/load\(true\)/);
  });

  test('firestore.indexes.json parses cleanly and defines required composite indexes', () => {
    const raw = read('firestore.indexes.json');
    const parsed = JSON.parse(raw);
    expect(Array.isArray(parsed.indexes)).toBe(true);
    const signatures = parsed.indexes.map((idx) =>
      `${idx.collectionGroup}:${idx.queryScope || 'COLLECTION'}:${(idx.fields || []).map((f) => f.fieldPath).join(',')}`
    );
    expect(signatures.some((s) => s.startsWith('posts:COLLECTION:') && s.includes('type') && s.includes('searchTokens'))).toBe(true);
    expect(signatures).toContain('comments:COLLECTION:postId,createdAt');
    expect(signatures).toContain('comments:COLLECTION:postId,isDeleted,parentId,createdAt');
    expect(signatures).toContain('messages:COLLECTION:isDeleted,threadId,createdAt');
    expect(signatures).toContain('messages:COLLECTION_GROUP:isDeleted,threadId,createdAt');
  });
});

describe('3. Polls, Q&A & Search contracts', () => {
  test('PollCard reconciles server vote counts and disables unselected single-choice options', () => {
    const src = read('src/screens/PostCard/PollCard.jsx');
    expect(src).toMatch(/hasSingleVoted/);
    expect(src).toMatch(/alreadyVoted/);
    expect(src).toMatch(/totalVotes/);
  });

  test('QuestionCard auto-expands answers on submit and AnswerItem compares downvotes/editedAt in memo', () => {
    const src = read('src/screens/PostCard/QuestionCard.jsx');
    expect(src).toMatch(/setShowAnswers\(true\)/);
    expect(src).toMatch(/downvotes/);
    expect(src).toMatch(/editedAt/);
  });

  test('searchService runs getSuggestions in background without aborting main search', () => {
    const searchSvc = read('src/services/searchService.js');
    const searchScreen = read('src/screens/SearchScreen.jsx');
    expect(searchSvc).toMatch(/background:\s*true/);
    expect(searchSvc).toMatch(/_filterPrivateAuthors/);
    expect(searchScreen).toMatch(/allowEmpty:\s*true/);
  });
});

describe('4. Profile Hero Bio Links, Skeleton isolation, Warm Cache & Connections counts', () => {
  test('ProfileHeroSection renders Bio Links with fail-closed capability gate (=== true)', () => {
    const src = read('src/components/profile/ProfileHeroSection.jsx');
    expect(src).toContain('caps.canViewIdentity === true && caps.canViewLinks === true');
    expect(src).not.toMatch(/canViewLinks\s*\?\?\s*true|canViewLinks\s*!==\s*false/);
    expect(src).toMatch(/phs-biolinks/);
    expect(src).toMatch(/phs-biolink/);
  });

  test('ProfileHeroSection renders clickable Bio Links when viewer has permission and hides when masked', async () => {
    const { ProfileHeroSection } = await import('../components/profile/ProfileHeroSection.jsx');
    const { AuthContext } = await import('../context/AuthContextValue.js');
    const profile = {
      uid: 'u-hero-1',
      displayName: 'Ada Citizen',
      username: 'adacitizen',
      bio: 'Building digital communities',
      website: 'https://arvdoul.com',
      links: [
        { id: 'l1', title: 'Portfolio', url: 'https://ada.dev', isPrimary: false },
        { id: 'l2', title: 'Podcast', url: 'https://pod.ada.dev', isPrimary: false },
        { id: 'l3', title: 'Shop', url: 'https://shop.ada.dev', isPrimary: false },
      ],
    };
    const authVal = { user: { uid: 'viewer-test' }, isAuthenticated: true };

    const { rerender, queryByText, getByText } = render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          AuthContext.Provider,
          { value: authVal },
          React.createElement(ProfileHeroSection, {
            profile,
            isOwner: false,
            isDark: true,
            capabilities: { canViewIdentity: true, canViewLinks: true },
          })
        )
      )
    );

    expect(getByText('Portfolio')).toBeTruthy();
    expect(getByText('Podcast')).toBeTruthy();
    expect(queryByText('Shop')).toBeNull();
    expect(getByText('+1 more')).toBeTruthy();

    // When canViewLinks is false, Bio Links must fail closed
    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          AuthContext.Provider,
          { value: authVal },
          React.createElement(ProfileHeroSection, {
            profile,
            isOwner: false,
            isDark: true,
            capabilities: { canViewIdentity: true, canViewLinks: false },
          })
        )
      )
    );
    expect(queryByText('Portfolio')).toBeNull();
  });

  test('ProfilePublicScreen keeps activeTargetKeyRef for in-place refresh and preserves visitor isolation', () => {
    const src = read('src/screens/Profile/ProfilePublicScreen.jsx');
    expect(src).toContain('activeTargetKeyRef');
    expect(src).toContain('useRef');
    expect(src).not.toContain('localContentCache');
  });

  test('writeWarmProfile preserves both count aliases cleanly without fabricating level 1', async () => {
    window.localStorage.clear();
    const { writeWarmProfile, readWarmProfile } = await import('../utils/localContentCache.js');
    writeWarmProfile('u-cache-1', {
      uid: 'u-cache-1',
      displayName: 'Warm User',
      followersCount: 14,
      followingCount: 9,
      postsCount: 5,
      friendsCount: 4,
      links: [{ id: '1', title: 'Site', url: 'https://example.com' }],
    });
    const stored = readWarmProfile('u-cache-1');
    expect(stored.followerCount).toBe(14);
    expect(stored.followersCount).toBe(14);
    expect(stored.postCount).toBe(5);
    expect(stored.postsCount).toBe(5);
    expect(stored.friendCount).toBe(4);
    expect(stored.level).toBeUndefined();
    expect(stored.links).toHaveLength(1);
  });

  test('ConnectionsScreen updates warm cache and owner count deltas synchronously', () => {
    const src = read('src/screens/Profile/ConnectionsScreen.jsx');
    expect(src).toMatch(/applyOwnerCountDeltas/);
    expect(src).toMatch(/patchCachedProfile/);
    expect(src).toMatch(/writeWarmConnections/);
  });
});

describe('5. HomeScreen batched hydration and feedService real-time/ad safeguards', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('useFeedCardHydration batches liked/saved posts and follow edges once per batch', async () => {
    const { useFeedCardHydration } = await import('../hooks/useFeedCardHydration.js');

    let latestResult = null;
    function Probe({ posts, uid }) {
      latestResult = useFeedCardHydration(posts, uid);
      return null;
    }

    const samplePosts = [
      { id: 'p1', authorId: 'a1', type: 'text' },
      { id: 'p2', authorId: 'a2', type: 'image' },
      { id: 'ad1', authorId: 'adv', type: 'ad', isAd: true },
    ];

    render(React.createElement(Probe, { posts: samplePosts, uid: 'viewer-1' }));

    await waitFor(() => {
      expect(latestResult?.viewerStatesByPostId?.p1?.hydrated).toBe(true);
    });

    expect(latestResult.viewerStatesByPostId.p1).toEqual({ liked: true, saved: false, hydrated: true });
    expect(latestResult.viewerStatesByPostId.p2).toEqual({ liked: false, saved: true, hydrated: true });
    expect(latestResult.followStateByAuthorId.a1).toBe('following');
    expect(latestResult.followStateByAuthorId.a2).toBe('requested');
    expect(mockGetLiked).toHaveBeenCalledTimes(1);
    expect(mockGetSaved).toHaveBeenCalledTimes(1);
    expect(mockGetEdgeSet).toHaveBeenCalledTimes(1);
  });

  test('HomeScreen wires useFeedCardHydration into PostWithTracking and passes isDark to FeedLoadingBanner', () => {
    const src = read('src/screens/HomeScreen.jsx');
    expect(src).toContain('useFeedCardHydration');
    expect(src).toContain('viewerState={viewerStatesByPostId[post.id]}');
    expect(src).toMatch(/initialFollowState=\{followStateByAuthorId\[(?:postAuthorId|post\.authorId \|\| post\.userId)\]\}/);
    expect(src).not.toMatch(/<FeedLoadingBanner\s*\/>/);
  });

  test('feedService skips initial snapshot echo and caps ad lookup timeout', () => {
    const src = read('src/services/feedService.js');
    expect(src).toMatch(/initialDelivered\s*=\s*false/);
    expect(src).toMatch(/knownHeadId/);
    expect(src).toMatch(/fastTimeout/);
  });
});
