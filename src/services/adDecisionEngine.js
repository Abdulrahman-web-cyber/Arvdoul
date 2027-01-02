// src/services/adDecisionEngine.js
//
// Unified Ad Decision & Delivery Coordinator for Arvdoul.
// Coordinates Advertising Center direct campaigns, legacy platform inventory,
// session-level frequency capping, hidden-ad respect, and single-fire telemetry
// across Home, Sparks, Search, Explore, and Messaging placements.

import advertisingService from './advertisingService.js';
import { getMonetizationService } from './monetizationService.js';
import { adMobService } from './adMobService.js';
import { logIgnored } from '../utils/logIgnored.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

export const VALID_AD_PLACEMENTS = Object.freeze([
  'home',
  'sparks',
  'explore',
  'search',
  'messages',
]);

export const MAX_SESSION_IMPRESSIONS_PER_CAMPAIGN = 3;

/**
 * Honest platform inventory. A fresh Spark project has no advertiser campaign
 * and no legacy `ads` rows, so every placement rendered "no ads" forever. These
 * are real in-app destinations (not a fabricated advertiser or price), clearly
 * labelled as Arvdoul, and never billed as a campaign impression.
 */
const HOUSE_ADS = Object.freeze({
  home: {
    id: 'house_explore_creators',
    headline: 'Find creators beyond your feed',
    description: 'Explore public posts, Vibes and communities from across Arvdoul.',
    ctaText: 'Explore',
    clickUrl: '/explore',
  },
  explore: {
    id: 'house_start_vibe',
    headline: 'Share a Vibe with the world',
    description: 'Post a public Vibe and reach viewers in every region.',
    ctaText: 'Create a Vibe',
    clickUrl: '/create-story',
  },
  sparks: {
    id: 'house_sparks_creator',
    headline: 'Turn your Sparks into an audience',
    description: 'Publish a public Spark and let viewers discover your work.',
    ctaText: 'Open Sparks',
    clickUrl: '/sparks',
  },
  search: {
    id: 'house_search_communities',
    headline: 'Join a community',
    description: 'Search public communities and meet people who share your interests.',
    ctaText: 'Browse communities',
    clickUrl: '/communities',
  },
});

const sessionImpressionsByCampaign = new Map();
const impressionDedupSet = new Set();

export function normalizeAdPlacement(placement = 'home') {
  const clean = String(placement || 'home').trim().toLowerCase();
  if (clean === 'feed') return 'home';
  if (clean === 'conversation_list' || clean === 'inbox' || clean === 'chat') return 'messages';
  if (clean === 'videos' || clean === 'reels') return 'sparks';
  return VALID_AD_PLACEMENTS.includes(clean) ? clean : 'home';
}

export function readHiddenAdIds(uid) {
  if (typeof localStorage === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(`arvdoul_hidden_ads_${uid || 'anon'}`);
    return new Set(JSON.parse(raw || '[]'));
  } catch {
    return new Set();
  }
}

export function hideAdForViewer(adId, uid) {
  if (!adId || typeof localStorage === 'undefined') return;
  try {
    const key = `arvdoul_hidden_ads_${uid || 'anon'}`;
    const list = JSON.parse(localStorage.getItem(key) || '[]');
    if (!list.includes(adId)) {
      localStorage.setItem(key, JSON.stringify([...list, adId].slice(-100)));
    }
  } catch (err) {
    logIgnored('src/services/adDecisionEngine.js:hideAdForViewer')(err);
  }
}

export function getSessionImpressionCount(campaignId) {
  if (!campaignId) return 0;
  return sessionImpressionsByCampaign.get(String(campaignId)) || 0;
}

export function resetAdDecisionSession() {
  sessionImpressionsByCampaign.clear();
  impressionDedupSet.clear();
}

