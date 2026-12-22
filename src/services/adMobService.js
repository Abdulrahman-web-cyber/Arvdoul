// src/services/adMobService.js
// Unified AdMob (Capacitor Android/iOS native plugin) & Google AdSense Web bridge.
// Strictly config-driven via VITE_* env vars: no hardcoded demo publisher IDs,
// no synthetic creatives, and no client-side coin/XP minting.

import { logIgnored } from '../utils/logIgnored.js';
import { logger } from '../utils/Logger.js';
import { readAdSenseGovernanceConfig } from '../config/adsenseConfig.js';
import { resolveAdSenseState } from './adsenseEligibilityStateMachine.js';
import { adsenseLoaderService } from './adsenseLoaderService.js';
import { consentService } from './consentService.js';
import { featureFlagService } from './featureFlagService.js';

const isBrowser = typeof window !== 'undefined';

const isTestRuntime = () => typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
let _remoteAdConfigOverrides = {};
const _configChangeListeners = new Set();

function _notifyConfigChange() {
  for (const fn of Array.from(_configChangeListeners)) {
    try {
      fn();
    } catch (error) { logIgnored('src/services/adMobService.js:23')(error);
      // ignore subscriber errors
    }
  }
}

export function subscribeAdConfigChange(listener) {
  if (typeof listener !== 'function') return () => {};
  _configChangeListeners.add(listener);
  return () => {
    _configChangeListeners.delete(listener);
  };
}

export function setRemoteAdConfigOverrides(overrides = {}, { notify = true } = {}) {
  const next = overrides && typeof overrides === 'object' ? { ...overrides } : {};
  const changed = JSON.stringify(_remoteAdConfigOverrides) !== JSON.stringify(next);
  _remoteAdConfigOverrides = next;
  if (notify && changed) {
    _notifyConfigChange();
  }
}

export function getAdNetworkConfig() {
  try {
    const env = import.meta.env || {};
    const remote = _remoteAdConfigOverrides || {};
    const pick = (envKey, remoteKey) => String(env[envKey] || remote[remoteKey] || '').trim();
    const testingRaw = env.VITE_ADMOB_TESTING !== undefined ? env.VITE_ADMOB_TESTING : remote.testingMode;
    return {
      testing: pick('VITE_ADMOB_TESTING') === 'true',
      adMobAppId: pick('VITE_ADMOB_APP_ID', 'adMobAppId'),
      appOpenId: pick('VITE_ADMOB_APP_OPEN_ID', 'appOpenId'),
      bannerId: pick('VITE_ADMOB_BANNER_ID', 'bannerId'),
      interstitialId: pick('VITE_ADMOB_INTERSTITIAL_ID', 'interstitialId'),
      nativeAdId: pick('VITE_ADMOB_NATIVE_ID', 'nativeAdId'),
      rewardedId: pick('VITE_ADMOB_REWARDED_ID', 'rewardedId'),
      testingMode: String(testingRaw || '').trim().toLowerCase() === 'true',
      adSenseClientId: pick('VITE_ADSENSE_CLIENT_ID', 'adSenseClientId'),
      adSensePublisherId: pick('VITE_ADSENSE_PUBLISHER_ID', 'adSensePublisherId'),
      adSenseSiteStatus: pick('VITE_ADSENSE_SITE_STATUS', 'adSenseSiteStatus'),
      adSenseVerificationEnabled:
        (env.VITE_ADSENSE_VERIFICATION_ENABLED ?? env.VITE_ADSENSE_VERIFICATION_MODE ?? remote.adSenseVerificationEnabled ?? '') === 'true',
      adSenseAccountVerified: Boolean(remote.adSenseAccountVerified === true),
      adSenseSlotFeed: pick('VITE_ADSENSE_SLOT_FEED', 'adSenseSlotFeed'),
      adSenseSlotSearch: pick('VITE_ADSENSE_SLOT_SEARCH', 'adSenseSlotSearch'),
      adSenseSlotCoins: pick('VITE_ADSENSE_SLOT_COINS', 'adSenseSlotCoins'),
      adSenseSlotExplore: pick('VITE_ADSENSE_SLOT_EXPLORE', 'adSenseSlotExplore'),
      adSenseSlotSparks: pick('VITE_ADSENSE_SLOT_SPARKS', 'adSenseSlotSparks'),
    };
  } catch {
    return {
      adMobAppId: '',
      appOpenId: '',
      bannerId: '',
      interstitialId: '',
      nativeAdId: '',
      rewardedId: '',
      testingMode: false,
      adSenseClientId: '',
      adSenseSlotFeed: '',
      adSenseSlotSearch: '',
      adSenseSlotCoins: '',
      adSenseSlotExplore: '',
      adSenseSlotSparks: '',
    };
  }
}

