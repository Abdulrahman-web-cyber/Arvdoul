// src/components/Ads/SponsoredPostCard.jsx
//
// ARVDOUL SPONSORED AD CARD & REWARDED AD SYSTEM
// Supports light & dark themes, real Firestore impression & click tracking, and Rewarded Ad video modal

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from 'framer-motion';
import { Sparkles, ExternalLink, MoreHorizontal, Gift, CheckCircle2, ShieldCheck, X, Award } from "lucide-react";
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { getMonetizationService } from '../../services/monetizationService';
import advertisingService from '../../services/advertisingService';
import { adMobService, getAdNetworkConfig } from '../../services/adMobService';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import { logIgnored } from '../../utils/logIgnored.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { useFeatureFlag } from '../../hooks/useFeatureFlag.js';
import { XP_RULES } from '../../shared/levelConfig.cjs';

const adMediaUrl = (ad) => ad?.mediaUrl || ad?.media?.url || ad?.imageUrl || ad?.thumbnailUrl || null;
const adClickUrl = (ad) => ad?.clickUrl || ad?.destinationUrl || ad?.link || ad?.url || null;
const adBrandName = (ad) => ad?.brandName || ad?.advertiserName || ad?.title || 'Sponsored';
const adBrandAvatar = (ad) => ad?.brandAvatar || ad?.advertiserAvatar || ad?.logoUrl || '/assets/ad-fallback.png';
const adCtaText = (ad) => ad?.ctaText || ad?.ctaLabel || ad?.cta || 'Learn More';

const toAdPlacement = (placement) => {
  if (placement === 'feed') return 'home';
  if (placement === 'search' || placement === 'sparks' || placement === 'explore' || placement === 'home') {
    return placement;
  }
  return 'home';
};

const hiddenAdsKey = (uid) => `arvdoul_hidden_ads_${uid || 'anon'}`;
const readHiddenAdIds = (uid) => {
  try {
    return new Set(JSON.parse(localStorage.getItem(hiddenAdsKey(uid)) || '[]'));
  } catch {
    return new Set();
  }
};

const normalizeAd = (ad) => (ad ? {
  ...ad,
  isCampaignAd: Boolean(ad.campaignId || ad.isCampaignAd),
  brandName: adBrandName(ad),
  brandAvatar: adBrandAvatar(ad),
  title: ad.headline || ad.title || adBrandName(ad),
  description: ad.description || ad.body || '',
  mediaUrl: adMediaUrl(ad),
  clickUrl: adClickUrl(ad) || (ad.sourcePostId ? `/post/${ad.sourcePostId}` : null),
  ctaText: adCtaText(ad),
} : ad);