export function normalizeCampaignAd(raw = {}, placement = 'home') {
  if (!raw || typeof raw !== 'object') return null;
  const snapshot = raw.sourcePostSnapshot || {};
  const campaignId = raw.campaignId || raw.adCampaignId || (raw.isCampaignAd ? raw.id : null) || null;
  const id = raw.id || campaignId || raw.sourcePostId || null;
  const isHouse = Boolean(raw.isHouseAd);
  const isGoogle = Boolean(raw.isGoogleAd);
  const hasCreatorSponsorship = Boolean(
    !isHouse
    && !isGoogle
    && (
      raw.sourcePostId
      || raw.promotionKind === 'post'
      || raw.promotionKind === 'spark_video'
      || (raw.commercialDisclosure && raw.commercialDisclosure.type && raw.commercialDisclosure.type !== 'none')
      || (raw.commercialType && raw.commercialType !== 'ad')
    )
  );
  const adCategory = isHouse ? 'house' : hasCreatorSponsorship ? 'sponsored' : 'ad';
  const disclosureLabel = raw.disclosureLabel || (
    isHouse
      ? 'Arvdoul'
      : isGoogle
        ? (raw.network === 'admob' ? 'Ad · Google AdMob' : 'Ad · Google AdSense')
        : hasCreatorSponsorship
          ? 'Sponsored'
          : 'Ad'
  );
  const defaultBrand = isHouse ? 'Arvdoul' : hasCreatorSponsorship ? 'Sponsored' : 'Promoted';
  const brandName =
    raw.brandName ||
    raw.advertiserName ||
    snapshot.authorName ||
    raw.title ||
    raw.headline ||
    defaultBrand;
  const headline = raw.headline || raw.title || brandName;
  const description =
    raw.description ||
    raw.body ||
    raw.content ||
    snapshot.contentPreview ||
    snapshot.content ||
    '';
  const mediaUrl =
    raw.mediaUrl ||
    raw.media?.url ||
    raw.imageUrl ||
    raw.thumbnailUrl ||
    snapshot.thumbnailUrl ||
    snapshot.mediaUrl ||
    null;
  const clickUrl =
    raw.clickUrl ||
    raw.destinationUrl ||
    raw.link ||
    raw.url ||
    (raw.sourcePostId ? `/post/${raw.sourcePostId}` : null);
  const ctaText = raw.ctaText || raw.ctaLabel || raw.cta || 'Learn More';

  return {
    ...raw,
    id,
    campaignId,
    isCampaignAd: Boolean(campaignId),
    adCategory,
    disclosureLabel,
    placement: normalizeAdPlacement(raw.placement || placement),
    brandName,
    advertiserName: raw.advertiserName || brandName,
    brandAvatar: raw.brandAvatar || raw.advertiserAvatar || raw.logoUrl || null,
    title: headline,
    headline,
    description,
    body: description,
    mediaUrl,
    thumbnailUrl: raw.thumbnailUrl || snapshot.thumbnailUrl || mediaUrl || null,
    clickUrl,
    destinationUrl: clickUrl,
    ctaText,
    ctaLabel: ctaText,
    cta: ctaText,
    isAd: !isHouse && !hasCreatorSponsorship,
    isSponsored: hasCreatorSponsorship,
  };
}

export function getHouseAdForPlacement(placement = 'home', userId = null) {
  const safePlacement = normalizeAdPlacement(placement);
  if (safePlacement === 'messages') return null;
  const hiddenIds = readHiddenAdIds(userId);
  const template = HOUSE_ADS[safePlacement] || HOUSE_ADS.home;
  if (!template || hiddenIds.has(template.id)) return null;
  return normalizeCampaignAd({
    ...template,
    isHouseAd: true,
    isCampaignAd: false,
    brandName: 'Arvdoul',
    advertiserName: 'Arvdoul',
    brandAvatar: '/assets/ad-fallback.png',
    mediaUrl: '/assets/sponsored-default.png',
  }, safePlacement);
}

function isRenderableAd(ad) {
  if (!ad) return false;
  if (ad.isGoogleAd) return true;
  return Boolean(ad.mediaUrl || ad.headline || ad.description || ad.title);
}

function rankSearchCandidates(campaigns, query) {
  const q = String(query || '').trim().toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return campaigns;

  return [...campaigns]
    .map((ad, index) => {
      const adKeywords = Array.isArray(ad.keywords)
        ? ad.keywords
        : Array.isArray(ad.targeting?.keywords)
          ? ad.targeting.keywords
          : [];
      const haystack = [
        ad.headline,
        ad.title,
        ad.body,
        ad.description,
        ad.advertiserName,
        ad.brandName,
        ad.category,
        ...adKeywords,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      const score = tokens.reduce((acc, tok) => acc + (haystack.includes(tok) ? 1 : 0), 0);
      return { ad, score, index };
    })
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))
    .map((entry) => entry.ad);
}

