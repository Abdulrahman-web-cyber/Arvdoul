import { jest } from '@jest/globals';
import { canReadPresence, socialGraphService } from '../services/socialGraphService.js';
import { useProfileStore } from '../store/profileStore.js';
import { getUserService } from '../services/userService.js';
import { getMessagingService } from '../services/messagesService.js';
import { getVideoService } from '../services/videoService.js';
import {
  sanitizeDownloadFilename,
  isHlsPlaylistUrl,
  downloadMediaFile,
} from '../utils/mediaDownload.js';

describe('canReadPresence preflight mirrors Firestore rules', () => {
  test('allows owner regardless of privacy settings', () => {
    expect(canReadPresence({ isPrivate: true, privacy: { presence: 'ONLY_ME' } }, 'u1', 'u1', null)).toBe(true);
  });

  test('denies private account presence unless viewer follows or is mutual', () => {
    const privateUser = { isPrivate: true, privacy: { presence: 'EVERYONE' } };
    expect(canReadPresence(privateUser, 'u2', 'u1', { isFollowing: false })).toBe(false);
    expect(canReadPresence(privateUser, 'u2', 'u1', { isFollowing: true })).toBe(true);
  });

  test('denies presence to a blocked or blocking party even on EVERYONE', () => {
    const publicUser = { privacy: { presence: 'EVERYONE' } };
    expect(canReadPresence(publicUser, 'u2', 'u1', { isBlocked: true })).toBe(false);
    expect(canReadPresence(publicUser, 'u2', 'u1', { isBlocking: true })).toBe(false);
    expect(canReadPresence(publicUser, 'u2', 'u1', { isBlockedBy: true })).toBe(false);
  });

  test('enforces EVERYONE, FOLLOWERS, CONNECTIONS, and ONLY_ME scopes', () => {
    expect(canReadPresence({ privacy: { presence: 'EVERYONE' } }, 'u2', 'u1', {})).toBe(true);
    expect(canReadPresence({}, 'u2', 'u1', { isFollowing: false })).toBe(false);
    expect(canReadPresence({}, 'u2', 'u1', { isFollowing: true })).toBe(true);
    expect(canReadPresence({ privacy: { presence: 'CONNECTIONS' } }, 'u2', 'u1', { isFollowing: true, isMutualFriend: false })).toBe(false);
    expect(canReadPresence({ privacy: { presence: 'CONNECTIONS' } }, 'u2', 'u1', { isFollowing: true, isMutualFriend: true })).toBe(true);
    expect(canReadPresence({ privacy: { presence: 'ONLY_ME' } }, 'u2', 'u1', { isFollowing: true, isMutualFriend: true })).toBe(false);
  });
});