export default function SponsoredPostCard({
  adData = null,
  placement = 'home',
  onAdHidden = () => {},
}) {
  const navigate = useNavigate();
  const { theme } = useTheme();
  const isDark = theme !== 'light';
  const { user } = useAuth();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const campaignDeliveryEnabled = useFeatureFlag('ads.campaign_delivery');
  const searchSponsoredEnabled = useFeatureFlag('search.sponsored_ads');
  const campaignPlacement = toAdPlacement(placement);
  const adSlotEnabled = campaignDeliveryEnabled && (campaignPlacement !== 'search' || searchSponsoredEnabled);

  const [ad, setAd] = useState(adData ? normalizeAd(adData) : null);
  const [adState, setAdState] = useState(adData ? 'ready' : 'loading');
  const [showMenu, setShowMenu] = useState(false);
  const [hasRecordedImpression, setHasRecordedImpression] = useState(false);

  // Rewarded Ad Modal state (only active for legacy `ads` inventory supporting watchAd)
  const [isWatchingModalOpen, setIsWatchingModalOpen] = useState(false);
  const [countdown, setCountdown] = useState(15);
  const [isRewarded, setIsRewarded] = useState(false);
  const [isClaiming, setIsClaiming] = useState(false);

  const cardRef = useRef(null);
  const countdownIntervalRef = useRef(null);
  const adSensePushedRef = useRef(false);

  const webAdConfigured = adMobService.isWebAdSenseConfigured(placement);
  const adNetCfg = webAdConfigured ? getAdNetworkConfig() : null;
  const webAdSlot = webAdConfigured ? adMobService.getWebSlotId(placement) : '';

  useEffect(() => () => {
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
  }, []);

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
    if (!user?.uid) {
      setAd(null);
      setAdState('empty');
      return undefined;
    }
    let isMounted = true;
    setAdState('loading');
    setHasRecordedImpression(false);
    (async () => {
      try {
        const hidden = readHiddenAdIds(user?.uid);
        // 1. Prefer real Advertiser Center campaigns (60s deduplicated cache)
        const campRes = await advertisingService
          .getEligibleFeedAds(campaignPlacement, 5)
          .catch(() => null);
        if (!isMounted) return;

        const eligibleCampaigns = Array.isArray(campRes?.ads) ? campRes.ads : [];
        const pickedCampaign = eligibleCampaigns.find(
          (c) => c && !hidden.has(c.id) && (adMediaUrl(c) || c.headline || c.body || c.title)
        );
        if (pickedCampaign) {
          setAd(normalizeAd({ ...pickedCampaign, isCampaignAd: true }));
          setAdState('ready');
          return;
        }

        // 2. Fallback to platform rewarded `ads` inventory
        const fetchedAd = await getMonetizationService().getAd(placement, user?.uid);
        if (!isMounted) return;
        if (fetchedAd && adMediaUrl(fetchedAd) && !hidden.has(fetchedAd.id)) {
          setAd(normalizeAd(fetchedAd));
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
  }, [adData, adSlotEnabled, placement, campaignPlacement, user?.uid]);

  useEffect(() => {
    if ((adState !== 'empty' && adState !== 'error') || !webAdConfigured || adSensePushedRef.current) {
      return undefined;
    }
    let active = true;
    adMobService.initialize().then((ready) => {
      if (!active || !ready || adSensePushedRef.current) return;
      try {
        if (typeof window !== 'undefined') {
          window.adsbygoogle = window.adsbygoogle || [];
          window.adsbygoogle.push({});
          adSensePushedRef.current = true;
        }
      } catch (e) {
        __log.warn('AdSense slot push skipped:', e?.message);
      }
    });
    return () => { active = false; };
  }, [adState, webAdConfigured]);

  // Real IntersectionObserver for impression logging
  useEffect(() => {
    const el = cardRef.current;
    const adId = ad?.id;
    if (!el || !adId || hasRecordedImpression) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            setHasRecordedImpression(true);
            try {
              if (ad?.campaignId) {
                advertisingService.recordAdDeliveryEvent({
                  campaignId: ad.campaignId,
                  eventType: 'impression',
                  placement: campaignPlacement,
                }).catch((e) => __log.warn('Campaign ad impression note:', e?.message));
              } else {
                getMonetizationService().recordAdImpression(adId, placement);
              }
            } catch (e) {
              __log.warn('Ad impression not recorded', e?.message);
            }
          }
        });
      },
      { threshold: 0.5 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [ad?.id, ad?.campaignId, placement, campaignPlacement, hasRecordedImpression]);

  // Handle CTA Click
  const handleCtaClick = () => {
    const adId = ad?.id;
    if (!adId) return;
    try {
      if (ad?.campaignId) {
        advertisingService.recordAdDeliveryEvent({
          campaignId: ad.campaignId,
          eventType: 'click',
          placement: campaignPlacement,
        }).catch(logIgnored('src/components/Ads/SponsoredPostCard.jsx:clickDelivery'));
        advertisingService.trackAdConversion({
          campaignId: ad.campaignId,
          eventType: 'click',
          valueCents: 0,
        }).catch(logIgnored('src/components/Ads/SponsoredPostCard.jsx:clickConversion'));
      } else {
        getMonetizationService().recordAdImpression(adId, `${placement}_click`);
      }
    } catch (e) {
      __log.warn('Ad click tracking note:', e?.message);
    }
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

  // Start Rewarded Ad Watch (only for legacy `ads` inventory)
  const handleStartWatch = async () => {
    if (ad?.isCampaignAd || !ad?.id) return;
    if (adMobService.isNativeAdMobConfigured()) {
      setIsClaiming(true);
      try {
        const nativeRes = await adMobService.showNativeRewardedAd();
        if (nativeRes?.shown && nativeRes?.rewarded) {
          const svc = getMonetizationService();
          const rewardResult = await svc.watchAd(placement, ad.id, 15, {
            network: 'admob',
            adUnitId: nativeRes.adUnitId,
          });
          const xp = Number(rewardResult?.xpAwarded) || 0;
          toast.success(xp > 0 ? `You earned +${xp} XP! Rewarded ads are non-cash.` : 'Ad completed. Daily XP cap reached.', {
            description: 'Reward verified and credited to your balance.',
          });
          return;
        }
      } catch (err) {
        toast.error('Reward verification failed: ' + (err?.message || 'Try again'));
        return;
      } finally {
        setIsClaiming(false);
      }
    }

    setIsWatchingModalOpen(true);
    setCountdown(15);
    setIsRewarded(false);

    if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);

    countdownIntervalRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(countdownIntervalRef.current);
          setIsRewarded(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  // Claim Ad Coin Reward
  const handleClaimReward = async () => {
    if (!ad?.id || ad?.isCampaignAd) return;
    setIsClaiming(true);
    try {
      const svc = getMonetizationService();
      const rewardResult = await svc.watchAd(placement, ad.id, 15);
      const xp = Number(rewardResult?.xpAwarded) || 0;
      toast.success(`You earned +${xp} XP! Rewarded ads are non-cash.`, {
        description: 'Rewarded ads grant XP only — no cash or coins.',
      });
      setIsWatchingModalOpen(false);
    } catch (err) {
      toast.error('Could not claim reward: ' + (err?.message || 'Try again'));
    } finally {
      setIsClaiming(false);
    }
  };

  const handleHideAd = () => {
    setShowMenu(false);
    if (!ad?.id) return;
    try {
      const key = hiddenAdsKey(user?.uid);
      const list = JSON.parse(localStorage.getItem(key) || '[]');
      if (!list.includes(ad.id)) localStorage.setItem(key, JSON.stringify([...list, ad.id].slice(-100)));
    } catch (e) {
      __log.warn('Hidden-ad record write failed', e?.message);
    }
    onAdHidden(ad.id);
    setAd(null);
    setAdState('empty');
  };

  const [isReporting, setIsReporting] = useState(false);
  const handleReportAd = async () => {
    setShowMenu(false);
    if (!ad?.id || isReporting) return;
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

  if (adState !== 'ready' || !ad) {
    if (webAdConfigured && adNetCfg?.adSenseClientId && webAdSlot) {
      return (
        <div
          className={cn(
            "w-full rounded-2xl border my-4 overflow-hidden",
            isDark
              ? (blurEnabled ? "bg-[#060B24]/90 border-white/10 text-white" : "bg-[#080F2E] border-white/12 text-white")
              : "bg-white border-gray-200 text-gray-900"
          )}
        >
          <div className="px-3.5 pt-2.5 pb-1 flex items-center justify-between text-[11px] text-gray-400">
            <span className="font-semibold text-purple-400">Sponsored</span>
            <span>Partner Network</span>
          </div>
          <div className="px-3 pb-3">
            <ins
              className="adsbygoogle block w-full"
              style={{ display: 'block' }}
              data-ad-client={adNetCfg.adSenseClientId}
              data-ad-slot={webAdSlot}
              data-ad-format="auto"
              data-full-width-responsive="true"
            />
          </div>
        </div>
      );
    }
    return null;
  }

  return (
    <>
      <div
        ref={cardRef}
        className={cn(
          "w-full rounded-2xl border overflow-hidden my-4 transition-all duration-300 shadow-sm",
          isDark
            ? (blurEnabled ? "bg-[#060B24]/90 border-white/10 text-white" : "bg-[#080F2E] border-white/12 text-white")
            : "bg-white border-gray-200 text-gray-900"
        )}
      >
        {/* Header: Brand Avatar, Name, Sponsored Pill, Menu */}
        <div className="p-3.5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <LazyImage
              src={ad.brandAvatar}
              alt={ad.brandName}
              className="w-10 h-10 rounded-full object-cover border border-purple-500/30"
            />
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold truncate">{ad.brandName}</span>
                <ShieldCheck className="w-3.5 h-3.5 text-blue-400" />
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <span className="font-semibold text-purple-400">Sponsored</span>
                <span>•</span>
                <span>{ad.tag || 'Promoted'}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 relative">
            {/* Rewarded Button: Watch for XP (only for network ads backed by ads/{adId}) */}
            {!ad.isCampaignAd && (
              <button
                type="button"
                onClick={handleStartWatch}
                className="flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 hover:bg-amber-500/25 transition cursor-pointer tabular-nums"
                title="Watch full ad to earn XP"
              >
                <Gift className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
                <span>+{XP_RULES.ad_reward_claimed.xp} XP</span>
              </button>
            )}

            {/* Options Menu */}
            <button
              type="button"
              aria-label="Ad options"
              aria-expanded={showMenu}
              onClick={() => setShowMenu(!showMenu)}
              className={cn(
                "min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg transition cursor-pointer",
                isDark ? "text-gray-400 hover:text-white hover:bg-white/10" : "text-slate-500 hover:text-slate-900 hover:bg-slate-100"
              )}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {showMenu && (
              <div className={cn(
                "absolute right-0 top-11 w-48 rounded-xl border p-1.5 shadow-xl z-30",
                blurEnabled && "backdrop-blur-xl",
                isDark ? (blurEnabled ? "bg-[#03071B]/95 border-white/10" : "bg-[#080F2E] border-white/12") : "bg-white border-gray-200 shadow-lg"
              )}>
                <button
                  type="button"
                  onClick={handleHideAd}
                  className="w-full min-h-[44px] text-left px-3 py-2 text-xs text-rose-500 dark:text-rose-400 hover:bg-rose-500/10 rounded-lg cursor-pointer"
                >
                  Hide this ad
                </button>
                <button
                  type="button"
                  onClick={handleReportAd}
                  disabled={isReporting}
                  className={cn(
                    "w-full min-h-[44px] text-left px-3 py-2 text-xs rounded-lg cursor-pointer disabled:opacity-50",
                    isDark ? "text-gray-300 hover:bg-white/5" : "text-slate-700 hover:bg-slate-100"
                  )}
                >
                  {isReporting ? 'Reporting…' : 'Report ad'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowMenu(false);
                    toast.info('Ads on Arvdoul are matched based on content tags and creator engagement.');
                  }}
                  className={cn(
                    "w-full min-h-[44px] text-left px-3 py-2 text-xs rounded-lg cursor-pointer",
                    isDark ? "text-gray-400 hover:bg-white/5" : "text-slate-600 hover:bg-slate-100"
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
            "text-xs mt-1 line-clamp-2 leading-relaxed",
            isDark ? "text-gray-400" : "text-slate-600"
          )}>
            {ad.description}
          </p>
        </div>

        {/* Media creative (High-res image / preview) */}
        {ad.mediaUrl && (
          <button
            type="button"
            onClick={handleCtaClick}
            aria-label={ad.ctaText || 'Learn more about this sponsored post'}
            className="relative block w-full aspect-video bg-black/40 cursor-pointer overflow-hidden group text-left"
          >
            <LazyImage
              src={ad.mediaUrl}
              alt={ad.title}
              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-60" />

            {/* Bottom action bar inside media */}
            <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between">
              <span className={cn("text-[11px] font-mono text-white/90 px-2 py-0.5 rounded-md", blurEnabled ? "bg-black/60 backdrop-blur" : "bg-black/80")}>
                arvdoul.com/sponsor
              </span>
              <div
                className={cn("flex items-center gap-1.5 text-xs font-bold text-white px-3 py-1 rounded-lg group-hover:opacity-90 transition", blurEnabled && "backdrop-blur")}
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
          <div className="text-[11px] text-gray-400 flex items-center gap-1">
            <Sparkles className="w-3.5 h-3.5 text-purple-400" />
            <span>Verified Arvdoul Sponsor</span>
          </div>

          <button
            type="button"
            onClick={handleCtaClick}
            className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-white shadow-md hover:scale-105 active:scale-95 transition cursor-pointer"
            style={{ background: BRAND_GRADIENT }}
          >
            {ad.ctaText || 'Visit Sponsor'}
          </button>
        </div>
      </div>

      {/* Interactive Rewarded Ad Modal */}
      <AnimatePresence>
        {isWatchingModalOpen && (
          <div className={cn(
            "fixed inset-0 z-50 flex items-center justify-center p-4",
            blurEnabled ? "bg-black/80 backdrop-blur-md" : "bg-black/85"
          )}>
            <motion.div
              initial={motionEnabled ? { scale: 0.9, opacity: 0 } : false}
              animate={{ scale: 1, opacity: 1 }}
              exit={motionEnabled ? { scale: 0.9, opacity: 0 } : { opacity: 1 }}
              transition={motionEnabled ? undefined : { duration: 0 }}
              className={cn(
                "w-full max-w-lg rounded-3xl border overflow-hidden p-6 shadow-2xl relative",
                isDark ? "bg-[#0B1435] border-white/[0.14] text-white" : "bg-white border-gray-200 text-gray-900"
              )}
            >
              {/* Close button */}
              <button
                type="button"
                aria-label="Close rewarded ad modal"
                onClick={() => {
                  if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
                  setIsWatchingModalOpen(false);
                }}
                className={cn(
                  "absolute top-3 right-3 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full transition cursor-pointer",
                  isDark ? "bg-white/10 hover:bg-white/20 text-gray-300 hover:text-white" : "bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-slate-900"
                )}
              >
                <X className="w-4 h-4" />
              </button>

              <div className="flex items-center gap-2 mb-3">
                <Award className="w-5 h-5 text-amber-500 dark:text-amber-400" />
                <span className="text-xs font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                  Rewarded Experience
                </span>
              </div>

              <h3 className="text-lg font-black mb-1">{ad.title}</h3>
              <p className={cn("text-xs mb-4", isDark ? "text-gray-400" : "text-slate-600")}>{ad.description}</p>

              {/* Video/Media presentation */}
              <div className={cn("relative aspect-video rounded-2xl overflow-hidden mb-5 border", isDark ? "border-white/10" : "border-slate-200")}>
                <LazyImage src={ad.mediaUrl} alt={ad.title} className="w-full h-full object-cover" />
                <div className="absolute inset-0 bg-black/40 flex flex-col items-center justify-center">
                  {!isRewarded ? (
                    <div className="flex flex-col items-center gap-2">
                      <div className={cn(
                        "w-14 h-14 rounded-full border-4 border-amber-400 border-t-transparent flex items-center justify-center",
                        motionEnabled && "animate-spin"
                      )}>
                        <span className="text-base font-black text-amber-400 font-mono tabular-nums">{countdown}s</span>
                      </div>
                      <p className="text-xs font-semibold text-white/90 tabular-nums">Watch {countdown}s to claim reward</p>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2">
                      <CheckCircle2 className="w-12 h-12 text-emerald-400" />
                      <p className="text-sm font-bold text-white">Reward Unlocked!</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Action */}
              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={handleCtaClick}
                  className={cn(
                    "min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition",
                    isDark
                      ? "text-gray-300 hover:text-white bg-white/5 hover:bg-white/10 border-white/10"
                      : "text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 border-slate-200"
                  )}
                >
                  Visit Website
                </button>

                <button
                  type="button"
                  onClick={handleClaimReward}
                  disabled={!isRewarded || isClaiming}
                  className={cn(
                    "min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-white shadow-lg flex items-center gap-2 transition-all cursor-pointer tabular-nums",
                    isRewarded
                      ? "bg-gradient-to-r from-amber-500 to-amber-600 hover:scale-105 active:scale-95"
                      : "bg-gray-500 dark:bg-gray-700 opacity-50 cursor-not-allowed"
                  )}
                >
                  <Gift className="w-4 h-4" />
                  <span>{isClaiming ? "Claiming..." : `Claim +${XP_RULES.ad_reward_claimed.xp} XP`}</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