/**
 * Selects the highest-priority eligible ad for a placement while respecting
 * per-user hidden ads, session frequency caps, Google Ads mediation, and house fallback.
 */
export async function selectAdForPlacement({
  placement = 'home',
  userId = null,
  query = '',
  position = 0,
  limit = 5,
  allowLegacyFallback = true,
  requireMediaForLegacy = true,
  allowGoogleAds = true,
  allowHouseFallback = true,
} = {}) {
  const safePlacement = normalizeAdPlacement(placement);
  const hiddenIds = readHiddenAdIds(userId);

  const googleAd = () => {
    if (!allowGoogleAds || safePlacement === 'messages') return null;
    if (!adMobService.isGoogleAdsConfigured(safePlacement)) return null;
    const descriptor = adMobService.getGoogleAdDescriptor(safePlacement, {
      format: safePlacement === 'home' || safePlacement === 'explore' ? 'native' : 'banner',
    });
    if (!descriptor?.configured) return null;
    const googleId = `google_${safePlacement}_${descriptor.adSlotId || descriptor.adUnitId || 'unit'}`;
    if (hiddenIds.has(googleId)) return null;
    return normalizeCampaignAd({
      id: googleId,
      isGoogleAd: true,
      isHouseAd: false,
      isCampaignAd: false,
      adCategory: 'ad',
      disclosureLabel: descriptor.network === 'admob' ? 'Ad · Google AdMob' : 'Ad · Google AdSense',
      network: descriptor.network,
      adClientId: descriptor.adClientId,
      adSlotId: descriptor.adSlotId,
      adUnitId: descriptor.adUnitId,
      adFormat: descriptor.adFormat || 'auto',
      brandName: descriptor.network === 'admob' ? 'Google AdMob' : 'Google AdSense',
      advertiserName: descriptor.network === 'admob' ? 'Google AdMob' : 'Google AdSense',
      headline: descriptor.network === 'admob' ? 'Google AdMob' : 'Google AdSense',
      description: '',
      ctaText: '',
      clickUrl: null,
      tag: descriptor.network === 'admob' ? 'Google AdMob' : 'Google AdSense',
    }, safePlacement);
  };

  const houseAd = () => {
    if (!allowHouseFallback || safePlacement === 'messages') return null;
    return getHouseAdForPlacement(safePlacement, userId);
  };

  const isTestEnv = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
  const ensureRemoteAdSyncIfNeeded = async () => {
    if (
      !allowGoogleAds
      || safePlacement === 'messages'
      || isTestEnv
      || adMobService.isGoogleAdsConfigured(safePlacement)
      || adMobService._remoteConfigSynced
      || adMobService.isSyncInCooldown?.()
      || typeof adMobService.syncFirebaseAdConfig !== 'function'
    ) {
      return;
    }
    await raceWithTimeout(
      adMobService.syncFirebaseAdConfig().catch(() => null),
      350,
      { fallback: null, adaptive: false },
    );
  };

  const resolvePartnerOrHouse = async () => {
    await ensureRemoteAdSyncIfNeeded();
    return googleAd() || houseAd();
  };

  // 1. Prefer real Advertising Center campaigns (authenticated users only)
  if (userId) {
    try {
      const res = await advertisingService
        .getEligibleFeedAds(safePlacement, limit, query ? { query } : {})
        .catch(() => null);
      const rawAds = Array.isArray(res?.ads)
        ? res.ads
        : Array.isArray(res)
          ? res
          : [];
      const normalized = rawAds
        .map((item) => normalizeCampaignAd({ ...item, isCampaignAd: true }, safePlacement))
        .filter((item) => {
          if (!item || !isRenderableAd(item)) return false;
          const cid = item.campaignId || item.id;
          if (hiddenIds.has(item.id) || (cid && hiddenIds.has(cid))) return false;
          if (cid && getSessionImpressionCount(cid) >= MAX_SESSION_IMPRESSIONS_PER_CAMPAIGN) {
            return false;
          }
          return true;
        });

      if (normalized.length > 0) {
        const ranked = safePlacement === 'search' ? rankSearchCandidates(normalized, query) : normalized;
        const offset = safePlacement === 'search' ? 0 : Math.abs(Number(position) || 0) % ranked.length;
        return ranked[offset] || ranked[0];
      }
    } catch (err) {
      logIgnored('src/services/adDecisionEngine.js:selectAdForPlacement:campaign')(err);
    }
  }

  // 2. Legacy platform `ads` inventory (no coin or rewards)
  if (!allowLegacyFallback || !userId) return resolvePartnerOrHouse();
  try {
    const monetization = getMonetizationService();
    const legacyPlacement = safePlacement === 'messages' ? 'conversation_list' : placement;
    const legacy =
      safePlacement === 'search' && typeof monetization.getSponsoredSearchResult === 'function'
        ? await monetization.getSponsoredSearchResult(userId, query)
        : await monetization.getAd(legacyPlacement, userId, { position });

    if (!legacy) return resolvePartnerOrHouse();
    const rawPayload = legacy.data ? { ...legacy.data, id: legacy.id, type: legacy.type } : legacy;
    const normalizedLegacy = normalizeCampaignAd(rawPayload, safePlacement);
    if (!normalizedLegacy) return resolvePartnerOrHouse();
    if (hiddenIds.has(normalizedLegacy.id)) return resolvePartnerOrHouse();
    if (requireMediaForLegacy && !normalizedLegacy.mediaUrl && safePlacement !== 'search') {
      return resolvePartnerOrHouse();
    }
    return normalizedLegacy;
  } catch (err) {
    logIgnored('src/services/adDecisionEngine.js:selectAdForPlacement:legacy')(err);
    return resolvePartnerOrHouse();
  }
}

