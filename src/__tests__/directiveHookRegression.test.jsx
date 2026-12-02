/**
 * Hook-level regression tests for:
 * - useSearch: requestSeq + AbortController race cancellation and cached trending skip
 * - useHlsVideo: primitive-field dependencies prevent playback teardown/re-resolve on unrelated counter updates
 *
 * @jest-environment jsdom
 */

import React from 'react';
import { render, act } from '@testing-library/react';

const mockSearch = jest.fn();
const mockGetTrending = jest.fn(async () => ({ success: true, trending: { hashtags: ['#one'], creators: [] } }));
const mockGetMuxPlaybackUrl = jest.fn(async () => ({
  url: 'https://cdn.example.com/video.m3u8',
  thumbnailUrl: 'https://cdn.example.com/thumb.jpg',
}));

jest.mock('../services/searchService', () => ({
  __esModule: true,
  default: {
    search: (...args) => mockSearch(...args),
    getTrending: (...args) => mockGetTrending(...args),
    getSuggestions: jest.fn(async () => ({ success: true, suggestions: [] })),
    trackSearchAnalytics: jest.fn(async () => {}),
  },
}));

jest.mock('../services/videoService.js', () => ({
  __esModule: true,
  default: {
    getMuxPlaybackUrl: (...args) => mockGetMuxPlaybackUrl(...args),
  },
}));

// The hooks under test are `.js` modules, so they resolve their services through
// the ESM registry; the CJS `jest.mock` calls above never reach them (verified:
// the hooks called the real service and the spies recorded zero calls).
const mockGetFacetValues = jest.fn(async () => ({ success: true, facetValues: ['#one'] }));

const mockSearchServiceFactory = () => ({
  __esModule: true,
  default: {
    search: (...args) => mockSearch(...args),
    getTrending: (...args) => mockGetTrending(...args),
    getFacetValues: (...args) => mockGetFacetValues(...args),
    getSuggestions: jest.fn(async () => ({ success: true, suggestions: [] })),
    trackSearchAnalytics: jest.fn(async () => {}),
  },
});
const mockVideoServiceFactory = () => ({
  __esModule: true,
  default: {
    getMuxPlaybackUrl: (...args) => mockGetMuxPlaybackUrl(...args),
  },
});
jest.mock('../services/searchService', () => mockSearchServiceFactory());
jest.unstable_mockModule('../services/searchService', () => mockSearchServiceFactory());
jest.unstable_mockModule('../services/videoService.js', () => mockVideoServiceFactory());

let useSearchStore;
let useSearch;
let useHlsVideo;
beforeAll(async () => {
  ({ useSearchStore } = await import('../store/searchStore.js'));
  ({ useSearch } = await import('../hooks/useSearch.js'));
  ({ useHlsVideo } = await import('../hooks/useHlsVideo.js'));
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('useSearch race cancellation and trending cache skip', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useSearchStore.getState().reset();
  });

  test('cancels stale concurrent search response and skips duplicate trending fetch when cached', async () => {
    useSearchStore.setState({
      trending: { hashtags: ['#cached'], creators: [] },
    });

    let resolveSlow;
    mockSearch
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve; }))
      .mockImplementationOnce(async () => ({
        success: true,
        items: [{ id: 'fresh-hit' }],
        hasMore: false,
        nextCursor: null,
      }));

    let api;
    function Harness() {
      api = useSearch();
      return null;
    }

    render(<Harness />);
    await flush();

    // Cached trending already populated -> no redundant getTrending call on mount.
    expect(mockGetTrending).not.toHaveBeenCalled();

    let firstSearch;
    let secondSearch;
    await act(async () => {
      firstSearch = api.search('alpha');
      secondSearch = api.search('beta');
      await secondSearch;
      resolveSlow({
        success: true,
        items: [{ id: 'stale-hit' }],
        hasMore: true,
        nextCursor: '1',
      });
      await firstSearch;
    });

    expect(useSearchStore.getState().results.map((r) => r.id)).toEqual(['fresh-hit']);
    expect(mockSearch.mock.calls[0][1].signal.aborted).toBe(true);
  });
});

describe('useHlsVideo primitive dependency stability', () => {
  beforeEach(() => {
    mockGetMuxPlaybackUrl.mockClear();
  });

  test('does not re-run resolvePlaybackSource when video object identity changes on unrelated fields', async () => {
    function VideoHarness({ video }) {
      const videoRef = React.useRef(null);
      useHlsVideo({ videoRef, video, enabled: true });
      return <video ref={videoRef} />;
    }

    const baseVideo = {
      id: 'v-signed-1',
      canonicalPostId: 'p-signed-1',
      muxPlaybackId: 'pb-signed-1',
      playbackPolicy: 'signed',
      thumbnailUrl: 'https://cdn.example.com/thumb.jpg',
      likes: 10,
      isLiked: false,
    };

    const { rerender, unmount } = render(<VideoHarness video={baseVideo} />);
    await flush();
    expect(mockGetMuxPlaybackUrl).toHaveBeenCalledTimes(1);

    // Trigger rerender with new object reference (simulating like/save toggle)
    rerender(<VideoHarness video={{ ...baseVideo, likes: 11, isLiked: true }} />);
    await flush();

    // Playback identity did not change, so signed URL resolution does not re-run
    expect(mockGetMuxPlaybackUrl).toHaveBeenCalledTimes(1);
    unmount();
  });
});
