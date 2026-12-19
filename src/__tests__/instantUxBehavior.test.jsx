/**
 * src/__tests__/instantUxBehavior.test.jsx
 *
 * Behavioral verification for:
 * 1. FollowButton non-blocking optimistic labels + aria-busy when loading={true}
 * 2. VideoCard default unmuted playback + per-card NotAllowedError muted retry
 * 3. postMediaPipeline ref-counted blob retention & optimistic Post/Vibe stores
 * 4. buildOptimisticPostPayload synchronous optimistic payload generation
 */

import { render, screen, fireEvent, act } from '@testing-library/react';
import FollowButton from '../components/profile/FollowButton.jsx';
import VideoCard from '../screens/PostCard/VideoCard.jsx';
import {
  retainMediaPreviewUrls,
  releaseMediaPreviewUrls,
  isMediaPreviewUrlRetained,
  retainInFlightMediaUploads,
  releaseInFlightMediaUploads,
  isMediaUploadRetained,
  enqueueOptimisticPostRecord,
  updateOptimisticPostRecord,
  removeOptimisticPostRecord,
  getPendingOptimisticPosts,
  enqueueOptimisticVibeRecord,
  updateOptimisticVibeRecord,
  removeOptimisticVibeRecord,
  getPendingOptimisticVibes,
} from '../screens/CreatePost/postMediaPipeline.js';
import { buildOptimisticPostPayload } from '../screens/CreatePost/postPublishPipeline.js';

jest.mock('uuid', () => ({
  v4: () => 'test-uuid-v4',
}));

jest.mock('../lib/utils', () => ({
  cn: (...args) => args.filter(Boolean).join(' '),
}));

jest.mock('../hooks/useHlsVideo.js', () => ({
  useHlsVideo: () => ({
    isBuffering: false,
    error: null,
    qualityLevels: [],
    currentLevel: -1,
    setQualityLevel: jest.fn(),
    thumbnailUrl: null,
    refreshPlaybackUrl: jest.fn(),
  }),
}));

jest.mock('../services/levelSystemService', () => ({
  __esModule: true,
  default: {
    awardExperience: jest.fn(async () => ({})),
  },
}));

describe('FollowButton non-blocking optimistic UX', () => {
  test('keeps optimistic label visible with aria-busy when loading={true} and coalesces duplicate clicks', () => {
    const onUnfollow = jest.fn();
    const onFollow = jest.fn();
    const onCancelRequest = jest.fn();

    const { rerender } = render(
      <FollowButton isFollowing={true} loading={true} onUnfollow={onUnfollow} />
    );
    const followingBtn = screen.getByRole('button', { name: 'Following - Click to unfollow' });
    expect(followingBtn).toHaveTextContent('Following');
    expect(followingBtn).toHaveAttribute('aria-busy', 'true');
    expect(followingBtn).not.toBeDisabled();
    fireEvent.click(followingBtn);
    expect(onUnfollow).not.toHaveBeenCalled();

    rerender(
      <FollowButton isFollowing={false} isFollower={true} loading={true} onFollow={onFollow} />
    );
    const followBackBtn = screen.getByRole('button', { name: 'Follow Back' });
    expect(followBackBtn).toHaveTextContent('Follow Back');
    expect(followBackBtn).toHaveAttribute('aria-busy', 'true');

    rerender(
      <FollowButton
        isFollowing={false}
        requested={true}
        loading={true}
        onCancelRequest={onCancelRequest}
      />
    );
    const requestedBtn = screen.getByRole('button', { name: 'Requested - Click to withdraw request' });
    expect(requestedBtn).toHaveTextContent('Requested');
    expect(requestedBtn).toHaveAttribute('aria-busy', 'true');
  });
});

describe('VideoCard default unmuted playback & per-card NotAllowedError fallback', () => {
  const OriginalIntersectionObserver = global.IntersectionObserver;

  afterEach(() => {
    global.IntersectionObserver = OriginalIntersectionObserver;
    jest.restoreAllMocks();
  });

  test('starts unmuted and retries only the blocked clip muted without locking global mute', async () => {
    const observers = [];
    global.IntersectionObserver = class MockIntersectionObserver {
      constructor(callback) {
        this.callback = callback;
        this.elements = [];
        observers.push(this);
      }
      observe(el) {
        this.elements.push(el);
      }
      disconnect() {}
      trigger(ratio = 0.9) {
        this.callback(this.elements.map((target) => ({ target, intersectionRatio: ratio })));
      }
    };

    const firstRender = render(
      <VideoCard postId="video_1" src="https://example.com/v1.mp4" />
    );
    const videoEl1 = firstRender.container.querySelector('video');
    expect(videoEl1).not.toBeNull();
    expect(videoEl1.muted).toBe(false);

    let callCount = 0;
    const playSpy = jest.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        const err = new Error('play() failed because user did not interact');
        err.name = 'NotAllowedError';
        return Promise.reject(err);
      }
      return Promise.resolve();
    });
    Object.defineProperty(videoEl1, 'play', { configurable: true, value: playSpy });
    Object.defineProperty(videoEl1, 'pause', { configurable: true, value: jest.fn() });
    Object.defineProperty(videoEl1, 'load', { configurable: true, value: jest.fn() });

    await act(async () => {
      observers[0].trigger(0.9);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(playSpy).toHaveBeenCalledTimes(2);
    expect(videoEl1.muted).toBe(true);

    // Subsequent VideoCard should still initialize unmuted globally
    const secondRender = render(
      <VideoCard postId="video_2" src="https://example.com/v2.mp4" />
    );
    const videoEl2 = secondRender.container.querySelector('video');
    expect(videoEl2.muted).toBe(false);
  });
});