class AdMobService {
  constructor() {
    this._initialized = false;
    this._initPromise = null;
    this._webScriptPromise = null;
    this._webScriptClientId = null;
    this._registeredPlugin = null;
    this._consentRequested = false;
    this._bannerOwners = new Map();
    this._activeBannerSignature = null;
    this._interstitialPrepared = false;
    this._rewardedPrepared = false;
    this._firebaseSyncPromise = null;
    this._remoteConfigSynced = false;
    this._syncedForUid = undefined;
    this._lastSyncFailedAt = 0;
  }

  isSyncInCooldown(cooldownMs = 60_000) {
    return this._lastSyncFailedAt > 0 && Date.now() - this._lastSyncFailedAt < cooldownMs;
  }

  subscribeConfigChange(listener) {
    return subscribeAdConfigChange(listener);
  }

  async syncFirebaseAdConfig({ force = false } = {}) {
    if (!isBrowser) return {};
    if (this._firebaseSyncPromise) return this._firebaseSyncPromise;

    let currentUid = null;
    try {
      const fb = await import('../firebase/firebase.js');
      const authInst = typeof fb.getAuthInstance === 'function' ? await fb.getAuthInstance().catch(() => null) : null;
      currentUid = authInst?.currentUser?.uid || null;
      if (!force && this._remoteConfigSynced && this._syncedForUid === currentUid) {
        return { ..._remoteAdConfigOverrides };
      }
      if (!force && this.isSyncInCooldown()) {
        return { ..._remoteAdConfigOverrides };
      }
    } catch {
      if (!force && this._remoteConfigSynced && this._syncedForUid === null) {
        return { ..._remoteAdConfigOverrides };
      }
    }

    this._firebaseSyncPromise = (async () => {
      const merged = {};
      try {
        const fb = await import('../firebase/firebase.js');
        if (typeof fb.getRemoteConfigInstance === 'function') {
          const rc = await fb.getRemoteConfigInstance().catch(() => null);
          if (rc) {
            const { getValue } = await import('firebase/remote-config');
            const rcKeys = [
              ['admob_app_id', 'adMobAppId'],
              ['admob_app_open_id', 'appOpenId'],
              ['admob_banner_id', 'bannerId'],
              ['admob_interstitial_id', 'interstitialId'],
              ['admob_native_id', 'nativeAdId'],
              ['admob_rewarded_id', 'rewardedId'],
              ['admob_testing', 'testingMode'],
              ['adsense_client_id', 'adSenseClientId'],
              ['adsense_slot_feed', 'adSenseSlotFeed'],
              ['adsense_slot_search', 'adSenseSlotSearch'],
              ['adsense_slot_coins', 'adSenseSlotCoins'],
              ['adsense_slot_explore', 'adSenseSlotExplore'],
              ['adsense_slot_sparks', 'adSenseSlotSparks'],
            ];
            for (const [rcKey, targetKey] of rcKeys) {
              const val = String(getValue(rc, rcKey)?.asString?.() || '').trim();
              if (val) merged[targetKey] = val;
            }
          }
        }

        const authInst = typeof fb.getAuthInstance === 'function' ? await fb.getAuthInstance().catch(() => null) : null;
        const resolvedUid = authInst?.currentUser?.uid || null;
        currentUid = resolvedUid;
        if (resolvedUid && typeof fb.getFirestoreInstance === 'function') {
          const firestore = await fb.getFirestoreInstance().catch(() => null);
          if (firestore) {
            const { doc, getDoc } = await import('firebase/firestore');
            const snap = await getDoc(doc(firestore, 'config', 'ads')).catch(() => null);
            if (snap?.exists?.()) {
              const data = snap.data() || {};
              const fields = [
                'adMobAppId', 'appOpenId', 'bannerId', 'interstitialId',
                'nativeAdId', 'rewardedId', 'testingMode', 'adSenseClientId',
                'adSensePublisherId', 'adSenseSiteStatus', 'adSenseVerificationEnabled',
                'adSenseAccountVerified',
                'adSenseSlotFeed', 'adSenseSlotSearch', 'adSenseSlotCoins',
                'adSenseSlotExplore', 'adSenseSlotSparks',
              ];
              for (const k of fields) {
                if (data[k] !== undefined && data[k] !== null && String(data[k]).trim() !== '') {
                  merged[k] = data[k];
                }
              }
            }
          }
        }
        this._remoteConfigSynced = true;
        this._syncedForUid = currentUid;
        this._lastSyncFailedAt = 0;
      } catch (err) {
        this._lastSyncFailedAt = Date.now();
        logger.debug('[AdMobService] Firebase ad config sync skipped:', err?.message);
      }

      if (Object.keys(merged).length > 0) {
        setRemoteAdConfigOverrides(merged);
      }
      return merged;
    })().finally(() => {
      this._firebaseSyncPromise = null;
    });

    return this._firebaseSyncPromise;
  }