describe('profileStore follow, follow-back mutual friends, unfollow, and cancelFollowRequest', () => {
  let userSvc;

  beforeEach(() => {
    useProfileStore.getState().clear();
    userSvc = getUserService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('following a user who already follows viewer marks isMutualFriend true and unfollowing clears it', async () => {
    useProfileStore.setState({
      followStatusTargetId: 'target-1',
      followStatus: { isFollowing: false, isFollower: true, isMutualFriend: false, requestStatus: null },
      profile: { id: 'target-1', uid: 'target-1', followerCount: 5 },
    });

    const followSpy = jest.spyOn(userSvc, 'followUser').mockResolvedValue({ success: true, alreadyFollowing: false });
    const unfollowSpy = jest.spyOn(userSvc, 'unfollowUser').mockResolvedValue({ success: true });

    const followRes = await useProfileStore.getState().follow('viewer-1', 'target-1');
    expect(followRes.success).toBe(true);
    expect(useProfileStore.getState().followStatus.isFollowing).toBe(true);
    expect(useProfileStore.getState().followStatus.isMutualFriend).toBe(true);
    expect(useProfileStore.getState().profile.followerCount).toBe(6);

    const unfollowRes = await useProfileStore.getState().unfollow('viewer-1', 'target-1');
    expect(unfollowRes.success).toBe(true);
    expect(useProfileStore.getState().followStatus.isFollowing).toBe(false);
    expect(useProfileStore.getState().followStatus.isMutualFriend).toBe(false);
    expect(useProfileStore.getState().profile.followerCount).toBe(5);

    expect(followSpy).toHaveBeenCalledWith('viewer-1', 'target-1');
    expect(unfollowSpy).toHaveBeenCalledWith('viewer-1', 'target-1');
  });

  test('cancelFollowRequest still calls service even when active followStatusTargetId is different (ConnectionsScreen)', async () => {
    useProfileStore.setState({
      followStatusTargetId: 'other-user',
      followStatus: { isFollowing: true, requestStatus: null },
    });
    const cancelSpy = jest.spyOn(userSvc, 'cancelFollowRequest').mockResolvedValue({ success: true });

    const res = await useProfileStore.getState().cancelFollowRequest('viewer-1', 'row-user');
    expect(res.success).toBe(true);
    expect(cancelSpy).toHaveBeenCalledWith('viewer-1', 'row-user');
    // Unrelated profile target state remains intact
    expect(useProfileStore.getState().followStatusTargetId).toBe('other-user');
    expect(useProfileStore.getState().followStatus.isFollowing).toBe(true);
  });

  test('failed follow returns success: false and rolls back optimistic count/status', async () => {
    useProfileStore.setState({
      followStatusTargetId: 'target-2',
      followStatus: { isFollowing: false, isFollower: true, isMutualFriend: false, requestStatus: null },
      profile: { id: 'target-2', uid: 'target-2', followerCount: 12 },
    });
    jest.spyOn(userSvc, 'followUser').mockRejectedValue(new Error('permission-denied'));

    const res = await useProfileStore.getState().follow('viewer-1', 'target-2');
    expect(res.success).toBe(false);
    expect(useProfileStore.getState().followStatus.isFollowing).toBe(false);
    expect(useProfileStore.getState().followStatus.isMutualFriend).toBe(false);
    expect(useProfileStore.getState().profile.followerCount).toBe(12);
  });
});

describe('cross-user safety edge permission guards', () => {
  let userSvc;
  let msgSvc;

  beforeEach(() => {
    userSvc = getUserService();
    userSvc.initialized = true;
    userSvc.firestore = {};
    userSvc.auth = { currentUser: { uid: 'viewer-a' } };
    userSvc.cache.clear();

    msgSvc = getMessagingService();
    msgSvc.initialized = true;
    msgSvc.firestore = {};
    msgSvc.auth = { currentUser: { uid: 'viewer-a' } };
    msgSvc.blockCache.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    userSvc.auth = null;
    userSvc.cache.clear();
    msgSvc.auth = null;
    msgSvc.blockCache.clear();
    socialGraphService.auth = null;
    socialGraphService.edgeCache.clear();
    socialGraphService.inflight.clear();
  });

  test('_assertNotBlocked checks only viewer perspective via getBlockStatus and handles both block directions', async () => {
    const relSpy = jest.spyOn(socialGraphService, 'getBlockStatus')
      .mockResolvedValueOnce({ isBlocking: false, isBlockedBy: false })
      .mockResolvedValueOnce({ isBlocking: true, isBlockedBy: false })
      .mockResolvedValueOnce({ isBlocking: false, isBlockedBy: true });

    await expect(userSvc._assertNotBlocked('viewer-a', 'target-b')).resolves.toBeUndefined();
    await expect(userSvc._assertNotBlocked('viewer-a', 'target-b')).rejects.toThrow('You have blocked this user');
    await expect(userSvc._assertNotBlocked('viewer-a', 'target-b')).rejects.toThrow('Blocked by user');

    expect(relSpy).toHaveBeenCalledTimes(3);
    for (const call of relSpy.mock.calls) {
      expect(call).toEqual(['viewer-a', 'target-b']);
    }
  });

  test('userService.isBlocked and messagesService.isBlocked switch to viewer perspective for reverse-direction checks', async () => {
    const relSpy = jest.spyOn(socialGraphService, 'getRelationship')
      .mockResolvedValue({ isBlocking: false, isBlockedBy: true });

    const userBlocked = await userSvc.isBlocked('target-b', 'viewer-a');
    expect(userBlocked).toEqual({ success: true, blocked: true });

    const msgBlocked = await msgSvc.isBlocked('target-b', 'viewer-a');
    expect(msgBlocked).toBe(true);

    expect(relSpy).toHaveBeenNthCalledWith(1, 'viewer-a', 'target-b');
    expect(relSpy).toHaveBeenNthCalledWith(2, 'viewer-a', 'target-b');
  });

  test('unmuteUser and unrestrictUser short-circuit cleanly when no active edge exists', async () => {
    const relSpy = jest.spyOn(socialGraphService, 'getRelationship')
      .mockResolvedValue({ isMuted: false, isRestricted: false });

    await expect(userSvc.unmuteUser('viewer-a', 'target-b')).resolves.toEqual({
      success: true,
      alreadyUnmuted: true,
    });
    await expect(userSvc.unrestrictUser('viewer-a', 'target-b')).resolves.toEqual({
      success: true,
      alreadyUnrestricted: true,
    });
    expect(relSpy).toHaveBeenCalledTimes(2);
  });

  test('socialGraphService.getRelationship skips actor-only private collections when auth uid !== viewerId', async () => {
    socialGraphService.initialized = true;
    socialGraphService.firestore = {};
    socialGraphService.auth = { currentUser: { uid: 'viewer-a' } };
    socialGraphService.edgeCache.clear();
    socialGraphService.inflight.clear();

    const queriedCollections = [];
    jest.spyOn(socialGraphService, '_actorScopedIds').mockImplementation(async (_actor, _targets, spec) => {
      queriedCollections.push(spec.collection);
      return new Set();
    });

    const edge = await socialGraphService.getRelationship('other-b', 'viewer-a');
    expect(edge).toMatchObject({ isMuted: false, isRestricted: false, requestStatus: null });
    expect(queriedCollections).toEqual(['follows', 'follows', 'blocks', 'blocks']);
  });
});

describe('mediaDownload & videoService download resolution', () => {
  const originalFetch = global.fetch;
  const originalCreateObjectURL = global.URL.createObjectURL;
  const originalRevokeObjectURL = global.URL.revokeObjectURL;

  afterEach(() => {
    global.fetch = originalFetch;
    global.URL.createObjectURL = originalCreateObjectURL;
    global.URL.revokeObjectURL = originalRevokeObjectURL;
    jest.restoreAllMocks();
  });

  test('sanitizeDownloadFilename and isHlsPlaylistUrl behave accurately', () => {
    expect(sanitizeDownloadFilename('My Cool Spark!!', 'mp4')).toBe('My_Cool_Spark.mp4');
    expect(isHlsPlaylistUrl('https://stream.mux.com/abc.m3u8?token=xyz')).toBe(true);
    expect(isHlsPlaylistUrl('https://stream.mux.com/abc/high.mp4?download=1')).toBe(false);
  });

  test('downloadMediaFile rejects HLS .m3u8 URLs and saves MP4 blobs cleanly', async () => {
    await expect(downloadMediaFile('https://stream.mux.com/abc.m3u8', 'clip.mp4')).rejects.toThrow(/MP4/i);

    const mockBlob = new Blob(['mp4data'], { type: 'video/mp4' });
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'video/mp4' },
      blob: async () => mockBlob,
    });
    global.URL.createObjectURL = jest.fn(() => 'blob:mock-mp4');
    global.URL.revokeObjectURL = jest.fn();

    const clickSpy = jest.fn();
    const origCreateElement = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation((tag) => {
      const el = origCreateElement(tag);
      if (tag === 'a') {
        el.click = clickSpy;
      }
      return el;
    });

    const res = await downloadMediaFile('https://stream.mux.com/abc/high.mp4?download=clip.mp4', 'Summer Clip.mp4');
    expect(res.success).toBe(true);
    expect(res.method).toBe('blob');
    expect(res.filename).toBe('Summer_Clip.mp4');
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  test('videoService.getWatermarkedDownloadUrl refuses non-owners when allowDownload is false and requests MP4 download URL', async () => {
    const videoSvc = getVideoService();
    videoSvc.initialized = true;
    videoSvc.auth = { currentUser: { uid: 'viewer-1' } };
    videoSvc.fns = {
      getMuxPlaybackUrl: jest.fn().mockResolvedValue({
        data: { url: 'https://stream.mux.com/pb1/high.mp4?download=spark.mp4', watermarked: false },
      }),
    };

    const getVideoSpy = jest.spyOn(videoSvc, 'getVideo').mockResolvedValueOnce({
      success: true,
      video: { id: 'v1', authorId: 'creator-1', allowDownload: false, muxPlaybackId: 'pb1' },
    });
    await expect(videoSvc.getWatermarkedDownloadUrl('v1')).rejects.toThrow(/disabled downloads/i);

    getVideoSpy.mockResolvedValueOnce({
      success: true,
      video: {
        id: 'v1',
        authorId: 'creator-1',
        allowDownload: true,
        muxPlaybackId: 'pb1',
        signedUrl: 'https://stream.mux.com/pb1.m3u8?token=hls',
      },
    });
    const dl = await videoSvc.getWatermarkedDownloadUrl('v1');
    expect(dl.url).toBe('https://stream.mux.com/pb1/high.mp4?download=spark.mp4');
    expect(videoSvc.fns.getMuxPlaybackUrl).toHaveBeenCalledWith(expect.objectContaining({
      playbackId: 'pb1',
      watermarked: true,
      download: true,
    }));
  });
});
