// src/__tests__/adDecisionEngine.test.js
import { jest } from '@jest/globals';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const mockGetEligibleFeedAds = jest.fn();
const mockRecordAdDeliveryEvent = jest.fn();
const mockTrackAdConversion = jest.fn();
const mockGetAd = jest.fn();
const mockGetSponsoredSearchResult = jest.fn();
const mockRecordAdImpression = jest.fn();

jest.unstable_mockModule('../services/advertisingService.js', () => ({
  default: {
    getEligibleFeedAds: mockGetEligibleFeedAds,
    recordAdDeliveryEvent: mockRecordAdDeliveryEvent,
    trackAdConversion: mockTrackAdConversion,
  },
}));

jest.unstable_mockModule('../services/monetizationService.js', () => ({
  getMonetizationService: () => ({
    getAd: mockGetAd,
    getSponsoredSearchResult: mockGetSponsoredSearchResult,
    recordAdImpression: mockRecordAdImpression,
  }),
}));

const adEngine = await import('../services/adDecisionEngine.js');

describe('Unified Ad Decision Engine & Cross-Placement Delivery', () => {
  beforeEach(() => {
    adEngine.resetAdDecisionSession();
    localStorage.clear();
    jest.clearAllMocks();
    mockRecordAdDeliveryEvent.mockResolvedValue({ success: true });
    mockTrackAdConversion.mockResolvedValue({ success: true });
    mockRecordAdImpression.mockResolvedValue({ success: true });
  });

  test('normalizes { success, ads } campaign payloads for messages, home, and search', async () => {
    mockGetEligibleFeedAds.mockResolvedValue({
      success: true,
      ads: [
        {
          id: 'camp_msg_1',
          campaignId: 'camp_msg_1',
          headline: 'Grow on Arvdoul Business',
          body: 'Reach verified customers in real time.',
          thumbnailUrl: 'https://cdn.example.com/ad.jpg',
          destinationUrl: 'https://example.com/offer',
          ctaLabel: 'Open Offer',
          keywords: ['business', 'growth'],
        },
      ],
    });

    const msgAd = await adEngine.selectAdForPlacement({
      placement: 'messages',
      userId: 'viewer_1',
      allowLegacyFallback: false,
    });

    expect(mockGetEligibleFeedAds).toHaveBeenCalledWith('messages', 5, {});
    expect(msgAd).toMatchObject({
      id: 'camp_msg_1',
      campaignId: 'camp_msg_1',
      isCampaignAd: true,
      placement: 'messages',
      headline: 'Grow on Arvdoul Business',
      description: 'Reach verified customers in real time.',
      mediaUrl: 'https://cdn.example.com/ad.jpg',
      clickUrl: 'https://example.com/offer',
      ctaText: 'Open Offer',
    });
  });

  test('a click records one delivery event and never fabricates a conversion', async () => {
    const ad = adEngine.normalizeCampaignAd({
      id: 'camp_click_1',
      campaignId: 'camp_click_1',
      headline: 'Click once',
      mediaUrl: 'https://cdn.example.com/click.jpg',
    }, 'home');
    await adEngine.recordAdClick(ad, 'home');
    await Promise.resolve();
    expect(mockRecordAdDeliveryEvent).toHaveBeenCalledTimes(1);
    expect(mockRecordAdDeliveryEvent).toHaveBeenCalledWith({
      campaignId: 'camp_click_1',
      eventType: 'click',
      placement: 'home',
    });
    expect(mockTrackAdConversion).not.toHaveBeenCalled();
  });

  test('enforces single-fire impression deduplication and session frequency cap', async () => {
    const ad = adEngine.normalizeCampaignAd({
      id: 'camp_cap_1',
      campaignId: 'camp_cap_1',
      headline: 'Creator Studio Pro',
      mediaUrl: 'https://cdn.example.com/studio.jpg',
    }, 'home');

    // Same slot fires once
    expect(await adEngine.recordAdImpressionOnce(ad, 'home', 'slot_0')).toBe(true);
    expect(await adEngine.recordAdImpressionOnce(ad, 'home', 'slot_0')).toBe(false);
    expect(mockRecordAdDeliveryEvent).toHaveBeenCalledTimes(1);

    // Different slots count up to MAX_SESSION_IMPRESSIONS_PER_CAMPAIGN (3)
    expect(await adEngine.recordAdImpressionOnce(ad, 'home', 'slot_1')).toBe(true);
    expect(await adEngine.recordAdImpressionOnce(ad, 'sparks', 'slot_2')).toBe(true);
    expect(adEngine.getSessionImpressionCount('camp_cap_1')).toBe(3);

    // Now campaign should be skipped on selection due to frequency cap
    mockGetEligibleFeedAds.mockResolvedValue({
      success: true,
      ads: [ad],
    });
    const selected = await adEngine.selectAdForPlacement({
      placement: 'home',
      userId: 'viewer_1',
      allowLegacyFallback: false,
    });
    // The capped campaign must not be selected. A house placement may fill the
    // slot, but it is not a paid campaign and never increments the cap.
    expect(selected?.id).not.toBe(ad.id);
    expect(selected?.isCampaignAd).not.toBe(true);
    expect(adEngine.getSessionImpressionCount('camp_cap_1')).toBe(3);
  });

  test('respects viewer hidden ads list', async () => {
    adEngine.hideAdForViewer('camp_hide_1', 'viewer_9');
    mockGetEligibleFeedAds.mockResolvedValue({
      success: true,
      ads: [
        {
          id: 'camp_hide_1',
          campaignId: 'camp_hide_1',
          headline: 'Hidden Campaign',
          mediaUrl: 'https://cdn.example.com/hidden.jpg',
        },
        {
          id: 'camp_keep_2',
          campaignId: 'camp_keep_2',
          headline: 'Visible Campaign',
          mediaUrl: 'https://cdn.example.com/visible.jpg',
        },
      ],
    });

    const chosen = await adEngine.selectAdForPlacement({
      placement: 'home',
      userId: 'viewer_9',
      allowLegacyFallback: false,
    });
    expect(chosen.id).toBe('camp_keep_2');
  });

  test('search placement ranks campaigns matching query keywords first', async () => {
    mockGetEligibleFeedAds.mockResolvedValue({
      success: true,
      ads: [
        { id: 'c1', campaignId: 'c1', headline: 'Summer Travel', keywords: ['travel'] },
        { id: 'c2', campaignId: 'c2', headline: 'Pro Audio Studio', keywords: ['podcast', 'audio'] },
      ],
    });

    const chosen = await adEngine.selectAdForPlacement({
      placement: 'search',
      userId: 'viewer_1',
      query: 'podcast audio',
      allowLegacyFallback: false,
    });
    expect(chosen.id).toBe('c2');
  });

  test('prioritizes Google Ads ahead of house fallback when configured and skips internal billing', async () => {
    const { adMobService } = await import('../services/adMobService.js');
    const cfgSpy = jest.spyOn(adMobService, 'isGoogleAdsConfigured').mockReturnValue(true);
    const descSpy = jest.spyOn(adMobService, 'getGoogleAdDescriptor').mockReturnValue({
      configured: true,
      network: 'adsense',
      placement: 'explore',
      adUnitId: 'slot_explore_123',
      adClientId: 'ca-pub-test123',
      adSlotId: 'slot_explore_123',
    });

    mockGetEligibleFeedAds.mockResolvedValue({ success: true, ads: [] });

    const picked = await adEngine.selectAdForPlacement({
      placement: 'explore',
      userId: 'viewer_1',
      allowLegacyFallback: false,
    });

    expect(picked).toMatchObject({
      id: 'google_explore_slot_explore_123',
      isGoogleAd: true,
      isHouseAd: false,
      network: 'adsense',
      adClientId: 'ca-pub-test123',
      adSlotId: 'slot_explore_123',
    });

    expect(await adEngine.recordAdImpressionOnce(picked, 'explore', 'slot_0')).toBe(false);
    await adEngine.recordAdClick(picked, 'explore');
    expect(mockRecordAdDeliveryEvent).not.toHaveBeenCalled();
    expect(mockRecordAdImpression).not.toHaveBeenCalled();

    adEngine.hideAdForViewer(picked.id, 'viewer_1');
    const afterHide = await adEngine.selectAdForPlacement({
      placement: 'explore',
      userId: 'viewer_1',
      allowLegacyFallback: false,
    });
    expect(afterHide?.isHouseAd).toBe(true);

    cfgSpy.mockRestore();
    descSpy.mockRestore();
  });

  test('Cloud Functions advertising module and messaging service support messages placement cleanly', () => {
    const fnAdv = readFileSync(resolve(process.cwd(), 'functions/advertising.js'), 'utf8');
    expect(fnAdv).toContain("'messages'");

    const msgSrc = readFileSync(resolve(process.cwd(), 'src/services/messagesService.js'), 'utf8');
    expect(msgSrc).toContain('selectAdForPlacement');

    const feedSrc = readFileSync(resolve(process.cwd(), 'src/services/feedService.js'), 'utf8');
    expect(feedSrc).toContain('selectAdForPlacement');
  });

  test('strictly separates Sponsored creator partnerships from Ads and House promotions', async () => {
    const campaignAd = adEngine.normalizeCampaignAd({
      id: 'camp_brand_1',
      campaignId: 'camp_brand_1',
      promotionKind: 'website',
      headline: 'External Brand Launch',
      mediaUrl: 'https://cdn.example.com/brand.jpg',
    }, 'home');

    expect(campaignAd.adCategory).toBe('ad');
    expect(campaignAd.disclosureLabel).toBe('Ad');
    expect(campaignAd.isSponsored).toBe(false);
    expect(campaignAd.isAd).toBe(true);

    const creatorSponsored = adEngine.normalizeCampaignAd({
      id: 'camp_boost_1',
      campaignId: 'camp_boost_1',
      promotionKind: 'post',
      sourcePostId: 'post_creator_99',
      commercialType: 'sponsored',
      headline: 'Creator Spotlight',
      mediaUrl: 'https://cdn.example.com/creator.jpg',
    }, 'home');

    expect(creatorSponsored.adCategory).toBe('sponsored');
    expect(creatorSponsored.disclosureLabel).toBe('Sponsored');
    expect(creatorSponsored.isSponsored).toBe(true);
    expect(creatorSponsored.isAd).toBe(false);

    const { adMobService } = await import('../services/adMobService.js');
    const cfgSpy = jest.spyOn(adMobService, 'isGoogleAdsConfigured').mockReturnValue(true);
    const descSpy = jest.spyOn(adMobService, 'getGoogleAdDescriptor').mockReturnValue({
      configured: true,
      network: 'admob',
      placement: 'home',
      adUnitId: 'ca-app-pub-111/native',
    });
    mockGetEligibleFeedAds.mockResolvedValue({ success: true, ads: [] });

    const googleSelected = await adEngine.selectAdForPlacement({
      placement: 'home',
      userId: 'viewer_sep_1',
      allowLegacyFallback: false,
    });
    expect(googleSelected.adCategory).toBe('ad');
    expect(googleSelected.isAd).toBe(true);
    expect(googleSelected.isSponsored).toBe(false);
    expect(googleSelected.disclosureLabel).toBe('Ad · Google AdMob');

    cfgSpy.mockRestore();
    descSpy.mockRestore();

    const houseSelected = await adEngine.selectAdForPlacement({
      placement: 'explore',
      userId: 'viewer_sep_2',
      allowLegacyFallback: false,
    });
    expect(houseSelected.adCategory).toBe('house');
    expect(houseSelected.isHouseAd).toBe(true);
    expect(houseSelected.isSponsored).toBe(false);
  });
});