  async _trackFirebaseAdEvent(eventName, params = {}) {
    if (!isBrowser || isTestRuntime()) return;
    try {
      const { logAnalyticsEvent } = await import('../firebase/firebase.js');
      await logAnalyticsEvent(eventName, {
        ...params,
        ad_platform: this._getNativePlugin() ? 'admob' : 'adsense',
      });
    } catch (error) { logIgnored('src/services/adMobService.js:222')(error);
      // Non-blocking telemetry
    }
  }

  _getNativePlugin() {
    if (!isBrowser) return null;
    const cap = window.Capacitor;
    if (!cap) return null;
    const isNative = typeof cap.isNativePlatform === 'function' ? cap.isNativePlatform() : false;
    if (!isNative) return null;
    const direct = cap.Plugins?.AdMob || cap.AdMob || null;
    if (direct) return direct;
    if (!this._registeredPlugin && typeof cap.registerPlugin === 'function') {
      try {
        this._registeredPlugin = cap.registerPlugin('AdMob') || null;
      } catch {
        this._registeredPlugin = null;
      }
    }
    return this._registeredPlugin;
  }

  isNativeAdMobConfigured() {
    const cfg = getAdNetworkConfig();
    return Boolean(
      this._getNativePlugin() &&
        (cfg.bannerId || cfg.interstitialId || cfg.rewardedId || cfg.nativeAdId || cfg.appOpenId)
    );
  }

  isWebAdSenseConfigured(placement = 'home') {
    const cfg = getAdNetworkConfig();
    if (!cfg.adSenseClientId) return false;
    const slot = this.getWebSlotId(placement);
    return Boolean(slot);
  }

  isGoogleAdsConfigured(placement = 'home') {
    return this.isNativeAdMobConfigured() || this.isWebAdSenseConfigured(placement);
  }

  getCapabilities(placement = 'home') {
    const cfg = getAdNetworkConfig();
    const nativePlugin = Boolean(this._getNativePlugin());
    return {
      nativePlugin,
      nativeConfigured: this.isNativeAdMobConfigured(),
      webConfigured: this.isWebAdSenseConfigured(placement),
      bannerSupported: Boolean(nativePlugin && cfg.bannerId),
      interstitialSupported: Boolean(nativePlugin && cfg.interstitialId),
      rewardedSupported: Boolean(nativePlugin && cfg.rewardedId),
      nativeCardSupported: Boolean(nativePlugin && cfg.nativeAdId),
      appOpenSupported: Boolean(nativePlugin && cfg.appOpenId),
      testingMode: Boolean(cfg.testingMode),
    };
  }

