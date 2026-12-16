// src/__tests__/platformAdsDbEditorsPass.test.js
import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const { adMobService, setRemoteAdConfigOverrides } = await import('../services/adMobService.js');
const { getStoryService } = await import('../services/storyService.js');
const feedServiceModule = await import('../services/feedService.js');
const feedService = feedServiceModule.getFeedService();

describe('Platform Ads, Firestore Read Optimization, and Editor Hardening Pass', () => {
  beforeEach(() => {
    setRemoteAdConfigOverrides({}, { notify: false });
    adMobService._remoteConfigSynced = false;
    adMobService._syncedForUid = undefined;
    adMobService._firebaseSyncPromise = null;
  });

  afterEach(() => {
    setRemoteAdConfigOverrides({}, { notify: false });
  });

  test('adMobService notifies subscribers when remote ad config overrides change', () => {
    const listener = jest.fn();
    const unsubscribe = adMobService.subscribeConfigChange(listener);

    setRemoteAdConfigOverrides({
      adSenseClientId: 'ca-pub-123456',
      adSenseSlotFeed: '999000111',
    });
    expect(listener).toHaveBeenCalledTimes(1);

    // Identical payload does not double-notify
    setRemoteAdConfigOverrides({
      adSenseClientId: 'ca-pub-123456',
      adSenseSlotFeed: '999000111',
    });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    setRemoteAdConfigOverrides({
      adSenseClientId: 'ca-pub-654321',
      adSenseSlotFeed: '222333444',
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('storyService _validateStory accepts queued Vibes carrying uploadedMedia.url and getStoriesFeed dedupes concurrent requests', async () => {
    const storySvc = getStoryService();

    const validQueued = storySvc._validateStory({
      type: 'image',
      uploadedMedia: { url: 'https://cdn.example.com/vibe.jpg' },
      visibility: 'public',
    });
    expect(validQueued.valid).toBe(true);

    const invalidEmptyMedia = storySvc._validateStory({
      type: 'video',
      visibility: 'public',
    });
    expect(invalidEmptyMedia.valid).toBe(false);

    // Verify concurrent first-page getStoriesFeed deduplication
    storySvc.initialized = true;
    storySvc.auth = { currentUser: { uid: 'viewer_dedupe' } };
    storySvc.feedCache.clear();
    storySvc._inflightRequests.clear();

    let hiddenCalls = 0;
    const gate = new Promise((resolve) => setTimeout(resolve, 25));
    const origHidden = storySvc._getHiddenAuthors.bind(storySvc);
    const origFetchBatch = storySvc._fetchStoriesBatch.bind(storySvc);
    const origPub = storySvc._fetchPublicVibesPage.bind(storySvc);
    const origPeer = storySvc._fetchPeerAudienceVibesFallback.bind(storySvc);
    const origUserStories = storySvc.getUserStories.bind(storySvc);
    const origScoring = storySvc._applyFeedScoring.bind(storySvc);
    const origAds = storySvc._insertSponsoredStories.bind(storySvc);
    const origSeen = storySvc._getSeenStatus.bind(storySvc);

    storySvc.fs = {
      collection: () => ({}),
      query: () => ({}),
      orderBy: () => ({}),
      limit: () => ({}),
      getDocs: async () => ({ docs: [] }),
    };
    storySvc._getHiddenAuthors = async () => {
      hiddenCalls += 1;
      await gate;
      return new Set();
    };
    storySvc._fetchPublicVibesPage = async () => ({ stories: [], nextCursor: null, hasMore: false });
    storySvc._fetchPeerAudienceVibesFallback = async () => [];
    storySvc.getUserStories = async () => [];
    storySvc._fetchStoriesBatch = async () => [];
    storySvc._applyFeedScoring = async (list) => list;
    storySvc._insertSponsoredStories = async (list) => list;
    storySvc._getSeenStatus = async () => ({});

    try {
      const [r1, r2] = await Promise.all([
        storySvc.getStoriesFeed('viewer_dedupe', { limit: 12 }),
        storySvc.getStoriesFeed('viewer_dedupe', { limit: 12 }),
      ]);
      expect(r1.success).toBe(true);
      expect(r2.success).toBe(true);
      expect(hiddenCalls).toBe(1);
    } finally {
      storySvc._getHiddenAuthors = origHidden;
      storySvc._fetchStoriesBatch = origFetchBatch;
      storySvc._fetchPublicVibesPage = origPub;
      storySvc._fetchPeerAudienceVibesFallback = origPeer;
      storySvc.getUserStories = origUserStories;
      storySvc._applyFeedScoring = origScoring;
      storySvc._insertSponsoredStories = origAds;
      storySvc._getSeenStatus = origSeen;
    }
  });

  test('feedService caches absent user_preferences doc to avoid repeated Firestore getDoc reads', async () => {
    feedService.userPreferences.clear();
    feedService.offlineMode = false;
    const getDocMock = jest.fn().mockResolvedValue({ exists: () => false, data: () => ({}) });
    const origMethods = feedService.firestoreMethods;
    feedService.firestoreMethods = {
      doc: (_db, ...segs) => ({ path: segs.join('/') }),
      getDoc: getDocMock,
    };

    try {
      const first = await feedService._getUserPreferencesCached('missing_pref_uid');
      const second = await feedService._getUserPreferencesCached('missing_pref_uid');
      expect(first).toEqual({});
      expect(second).toEqual({});
      expect(getDocMock).toHaveBeenCalledTimes(1);
    } finally {
      feedService.firestoreMethods = origMethods;
      feedService.userPreferences.clear();
    }
  });

  test('searchService maintains bounded profileInfoCache and skips callableHitMap UIDs', () => {
    const searchSrc = read('src/services/searchService.js');
    expect(searchSrc).toContain('this.profileInfoCache = new Map()');
    expect(searchSrc).toContain('if (callableHitMap.has(d.id)) continue');
  });

  test('editors enforce touch targets, draft handoff preservation, and static styling safety', () => {
    const videoEditorSrc = read('src/components/Videos/VideoEditor.jsx');
    expect(videoEditorSrc).toContain('pointer-events-none');
    expect(videoEditorSrc).toContain('-0.5s');
    expect(videoEditorSrc).toContain('+0.5s');
    expect(videoEditorSrc).toContain('min={nowLocalMin}');

    const createLinkSrc = read('src/screens/CreatePost/CreateLink.jsx');
    expect(createLinkSrc).toContain('thumbError');
    expect(createLinkSrc).toContain('scrapeNotice');

    const audioEditorSrc = read('src/screens/AudioEditor/AudioEditorScreen.jsx');
    expect(audioEditorSrc).toContain('tracksRef.current');
    expect(audioEditorSrc).toContain('tempCtx.close()');

    const createPostSrc = read('src/screens/CreatePost.jsx');
    expect(createPostSrc).toContain('else if (navState.audioFile)');

    const createCommunitySrc = read('src/screens/Community/CreateCommunityScreen.jsx');
    expect(createCommunitySrc).toContain('reader.onerror');
    expect(createCommunitySrc).toContain("borderColor: 'border-emerald-500'");
    expect(createCommunitySrc).toContain('if (!validateStep(1) || !validateStep(2))');

    const createEventSrc = read('src/screens/Event/CreateEventScreen.jsx');
    expect(createEventSrc).toContain('reader.onerror');
    expect(createEventSrc).toContain("e.target.value = ''");

    const createStorySrc = read('src/screens/CreateStory.jsx');
    expect(createStorySrc).toContain('autoDrainedQueueRef');
    expect(createStorySrc).toContain('storySvc.retryPendingUploads');
  });
});
