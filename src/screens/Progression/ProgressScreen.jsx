// src/screens/Progression/ProgressScreen.jsx
//
// Answers: Where am I? Why am I here? What did I accomplish? What can I unlock? What comes next?

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { unknownNumber } from '../../lib/unknownNumber.js';
import {
  levelSystemService,
  CITIZEN_TIERS,
  getCitizenTier,
  getCreatorCapabilities,
  getPerksForLevel,
  LEVEL_PERKS,
  getPrestigeInfo,
  XP_RULES,
  getLevelInfo,
} from "../../services/levelSystemService";
import { getMonetizationService } from "../../services/monetizationService.js";
import { getUserService } from "../../services/userService.js";
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { CitizenTierIcon, PerkIcon } from '../../components/Shared/ProgressionIcons.jsx';
import {
  Flame,
  ChevronRight,
  Lock,
  Coins,
  ShieldCheck,
  RefreshCw,
  Compass,
  CheckCircle2,
  Award,
  Crown,
  Sparkles,
  CalendarCheck,
  Loader2,
} from "lucide-react";
import { toast } from 'sonner';

const STREAK_MILESTONES = [7, 14, 30, 100];

export default function ProgressScreen() {
  const navigate = useNavigate();
  const { user, userProfile } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};

  const authProfile = userProfile || user;
  const authProfileRef = useRef(authProfile);
  authProfileRef.current = authProfile;
  const currentUid = authProfile?.uid || user?.uid;

  const [refreshing, setRefreshing] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);
  const [checkedInToday, setCheckedInToday] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [levelInfo, setLevelInfo] = useState(null);
  const [liveProfile, setLiveProfile] = useState(null);
  const [liveBalance, setLiveBalance] = useState(undefined);
  const [activeStreak, setActiveStreak] = useState(null);
  const [activeDaysCount, setActiveDaysCount] = useState(null);

  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));

  const loadProgression = useCallback(async ({ forceProfileRefresh = false } = {}) => {
    if (!currentUid) return;
    setLoadError(null);
    const snapshot = authProfileRef.current;
    try {
      const shouldForceLevel = forceProfileRefresh || snapshot?.experience != null || snapshot?.xp != null;
      const requests = [
        shouldForceLevel
          ? levelSystemService.getLevelInfo(currentUid, { force: true })
          : levelSystemService.getLevelInfo(currentUid),
        getMonetizationService().getBalance(currentUid, { forceRefresh: forceProfileRefresh }),
      ];
      if (forceProfileRefresh || snapshot?.activeDaysCount == null) {
        requests.push(getUserService().getUserProfile(currentUid, currentUid));
      }

      const [infoRes, balRes, profRes] = await Promise.allSettled(requests);

      if (infoRes.status === 'fulfilled') {
        setLevelInfo(infoRes.value);
      }
      if (balRes.status === 'fulfilled') {
        setLiveBalance(typeof balRes.value === 'number' ? balRes.value : null);
      }
      const fetchedProfile = profRes?.status === 'fulfilled' && profRes.value ? profRes.value : snapshot;
      if (profRes?.status === 'fulfilled' && profRes.value) {
        setLiveProfile(profRes.value);
      }

      if (infoRes.status === 'rejected' && balRes.status === 'rejected' && (!profRes || profRes.status === 'rejected')) {
        setLoadError('Unable to reach progression services right now.');
      }

      const levelData = infoRes.status === 'fulfilled' ? infoRes.value : null;
      const rawStreak = fetchedProfile?.activeStreak ?? levelData?.activeStreak;
      const hasStreak = rawStreak != null && Number.isFinite(Number(rawStreak)) && Number(rawStreak) >= 0;
      setActiveStreak(hasStreak ? Number(rawStreak) : null);
      const rawDays = fetchedProfile?.activeDaysCount ?? fetchedProfile?.activeDays ?? levelData?.activeDaysCount;
      const hasDays = rawDays != null && Number.isFinite(Number(rawDays)) && Number(rawDays) >= 0;
      setActiveDaysCount(hasDays ? Number(rawDays) : null);

      const todayKey = new Date().toISOString().slice(0, 10);
      const lastDay = fetchedProfile?.lastActiveDay || levelData?.lastActiveDay || null;
      if (lastDay && String(lastDay).slice(0, 10) === todayKey) {
        setCheckedInToday(true);
      }
    } catch {
      setLoadError('Failed to load live progression data.');
      toast.error('Failed to load live progression data');
    } finally {
      setRefreshing(false);
    }
  }, [currentUid]);

  useEffect(() => {
    loadProgression();
  }, [loadProgression]);

  useEffect(() => {
    if (!authProfile) return;
    const rawStreak = authProfile.activeStreak;
    if (rawStreak != null && Number.isFinite(Number(rawStreak)) && Number(rawStreak) >= 0) {
      setActiveStreak(Number(rawStreak));
    }
    const rawDays = authProfile.activeDaysCount ?? authProfile.activeDays;
    if (rawDays != null && Number.isFinite(Number(rawDays)) && Number(rawDays) >= 0) {
      setActiveDaysCount(Number(rawDays));
    }
  }, [authProfile, authProfile?.activeStreak, authProfile?.activeDaysCount, authProfile?.activeDays]);

  useEffect(() => {
    if (!currentUid) return;
    const onProgressionUpdate = (event) => {
      const detail = event?.detail;
      const targetUid = detail?.userId;
      if (targetUid && targetUid !== currentUid) return;
      if (typeof detail?.activeStreak === 'number') {
        setActiveStreak(detail.activeStreak);
      }
      if (typeof detail?.activeDaysCount === 'number') {
        setActiveDaysCount(detail.activeDaysCount);
      }
      if (detail?.experience != null && Number.isFinite(Number(detail.experience))) {
        const nextXp = Number(detail.experience);
        const computed = getLevelInfo(nextXp);
        setLevelInfo((prev) => ({
          ...(prev || {}),
          ...computed,
          ...(detail?.newLevel != null ? { level: Number(detail.newLevel) } : {}),
          experience: nextXp,
        }));
      }
      if (typeof detail?.coinReward === 'number' && detail.coinReward > 0) {
        setLiveBalance((prev) => (typeof prev === 'number' ? prev + detail.coinReward : prev));
      }
      levelSystemService.invalidate(currentUid);
      loadProgression({ forceProfileRefresh: true });
    };
    window.addEventListener('arvdoul:xp_updated', onProgressionUpdate);
    window.addEventListener('arvdoul:level_up', onProgressionUpdate);
    return () => {
      window.removeEventListener('arvdoul:xp_updated', onProgressionUpdate);
      window.removeEventListener('arvdoul:level_up', onProgressionUpdate);
    };
  }, [currentUid, loadProgression]);

  const handleRefresh = async () => {
    setRefreshing(true);
    levelSystemService.invalidate(currentUid || user?.uid);
    await loadProgression({ forceProfileRefresh: true });
  };

  const handleDailyCheckIn = async () => {
    if (!currentUid || checkingIn) return;
    setCheckingIn(true);
    try {
      const res = await levelSystemService.recordActiveDay({ userId: currentUid });
      if (res?.activeStreak != null) setActiveStreak(Number(res.activeStreak));
      if (res?.activeDaysCount != null) setActiveDaysCount(Number(res.activeDaysCount));
      setCheckedInToday(true);
      if (res?.alreadyRecordedToday) {
        toast.info('Today’s civic presence is already recorded.');
      } else {
        const gained = Number(res?.xpAwarded || XP_RULES.daily_login.xp);
        toast.success(`Daily presence verified (+${gained} XP)`);
      }
    } catch (err) {
      toast.error(err?.message || 'Daily check-in service is currently unavailable.');
    } finally {
      setCheckingIn(false);
    }
  };

  const effectiveProfile = liveProfile || authProfile;
  const hasLevel = (levelInfo?.level != null && Number.isFinite(Number(levelInfo.level)))
    || (effectiveProfile?.level != null && Number.isFinite(Number(effectiveProfile.level)));
  const level = hasLevel ? Number(levelInfo?.level ?? effectiveProfile?.level) : null;

  const experienceTotal = levelInfo?.experience ?? effectiveProfile?.experience ?? null;
  const coinsBalance = liveBalance !== undefined ? liveBalance : (effectiveProfile?.coins ?? null);

  const citizenTier = useMemo(() => (hasLevel ? getCitizenTier(level, activeDaysCount) : null), [hasLevel, level, activeDaysCount]);
  const nextCitizenTier = useMemo(() => {
    if (!hasLevel) return null;
    return CITIZEN_TIERS.find((t) => (level ?? 0) < t.minLevel || (activeDaysCount ?? 0) < t.minDays) || null;
  }, [hasLevel, level, activeDaysCount]);
  const prestige = useMemo(() => (hasLevel ? getPrestigeInfo(level) : null), [hasLevel, level]);
  const creatorCaps = useMemo(() => (hasLevel ? getCreatorCapabilities(effectiveProfile) : null), [hasLevel, effectiveProfile]);

  const nextStreakMilestone = useMemo(() => {
    if (activeStreak == null) return STREAK_MILESTONES[0];
    return STREAK_MILESTONES.find((m) => activeStreak < m) || STREAK_MILESTONES[STREAK_MILESTONES.length - 1];
  }, [activeStreak]);

  const streakProgressPct = useMemo(() => {
    if (activeStreak == null) return null;
    return Math.min(100, Math.round((activeStreak / nextStreakMilestone) * 100));
  }, [activeStreak, nextStreakMilestone]);

  const unlockedPerks = useMemo(() => (hasLevel ? getPerksForLevel(level) : []), [hasLevel, level]);
  const upcomingPerks = useMemo(
    () => (hasLevel ? LEVEL_PERKS.filter((p) => p.minLevel > level).slice(0, 4) : []),
    [hasLevel, level]
  );

  return (
    <div className={`min-h-[100dvh] pb-24 transition-colors duration-200 ${'arv-page'}`}>
      <main className="max-w-3xl mx-auto px-4 py-4 sm:py-5 space-y-6">
        {/* Utility Header */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="text-xs font-semibold flex items-center gap-1.5">
            <span className={isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}>
              {hasLevel ? `${citizenTier?.tier || '—'} · Level ${level}` : 'Standing unavailable'}
            </span>
            {hasLevel && prestige?.isPrestige && (
              <>
                <span aria-hidden="true" className="text-arv-ink-muted">·</span>
                <span className={isDark ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-warning)]'}>
                  Prestige {prestige?.prestigeRoman}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              aria-label="Refresh progression"
              className={`min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${
                isDark ? 'bg-arv-surface-raised border-white/[0.08] hover:bg-white/10 text-arv-ink-muted' : 'bg-white border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
              }`}
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => navigate('/levels')}
              className={`min-h-[44px] text-xs font-semibold px-3.5 py-2 rounded-xl border whitespace-nowrap shrink-0 transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                isDark ? 'bg-arv-surface-raised border-white/15 hover:bg-white/10 text-onmedia' : 'bg-white border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
              }`}
            >
              <Compass className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Roadmap</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/titles')}
              className={`min-h-[44px] text-xs font-semibold px-3.5 py-2 rounded-xl border whitespace-nowrap shrink-0 transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                isDark ? 'bg-arv-surface-raised border-white/15 hover:bg-white/10 text-onmedia' : 'bg-white border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
              }`}
            >
              <Crown className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Titles</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/badges')}
              className={`min-h-[44px] text-xs font-semibold px-3.5 py-2 rounded-xl border whitespace-nowrap shrink-0 transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                isDark ? 'bg-arv-surface-raised border-white/15 hover:bg-white/10 text-onmedia' : 'bg-white border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
              }`}
            >
              <Award className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Badges</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/perks')}
              className="min-h-[44px] text-xs font-semibold px-3.5 py-2 rounded-xl text-onmedia transition-opacity hover:opacity-95 whitespace-nowrap shrink-0 cursor-pointer"
              style={{ background: BRAND_GRADIENT }}
            >
              Perks &amp; Rewards
            </button>
            <button
              type="button"
              onClick={() => navigate('/passport')}
              className={`min-h-[44px] text-xs font-semibold px-3.5 py-2 rounded-xl border whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                isDark ? 'bg-arv-surface-raised border-white/15 hover:bg-white/10 text-onmedia' : 'bg-white border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
              }`}
            >
              Digital Passport
            </button>
          </div>
        </div>

        {loadError && (
          <div className={`p-4 rounded-2xl border flex items-center justify-between gap-3 ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-[var(--arv-error)]' : 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[var(--arv-error)] text-[var(--arv-error)]'}`}>
            <span className="text-xs font-semibold">{loadError}</span>
            <button
              type="button"
              onClick={handleRefresh}
              className={`min-h-[44px] px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${isDark ? 'border-white/15 bg-white/10 text-onmedia' : 'border-[var(--arv-error)] bg-white text-[var(--arv-error)]'}`}
            >
              Retry
            </button>
          </div>
        )}

        {/* Section 1: Primary Progress Overview + Daily Presence Check-In */}
        <section
          aria-labelledby="progress-overview-heading"
          className={`p-6 rounded-3xl border transition-colors backdrop-blur ${
            isDark
              ? 'bg-white/[0.03] border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
              : 'bg-white/90 border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm'
          }`}
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <span className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}>
                Current Standing
              </span>
              <h2 id="progress-overview-heading" className="text-3xl font-bold tracking-tight mt-1 tabular-nums">
                {hasLevel ? `Level ${level}` : 'Level unavailable'}
                {hasLevel && (
                  <span className={`text-lg font-medium ml-2 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                    {levelInfo?.title || citizenTier?.tier || '—'}
                  </span>
                )}
              </h2>
            </div>
            <div className="text-right shrink-0 flex flex-col items-end">
              <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${
                isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)]' : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)]'
              }`}>
                {hasLevel ? <CitizenTierIcon tier={citizenTier?.tier} className="w-5 h-5" /> : <Compass className="w-5 h-5" aria-hidden="true" />}
              </div>
              <p className={`text-xs mt-1.5 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                {hasLevel ? `${citizenTier?.tier || '—'} Tier` : 'Not yet rated'}
              </p>
            </div>
          </div>

          {/* Progress Bar */}
          <div className="mt-6 space-y-2">
            <div className={`flex justify-between text-xs tabular-nums ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
              <span>{levelInfo?.xpIntoLevel != null ? `${levelInfo.xpIntoLevel} XP earned this level` : 'XP unavailable'}</span>
              <span>
                {!hasLevel
                  ? 'Progress unavailable'
                  : levelInfo?.isMaxLevel
                    ? 'Ascendant'
                    : `${unknownNumber(levelInfo?.xpToNext) ?? '—'} XP to Level ${level + 1}`}
              </span>
            </div>
            <div className={`h-2.5 w-full rounded-full overflow-hidden ${isDark ? 'bg-white/[0.08]' : 'bg-arv-surface-secondary'}`}>
              <div
                className="h-full transition-all duration-700 rounded-full"
                style={{
                  width: `${unknownNumber(levelInfo?.progress) ?? 0}%`,
                  background: BRAND_GRADIENT,
                }}
                role="progressbar"
                aria-valuenow={unknownNumber(levelInfo?.progress) ?? 0}
                aria-valuemin={0}
                aria-valuemax={100}
              />
            </div>
            <div className={`flex justify-between items-center text-xs pt-1 tabular-nums ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
              <span>Stage Progress: {unknownNumber(levelInfo?.progress) != null ? `${levelInfo.progress}%` : '—'}</span>
              <span>Total XP: {experienceTotal != null && Number.isFinite(Number(experienceTotal)) ? Number(experienceTotal).toLocaleString() : '—'}</span>
            </div>
          </div>

          {/* Stats Triad */}
          <div className={`grid grid-cols-3 gap-3 mt-6 pt-6 border-t ${isDark ? 'border-white/[0.08]' : 'border-arv-line'}`}>
            <div className="text-center">
              <div className="flex items-center justify-center gap-1.5 text-[var(--arv-warning)] tabular-nums">
                <Flame className="w-4 h-4 shrink-0" />
                <span className="text-lg font-bold">{activeStreak ?? '—'}</span>
              </div>
              <p className="text-xs text-arv-ink-secondary mt-0.5">Day Streak</p>
            </div>

            <div className="text-center">
              <div className="flex items-center justify-center gap-1.5 text-[var(--arv-success)] tabular-nums">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span className="text-lg font-bold">{activeDaysCount ?? '—'}</span>
              </div>
              <p className="text-xs text-arv-ink-secondary mt-0.5">Active Days</p>
            </div>

            <div className="text-center">
              <div className={`flex items-center justify-center gap-1.5 tabular-nums ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}>
                <Coins className="w-4 h-4 shrink-0" />
                <span className="text-lg font-bold">
                  {coinsBalance != null && Number.isFinite(Number(coinsBalance)) ? Number(coinsBalance).toLocaleString() : '—'}
                </span>
              </div>
              <p className="text-xs text-arv-ink-secondary mt-0.5">Coins Balance</p>
            </div>
          </div>

          {/* Daily Verified Presence Check-In & Streak Milestone */}
          <div className={`mt-5 pt-5 border-t flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${isDark ? 'border-white/[0.08]' : 'border-arv-line'}`}>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold flex items-center gap-1.5">
                  <CalendarCheck className="w-4 h-4 text-[var(--arv-success)] shrink-0" aria-hidden="true" />
                  <span>Daily Presence &amp; Streak Milestone</span>
                </span>
                <span className={`tabular-nums font-semibold ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}`}>
                  {activeStreak != null ? `${activeStreak}/${nextStreakMilestone} days` : `—/${nextStreakMilestone} days`}
                </span>
              </div>
              <div className={`h-1.5 w-full rounded-full overflow-hidden ${isDark ? 'bg-white/[0.08]' : 'bg-arv-surface-secondary'}`}>
                <div
                  className="h-full rounded-full transition-all duration-500 bg-[var(--arv-success)]"
                  style={{ width: `${streakProgressPct ?? 0}%` }}
                />
              </div>
              <p className={`text-[11px] ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                Milestones at 7d, 14d, 30d &amp; 100d grant +{XP_RULES.streak_milestone.xp} bonus XP.
              </p>
            </div>
            <button
              type="button"
              onClick={handleDailyCheckIn}
              disabled={checkingIn || !currentUid}
              className={`min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold shrink-0 inline-flex items-center justify-center gap-2 transition-opacity cursor-pointer disabled:opacity-60 ${
                checkedInToday
                  ? isDark
                    ? 'bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] text-[var(--arv-success)]'
                    : 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[var(--arv-success)] text-[var(--arv-success)]'
                  : 'text-onmedia'
              }`}
              style={!checkedInToday ? { background: BRAND_GRADIENT } : undefined}
            >
              {checkingIn ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Verifying...</span>
                </>
              ) : checkedInToday ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Checked In Today</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Record Daily Check-In (+{XP_RULES.daily_login.xp} XP)</span>
                </>
              )}
            </button>
          </div>
        </section>

        {/* Section 1B: Digital Citizenship & Creator Capabilities Readiness */}
        {hasLevel && (
          <section aria-labelledby="citizenship-readiness-heading" className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className={`p-5 rounded-2xl border space-y-3 ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_80%,transparent)] border-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm'}`}>
              <div className="flex items-center justify-between gap-2">
                <h3 id="citizenship-readiness-heading" className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                  Digital Citizenship Tier
                </h3>
                <button
                  type="button"
                  onClick={() => navigate('/levels?tab=citizenship')}
                  className={`text-xs font-semibold hover:underline cursor-pointer ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}
                >
                  View Tiers
                </button>
              </div>
              <div className="flex items-start gap-3">
                <div className={`p-2.5 rounded-xl border shrink-0 ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)]' : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)]'}`}>
                  <CitizenTierIcon tier={citizenTier?.tier} className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-base font-bold">{citizenTier?.tier || '—'}</div>
                  <p className={`text-xs mt-0.5 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                    {citizenTier?.description || 'Civic standing verified by server progression.'}
                  </p>
                </div>
              </div>
              {nextCitizenTier && (
                <div className={`pt-2.5 border-t text-xs tabular-nums flex items-center justify-between gap-2 ${isDark ? 'border-white/[0.08] text-arv-ink-muted' : 'border-arv-line text-arv-ink'}`}>
                  <span>Next: <strong>{nextCitizenTier.tier}</strong></span>
                  <span className={isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}>
                    Lvl {nextCitizenTier.minLevel} · {nextCitizenTier.minDays}d active
                  </span>
                </div>
              )}
            </div>

            <div className={`p-5 rounded-2xl border space-y-3 ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_80%,transparent)] border-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm'}`}>
              <div className="flex items-center justify-between gap-2">
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                  Creator Capabilities
                </h3>
                <button
                  type="button"
                  onClick={() => navigate('/creator-payout')}
                  className={`text-xs font-semibold hover:underline cursor-pointer ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}
                >
                  Payout Studio
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {[
                  { label: 'Live Streaming', ok: Boolean(creatorCaps?.canStreamLive) },
                  { label: 'Gifts & Tips', ok: Boolean(creatorCaps?.canReceiveTips) },
                  { label: 'Creator Shop', ok: Boolean(creatorCaps?.canCreateShop) },
                  { label: 'Cash Payouts', ok: Boolean(creatorCaps?.canWithdraw) },
                ].map((item) => (
                  <div
                    key={item.label}
                    className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-1.5 ${
                      item.ok
                        ? isDark
                          ? 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-success)_25%,transparent)] text-[var(--arv-success)]'
                          : 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[var(--arv-success)] text-[var(--arv-success)]'
                        : isDark
                          ? 'bg-white/[0.02] border-white/[0.08] text-arv-ink-muted'
                          : 'bg-arv-canvas-elevated border-arv-line text-arv-ink-secondary'
                    }`}
                  >
                    <span className="truncate font-medium">{item.label}</span>
                    {item.ok ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> : <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* Section 2: Next Milestones */}
        <section aria-labelledby="milestones-heading" className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 id="milestones-heading" className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
              Stage Milestones &amp; Unlocks
            </h3>
            <button
              type="button"
              onClick={() => navigate('/achievements')}
              className={`min-h-[44px] px-2 text-xs font-semibold flex items-center gap-0.5 cursor-pointer hover:underline ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}
            >
              <span>All Achievements</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {upcomingPerks.map((perk) => (
              <div
                key={`${perk.minLevel}-${perk.title}`}
                className={`p-4 rounded-2xl border flex items-start gap-3.5 ${
                  isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_80%,transparent)] border-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
                }`}
              >
                <div className={`p-2.5 rounded-xl shrink-0 ${isDark ? 'bg-white/[0.05] text-[var(--arv-warning)]' : 'bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)]'}`}>
                  <Lock className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold truncate">{perk.title}</h4>
                    <span className={`text-xs font-semibold tabular-nums shrink-0 ${isDark ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-warning)]'}`}>
                      Lvl {perk.minLevel}
                    </span>
                  </div>
                  <p className={`text-xs mt-1 line-clamp-2 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>{perk.description}</p>
                </div>
              </div>
            ))}

            {upcomingPerks.length === 0 && (
              <div className={`col-span-2 p-6 rounded-2xl border text-center text-sm ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_60%,transparent)] border-white/[0.08] text-arv-ink-muted' : 'bg-white border-arv-line text-arv-ink-secondary'}`}>
                You have reached Ascendant standing and unlocked all standard tier capabilities!
              </div>
            )}
          </div>
        </section>

        {/* Section 3: Unlocked Capabilities */}
        <section aria-labelledby="unlocked-heading" className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 id="unlocked-heading" className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
              Unlocked Capabilities ({unlockedPerks.length})
            </h3>
            <button
              type="button"
              onClick={() => navigate('/perks')}
              className={`min-h-[44px] px-2 text-xs font-semibold flex items-center gap-0.5 cursor-pointer hover:underline ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}
            >
              <span>All Perks &amp; Virtual Gifts</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {unlockedPerks.map((perk) => (
              <div
                key={`${perk.minLevel}-${perk.title}`}
                className={`p-4 rounded-2xl border flex items-start gap-3.5 ${
                  isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_70%,transparent)] border-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
                }`}
              >
                <div className={`p-2 rounded-xl shrink-0 ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)]' : 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)]'}`}>
                  <PerkIcon minLevel={perk.minLevel} title={perk.title} className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold truncate">{perk.title}</h4>
                    <span className="text-xs text-[var(--arv-success)] font-semibold shrink-0">Unlocked</span>
                  </div>
                  <p className={`text-xs mt-0.5 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>{perk.description}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Section 4: XP Rules */}
        <section aria-labelledby="xp-rules-heading" className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 id="xp-rules-heading" className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
              Eligible Progression Activities
            </h3>
            <span className={`text-xs font-medium ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}>
              Resets Daily 00:00 UTC
            </span>
          </div>

          <div className={`px-5 py-2 rounded-2xl border divide-y ${
            isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_80%,transparent)] border-white/[0.08] divide-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] divide-[var(--arv-border-subtle)]'
          }`}>
            {[
              ['Daily Verified Presence', `+${XP_RULES.daily_login.xp} XP / day`],
              ['Active Streak Milestone (7d, 14d, 30d)', `+${XP_RULES.streak_milestone.xp} XP`],
              ['Original Post Publication', `+${XP_RULES.post_created.xp} XP (Cap: ${XP_RULES.post_created.dailyCap}/day)`],
              ['Story & Ephemeral Moments', `+${XP_RULES.story_created.xp} XP (Cap: ${XP_RULES.story_created.dailyCap}/day)`],
              ['Audio Studio Production', `+${XP_RULES.audio_track_created.xp} XP (Cap: ${XP_RULES.audio_track_created.dailyCap}/day)`],
              ['Constructive Conversation Comment', `+${XP_RULES.comment_created.xp} XP (Cap: ${XP_RULES.comment_created.dailyCap}/day)`],
              ['Genuine Community Connection', `+${XP_RULES.follow_received.xp} XP`],
              ['Sending Virtual Gifts to Creators', `+${XP_RULES.gift_sent.xp} XP (Cap: ${XP_RULES.gift_sent.dailyCap}/day)`],
              ['Receiving Creator Patronage & Gifts', `+${XP_RULES.gift_received.xp} XP (Cap: ${XP_RULES.gift_received.dailyCap}/day)`],
              ['Sharing Content Across the Network', `+${XP_RULES.post_shared.xp} XP (Cap: ${XP_RULES.post_shared.dailyCap}/day)`],
              ['Civic Poll & Governance Voting', `+${XP_RULES.civic_vote_cast.xp} XP`],
            ].map(([label, value]) => (
              <div key={label} className="py-3 flex items-center justify-between gap-3 text-xs">
                <span className={isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}>{label}</span>
                <span className="font-semibold text-[var(--arv-success)] tabular-nums whitespace-nowrap">{value}</span>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
