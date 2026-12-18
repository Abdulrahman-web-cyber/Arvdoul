// src/components/Ads/SponsoredPostCard.jsx
//
// ARVDOUL SPONSORED AD CARD & GOOGLE ADS MEDIATION SURFACE
// Supports light & dark themes, Advertising Center campaigns, Google AdSense /
// AdMob partner delivery, Arvdoul house inventory fallback, and impression/click tracking.

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useRef, useCallback, useId, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { ExternalLink, MoreHorizontal, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useConsent } from '../../context/ConsentContext.jsx';
import { getMonetizationService } from '../../services/monetizationService';
import { adMobService, getAdNetworkConfig } from '../../services/adMobService';
import { evaluateAdSafety } from '../../services/adSafetyService.js';
import { evaluateAdSenseEligibility } from '../../services/adsenseEligibilityEngine.js';
import AdSlot from './AdSlot.jsx';
import {
  normalizeAdPlacement,
  normalizeCampaignAd,
  getHouseAdForPlacement,
  hideAdForViewer,
  selectAdForPlacement,
  recordAdImpressionOnce,
  recordAdClick,
} from '../../services/adDecisionEngine';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { useFeatureFlag } from '../../hooks/useFeatureFlag.js';

const adMediaUrl = (ad) => ad?.mediaUrl || ad?.imageUrl || ad?.thumbnailUrl || ad?.sourcePostSnapshot?.thumbnailUrl || null;
const adClickUrl = (ad) => ad?.clickUrl || ad?.destinationUrl || ad?.link || ad?.url || null;
const adBrandAvatar = (ad) => ad?.brandAvatar || ad?.advertiserAvatar || ad?.logoUrl || '/assets/ad-fallback.png';
const toAdPlacement = normalizeAdPlacement;
const normalizeAd = (ad) => {
  const normalized = normalizeCampaignAd(ad);
  if (!normalized) return normalized;
  return {
    ...normalized,
    mediaUrl: adMediaUrl(normalized),
    brandAvatar: adBrandAvatar(normalized),
  };
};

