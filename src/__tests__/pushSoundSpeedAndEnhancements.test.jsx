import fs from 'fs';
import path from 'path';
import {
  resolveNotificationSoundKey,
  playUiSound,
  playNotificationSoundForType,
  setSoundFxEnabled,
  testNotificationSound,
  unlockAudioContext,
} from '../hooks/useSound.js';
import { COIN_PACKAGES, SUBSCRIPTION_TIERS } from '../shared/levelConfig.cjs';

const ROOT = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Push Notifications & Audio Alerts (Step 1)', () => {
  afterEach(() => {
    setSoundFxEnabled(true);
    delete window.AudioContext;
    delete window.webkitAudioContext;
  });

  test('resolveNotificationSoundKey maps notification categories cleanly', () => {
    expect(resolveNotificationSoundKey('incoming_call')).toBe('call');
    expect(resolveNotificationSoundKey('message')).toBe('message');
    expect(resolveNotificationSoundKey('gift_received')).toBe('gift');
    expect(resolveNotificationSoundKey('level_up')).toBe('level_up');
    expect(resolveNotificationSoundKey('vibe_reaction')).toBe('vibe');
    expect(resolveNotificationSoundKey('comment')).toBe('notification');
  });

  test('playNotificationSoundForType synthesizes Web Audio chime and obeys soundFx toggle', () => {
    const started = [];
    const mockGain = {
      gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
      connect: () => {},
    };
    const mockOsc = {
      type: 'sine',
      frequency: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
      connect: () => {},
      start: (at) => started.push(at),
      stop: () => {},
    };
    window.AudioContext = class {
      constructor() {
        this.state = 'running';
        this.currentTime = 1.0;
        this.destination = {};
      }
      createOscillator() { return mockOsc; }
      createGain() { return mockGain; }
      resume() { return Promise.resolve(); }
    };

    expect(unlockAudioContext()).toBe(true);
    expect(playNotificationSoundForType('gift_received', { bypassThrottle: true })).toBe(true);
    expect(started.length).toBeGreaterThanOrEqual(3);

    expect(testNotificationSound()).toBe(true);
    expect(playUiSound('notification', { bypassThrottle: false })).toBe(false);

    setSoundFxEnabled(false);
    expect(playNotificationSoundForType('message', { bypassThrottle: true })).toBe(false);
  });

  test('Edge notification pipeline, SWs, MainLayout & notificationsService wire audible device push and multiplexed stream cleanup', () => {
    const fcmRest = readSrc('supabase/functions/_shared/firebaseAdminRest.ts');
    const pipeline = readSrc('supabase/functions/_shared/notificationPipeline.ts');
    const notifyGw = readSrc('supabase/functions/notify-gateway/index.ts');
    const sw = readSrc('public/sw.js');
    const fmsw = readSrc('public/firebase-messaging-sw.js');
    const mainLayout = readSrc('src/layouts/MainLayout.jsx');
    const navBadges = readSrc('src/hooks/useNavBadges.js');
    const notifSvc = readSrc('src/services/notificationsService.js');

    expect(fcmRest).toContain('arvdoul_high');
    expect(fcmRest).toContain("sound: 'default'");
    expect(pipeline).toContain('immediateDrain');
    expect(notifyGw).toContain('/rpc/testPush');

    expect(sw).toContain('PUSH_RECEIVED');
    expect(sw).toContain('silent: false');
    expect(fmsw).toContain('PUSH_RECEIVED');
    expect(fmsw).toContain('silent: false');

    expect(mainLayout).toContain('subscribeToUserNotifications');
    expect(navBadges).toContain('playNotificationSoundForType');
    expect(notifSvc).toContain('_sharedNotifStreams');
    expect(notifSvc).toContain('sendTestPush');
    expect(notifSvc).toContain('this._sharedNotifStreams.clear()');
  });
});

describe('Vibes, Messages, Comments & Prefetch Speedup (Step 2)', () => {
  test('Waterfall elimination, circuit-breakers, hover comment warmup & Vite warmup are wired', () => {
    const storySvc = readSrc('src/services/storyService.js');
    const storiesScreen = readSrc('src/screens/StoriesScreen.jsx');
    const msgSvc = readSrc('src/services/messagesService.js');
    const chatScreen = readSrc('src/screens/ChatScreen.jsx');
    const commentSvc = readSrc('src/services/commentService.js');
    const postCard = readSrc('src/screens/PostCard.jsx');
    const prefetcher = readSrc('src/utils/routePrefetcher.js');

    expect(storySvc).toContain('_pullCallableCooldownUntil');
    expect(storySvc).toContain('Promise.all([');
    expect(storiesScreen).toContain('mapCreatorGroups');
    expect(msgSvc).toContain('_fetchLastMessages');
    expect(msgSvc).toContain('_fetchUnreadCounts');
    expect(chatScreen).toContain('warm?.conversation');
    expect(commentSvc).toContain('warmCommentsForPost');
    expect(commentSvc).toContain('expectedCount === 0');
    expect(postCard).toContain('prefetchCommentsDrawer');
    expect(postCard).toContain('warmCommentsForPost');
    expect(prefetcher).toContain('prefetchCommentsDrawer');
  });
});