  getWebSlotId(placement = 'home') {
    const cfg = getAdNetworkConfig();
    if (!cfg.adSenseClientId) return '';
    const key = String(placement || 'home').trim().toLowerCase();
    if (key === 'search') return cfg.adSenseSlotSearch || cfg.adSenseSlotFeed || '';
    if (key === 'coins') return cfg.adSenseSlotCoins || cfg.adSenseSlotFeed || '';
    if (key === 'explore') return cfg.adSenseSlotExplore || cfg.adSenseSlotFeed || '';
    if (key === 'sparks' || key === 'videos' || key === 'reels') {
      return cfg.adSenseSlotSparks || cfg.adSenseSlotFeed || '';
    }
    return cfg.adSenseSlotFeed || cfg.adSenseSlotSearch || '';
  }

  getGoogleAdDescriptor(placement = 'home', options = {}) {
    const cfg = getAdNetworkConfig();
    const preferNativeFormat = options?.format === 'native';
    if (this.isNativeAdMobConfigured()) {
      const unitId = preferNativeFormat
        ? (cfg.nativeAdId || cfg.bannerId || cfg.interstitialId || cfg.rewardedId)
        : (cfg.bannerId || cfg.nativeAdId || cfg.interstitialId || cfg.rewardedId);
      return {
        configured: true,
        network: 'admob',
        placement,
        adFormat: preferNativeFormat && cfg.nativeAdId ? 'native' : 'banner',
        adUnitId: unitId,
        adClientId: cfg.adMobAppId || null,
        adSlotId: cfg.bannerId || cfg.nativeAdId || null,
      };
    }
    const slotId = this.getWebSlotId(placement);
    if (cfg.adSenseClientId && slotId) {
      return {
        configured: true,
        network: 'adsense',
        placement,
        adFormat: 'auto',
        adUnitId: slotId,
        adClientId: cfg.adSenseClientId,
        adSlotId: slotId,
      };
    }
    return {
      configured: false,
      network: null,
      placement,
      adFormat: null,
      adUnitId: null,
      adClientId: null,
      adSlotId: null,
    };
  }

  async requestConsent() {
    const plugin = this._getNativePlugin();
    if (!plugin || typeof plugin.requestConsentInfo !== 'function') {
      return { status: 'NOT_REQUIRED' };
    }
    if (this._consentRequested) return { status: 'CACHED' };
    this._consentRequested = true;
    try {
      const cfg = getAdNetworkConfig();
      const info = await plugin.requestConsentInfo({
        debugGeography: cfg.testingMode ? 'EEA' : undefined,
      });
      const status = String(info?.status || info?.consentStatus || '').toUpperCase();
      if (status === 'REQUIRED' && info?.isConsentFormAvailable !== false && typeof plugin.showConsentForm === 'function') {
        await plugin.showConsentForm().catch(() => null);
      }
      return info || { status: status || 'OBTAINED' };
    } catch (err) {
      logger.warn('[AdMobService] UMP consent request skipped:', err?.message || err);
      return { status: 'ERROR' };
    }
  }

