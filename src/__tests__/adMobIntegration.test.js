// src/__tests__/adMobIntegration.test.js
import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const ENV_KEYS = [
  'VITE_ADMOB_APP_ID',
  'VITE_ADMOB_APP_OPEN_ID',
  'VITE_ADMOB_BANNER_ID',
  'VITE_ADMOB_INTERSTITIAL_ID',
  'VITE_ADMOB_NATIVE_ID',
  'VITE_ADMOB_REWARDED_ID',
  'VITE_ADMOB_TESTING',
  'VITE_ADSENSE_CLIENT_ID',
  'VITE_ADSENSE_SLOT_FEED',
  'VITE_ADSENSE_SLOT_SEARCH',
  'VITE_ADSENSE_SLOT_COINS',
  'VITE_ADSENSE_SLOT_EXPLORE',
  'VITE_ADSENSE_SLOT_SPARKS',
];

const {
  adMobService,
  getAdNetworkConfig,
  setRemoteAdConfigOverrides,
} = await import('../services/adMobService.js');

const resetServiceInternals = () => {
  setRemoteAdConfigOverrides({});
  adMobService._initialized = false;
  adMobService._initPromise = null;
  adMobService._webScriptPromise = null;
  adMobService._firebaseSyncPromise = null;
  adMobService._registeredPlugin = null;
  adMobService._consentRequested = false;
  adMobService._bannerOwners = new Map();
  adMobService._activeBannerSignature = null;
  adMobService._interstitialPrepared = false;
  adMobService._rewardedPrepared = false;
};