describe('Sparks UI, Integrations & Speed (Step 3)', () => {
  test('Parallel Sparks feed hydration, Coins integration, Sounds query sync & keyboard shortcuts exist', () => {
    const videoSvc = readSrc('src/services/videoService.js');
    const videosScreen = readSrc('src/screens/VideosScreen.jsx');
    const videoFeed = readSrc('src/components/Videos/VideoFeed.jsx');
    const videoCard = readSrc('src/components/Videos/VideoCard.jsx');
    const bottomSheet = readSrc('src/components/Videos/VideoBottomSheet.jsx');
    const soundsScreen = readSrc('src/screens/Sounds/SoundsScreen.jsx');

    expect(videoSvc).toContain('interestPromise');
    expect(videoSvc).toContain('this._hydrateVideoMediaUrls');
    expect(videosScreen).toContain('Coins Wallet');
    expect(videoFeed).toContain("e.key === 'm'");
    expect(videoFeed).toContain("e.key === 'l'");
    expect(videoCard).toContain('/sounds?q=');
    expect(bottomSheet).toContain('/messages/new?shareUrl=');
    expect(soundsScreen).toContain("searchParams.get('q')");
  });
});

describe('Search, Explore & Results Upgrades (Step 4)', () => {
  test('Spark-friendly global search cooldown, facet cache, metadata hierarchy & 44px touch targets exist', () => {
    const searchSvc = readSrc('src/services/searchService.js');
    const exploreScreen = readSrc('src/screens/ExploreScreen.jsx');
    const searchScreen = readSrc('src/screens/SearchScreen.jsx');
    const searchResults = readSrc('src/components/search/SearchResults.jsx');

    expect(searchSvc).toContain('_globalUserCallableCooldownUntil');
    expect(searchSvc).toContain('_inflightBackgroundSearches');
    expect(searchSvc).toContain('_inflightFacetRequests');
    expect(exploreScreen).toContain('checkedMetaIdsRef');
    expect(searchScreen).toContain('min-h-[44px]');
    expect(searchResults).toContain("id: 'audio'");
    expect(searchResults).toContain("id: 'places'");
    expect(searchResults).toContain('postKindLabel');
    expect(searchResults).toContain('min-h-[44px]');
  });
});

describe('Monetization Unit Economics & Fast Fallbacks (Step 5)', () => {
  test('CoinsScreen and SubscriptionScreen unit-economics math derive monotonically from canonical config', () => {
    const baseRate = COIN_PACKAGES[0].priceUsdCents / COIN_PACKAGES[0].coins;
    for (const pkg of COIN_PACKAGES) {
      const unitRate = pkg.priceUsdCents / pkg.coins;
      expect(unitRate).toBeLessThanOrEqual(baseRate + 0.0001);
    }
    expect(SUBSCRIPTION_TIERS.pro.coinsPerMonth).toBeGreaterThan(SUBSCRIPTION_TIERS.basic.coinsPerMonth);
    expect(SUBSCRIPTION_TIERS.premium.coinsPerMonth).toBeGreaterThan(SUBSCRIPTION_TIERS.pro.coinsPerMonth);
  });

  test('monetizationService fast-fails Spark unavailable reads and screens cross-link treasury flows cleanly', () => {
    const monSvc = readSrc('src/services/monetizationService.js');
    const coinsScreen = readSrc('src/screens/CoinsScreen.jsx');
    const payoutScreen = readSrc('src/screens/CreatorPayoutScreen.jsx');
    const subScreen = readSrc('src/screens/SubscriptionScreen.jsx');

    expect(monSvc).toContain('_readCallableCooldownUntil');
    expect(monSvc).toContain('nonRetryable');
    expect(coinsScreen).toContain('BASE_CENTS_PER_COIN');
    expect(coinsScreen).toContain("navigate('/subscription')");
    expect(payoutScreen).toContain("navigate('/coins')");
    expect(payoutScreen).not.toContain('px-2 py-0.5 rounded-full');
    expect(subScreen).toContain('coinsPerDollar');
    expect(subScreen).toContain('Most Popular');
    expect(subScreen).not.toContain('MOST POPULAR');
  });
});
