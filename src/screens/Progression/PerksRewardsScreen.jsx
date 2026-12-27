// src/screens/Progression/PerksRewardsScreen.jsx
//
// View Perks, Level Milestone Coin Rewards, Virtual Gifts, and Prestige Benefits.
// Consumes canonical shared/levelConfig.cjs and adheres to Zero-Pill discipline.

import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import {
  LEVEL_PERKS,
  GIFT_CATALOG,
  getRankTitle,
  getCitizenTier,
  getLevelInfo,
  getPrestigeInfo,
  formatCoinsAsUsd,
  XP_RULES,
  MAX_LEVEL,
  ROYAL_ELIGIBILITY,
} from '../../shared/levelConfig.cjs';
import { Gift, Coins, Crown, Lock, CheckCircle2, Send, Zap, ArrowRight, UserCheck, Compass, Award, Star, RefreshCw } from "lucide-react";
import { CitizenTierIcon, PerkIcon, GiftCatalogIcon } from '../../components/Shared/ProgressionIcons.jsx';
import { getMonetizationService } from '../../services/monetizationService.js';
import { getUserService } from '../../services/userService.js';
import { levelSystemService } from '../../services/levelSystemService.js';
import { cn } from '../../lib/utils';
import { toast } from 'sonner';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

const TABS = [
  { id: 'all', label: 'All Rewards & Gifts' },
  { id: 'perks', label: 'Level Perks' },
  { id: 'gifts', label: 'Virtual Gifts' },
  { id: 'prestige', label: 'Prestige' },
];