describe('AdMob & Google Ads Integration', () => {
  const savedEnv = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    delete window.Capacitor;
    delete window.adsbygoogle;
    document.head.innerHTML = '';
    resetServiceInternals();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    delete window.Capacitor;
    delete window.adsbygoogle;
    document.head.innerHTML = '';
    resetServiceInternals();
  });

  test('reads complete AdMob and AdSense environment keys without demo fallbacks', () => {
    const emptyCfg = getAdNetworkConfig();
    expect(emptyCfg).toMatchObject({
      adMobAppId: '',
      appOpenId: '',
      bannerId: '',
      interstitialId: '',
      nativeAdId: '',
      rewardedId: '',
      testingMode: false,
      adSenseClientId: '',
    });
    expect(adMobService.isGoogleAdsConfigured('home')).toBe(false);

    process.env.VITE_ADMOB_APP_ID = 'ca-app-pub-111~222';
    process.env.VITE_ADMOB_APP_OPEN_ID = 'ca-app-pub-111/open';
    process.env.VITE_ADMOB_BANNER_ID = 'ca-app-pub-111/banner';
    process.env.VITE_ADMOB_NATIVE_ID = 'ca-app-pub-111/native';
    process.env.VITE_ADMOB_REWARDED_ID = 'ca-app-pub-111/rewarded';
    process.env.VITE_ADMOB_INTERSTITIAL_ID = 'ca-app-pub-111/inter';
    process.env.VITE_ADMOB_TESTING = 'true';

    expect(getAdNetworkConfig()).toMatchObject({
      adMobAppId: 'ca-app-pub-111~222',
      appOpenId: 'ca-app-pub-111/open',
      bannerId: 'ca-app-pub-111/banner',
      nativeAdId: 'ca-app-pub-111/native',
      rewardedId: 'ca-app-pub-111/rewarded',
      interstitialId: 'ca-app-pub-111/inter',
      testingMode: true,
    });
  });

  test('initializes native AdMob plugin, configures PG age rating, and executes UMP consent flow', async () => {
    const showConsentForm = jest.fn().mockResolvedValue({});
    const requestConsentInfo = jest.fn().mockResolvedValue({
      status: 'REQUIRED',
      isConsentFormAvailable: true,
    });
    const setRequestConfiguration = jest.fn().mockResolvedValue({});
    const initialize = jest.fn().mockResolvedValue({});

    window.Capacitor = {
      isNativePlatform: () => true,
      registerPlugin: () => ({
        initialize,
        setRequestConfiguration,
        requestConsentInfo,
        showConsentForm,
      }),
    };
    process.env.VITE_ADMOB_BANNER_ID = 'ca-app-pub-111/banner';
    process.env.VITE_ADMOB_APP_OPEN_ID = 'ca-app-pub-111/open';
    process.env.VITE_ADMOB_NATIVE_ID = 'ca-app-pub-111/native';
    process.env.VITE_ADMOB_TESTING = 'true';

    expect(adMobService.getCapabilities('home')).toMatchObject({
      nativePlugin: true,
      nativeConfigured: true,
      bannerSupported: true,
      nativeCardSupported: true,
      appOpenSupported: true,
      testingMode: true,
    });

    const ok = await adMobService.initialize();
    expect(ok).toBe(true);
    expect(initialize).toHaveBeenCalledWith({
      requestTrackingAuthorization: true,
      initializeForTesting: true,
    });
    expect(setRequestConfiguration).toHaveBeenCalledWith({
      maxAdContentRating: 'PG',
      tagForChildDirectedTreatment: false,
      tagForUnderAgeOfConsent: false,
    });
    expect(requestConsentInfo).toHaveBeenCalledWith({ debugGeography: 'EEA' });
    expect(showConsentForm).toHaveBeenCalledTimes(1);
  });

  test('coordinates singleton native banner ownership without tearing down overlapping mounts', async () => {
    const showBanner = jest.fn().mockResolvedValue({});
    const hideBanner = jest.fn().mockResolvedValue({});

    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        AdMob: {
          initialize: jest.fn().mockResolvedValue({}),
          showBanner,
          hideBanner,
        },
      },
    };
    process.env.VITE_ADMOB_BANNER_ID = 'ca-app-pub-111/banner';

    const first = await adMobService.acquireNativeBanner('feed_card_1', { margin: 56 });
    const second = await adMobService.acquireNativeBanner('coins_screen', { margin: 56 });

    expect(first.shown).toBe(true);
    expect(second.reused).toBe(true);
    expect(showBanner).toHaveBeenCalledTimes(1);

    await adMobService.releaseNativeBanner('feed_card_1');
    expect(hideBanner).not.toHaveBeenCalled();

    await adMobService.releaseNativeBanner('coins_screen');
    expect(hideBanner).toHaveBeenCalledTimes(1);
  });

  test('executes rewarded, interstitial, and app-open flows and cleans up native listeners', async () => {
    const removeFn = jest.fn().mockResolvedValue(undefined);
    const addListener = jest.fn().mockResolvedValue({ remove: removeFn });
    const prepareRewardVideoAd = jest.fn().mockResolvedValue(undefined);
    const showRewardVideoAd = jest.fn().mockResolvedValue({ type: 'ad_view', amount: 1 });
    const prepareInterstitial = jest.fn().mockResolvedValue(undefined);
    const showInterstitial = jest.fn().mockResolvedValue(undefined);
    const prepareAppOpenAd = jest.fn().mockResolvedValue(undefined);
    const showAppOpenAd = jest.fn().mockResolvedValue(undefined);

    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        AdMob: {
          initialize: jest.fn().mockResolvedValue({}),
          addListener,
          prepareRewardVideoAd,
          showRewardVideoAd,
          prepareInterstitial,
          showInterstitial,
          prepareAppOpenAd,
          showAppOpenAd,
        },
      },
    };
    process.env.VITE_ADMOB_REWARDED_ID = 'ca-app-pub-111/reward';
    process.env.VITE_ADMOB_INTERSTITIAL_ID = 'ca-app-pub-111/inter';
    process.env.VITE_ADMOB_APP_OPEN_ID = 'ca-app-pub-111/open';

    expect(await adMobService.prepareNativeRewardedAd()).toBe(true);
    const rewardRes = await adMobService.showNativeRewardedAd();
    expect(rewardRes).toMatchObject({ shown: true, rewarded: true });
    expect(prepareRewardVideoAd).toHaveBeenCalledTimes(1);
    expect(showRewardVideoAd).toHaveBeenCalledTimes(1);
    expect(removeFn).toHaveBeenCalledTimes(3);

    expect(await adMobService.prepareNativeInterstitial()).toBe(true);
    const interRes = await adMobService.showNativeInterstitial();
    expect(interRes).toMatchObject({ shown: true, adUnitId: 'ca-app-pub-111/inter' });
    expect(removeFn).toHaveBeenCalledTimes(5);

    const openRes = await adMobService.showNativeAppOpen();
    expect(openRes).toMatchObject({ shown: true, adUnitId: 'ca-app-pub-111/open' });
  });

  test('guards duplicate AdSense slot pushes and supports native descriptor selection', () => {
    process.env.VITE_ADSENSE_CLIENT_ID = 'ca-pub-999';
    process.env.VITE_ADSENSE_SLOT_FEED = '111222';
    process.env.VITE_ADSENSE_SLOT_COINS = '333444';

    expect(adMobService.getGoogleAdDescriptor('coins')).toMatchObject({
      configured: true,
      network: 'adsense',
      adClientId: 'ca-pub-999',
      adSlotId: '333444',
    });

    const ins = document.createElement('ins');
    expect(adMobService.pushAdSenseSlot(ins)).toBe(true);
    expect(window.adsbygoogle).toHaveLength(1);

    ins.setAttribute('data-adsbygoogle-status', 'done');
    expect(adMobService.pushAdSenseSlot(ins)).toBe(true);
    expect(window.adsbygoogle).toHaveLength(1);

    window.Capacitor = { isNativePlatform: () => true, Plugins: { AdMob: {} } };
    process.env.VITE_ADMOB_NATIVE_ID = 'ca-app-pub-111/native';
    process.env.VITE_ADMOB_BANNER_ID = 'ca-app-pub-111/banner';
    expect(adMobService.getGoogleAdDescriptor('home', { format: 'native' })).toMatchObject({
      configured: true,
      network: 'admob',
      adFormat: 'native',
      adUnitId: 'ca-app-pub-111/native',
    });
  });

  test('configures CSP ad domains, env placeholders, idle bootstrap, and UI safeguards', () => {
    const html = read('index.html');
    expect(html).toContain('securepubads.g.doubleclick.net');
    expect(html).toContain('tpc.googlesyndication.com');
    expect(html).toContain('fundingchoicesmessages.google.com');

    const envExample = read('.env.example');
    expect(envExample).toContain('VITE_ADMOB_APP_OPEN_ID=');
    expect(envExample).toContain('VITE_ADMOB_NATIVE_ID=');
    expect(envExample).toContain('VITE_ADMOB_TESTING=');

    const bootstrap = read('src/app/AppBootstrap.jsx');
    expect(bootstrap).toContain('adMobService');
    expect(bootstrap).toContain('isGoogleAdsConfigured');

    const cardSrc = read('src/components/Ads/SponsoredPostCard.jsx');
    expect(cardSrc).toContain('acquireNativeBanner');
    expect(cardSrc).toContain('releaseNativeBanner');
    expect(cardSrc).toContain('pushAdSenseSlot');
    expect(cardSrc).not.toContain('XP');

    const coinsSrc = read('src/screens/CoinsScreen.jsx');
    expect(coinsSrc).toContain('acquireNativeBanner');
    expect(coinsSrc).toContain('releaseNativeBanner');
    expect(coinsSrc).toContain('AdSlot');
    expect(coinsSrc).not.toContain('adsbygoogle');

    const fbSrc = read('src/firebase/firebase.js');
    expect(fbSrc).toContain('getRemoteConfigInstance');
    expect(fbSrc).toContain('getAnalyticsInstance');
    expect(fbSrc).toContain('logAnalyticsEvent');

    const mobSrc = read('src/services/adMobService.js');
    expect(mobSrc).toContain('syncFirebaseAdConfig');
    expect(mobSrc).toContain('_trackFirebaseAdEvent');
  });

  test('merges Firebase Remote Config / Firestore ad unit overrides cleanly when env vars are unset', () => {
    setRemoteAdConfigOverrides({
      adMobAppId: 'ca-app-pub-rc~999',
      rewardedId: 'ca-app-pub-rc/rewarded',
      adSenseClientId: 'ca-pub-rc777',
      adSenseSlotCoins: '888999',
      testingMode: 'true',
    });

    const cfg = getAdNetworkConfig();
    expect(cfg).toMatchObject({
      adMobAppId: 'ca-app-pub-rc~999',
      rewardedId: 'ca-app-pub-rc/rewarded',
      adSenseClientId: 'ca-pub-rc777',
      adSenseSlotCoins: '888999',
      testingMode: true,
    });
    expect(adMobService.isGoogleAdsConfigured('coins')).toBe(true);
  });
});