export default function SponsoredPostCard({
  adData = null,
  placement = 'home',
  onAdHidden = () => {},
  subjectItem = null,
  authorProfile = null,
  community = null,
  neighbors = [],
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const cardInstanceId = useId();
  const { theme } = useTheme();
  const isDark = theme !== 'light';
  const { user } = useAuth();
  const { decision: consentDecision } = useConsent();
  const { blurEnabled } = useAdaptiveMaterial();
  const campaignDeliveryEnabled = useFeatureFlag('ads.campaign_delivery');
  const searchSponsoredEnabled = useFeatureFlag('search.sponsored_ads');
  const adsenseWebEnabled = useFeatureFlag('ads.adsense_web');
  const campaignPlacement = toAdPlacement(placement);

  const safetyCheck = useMemo(
    () =>
      evaluateAdSafety({
        placement: campaignPlacement,
        subjectItem,
        authorProfile,
        community,
        neighbors,
      }),
    [campaignPlacement, subjectItem, authorProfile, community, neighbors]
  );

  const adSlotEnabled =
    safetyCheck.safe &&
    campaignDeliveryEnabled &&
    (campaignPlacement !== 'search' || searchSponsoredEnabled);

  const [ad, setAd] = useState(adData ? normalizeAd(adData) : null);
  const [adState, setAdState] = useState(adData ? 'ready' : 'loading');
  const [showMenu, setShowMenu] = useState(false);
  const [hasRecordedImpression, setHasRecordedImpression] = useState(false);
  const [isReporting, setIsReporting] = useState(false);
  const [adConfigVersion, setAdConfigVersion] = useState(0);

  const cardRef = useRef(null);

  useEffect(() => {
    const unsub = adMobService.subscribeConfigChange?.(() => {
      setAdConfigVersion((v) => v + 1);
    });
    adMobService.syncFirebaseAdConfig?.().catch(() => null);
    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, [user?.uid]);

  const webAdConfigured = adMobService.isWebAdSenseConfigured?.(campaignPlacement) ?? false;
  const adNetCfg = webAdConfigured ? getAdNetworkConfig() : null;
  void adConfigVersion;

  const adsenseEligibility = useMemo(
    () =>
      evaluateAdSenseEligibility({
        placement: campaignPlacement,
        pathname: location.pathname,
        featureFlagEnabled: adsenseWebEnabled,
        adNetworkConfig: adNetCfg || getAdNetworkConfig(),
        adUnitSlotId: ad?.adSlotId || undefined,
        consentDecision,
        safetyContext: { subjectItem, authorProfile, community, neighbors },
      }),
    [
      campaignPlacement,
      location.pathname,
      adsenseWebEnabled,
      adNetCfg,
      ad?.adSlotId,
      consentDecision,
      subjectItem,
      authorProfile,
      community,
      neighbors,
    ]
  );

  const fallbackFromGoogleAd = useCallback(() => {
    const house = campaignPlacement !== 'messages' ? getHouseAdForPlacement(campaignPlacement, user?.uid) : null;
    if (house) {
      setAd(normalizeAd(house));
      setAdState('ready');
    } else {
      setAd(null);
      setAdState('empty');
    }
  }, [campaignPlacement, user?.uid]);

  useEffect(() => {
    if (!adSlotEnabled) {
      setAd(null);
      setAdState('empty');
      return undefined;
    }
    if (adData) {
      setAd(normalizeAd(adData));
      setAdState('ready');
      return undefined;
    }
    let isMounted = true;
    setAdState('loading');
    setHasRecordedImpression(false);
    (async () => {
      try {
        const picked = await selectAdForPlacement({
          placement: campaignPlacement,
          userId: user?.uid || null,
          limit: 5,
          allowLegacyFallback: Boolean(user?.uid),
          requireMediaForLegacy: true,
          allowGoogleAds: true,
          allowHouseFallback: true,
        });
        if (!isMounted) return;
        if (picked) {
          setAd(normalizeAd(picked));
          setAdState('ready');
        } else {
          setAd(null);
          setAdState('empty');
        }
      } catch {
        if (!isMounted) return;
        setAd(null);
        setAdState('error');
      }
    })();
    return () => { isMounted = false; };
  }, [adData, adSlotEnabled, placement, campaignPlacement, user?.uid, adConfigVersion]);

  const wantsAdSense = Boolean(
    adSlotEnabled &&
      ((adState === 'ready' && ad?.isGoogleAd && ad?.network === 'adsense') ||
        (adState !== 'ready' && adState !== 'loading' && adsenseEligibility.eligible))
  );
  const shouldRenderAdSense = Boolean(wantsAdSense && adsenseEligibility.eligible);

  // Fail closed when a Google AdSense slot was selected by mediation but fails governance/consent/safety:
  // immediately fall back to non-AdSense house discovery instead of leaking an unverified ad request.
  useEffect(() => {
    if (adSlotEnabled && adState === 'ready' && ad?.isGoogleAd && ad?.network === 'adsense' && !adsenseEligibility.eligible) {
      fallbackFromGoogleAd();
    }
  }, [adSlotEnabled, adState, ad?.isGoogleAd, ad?.network, adsenseEligibility.eligible, fallbackFromGoogleAd]);

  // Trigger reference-counted native Google AdMob banner when native network slot is selected
  useEffect(() => {
    if (!adSlotEnabled || adState !== 'ready' || !ad?.isGoogleAd || ad?.network !== 'admob') {
      return undefined;
    }
    let active = true;
    let acquired = false;
    const ownerKey = `${campaignPlacement}:${ad?.id || cardInstanceId}`;
    const bannerOptions = {
      position: 'BOTTOM_CENTER',
      margin: campaignPlacement === 'sparks' ? 76 : 64,
    };

    const startBanner = async () => {
      const res = typeof adMobService.acquireNativeBanner === 'function'
        ? await adMobService.acquireNativeBanner(ownerKey, bannerOptions)
        : await adMobService.showNativeBanner?.(bannerOptions);
      if (!active) {
        if (res?.shown) {
          if (typeof adMobService.releaseNativeBanner === 'function') {
            adMobService.releaseNativeBanner(ownerKey);
          } else {
            adMobService.hideNativeBanner?.();
          }
        }
        return;
      }
      if (res?.shown) {
        acquired = true;
      } else {
        fallbackFromGoogleAd();
      }
    };

    startBanner();

    return () => {
      active = false;
      if (acquired) {
        if (typeof adMobService.releaseNativeBanner === 'function') {
          adMobService.releaseNativeBanner(ownerKey);
        } else {
          adMobService.hideNativeBanner?.();
        }
      }
    };
  }, [adSlotEnabled, adState, ad?.isGoogleAd, ad?.network, ad?.id, campaignPlacement, cardInstanceId, fallbackFromGoogleAd]);

  // Real IntersectionObserver for impression logging
  useEffect(() => {
    const el = cardRef.current;
    const adId = ad?.id;
    if (!el || !adId || hasRecordedImpression || ad?.isGoogleAd) return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            setHasRecordedImpression(true);
            recordAdImpressionOnce(ad, campaignPlacement, `${campaignPlacement}:${adId}`).catch((e) =>
              __log.warn('Ad impression note:', e?.message)
            );
          }
        });
      },
      { threshold: 0.5 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [ad, placement, campaignPlacement, hasRecordedImpression]);

  // Handle CTA Click
  const handleCtaClick = () => {
    const adId = ad?.id;
    if (!adId || ad?.isGoogleAd) return;
    recordAdClick(ad, campaignPlacement).catch((e) => __log.warn('Ad click tracking note:', e?.message));
    const targetUrl = adClickUrl(ad);
    if (targetUrl) {
      if (targetUrl.startsWith('/')) {
        navigate(targetUrl);
      } else if (/^https?:\/\//i.test(targetUrl)) {
        const a = document.createElement('a');
        a.href = targetUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    }
  };

  const handleHideAd = () => {
    setShowMenu(false);
    if (!ad?.id) return;
    hideAdForViewer(ad.id, user?.uid);
    if (ad.campaignId && ad.campaignId !== ad.id) {
      hideAdForViewer(ad.campaignId, user?.uid);
    }
    onAdHidden(ad.id);
    setAd(null);
    setAdState('empty');
  };

  const handleReportAd = async () => {
    setShowMenu(false);
    if (!user?.uid) {
      toast.info('Sign in to report this ad.');
      return;
    }
    if (!ad?.id || ad?.isHouseAd || ad?.isGoogleAd || isReporting) return;
    setIsReporting(true);
    try {
      await getMonetizationService().reportAd(ad.id, placement);
      toast.success('Ad reported. Our team will review it.');
    } catch (err) {
      toast.error(err?.message || 'Could not report this ad.');
    } finally {
      setIsReporting(false);
    }
  };

  if (!adSlotEnabled || adState === 'loading') return null;

  if (shouldRenderAdSense) {
    return (
      <AdSlot
        placement={campaignPlacement}
        adUnitSlotId={ad?.adSlotId || ''}
        safetyContext={{ subjectItem, authorProfile, community, neighbors }}
        pushSlot={(insEl) => adMobService.pushAdSenseSlot(insEl)}
        onUnfilled={fallbackFromGoogleAd}
        onHidden={handleHideAd}
      />
    );
  }

  if (adState === 'ready' && ad?.isGoogleAd && ad?.network === 'admob') {
    return null;
  }

  if (adState !== 'ready' || !ad) {
    return null;
  }

  return (
    <div
      ref={cardRef}
      className={cn(
        'w-full rounded-2xl border overflow-hidden my-4 transition-all duration-300 shadow-sm',
        isDark
          ? (blurEnabled ? 'bg-[#0A1332]/88 border-white/[0.09] text-slate-100' : 'bg-[#0B1435] border-white/[0.11] text-slate-100')
          : 'bg-white border-gray-200 text-gray-900'
      )}
    >
      {/* Header: Brand Avatar, Name, Sponsored Label, Menu */}
      <div className="p-3.5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <LazyImage
            src={ad.brandAvatar}
            alt={ad.brandName}
            className="w-10 h-10 rounded-full object-cover border border-arvdoul-indigo/25 dark:border-[#818CF8]/30"
          />
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold truncate">{ad.brandName}</span>
              <ShieldCheck className="w-3.5 h-3.5 text-sky-400" />
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <span className="font-semibold text-arvdoul-indigo dark:text-[#A5B4FC]">
                {ad.isHouseAd ? 'Arvdoul' : ad.adCategory === 'sponsored' || ad.isSponsored ? 'Sponsored' : 'Ad'}
              </span>
              <span>•</span>
              <span>
                {ad.isHouseAd
                  ? (ad.tag || 'Discovery')
                  : ad.adCategory === 'sponsored' || ad.isSponsored
                    ? (ad.tag || 'Creator Partnership')
                    : (ad.tag || 'Promoted')}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 relative">
          <button
            type="button"
            aria-label="Ad options"
            aria-expanded={showMenu}
            onClick={() => setShowMenu(!showMenu)}
            className={cn(
              'min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg transition cursor-pointer',
              isDark ? 'text-slate-400 hover:text-slate-100 hover:bg-white/10' : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
            )}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {showMenu && (
            <div className={cn(
              'absolute right-0 top-11 w-48 rounded-xl border p-1.5 shadow-xl z-30',
              blurEnabled && 'backdrop-blur-xl',
              isDark ? (blurEnabled ? 'bg-[#0A1332]/95 border-white/[0.1]' : 'bg-[#0B1435] border-white/[0.12]') : 'bg-white border-gray-200 shadow-lg'
            )}>
              <button
                type="button"
                onClick={handleHideAd}
                className="w-full min-h-[44px] text-left px-3 py-2 text-xs text-rose-500 dark:text-rose-400 hover:bg-rose-500/10 rounded-lg cursor-pointer"
              >
                Hide this ad
              </button>
              {!ad.isHouseAd && (
                <button
                  type="button"
                  onClick={handleReportAd}
                  disabled={isReporting}
                  className={cn(
                    'w-full min-h-[44px] text-left px-3 py-2 text-xs rounded-lg cursor-pointer disabled:opacity-50',
                    isDark ? 'text-slate-300 hover:bg-white/5' : 'text-slate-700 hover:bg-slate-100'
                  )}
                >
                  {isReporting ? 'Reporting…' : 'Report ad'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowMenu(false);
                  toast.info('Ads on Arvdoul are matched based on content tags and creator engagement.');
                }}
                className={cn(
                  'w-full min-h-[44px] text-left px-3 py-2 text-xs rounded-lg cursor-pointer',
                  isDark ? 'text-slate-400 hover:bg-white/5' : 'text-slate-600 hover:bg-slate-100'
                )}
              >
                Why this ad?
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Ad Title & Description */}
      <div className="px-4 pb-2">
        <h4 className="text-sm font-bold leading-snug">{ad.title}</h4>
        <p className={cn(
          'text-xs mt-1 line-clamp-2 leading-relaxed',
          isDark ? 'text-slate-400' : 'text-slate-600'
        )}>
          {ad.description}
        </p>
      </div>

      {/* Media creative */}
      {ad.mediaUrl && (
        <button
          type="button"
          onClick={handleCtaClick}
          aria-label={ad.ctaText || 'Learn more about this sponsored post'}
          className="relative block w-full aspect-video bg-[#050B21] cursor-pointer overflow-hidden group text-left"
        >
          <LazyImage
            src={ad.mediaUrl}
            alt={ad.title}
            className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-60" />

          <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between">
            <span className={cn('text-[11px] font-mono text-white/90 px-2 py-0.5 rounded-md', blurEnabled ? 'bg-black/60 backdrop-blur' : 'bg-black/80')}>
              {ad.isHouseAd ? 'arvdoul.com' : 'arvdoul.com/sponsor'}
            </span>
            <div
              className={cn('flex items-center gap-1.5 text-xs font-bold text-white px-3 py-1 rounded-lg group-hover:opacity-90 transition', blurEnabled && 'backdrop-blur')}
              style={{ background: BRAND_GRADIENT }}
            >
              <span>{ad.ctaText || 'Learn More'}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </div>
          </div>
        </button>
      )}

      {/* Bottom CTA Bar */}
      <div className="p-3 flex items-center justify-between border-t border-inherit">
        <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-arvdoul-indigo dark:text-[#A5B4FC]" />
          <span>
            {ad.isHouseAd
              ? 'Arvdoul Discovery'
              : ad.adCategory === 'sponsored' || ad.isSponsored
                ? 'Sponsored Creator Content'
                : 'Verified Ad Center'}
          </span>
        </div>

        <button
          type="button"
          onClick={handleCtaClick}
          className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-white shadow-md hover:scale-105 active:scale-95 transition cursor-pointer"
          style={{ background: BRAND_GRADIENT }}
        >
          {ad.ctaText || (ad.adCategory === 'sponsored' || ad.isSponsored ? 'Learn More' : 'Visit Site')}
        </button>
      </div>
    </div>
  );
}
