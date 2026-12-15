// src/services/adDecisionEngine.js
//
// Unified Ad Decision & Delivery Coordinator for Arvdoul.
// Coordinates Advertising Center direct campaigns, legacy platform inventory,
// session-level frequency capping, hidden-ad respect, and single-fire telemetry
// across Home, Sparks, Search, Explore, and Messaging placements.

import advertisingService from './advertisingService.js';
import { getMonetizationService } from './monetizationService.js';
import { logIgnored } from '../utils/logIgnored.js';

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
  const brandName =
    raw.brandName ||
    raw.advertiserName ||
    snapshot.authorName ||
    raw.title ||
    raw.headline ||
    'Sponsored';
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
    isAd: true,
    isSponsored: true,
  };
}

function isRenderableAd(ad) {
  if (!ad) return false;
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
 * per-user hidden ads, session frequency caps, and fallback inventory.
 */
export async function selectAdForPlacement({
  placement = 'home',
  userId = null,
  query = '',
  position = 0,
  limit = 5,
  allowLegacyFallback = true,
  requireMediaForLegacy = true,
  allowHouseFallback = true,
} = {}) {
  const safePlacement = normalizeAdPlacement(placement);
  const hiddenIds = readHiddenAdIds(userId);

  const houseAd = () => {
    if (!allowHouseFallback || safePlacement === 'messages') return null;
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
  };

  // 1. Prefer real Advertising Center campaigns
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

  // 2. Legacy rewarded/platform `ads` fallback
  if (!allowLegacyFallback || !userId) return houseAd();
  try {
    const monetization = getMonetizationService();
    const legacyPlacement = safePlacement === 'messages' ? 'conversation_list' : placement;
    const legacy =
      safePlacement === 'search' && typeof monetization.getSponsoredSearchResult === 'function'
        ? await monetization.getSponsoredSearchResult(userId, query)
        : await monetization.getAd(legacyPlacement, userId, { position });

    if (!legacy) return houseAd();
    const rawPayload = legacy.data ? { ...legacy.data, id: legacy.id, type: legacy.type } : legacy;
    const normalizedLegacy = normalizeCampaignAd(rawPayload, safePlacement);
    if (!normalizedLegacy) return houseAd();
    if (hiddenIds.has(normalizedLegacy.id)) return houseAd();
    if (requireMediaForLegacy && !normalizedLegacy.mediaUrl && safePlacement !== 'search') return houseAd();
    return normalizedLegacy;
  } catch (err) {
    logIgnored('src/services/adDecisionEngine.js:selectAdForPlacement:legacy')(err);
    return houseAd();
  }
}

export async function recordAdImpressionOnce(ad, placement = 'home', slotKey = '') {
  if (!ad) return false;
  // House inventory is not a paid impression and has no campaign document.
  if (ad.isHouseAd) return false;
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
    advertisingService
      .trackAdConversion({
        campaignId,
        eventType: 'click',
        valueCents: 0,
      })
      .catch(logIgnored('src/services/adDecisionEngine.js:clickConversion'));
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
  readHiddenAdIds,
  hideAdForViewer,
  getSessionImpressionCount,
  resetAdDecisionSession,
  selectAdForPlacement,
  recordAdImpressionOnce,
  recordAdClick,
};