describe('Retained media handoff & optimistic Post/Vibe stores', () => {
  const origRevoke = URL.revokeObjectURL;

  beforeEach(() => {
    URL.revokeObjectURL = jest.fn();
  });

  afterEach(() => {
    URL.revokeObjectURL = origRevoke;
  });

  test('ref-counts retained blob URLs and upload IDs across route transitions', () => {
    const blobUrl = 'blob:https://arvdoul.app/test-media-1';
    retainMediaPreviewUrls([blobUrl, blobUrl]);
    expect(isMediaPreviewUrlRetained(blobUrl)).toBe(true);

    releaseMediaPreviewUrls([blobUrl]);
    expect(isMediaPreviewUrlRetained(blobUrl)).toBe(true);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    releaseMediaPreviewUrls([blobUrl]);
    expect(isMediaPreviewUrlRetained(blobUrl)).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(blobUrl);

    retainInFlightMediaUploads(['upload_abc']);
    expect(isMediaUploadRetained('upload_abc')).toBe(true);
    releaseInFlightMediaUploads(['upload_abc']);
    expect(isMediaUploadRetained('upload_abc')).toBe(false);
  });

  test('tracks pending optimistic posts and vibes cleanly', () => {
    enqueueOptimisticPostRecord({ id: 'opt_post_1', content: 'Hello', _publishProgress: 10 });
    expect(getPendingOptimisticPosts().some((p) => p.id === 'opt_post_1')).toBe(true);

    updateOptimisticPostRecord('opt_post_1', { _publishProgress: 75 });
    expect(getPendingOptimisticPosts().find((p) => p.id === 'opt_post_1')?._publishProgress).toBe(75);

    removeOptimisticPostRecord('opt_post_1');
    expect(getPendingOptimisticPosts().some((p) => p.id === 'opt_post_1')).toBe(false);

    enqueueOptimisticVibeRecord({ id: 'opt_vibe_1', userId: 'u_vibe_1', _publishProgress: 15 });
    expect(getPendingOptimisticVibes('u_vibe_1')).toHaveLength(1);
    expect(getPendingOptimisticVibes('other_user')).toHaveLength(0);

    updateOptimisticVibeRecord('opt_vibe_1', { _publishStatus: 'failed' });
    expect(getPendingOptimisticVibes('u_vibe_1')[0]._publishStatus).toBe('failed');

    removeOptimisticVibeRecord('opt_vibe_1');
    expect(getPendingOptimisticVibes('u_vibe_1')).toHaveLength(0);
  });

  test('buildOptimisticPostPayload retains preview blobs & uploadIds and marks post optimistic', () => {
    const bundle = buildOptimisticPostPayload({
      current: {
        postType: 'image',
        content: 'Instant feed post #arvdoul',
        mediaItems: [
          {
            id: 'item_1',
            type: 'image',
            preview: 'blob:https://arvdoul.app/preview-1',
            uploadId: 'upl_1',
            width: 1080,
            height: 1350,
          },
        ],
        visibility: 'public',
      },
      userSnapshot: {
        uid: 'user_123',
        displayName: 'Ada Tester',
        username: 'adatester',
        photoURL: 'https://example.com/ada.jpg',
      },
      clientPostId: 'client_post_99',
    });

    expect(bundle.clientPostId).toBe('client_post_99');
    expect(bundle.post.id).toBe('client_post_99');
    expect(bundle.post.isOptimistic).toBe(true);
    expect(bundle.post._publishStatus).toBe('publishing');
    expect(bundle.post.mediaUrl).toBe('blob:https://arvdoul.app/preview-1');
    expect(bundle.retainedBlobUrls).toContain('blob:https://arvdoul.app/preview-1');
    expect(bundle.retainedUploadIds).toContain('item_1');
  });
});