export async function recordAdImpressionOnce(ad, placement = 'home', slotKey = '') {
  if (!ad) return false;
  // House inventory and Google Ads do not bill Arvdoul's internal campaign ledger.
  if (ad.isHouseAd) return false;
  if (ad.isGoogleAd) return false;
  const safePlacement = normalizeAdPlacement(placement);
  const campaignId = ad.campaignId || ad.adCampaignId || null;
  const adKey = String(campaignId || ad.id || '');
  if (!adKey) return false;

  const dedupKey = `${safePlacement}:${adKey}:${slotKey || 'default'}`;
  if (impressionDedupSet.has(dedupKey)) return false;
  impressionDedupSet.add(dedupKey);

  if (campaignId) {
    sessionImpressionsByCampaign.set(
      String(campaignId),
      (sessionImpressionsByCampaign.get(String(campaignId)) || 0) + 1
    );
    try {
      await advertisingService.recordAdDeliveryEvent({
        campaignId,
        eventType: 'impression',
        placement: safePlacement,
      });
      return true;
    } catch (err) {
      logIgnored('src/services/adDecisionEngine.js:recordAdImpressionOnce')(err);
      return false;
    }
  }

  try {
    await getMonetizationService().recordAdImpression(ad.id, safePlacement);
    return true;
  } catch (err) {
    logIgnored('src/services/adDecisionEngine.js:recordLegacyImpression')(err);
    return false;
  }
}

export async function recordAdClick(ad, placement = 'home') {
  if (!ad || ad.isHouseAd) return;
  if (ad.isGoogleAd) return;
  const safePlacement = normalizeAdPlacement(placement);
  const campaignId = ad.campaignId || ad.adCampaignId || null;
  if (campaignId) {
    advertisingService
      .recordAdDeliveryEvent({
        campaignId,
        eventType: 'click',
        placement: safePlacement,
      })
      .catch(logIgnored('src/services/adDecisionEngine.js:clickDelivery'));
    // A click is not a conversion. `trackAdConversion` forwards a
    // `conversion` delivery event server-side, so coupling it to every click
    // double-billed the click and fabricated conversion metrics.
    return;
  }
  if (ad.id) {
    try {
      await getMonetizationService().recordAdImpression(ad.id, `${safePlacement}_click`);
    } catch (err) {
      logIgnored('src/services/adDecisionEngine.js:legacyClick')(err);
    }
  }
}

export default {
  VALID_AD_PLACEMENTS,
  MAX_SESSION_IMPRESSIONS_PER_CAMPAIGN,
  normalizeAdPlacement,
  normalizeCampaignAd,
  getHouseAdForPlacement,
  readHiddenAdIds,
  hideAdForViewer,
  getSessionImpressionCount,
  resetAdDecisionSession,
  selectAdForPlacement,
  recordAdImpressionOnce,
  recordAdClick,
};
