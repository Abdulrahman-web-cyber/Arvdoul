import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { render, waitFor, act } from '@testing-library/react';
import { jest } from '@jest/globals';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const mockGetLiked = jest.fn();
const mockGetSaved = jest.fn();
const mockGetEdgeSet = jest.fn();
const mockGetHiddenAuthors = jest.fn();
const mockHydrateProfiles = jest.fn();
const mockGetUserVibeRingStates = jest.fn();

jest.unstable_mockModule('../services/firestoreService.js', () => ({
  __esModule: true,
  default: {
    getLikedPostIds: (...args) => mockGetLiked(...args),
    getSavedPostIds: (...args) => mockGetSaved(...args),
  },
}));

jest.unstable_mockModule('../services/socialGraphService.js', () => ({
  __esModule: true,
  getSocialGraphService: () => ({
    getEdgeSet: (...args) => mockGetEdgeSet(...args),
    getHiddenAuthorIds: (...args) => mockGetHiddenAuthors(...args),
    hydrateProfiles: (...args) => mockHydrateProfiles(...args),
  }),
}));

jest.unstable_mockModule('../services/storyService.js', () => ({
  __esModule: true,
  getStoryService: () => ({
    getUserVibeRingStates: (...args) => mockGetUserVibeRingStates(...args),
  }),
  default: {
    getUserVibeRingStates: (...args) => mockGetUserVibeRingStates(...args),
  },
}));

describe('PostCard author follow detection & child card contracts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetLiked.mockResolvedValue(new Set());
    mockGetSaved.mockResolvedValue(new Set());
    mockGetHiddenAuthors.mockResolvedValue(new Set());
    mockGetUserVibeRingStates.mockResolvedValue(new Map());
    mockHydrateProfiles.mockResolvedValue([]);
  });

  test('useAuthorStanding resolves standing for both authorId and legacy userId posts', async () => {
    mockHydrateProfiles.mockResolvedValue([
      { uid: 'author-new', verified: true, level: 8, isPremium: true },
      { uid: 'author-legacy', verified: false, level: 5, isCreator: true },
    ]);

    const { useAuthorStanding } = await import('../hooks/useAuthorStanding.js');
    let latestStanding = {};
    function Probe({ posts }) {
      latestStanding = useAuthorStanding(posts);
      return null;
    }

    render(React.createElement(Probe, {
      posts: [
        { id: 'p1', authorId: 'author-new', type: 'text' },
        { id: 'p2', userId: 'author-legacy', type: 'poll' },
      ],
    }));

    await waitFor(() => {
      expect(latestStanding['author-new']?.isVerified).toBe(true);
      expect(latestStanding['author-legacy']?.isCreator).toBe(true);
    });

    expect(mockHydrateProfiles).toHaveBeenCalledWith(['author-new', 'author-legacy'], { withCounts: false });
  });

  test('useFeedCardHydration resolves followStateByAuthorId + isFollowerByAuthorId for authorId and userId and syncs follow events', async () => {
    mockGetEdgeSet.mockResolvedValue(new Map([
      ['a1', { isFollowing: true, isFollower: true, requestStatus: null }],
      ['a2', { isFollowing: false, isFollower: true, requestStatus: null }],
    ]));

    const { useFeedCardHydration } = await import('../hooks/useFeedCardHydration.js');
    let latest = null;
    function Probe({ posts, viewerUid }) {
      latest = useFeedCardHydration(posts, viewerUid);
      return null;
    }

    render(React.createElement(Probe, {
      posts: [
        { id: 'p1', authorId: 'a1', type: 'image' },
        { id: 'p2', userId: 'a2', type: 'text' },
      ],
      viewerUid: 'viewer-1',
    }));

    await waitFor(() => {
      expect(latest?.followStateByAuthorId?.a1).toBe('following');
      expect(latest?.followStateByAuthorId?.a2).toBe('follow_back');
    });

    expect(latest.isFollowerByAuthorId.a1).toBe(true);
    expect(latest.isFollowerByAuthorId.a2).toBe(true);

    act(() => {
      window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
        detail: { targetUserId: 'a1', followState: 'follow_back', isFollower: true },
      }));
    });

    await waitFor(() => {
      expect(latest.followStateByAuthorId.a1).toBe('follow_back');
      expect(latest.isFollowerByAuthorId.a1).toBe(true);
    });
  });

  test('PostCard and callers keep follow-back detection, profileStore sync, and child card props aligned', () => {
    const postCardSrc = read('src/screens/PostCard.jsx');
    const imageCardSrc = read('src/screens/PostCard/ImageCard.jsx');
    const questionCardSrc = read('src/screens/PostCard/QuestionCard.jsx');
    const homeSrc = read('src/screens/HomeScreen.jsx');
    const detailsSrc = read('src/screens/PostDetails.jsx');
    const storeSrc = read('src/store/profileStore.js');

    // HomeScreen & PostDetails resolve authorId || userId
    expect(homeSrc).toContain('const postAuthorId = post.authorId || post.userId');
    expect(homeSrc).toContain('authorStanding={authorStanding[postAuthorId]}');
    expect(homeSrc).toContain('initialIsFollower={isFollowerByAuthorId[postAuthorId]}');
    expect(detailsSrc).toContain('authorStanding={authorStanding[post.authorId || post.userId || post.author?.id || post.creatorId]}');

    // profileStore broadcasts arvdoul:follow-changed so mounted cards update
    expect(storeSrc).toContain("window.dispatchEvent(new CustomEvent('arvdoul:follow-changed'");

    // PostCard preserves follow_back on unfollow and checks reverse edge if uncached
    expect(postCardSrc).toContain('initialIsFollower = null');
    expect(postCardSrc).toContain("(isFollowing || isRequested)\n      ? (isFollowerRef.current ? 'follow_back' : 'none')");
    expect(postCardSrc).toContain('isFollower: isFollowerRef.current');

    // PostCard child card adapters
    // The child card receives the resolved dark flag (dark OR midnight), not a
    // raw `theme === 'dark'` comparison, so midnight does not render light.
    expect(postCardSrc).toContain("const isDark = theme === 'dark' || theme === 'midnight'");
    expect(postCardSrc).toContain('isDark={isDark}');
    expect(postCardSrc).toContain('isPollClosed={Boolean(pollWithVote?.isClosed || pollWithVote?.closed)}');
    expect(postCardSrc).toContain('getEvent(linkedId, { viewerId: uid })');
    expect(postCardSrc).toContain('linkedEventExists !== false');
    expect(postCardSrc).toContain('onDoubleTap={canReact ? handleEnsureLiked : undefined}');
    expect(postCardSrc).toContain('onDoubleTap={canReact ? handleVideoDoubleTap : undefined}');
    expect(postCardSrc).toContain('isEffectivelyLiked');

    // ImageCard differentiates double-tap from viewer like and propagates failure reasons
    expect(imageCardSrc).toContain('const handleDoubleTap = useCallback');
    expect(imageCardSrc).toContain('handleDoubleTap(indexRef.current)');
    expect(imageCardSrc).toContain('toast.error(res.message || failMsg)');

    // QuestionCard AnswerItem re-renders on dark/light switch
    expect(questionCardSrc).toContain('prev.tokens?.isDark === next.tokens?.isDark');
  });
});