export default function PerksRewardsScreen() {
  const navigate = useNavigate();
  const { user, userProfile } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { tier, blurEnabled } = useAdaptiveMaterial();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));

  const authProfile = userProfile || user;
  const authProfileRef = useRef(authProfile);
  authProfileRef.current = authProfile;
  const uid = authProfile?.uid || user?.uid || null;

  const [liveProfile, setLiveProfile] = useState(null);
  const [liveBalance, setLiveBalance] = useState(undefined);
  const [liveLevelInfo, setLiveLevelInfo] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [activeTab, setActiveTab] = useState('all');

  const fetchLive = useCallback(async () => {
    if (!uid) return;
    setLoadError(null);
    const snapshot = authProfileRef.current;
    try {
      const requests = [
        getMonetizationService().getBalance(uid),
        levelSystemService.getLevelInfo(uid),
      ];
      if (!snapshot?.activeDaysCount) {
        requests.push(getUserService().getUserProfile(uid, uid));
      }
      const [balRes, lvlRes, profRes] = await Promise.allSettled(requests);
      if (balRes.status === 'fulfilled') {
        setLiveBalance(typeof balRes.value === 'number' ? balRes.value : null);
      }
      if (lvlRes.status === 'fulfilled' && lvlRes.value) {
        setLiveLevelInfo(lvlRes.value);
      }
      if (profRes?.status === 'fulfilled' && profRes.value) {
        setLiveProfile(profRes.value);
      }
      if (balRes.status === 'rejected' && lvlRes.status === 'rejected' && (!profRes || profRes.status === 'rejected')) {
        setLoadError('Could not load live rewards and balance.');
      }
    } catch (err) {
      setLoadError(err?.message || 'Could not load live rewards data.');
      __log.warn('[PerksRewards] live fetch failed:', err?.message);
    }
  }, [uid]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!cancelled) await fetchLive();
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchLive]);

  const profile = liveProfile || authProfile;
  const storedLevel = liveLevelInfo?.level != null
    ? Number(liveLevelInfo.level)
    : (profile?.level != null ? Number(profile.level) : null);
  const hasStoredLevel = storedLevel != null && Number.isFinite(storedLevel);
  const currentLevel = hasStoredLevel ? storedLevel : null;

  // An unknown balance stays null: '0 Coins ($0.00)' would claim an empty
  // treasury, and `>= g.coins` would then wrongly show 'insufficient funds'.
  const coinsRaw = liveBalance !== undefined ? liveBalance : profile?.coins;
  const userCoins = coinsRaw === null || coinsRaw === undefined || Number.isNaN(Number(coinsRaw))
    ? null
    : Number(coinsRaw);

  // An unknown active-day count is treated as the conservative floor (0), not a
  // fabricated "1 day" that bumps a citizen tier; `getCitizenTier` floors at 0.
  const activeDaysRaw = profile?.activeDaysCount ?? profile?.activeDays;
  const activeDays = Number.isFinite(Number(activeDaysRaw)) ? Number(activeDaysRaw) : 0;

  // An unwritten experience total is unknown, not 0 XP — deriving the level
  // bar from a fabricated 0 would claim progress the profile has not earned.
  const experienceRaw = liveLevelInfo?.experience ?? profile?.experience;
  const hasExperience = experienceRaw != null && Number.isFinite(Number(experienceRaw));
  const experience = hasExperience ? Number(experienceRaw) : 0;

  const citizenTier = useMemo(() => (hasStoredLevel ? getCitizenTier(currentLevel, activeDays) : null), [hasStoredLevel, currentLevel, activeDays]);
  const prestige = useMemo(() => (hasStoredLevel ? getPrestigeInfo(currentLevel) : null), [hasStoredLevel, currentLevel]);
  const levelInfo = useMemo(
    () => (liveLevelInfo && hasExperience ? liveLevelInfo : getLevelInfo(experience)),
    [liveLevelInfo, hasExperience, experience]
  );

  const unlockedPerks = useMemo(() => (hasStoredLevel ? LEVEL_PERKS.filter((p) => currentLevel >= p.minLevel) : []), [hasStoredLevel, currentLevel]);
  const handleSendGiftClick = (gift) => {
    toast.info(`Open a friend or creator's profile to send the ${gift.name} (${gift.coins} coins).`);
    navigate('/connections');
  };

  return (
    <div className={cn(
      "min-h-[100dvh] pb-28 transition-colors duration-200 relative",
      'arv-page'
    )}>
      {/* Top Hairline Accent */}
      <span
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-[2px] z-30"
        style={{ background: BRAND_GRADIENT }}
      />

      {/* Sticky Utility & Tab Header */}
      <div
        data-material-tier={tier}
        className={cn(
          "sticky top-0 z-20 border-b transition-colors",
          blurEnabled ? "backdrop-blur" : "",
          isDark
            ? (blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-white/[0.08]" : "bg-arv-canvas border-white/[0.08]")
            : (blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-arv-line" : "bg-arv-canvas border-arv-line")
        )}
      >
        <div className="max-w-4xl mx-auto px-4 pt-3 pb-2 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 text-xs">
            <span className={cn("font-semibold", isDark ? "text-arv-ink-muted" : "text-arv-ink")}>
              Perks &amp; Rewards
            </span>
            <span aria-hidden="true" className="text-arv-ink-muted">·</span>
            <span className={cn("font-semibold tabular-nums", isDark ? "text-[var(--arv-warning)]" : "text-[var(--arv-warning)]")}>
              {userCoins == null ? '— Coins' : `${userCoins.toLocaleString()} Coins (${formatCoinsAsUsd(userCoins)})`}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('/levels')}
              className={cn(
                "min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors cursor-pointer inline-flex items-center gap-1.5",
                isDark ? "border-white/15 hover:bg-white/[0.06] text-arv-ink-muted" : "border-arv-line bg-white hover:bg-[var(--arv-surface-hover)] text-arv-ink"
              )}
            >
              <Compass className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Roadmap</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/progress')}
              className={cn(
                "min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors cursor-pointer",
                isDark ? "border-white/15 hover:bg-white/[0.06] text-arv-ink-muted" : "border-arv-line bg-white hover:bg-[var(--arv-surface-hover)] text-arv-ink"
              )}
            >
              Level Progression
            </button>
            <button
              type="button"
              onClick={() => navigate('/wallet')}
              className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-onmedia whitespace-nowrap shrink-0 cursor-pointer"
              style={{ background: BRAND_GRADIENT }}
            >
              Coins Treasury
            </button>
          </div>
        </div>

        {/* Underline Filter Navigation */}
        <div
          role="tablist"
          aria-label="Perks sections"
          className="max-w-4xl mx-auto px-4 flex items-center gap-1 overflow-x-auto no-scrollbar"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            const label = tab.id === 'perks' ? `${tab.label} (${unlockedPerks.length})` : tab.label;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "relative min-h-[44px] px-3 py-2 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer",
                  active
                    ? isDark ? "text-onmedia" : "text-arv-ink"
                    : isDark ? "text-arv-ink-muted hover:text-arv-ink-muted" : "text-arv-ink-secondary hover:text-arv-ink"
                )}
              >
                <span>{label}</span>
                {active && (
                  <span
                    className="absolute bottom-0 left-3 right-3 h-0.5 rounded-full"
                    style={{ background: BRAND_GRADIENT }}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-5 sm:py-6 space-y-6">
        {loadError && (
          <div className={cn("p-4 rounded-2xl border flex items-center justify-between gap-3", isDark ? "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-[var(--arv-error)]" : "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[var(--arv-error)] text-[var(--arv-error)]")}>
            <span className="text-xs font-semibold">{loadError}</span>
            <button
              type="button"
              onClick={fetchLive}
              className={cn("min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer", isDark ? "border-white/15 bg-white/10 text-onmedia" : "border-[var(--arv-error)] bg-white text-[var(--arv-error)]")}
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Hero Overview */}
        <section className={cn(
          "rounded-3xl border p-6 sm:p-7 space-y-5 transition-colors backdrop-blur",
          isDark
            ? "bg-white/[0.03] border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
            : "bg-white/90 border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm"
        )}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs">
                <span className={cn("w-7 h-7 rounded-lg border flex items-center justify-center shrink-0", isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)]" : "bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)]")}>
                  {hasStoredLevel ? <CitizenTierIcon tier={citizenTier?.tier} className="w-4 h-4" /> : <Compass className="w-4 h-4" aria-hidden="true" />}
                </span>
                <span className={cn("font-semibold", isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]")}>
                  {hasStoredLevel ? `${citizenTier?.tier || '—'} Standing · Level ${currentLevel}` : 'Standing unavailable'}
                </span>
                {hasStoredLevel && prestige?.isPrestige && (
                  <>
                    <span aria-hidden="true" className="text-arv-ink-muted">·</span>
                    <span className={cn("font-semibold", isDark ? "text-[var(--arv-warning)]" : "text-[var(--arv-warning)]")}>
                      Prestige {prestige?.prestigeRoman}
                    </span>
                  </>
                )}
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
                {hasStoredLevel ? `${getRankTitle(currentLevel)} Rank Capabilities` : 'Rank Capabilities'}
              </h1>
              <p className={cn("text-xs sm:text-sm max-w-lg", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                Your level unlocks creation tools, virtual gift sending, level-up coin grants, and civic poll participation.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 shrink-0">
              <div className={cn(
                "p-3.5 rounded-2xl border text-center space-y-0.5 min-w-[120px]",
                isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]" : "bg-arv-canvas-elevated border-arv-line"
              )}>
                <div className="text-[11px] font-medium text-arv-ink-secondary">Treasury</div>
                <div className={cn("text-lg font-bold flex items-center justify-center gap-1 tabular-nums", isDark ? "text-[var(--arv-warning)]" : "text-[var(--arv-warning)]")}>
                  <Coins className="w-4 h-4 shrink-0" />
                  <span>{userCoins == null ? '—' : userCoins.toLocaleString()}</span>
                </div>
                <div className="text-[11px] text-arv-ink-secondary tabular-nums">
                  {userCoins == null ? 'Balance unavailable' : formatCoinsAsUsd(userCoins)}
                </div>
              </div>

              <div className={cn(
                "p-3.5 rounded-2xl border text-center space-y-0.5 min-w-[120px]",
                isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]" : "bg-arv-canvas-elevated border-arv-line"
              )}>
                <div className="text-[11px] font-medium text-arv-ink-secondary">Perks Earned</div>
                <div className="text-lg font-bold text-[var(--arv-success)] flex items-center justify-center gap-1 tabular-nums">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{unlockedPerks.length}</span>
                </div>
                <div className="text-[11px] text-arv-ink-secondary tabular-nums">of {LEVEL_PERKS.length} Total</div>
              </div>
            </div>
          </div>

          {/* Stage Experience Bar */}
          <div className={cn("pt-4 border-t space-y-2", isDark ? "border-white/[0.08]" : "border-arv-line")}>
            <div className="flex items-center justify-between text-xs">
              <span className={isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary"}>Stage Experience Progress</span>
              <span className={cn("font-semibold tabular-nums", isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]")}>
                {!hasExperience
                  ? '—'
                  : levelInfo.isMaxLevel
                    ? 'Ascendant'
                    : `${levelInfo.xpToNext} XP to Level ${levelInfo.level + 1}`}
              </span>
            </div>
            <div className={cn("w-full h-2 rounded-full overflow-hidden", isDark ? "bg-white/[0.08]" : "bg-arv-surface-secondary")}>
              {hasExperience ? (
                <div
                  className="h-full rounded-full transition-all duration-700"
                  style={{
                    width: `${levelInfo.progress}%`,
                    background: BRAND_GRADIENT,
                  }}
                />
              ) : (
                <div className="h-full w-full bg-[repeating-linear-gradient(45deg,transparent,transparent_6px,rgba(148,163,184,0.25)_6px,rgba(148,163,184,0.25)_12px)]" />
              )}
            </div>
          </div>
        </section>

        {/* 1. VIRTUAL GIFTS & TIP REWARDS */}
        {(activeTab === 'all' || activeTab === 'gifts') && (
          <section className={cn(
            "rounded-3xl border p-5 sm:p-7 space-y-5",
            isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.08]" : "bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm"
          )}>
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <div className="flex items-center gap-2">
                  <Gift className="w-5 h-5 text-[var(--arv-error)] shrink-0" />
                  <h2 className="text-base sm:text-lg font-bold tracking-tight">
                    Virtual Gifts &amp; Creator Patronage
                  </h2>
                </div>
                <p className={cn("text-xs mt-1", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                  Share virtual gifts with friends and creators across Arvdoul. Sending gifts awards{' '}
                  <span className={cn("font-semibold", isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]")}>
                    +{XP_RULES.gift_received.xp} XP
                  </span>{' '}
                  to recipients.
                </p>
              </div>

              <button
                type="button"
                onClick={() => navigate('/connections')}
                className={cn(
                  "min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer border",
                  isDark ? "bg-white/[0.05] hover:bg-white/10 border-white/10 text-onmedia" : "bg-arv-canvas-elevated hover:bg-[var(--arv-surface-hover)] border-arv-line text-arv-ink"
                )}
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>Browse Friends</span>
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-3">
              {GIFT_CATALOG.map((g) => {
                const canAfford = userCoins != null && userCoins >= g.coins;
                return (
                  <div
                    key={g.id}
                    className={cn(
                      "p-3 rounded-2xl border text-center transition-colors flex flex-col justify-between gap-2",
                      isDark
                        ? "bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] hover:bg-arv-canvas border-white/[0.08]"
                        : "bg-arv-canvas-elevated hover:bg-white border-arv-line"
                    )}
                  >
                    <div className={cn("w-11 h-11 mx-auto rounded-2xl border flex items-center justify-center my-1", isDark ? "bg-white/[0.04] border-white/[0.08]" : "bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]")}>
                      <GiftCatalogIcon giftId={g.id} className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-xs">{g.name}</h3>
                      <div className={cn("flex items-center justify-center gap-1 text-xs font-bold mt-0.5 tabular-nums", isDark ? "text-[var(--arv-warning)]" : "text-[var(--arv-warning)]")}>
                        <Coins className="w-3 h-3 shrink-0" />
                        <span>{g.coins}</span>
                      </div>
                      <div className="text-[11px] text-arv-ink-secondary tabular-nums">
                        {formatCoinsAsUsd(g.coins)}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleSendGiftClick(g)}
                      className={cn(
                        "min-h-[44px] py-2 px-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer w-full flex items-center justify-center gap-1 whitespace-nowrap",
                        canAfford
                          ? "bg-[var(--arv-brand-violet)] hover:bg-[var(--arv-surface-selected)] text-onmedia"
                          : isDark
                            ? "bg-white/[0.08] text-arv-ink-muted hover:bg-white/15"
                            : "bg-arv-surface-secondary text-arv-ink hover:bg-arv-surface-secondary"
                      )}
                    >
                      <Send className="w-3 h-3 shrink-0" />
                      <span>Send</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 3. PLATFORM CAPABILITIES */}
        {(activeTab === 'all' || activeTab === 'perks') && (
          <section className={cn(
            "rounded-3xl border p-5 sm:p-7 space-y-5",
            isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.08]" : "bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm"
          )}>
            <div>
              <div className="flex items-center gap-2">
                <Zap className="w-5 h-5 text-[var(--arv-info)] shrink-0" />
                <h2 className="text-base sm:text-lg font-bold tracking-tight">
                  Platform Capabilities &amp; Privilege Gates
                </h2>
              </div>
              <p className={cn("text-xs mt-1", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                Capabilities and perks, with the level each becomes available. Items at Level 1 are available from your first day.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {LEVEL_PERKS.map((perk) => {
                const isUnlocked = hasStoredLevel && currentLevel >= perk.minLevel;
                return (
                  <div
                    key={`${perk.minLevel}-${perk.title}`}
                    className={cn(
                      "p-4 rounded-2xl border flex items-start gap-3.5",
                      isUnlocked
                        ? isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_25%,transparent)]" : "bg-[color-mix(in_srgb,var(--arv-surface-selected)_40%,transparent)] border-[var(--arv-brand-violet)]"
                        : isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_50%,transparent)] border-white/[0.06] opacity-70" : "bg-arv-canvas-elevated border-arv-line opacity-75"
                    )}
                  >
                    <div className={cn("p-2 rounded-xl border shrink-0", isDark ? "bg-white/[0.04] border-white/[0.08] text-[var(--arv-brand-violet)]" : "bg-white border-arv-line text-[var(--arv-brand-violet)]")}>
                      <PerkIcon minLevel={perk.minLevel} title={perk.title} className="w-4 h-4" />
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-semibold text-xs sm:text-sm truncate">
                          {perk.title}
                        </h3>
                        {isUnlocked ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--arv-success)] shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Unlocked</span>
                          </span>
                        ) : (
                          <span className={cn("inline-flex items-center gap-1 text-xs font-semibold tabular-nums shrink-0", isDark ? "text-[var(--arv-warning)]" : "text-[var(--arv-warning)]")}>
                            <Lock className="w-3 h-3" />
                            <span>Lvl {perk.minLevel}</span>
                          </span>
                        )}
                      </div>

                      <p className={cn("text-xs mt-1 line-clamp-2", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                        {perk.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 4. PRESTIGE & NOBILITY STANDING */}
        {(activeTab === 'all' || activeTab === 'prestige') && (
          <section className={cn(
            "rounded-3xl border p-5 sm:p-7 space-y-5",
            isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.08]" : "bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm"
          )}>
            <div className="flex items-center gap-2.5">
              <div className={cn(
                "w-9 h-9 rounded-xl flex items-center justify-center border shrink-0",
                isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)] border-[color-mix(in_srgb,var(--arv-brand-violet)_25%,transparent)]" : "bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)] border-[var(--arv-brand-violet)]"
              )}>
                <Crown className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-bold tracking-tight">
                  Prestige &amp; Sovereign Nobility
                </h2>
                <p className={cn("text-xs mt-0.5", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                  Exceeding Level {MAX_LEVEL} unlocks Roman Numeral Prestige tiers (I through X), computed from your level.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className={cn(
                "p-4 rounded-2xl border text-center space-y-1.5",
                isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]" : "bg-arv-canvas-elevated border-arv-line"
              )}>
                <div className={cn("w-10 h-10 mx-auto rounded-xl border flex items-center justify-center", isDark ? "bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-info)_25%,transparent)] text-[var(--arv-info)]" : "bg-[color-mix(in_srgb,var(--arv-info)_12%,transparent)] border-[var(--arv-info)] text-[var(--arv-info)]")}>
                  <Star className="w-5 h-5" aria-hidden="true" />
                </div>
                <h3 className="font-bold text-xs sm:text-sm">Founding Citizen</h3>
                <p className="text-xs text-arv-ink-secondary">Level {MAX_LEVEL} · {ROYAL_ELIGIBILITY.king.minActiveDays} Active Days</p>
              </div>

              <div className={cn(
                "p-4 rounded-2xl border text-center space-y-1.5",
                isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]" : "bg-arv-canvas-elevated border-arv-line"
              )}>
                <div className={cn("w-10 h-10 mx-auto rounded-xl border flex items-center justify-center", isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_25%,transparent)] text-[var(--arv-brand-violet)]" : "bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)]")}>
                  <Award className="w-5 h-5" aria-hidden="true" />
                </div>
                <h3 className="font-bold text-xs sm:text-sm">Ducal Nobility</h3>
                <p className="text-xs text-arv-ink-secondary">Level {ROYAL_ELIGIBILITY.duke.minLevel} · High Reputation &amp; Contribution</p>
              </div>

              <div className={cn(
                "p-4 rounded-2xl border text-center space-y-1.5",
                isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]" : "bg-arv-canvas-elevated border-arv-line"
              )}>
                <div className={cn("w-10 h-10 mx-auto rounded-xl border flex items-center justify-center", isDark ? "bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)]" : "bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[var(--arv-warning)] text-[var(--arv-warning)]")}>
                  <Crown className="w-5 h-5" aria-hidden="true" />
                </div>
                <h3 className="font-bold text-xs sm:text-sm">Crown Sovereign</h3>
                <p className="text-xs text-arv-ink-secondary">Level {ROYAL_ELIGIBILITY.king.minLevel} · Impeccable Provenance</p>
              </div>
            </div>

            <div className="flex items-center justify-end pt-1">
              <button
                type="button"
                onClick={() => navigate('/titles')}
                className={cn(
                  "min-h-[44px] px-2 inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer hover:underline",
                  isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]"
                )}
              >
                <span>View All Titles &amp; Verified Provenance</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