  async initialize() {
    if (this._initialized) return true;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      if (isBrowser && !isTestRuntime()) {
        await this.syncFirebaseAdConfig().catch(() => null);
      }
      const plugin = this._getNativePlugin();
      const cfg = getAdNetworkConfig();

      if (plugin) {
        try {
          if (typeof plugin.initialize === 'function') {
            await plugin.initialize({
              requestTrackingAuthorization: true,
              initializeForTesting: Boolean(cfg.testingMode),
            });
          }
          if (typeof plugin.setRequestConfiguration === 'function') {
            await plugin.setRequestConfiguration({
              maxAdContentRating: 'PG',
              tagForChildDirectedTreatment: false,
              tagForUnderAgeOfConsent: false,
            }).catch(() => null);
          }
          await this.requestConsent();
          this._initialized = true;
          return true;
        } catch (err) {
          logger.warn('[AdMobService] Native AdMob init skipped:', err?.message || err);
          return false;
        }
      }

      if (cfg.adSenseClientId && isBrowser) {
        const gov = readAdSenseGovernanceConfig({
          clientId: cfg.adSenseClientId,
          publisherId: cfg.adSensePublisherId || undefined,
          siteStatus: cfg.adSenseSiteStatus || undefined,
          verificationEnabled: cfg.adSenseVerificationEnabled || undefined,
        });
        const flagOn = featureFlagService.isEnabled('ads.adsense_web');
        const stateEval = resolveAdSenseState({
          siteStatus: gov.siteStatus,
          accountVerified: Boolean(cfg.adSenseAccountVerified),
          hostVerified: gov.hostAllowed,
          featureFlagEnabled: flagOn,
          verificationEnabled: gov.verificationEnabled,
        });
        adsenseLoaderService.syncVerificationMeta({
          clientId: gov.clientId,
          enabled: stateEval.allowVerificationScript,
          hostAllowed: gov.hostAllowed,
        });
        const consent = consentService.getDecision();
        const allowScript =
          gov.idsMatch &&
          gov.hostAllowed &&
          !gov.standalonePwa &&
          !gov.offline &&
          ((stateEval.allowLiveAdRequests && flagOn && consent.canRequestAds) ||
            stateEval.allowVerificationScript);

        if (!allowScript) {
          return false;
        }
        const loaded = await this.ensureWebAdSenseScript(gov.clientId, {
          allowScriptLoad: true,
          requestNonPersonalizedAds: consent.requestNonPersonalizedAds,
        });
        this._initialized = loaded;
        return loaded;
      }

      return false;
    })().finally(() => {
      this._initPromise = null;
    });

    return this._initPromise;
  }

  ensureWebAdSenseScript(clientId, options = {}) {
    if (!isBrowser || !clientId) return Promise.resolve(false);
    const consent = consentService.getDecision();
    return adsenseLoaderService.loadScript({
      clientId,
      allowScriptLoad: Boolean(options.allowScriptLoad),
      requestNonPersonalizedAds:
        options.requestNonPersonalizedAds !== undefined
          ? options.requestNonPersonalizedAds
          : consent.requestNonPersonalizedAds,
      hostname: options.hostname,
    });
  }

  pushAdSenseSlot(insElement) {
    if (!isBrowser || !insElement) return false;
    if (insElement.getAttribute('data-adsbygoogle-status') === 'done') {
      return true;
    }
    try {
      const consent = consentService.getDecision();
      adsenseLoaderService.syncPrivacyRequestFlag({
        requestNonPersonalizedAds: consent.requestNonPersonalizedAds,
      });
      window.adsbygoogle = window.adsbygoogle || [];
      window.adsbygoogle.push({});
      this._trackFirebaseAdEvent('ad_impression', {
        ad_format: insElement.getAttribute('data-ad-format') || 'auto',
        ad_unit_id: insElement.getAttribute('data-ad-slot') || '',
      });
      return true;
    } catch (err) {
      logger.warn('[AdMobService] AdSense push skipped:', err?.message || err);
      return false;
    }
  }

  async _addNativeListener(plugin, eventName, handler) {
    if (!plugin || typeof plugin.addListener !== 'function') return null;
    try {
      const handle = await plugin.addListener(eventName, handler);
      return handle || null;
    } catch {
      return null;
    }
  }

  async _cleanupListeners(handles = []) {
    await Promise.all(
      handles.map(async (h) => {
        try {
          if (h && typeof h.remove === 'function') await h.remove();
        } catch (error) { logIgnored('src/services/adMobService.js:491')(error);
          // ignore teardown errors
        }
      })
    );
  }

  async showNativeBanner(options = {}) {
    const plugin = this._getNativePlugin();
    const cfg = getAdNetworkConfig();
    if (!plugin || !cfg.bannerId || typeof plugin.showBanner !== 'function') {
      return { shown: false, reason: 'native_banner_unconfigured' };
    }
    const position = options.position || 'BOTTOM_CENTER';
    const margin = Number.isFinite(options.margin) ? options.margin : 56;
    const signature = `${cfg.bannerId}:${position}:${margin}`;
    try {
      await this.initialize();
      await plugin.showBanner({
        adId: cfg.bannerId,
        adSize: options.adSize || 'ADAPTIVE_BANNER',
        position,
        margin,
        isTesting: Boolean(cfg.testingMode),
      });
      this._activeBannerSignature = signature;
      this._trackFirebaseAdEvent('ad_impression', {
        ad_format: options.adSize || 'ADAPTIVE_BANNER',
        ad_unit_id: cfg.bannerId,
      });
      return { shown: true, adUnitId: cfg.bannerId };
    } catch (err) {
      logger.warn('[AdMobService] Native banner error:', err?.message || err);
      return { shown: false, error: err?.message || 'admob_banner_failed' };
    }
  }

  async acquireNativeBanner(ownerKey, options = {}) {
    const key = String(ownerKey || 'default');
    const position = options.position || 'BOTTOM_CENTER';
    const margin = Number.isFinite(options.margin) ? options.margin : 56;
    const adSize = options.adSize || 'ADAPTIVE_BANNER';
    const cfg = getAdNetworkConfig();
    const nextSignature = `${cfg.bannerId}:${position}:${margin}`;

    this._bannerOwners.set(key, { position, margin, adSize });
    if (this._activeBannerSignature === nextSignature) {
      return { shown: true, reused: true, adUnitId: cfg.bannerId, ownerCount: this._bannerOwners.size };
    }

    const res = await this.showNativeBanner({ position, margin, adSize });
    if (!res?.shown) {
      this._bannerOwners.delete(key);
    }
    return { ...res, ownerCount: this._bannerOwners.size };
  }

  async releaseNativeBanner(ownerKey) {
    const key = String(ownerKey || 'default');
    if (!this._bannerOwners.has(key)) return false;
    this._bannerOwners.delete(key);

    if (this._bannerOwners.size === 0) {
      return this.hideNativeBanner();
    }

    const remaining = Array.from(this._bannerOwners.values()).pop();
    if (remaining) {
      const cfg = getAdNetworkConfig();
      const nextSignature = `${cfg.bannerId}:${remaining.position}:${remaining.margin}`;
      if (nextSignature !== this._activeBannerSignature) {
        await this.showNativeBanner(remaining);
      }
    }
    return true;
  }

  async hideNativeBanner() {
    const plugin = this._getNativePlugin();
    this._activeBannerSignature = null;
    if (!plugin || (typeof plugin.hideBanner !== 'function' && typeof plugin.removeBanner !== 'function')) {
      return false;
    }
    try {
      if (typeof plugin.hideBanner === 'function') {
        await plugin.hideBanner();
      } else if (typeof plugin.removeBanner === 'function') {
        await plugin.removeBanner();
      }
      return true;
    } catch {
      return false;
    }
  }

  async prepareNativeRewardedAd() {
    const plugin = this._getNativePlugin();
    const cfg = getAdNetworkConfig();
    if (!plugin || !cfg.rewardedId || typeof plugin.prepareRewardVideoAd !== 'function') {
      return false;
    }
    try {
      await this.initialize();
      await plugin.prepareRewardVideoAd({
        adId: cfg.rewardedId,
        isTesting: Boolean(cfg.testingMode),
      });
      this._rewardedPrepared = true;
      return true;
    } catch {
      this._rewardedPrepared = false;
      return false;
    }
  }

  async showNativeRewardedAd() {
    const plugin = this._getNativePlugin();
    const cfg = getAdNetworkConfig();
    if (!plugin || !cfg.rewardedId) {
      return { shown: false, rewarded: false, reason: 'native_rewarded_unconfigured' };
    }
    const handles = [];
    let rewardFromEvent = null;
    let failedError = null;
    try {
      await this.initialize();
      handles.push(
        await this._addNativeListener(plugin, 'rewardedAdRewarded', (reward) => {
          rewardFromEvent = reward || { type: 'ad_view', amount: 1 };
        }),
        await this._addNativeListener(plugin, 'rewardedAdFailedToLoad', (err) => {
          failedError = err?.message || 'admob_rewarded_load_failed';
        }),
        await this._addNativeListener(plugin, 'rewardedAdFailedToShow', (err) => {
          failedError = err?.message || 'admob_rewarded_show_failed';
        })
      );

      if (!this._rewardedPrepared && typeof plugin.prepareRewardVideoAd === 'function') {
        await plugin.prepareRewardVideoAd({
          adId: cfg.rewardedId,
          isTesting: Boolean(cfg.testingMode),
        });
      }
      this._rewardedPrepared = false;

      if (failedError) {
        return { shown: false, rewarded: false, error: failedError };
      }

      const rewardItem = await plugin.showRewardVideoAd();
      const resolvedReward = rewardItem || rewardFromEvent || null;
      this._trackFirebaseAdEvent('ad_impression', {
        ad_format: 'rewarded',
        ad_unit_id: cfg.rewardedId,
      });
      if (resolvedReward) {
        this._trackFirebaseAdEvent('ad_reward', {
          ad_unit_id: cfg.rewardedId,
          reward_type: resolvedReward.type || 'ad_view',
        });
      }
      return {
        shown: true,
        rewarded: Boolean(resolvedReward),
        rewardItem: resolvedReward,
        adUnitId: cfg.rewardedId,
      };
    } catch (err) {
      this._rewardedPrepared = false;
      logger.warn('[AdMobService] Native rewarded ad error:', err?.message || err);
      return { shown: false, rewarded: false, error: err?.message || 'admob_failed' };
    } finally {
      await this._cleanupListeners(handles);
    }
  }

  async prepareNativeInterstitial() {
    const plugin = this._getNativePlugin();
    const cfg = getAdNetworkConfig();
    if (!plugin || !cfg.interstitialId || typeof plugin.prepareInterstitial !== 'function') {
      return false;
    }
    try {
      await this.initialize();
      await plugin.prepareInterstitial({
        adId: cfg.interstitialId,
        isTesting: Boolean(cfg.testingMode),
      });
      this._interstitialPrepared = true;
      return true;
    } catch {
      this._interstitialPrepared = false;
      return false;
    }
  }

  async showNativeInterstitial() {
    const plugin = this._getNativePlugin();
    const cfg = getAdNetworkConfig();
    if (!plugin || !cfg.interstitialId) {
      return { shown: false, reason: 'native_interstitial_unconfigured' };
    }
    const handles = [];
    let failedError = null;
    try {
      await this.initialize();
      handles.push(
        await this._addNativeListener(plugin, 'interstitialAdFailedToLoad', (err) => {
          failedError = err?.message || 'admob_interstitial_load_failed';
        }),
        await this._addNativeListener(plugin, 'interstitialAdFailedToShow', (err) => {
          failedError = err?.message || 'admob_interstitial_show_failed';
        })
      );

      if (!this._interstitialPrepared && typeof plugin.prepareInterstitial === 'function') {
        await plugin.prepareInterstitial({
          adId: cfg.interstitialId,
          isTesting: Boolean(cfg.testingMode),
        });
      }
      this._interstitialPrepared = false;

      if (failedError) {
        return { shown: false, error: failedError };
      }

      await plugin.showInterstitial();
      this._trackFirebaseAdEvent('ad_impression', {
        ad_format: 'interstitial',
        ad_unit_id: cfg.interstitialId,
      });
      return { shown: true, adUnitId: cfg.interstitialId };
    } catch (err) {
      this._interstitialPrepared = false;
      logger.warn('[AdMobService] Native interstitial ad error:', err?.message || err);
      return { shown: false, error: err?.message || 'admob_failed' };
    } finally {
      await this._cleanupListeners(handles);
    }
  }

  async showNativeAppOpen() {
    const plugin = this._getNativePlugin();
    const cfg = getAdNetworkConfig();
    if (!plugin || !cfg.appOpenId) {
      return { shown: false, reason: 'native_app_open_unconfigured' };
    }
    try {
      await this.initialize();
      if (typeof plugin.prepareAppOpenAd === 'function' && typeof plugin.showAppOpenAd === 'function') {
        await plugin.prepareAppOpenAd({
          adId: cfg.appOpenId,
          isTesting: Boolean(cfg.testingMode),
        });
        await plugin.showAppOpenAd();
        this._trackFirebaseAdEvent('ad_impression', {
          ad_format: 'app_open',
          ad_unit_id: cfg.appOpenId,
        });
        return { shown: true, adUnitId: cfg.appOpenId };
      }
      return { shown: false, reason: 'app_open_unsupported_by_plugin' };
    } catch (err) {
      logger.warn('[AdMobService] Native App Open ad error:', err?.message || err);
      return { shown: false, error: err?.message || 'admob_app_open_failed' };
    }
  }
}

export const adMobService = new AdMobService();
export default adMobService;
