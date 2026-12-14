/**
 * Profile feed pagination.
 *
 * The profile grid previously truncated at the first page: the store's
 * `loadMorePosts` existed but nothing called it, the service ignored the
 * `cursor` option the store passed, and a cached first page dropped
 * `hasMore`/`nextCursor`. These tests lock the fix in.
 */

import { jest } from '@jest/globals';
import { firestoreService } from '../services/firestoreService.js';
import { useProfileStore } from '../store/profileStore.js';
import { readWarmProfilePosts } from '../utils/localContentCache.js';

describe('profile feed pagination', () => {
  let spy;

  beforeEach(() => {
    useProfileStore.getState().clear();
    spy = jest.spyOn(firestoreService, 'getPostsByUser').mockResolvedValue({
      success: true, posts: [], hasMore: false, nextCursor: null,
    });
  });

  afterEach(() => {
    spy.mockRestore();
  });

  test('loadPosts records the cursor and whether more pages exist', async () => {
    spy.mockResolvedValue({
      success: true,
      posts: [{ id: 'p1' }, { id: 'p2' }],
      hasMore: true,
      nextCursor: 'p2',
    });

    await useProfileStore.getState().loadPosts('u1', { limit: 12 });

    const state = useProfileStore.getState();
    expect(state.posts.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(state.postsHasMore).toBe(true);
    expect(state.postsCursor).toBe('p2');
    expect(spy).toHaveBeenCalledWith('u1', {
      limit: 12,
      viewerId: null,
      isFollowing: false,
      isMutualFriend: false,
      constrainAuthorIsPrivate: true,
    });
  });

  test('loadMorePosts appends the next page and advances the cursor', async () => {
    spy.mockResolvedValueOnce({
      success: true, posts: [{ id: 'p1' }], hasMore: true, nextCursor: 'p1',
    });
    await useProfileStore.getState().loadPosts('u1', { limit: 12 });

    spy.mockResolvedValueOnce({
      success: true, posts: [{ id: 'p2' }], hasMore: false, nextCursor: null,
    });
    await useProfileStore.getState().loadMorePosts('u1');

    expect(spy).toHaveBeenLastCalledWith('u1', {
      limit: 12,
      cursor: 'p1',
      viewerId: null,
      isFollowing: false,
      isMutualFriend: false,
      constrainAuthorIsPrivate: true,
    });
    const state = useProfileStore.getState();
    expect(state.posts.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(state.postsHasMore).toBe(false);
    expect(state.postsCursor).toBeNull();
    expect(state.postsLoading).toBe(false);
  });

  test('loadMorePosts is a no-op when there is no cursor or no more pages', async () => {
    spy.mockResolvedValueOnce({
      success: true, posts: [{ id: 'p1' }], hasMore: false, nextCursor: null,
    });
    await useProfileStore.getState().loadPosts('u1', { limit: 12 });
    spy.mockClear();

    await useProfileStore.getState().loadMorePosts('u1');

    expect(spy).not.toHaveBeenCalled();
  });

  test('loadMorePosts drops ids already in the feed (no duplicates)', async () => {
    spy.mockResolvedValueOnce({
      success: true, posts: [{ id: 'p1' }, { id: 'p2' }], hasMore: true, nextCursor: 'p2',
    });
    await useProfileStore.getState().loadPosts('u1', { limit: 12 });

    // A post created between pages can shift the window and reappear.
    spy.mockResolvedValueOnce({
      success: true, posts: [{ id: 'p2' }, { id: 'p3' }], hasMore: true, nextCursor: 'p3',
    });
    await useProfileStore.getState().loadMorePosts('u1');

    expect(useProfileStore.getState().posts.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });

  test('an approved follower of a private author omits the authorIsPrivate constraint (N206)', async () => {
    // The follower shape must not constrain `authorIsPrivate` — the read rule
    // proves the follower edge from the constrained `authorId`, and a
    // `authorIsPrivate == false` filter would return an empty grid.
    spy.mockResolvedValue({ success: true, posts: [{ id: 'p1' }], hasMore: false, nextCursor: null });
    useProfileStore.setState({
      profile: { id: 'privateAuthor', isPrivate: true },
      followStatus: { isFollowing: true },
    });
    const appStoreModule = await import('../store/appStore.js');
    const prevUser = appStoreModule.useAppStore.getState().currentUser;
    appStoreModule.useAppStore.setState({ currentUser: { uid: 'viewer1' } });

    try {
      await useProfileStore.getState().loadPosts('privateAuthor', { limit: 12 });

      expect(spy).toHaveBeenLastCalledWith('privateAuthor', {
        limit: 12,
        viewerId: 'viewer1',
        isFollowing: true,
        isMutualFriend: false,
        constrainAuthorIsPrivate: false,
      });
    } finally {
      appStoreModule.useAppStore.setState({ currentUser: prevUser });
    }
  });

  test('a non-follower of a private author keeps the public constraint (N206)', async () => {
    spy.mockResolvedValue({ success: true, posts: [], hasMore: false, nextCursor: null });
    useProfileStore.setState({
      profile: { id: 'privateAuthor', isPrivate: true },
      followStatus: { isFollowing: false },
    });

    await useProfileStore.getState().loadPosts('privateAuthor', { limit: 12 });

    expect(spy).toHaveBeenLastCalledWith('privateAuthor', {
      limit: 12,
      viewerId: null,
      isFollowing: false,
      isMutualFriend: false,
      constrainAuthorIsPrivate: true,
    });
  });
});

describe('profileStore follow/unfollow rollback', () => {
  beforeEach(() => {
    useProfileStore.getState().clear();
  });

  test('a failed follow restores the real previous follow status, not the optimistic one', async () => {
    // Seed a known previous state, then make the service call fail.
    useProfileStore.setState({ followStatus: { isFollowing: false }, profile: { followerCount: 10 } });
    const userServiceModule = await import('../services/userService.js');
    const userService = userServiceModule.getUserService();
    const spy = jest.spyOn(userService, 'followUser').mockRejectedValue(new Error('offline'));

    await useProfileStore.getState().follow('viewer', 'target');

    const state = useProfileStore.getState();
    // A failed follow must roll back to the true previous state.
    expect(state.followStatus.isFollowing).toBe(false);
    expect(state.profile.followerCount).toBe(10);
    spy.mockRestore();
  });

  test('a failed unfollow restores the real previous follow status', async () => {
    useProfileStore.setState({ followStatus: { isFollowing: true }, profile: { followerCount: 10 } });
    const userServiceModule = await import('../services/userService.js');
    const userService = userServiceModule.getUserService();
    const spy = jest.spyOn(userService, 'unfollowUser').mockRejectedValue(new Error('offline'));

    await useProfileStore.getState().unfollow('viewer', 'target');

    const state = useProfileStore.getState();
    expect(state.followStatus.isFollowing).toBe(true);
    expect(state.profile.followerCount).toBe(10);
    spy.mockRestore();
  });

  test('following a private account records a pending request, not a fabricated follow', async () => {
    useProfileStore.setState({ followStatus: { isFollowing: false }, profile: { followerCount: 10 } });
    const userServiceModule = await import('../services/userService.js');
    const userService = userServiceModule.getUserService();
    const spy = jest.spyOn(userService, 'followUser').mockResolvedValue({ success: true, requested: true, requestStatus: 'pending' });

    await useProfileStore.getState().follow('viewer', 'privateTarget');

    const state = useProfileStore.getState();
    // No edge exists, so the follow flag must stay false and the optimistic
    // follower count must be rolled back.
    expect(state.followStatus.isFollowing).toBe(false);
    expect(state.followStatus.requestStatus).toBe('pending');
    expect(state.profile.followerCount).toBe(10);
    spy.mockRestore();
  });

  test('a successful follow of a public account clears any pending request flag', async () => {
    useProfileStore.setState({ followStatus: { isFollowing: false, requestStatus: 'pending' }, profile: { followerCount: 10 } });
    const userServiceModule = await import('../services/userService.js');
    const userService = userServiceModule.getUserService();
    const spy = jest.spyOn(userService, 'followUser').mockResolvedValue({ success: true, alreadyFollowing: false });

    await useProfileStore.getState().follow('viewer', 'target');

    const state = useProfileStore.getState();
    expect(state.followStatus.isFollowing).toBe(true);
    expect(state.followStatus.requestStatus).toBe(null);
    expect(state.profile.followerCount).toBe(11);
    spy.mockRestore();
  });

  test('cancelFollowRequest clears a pending request through the service', async () => {
    useProfileStore.setState({ followStatus: { isFollowing: false, requestStatus: 'pending' } });
    const userServiceModule = await import('../services/userService.js');
    const userService = userServiceModule.getUserService();
    const spy = jest.spyOn(userService, 'cancelFollowRequest').mockResolvedValue({ success: true });

    await useProfileStore.getState().cancelFollowRequest('viewer', 'target');

    const state = useProfileStore.getState();
    expect(state.followStatus.isFollowing).toBe(false);
    expect(state.followStatus.requestStatus).toBe(null);
    expect(spy).toHaveBeenCalledWith('viewer', 'target');
    spy.mockRestore();
  });
});

describe('profile lifetime counts stay warm and consistent', () => {
  let postsSpy;

  beforeEach(() => {
    useProfileStore.getState().clear();
    window.localStorage.clear();
    postsSpy = jest.spyOn(firestoreService, 'getPostsByUser').mockResolvedValue({
      success: true, posts: [], hasMore: false, nextCursor: null,
    });
  });

  afterEach(() => {
    postsSpy.mockRestore();
  });

  test('a failed lifetime-likes refinement does not erase the cached count', async () => {
    jest.spyOn(firestoreService, 'getUserTotalPostLikes').mockResolvedValue(null);
    jest.spyOn(firestoreService, 'getUserPostsCount').mockResolvedValue(20);
    useProfileStore.setState({
      profile: { id: 'u1' },
      postsCount: 20,
      postsLikesCount: 9,
    });
    postsSpy.mockResolvedValue({
      success: true,
      posts: [{ id: 'p1', stats: { likes: 2 } }],
      hasMore: true,
      nextCursor: 'p1',
    });

    await useProfileStore.getState().loadPosts('u1', { limit: 12 });

    expect(useProfileStore.getState().postsLikesCount).toBe(9);
    expect(readWarmProfilePosts(null, 'u1')?.postsLikesCount).toBe(9);
  });

  test('the first page renders from profile metrics without waiting for the lifetime aggregate', async () => {
    // A never-settling aggregate proves loadPosts does not await it.
    jest.spyOn(firestoreService, 'getUserTotalPostLikes').mockReturnValue(new Promise(() => {}));
    jest.spyOn(firestoreService, 'getUserPostsCount').mockReturnValue(new Promise(() => {}));
    useProfileStore.setState({
      profile: { id: 'u1', metrics: { likesCount: 42 }, postCount: 20 },
    });
    postsSpy.mockResolvedValue({
      success: true,
      posts: [{ id: 'p1', stats: { likes: 2 } }],
      hasMore: true,
      nextCursor: 'p1',
    });

    await Promise.race([
      useProfileStore.getState().loadPosts('u1', { limit: 12 }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('loadPosts awaited an aggregate')), 1000)),
    ]);

    const state = useProfileStore.getState();
    expect(state.posts.map((p) => p.id)).toEqual(['p1']);
    expect(state.postsLikesCount).toBe(42);
    expect(state.postsCount).toBe(20);
    expect(state.postsLoading).toBe(false);
  });
});
