// src/components/profile/ProfileSystemRoadmapModal.jsx
//
// Authoritative interactive modal explaining:
// 1. Level progression & perks (What you achieve/gain at each level)
// 2. Digital Citizenship & Passport requirements (Resident -> Citizen -> Statesperson -> Senator -> Chancellor -> Founder)
// 3. Royal Family benefits & eligibility (Duke/Duchess, King/Queen advantages that others don't have)
//
// Strictly grounded in src/shared/levelConfig.cjs single source of truth.

import React, { memo, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { X, Crown, ShieldCheck, CheckCircle2, Lock, ArrowRight, Zap, Landmark, Award, Star } from "lucide-react";
import { cn } from '../../lib/utils';
import { unknownNumber } from '../../lib/unknownNumber.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { CitizenTierIcon, PerkIcon } from '../Shared/ProgressionIcons.jsx';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { LEVEL_PERKS, CITIZEN_TIERS, ROYAL_ELIGIBILITY, getRankTitle, getCitizenTier, getRoyalEligibility, getLevelInfo } from "../../shared/levelConfig.cjs";

// The royal checklist renders straight from the shared ROYAL_ELIGIBILITY rule
// so the "Level 70" / "85 Reputation" / "180 Active Days" thresholds can never
// drift from the config that actually decides eligibility.
const RoyalEligibilityChecklist = memo(function RoyalEligibilityChecklist({
  rule,
  level,
  activeDays,
  reputation,
  contribution,
  influence,
  achievements,
}) {
  const rows = [
    { label: `Level ${rule.minLevel}+`, current: level, target: rule.minLevel },
    { label: `${rule.minActiveDays} Active Days`, current: activeDays, target: rule.minActiveDays },
    { label: `Reputation ${rule.minReputation}+`, current: reputation, target: rule.minReputation },
    { label: `Contribution ${rule.minContribution}+`, current: contribution, target: rule.minContribution },
    { label: `Influence ${rule.minInfluence}+`, current: influence, target: rule.minInfluence },
    { label: `${rule.minAchievements} Achievements`, current: achievements, target: rule.minAchievements },
  ];
  return (
    <div className="pt-2 border-t border-slate-200 dark:border-white/10 space-y-1.5">
      <div className="text-[11px] font-bold text-slate-600 dark:text-slate-400 font-mono">Eligibility Checklist:</div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
        {rows.map((row) => {
          // An unmeasured dimension is unknown, not a measured 0 — show '—'
          // and leave the requirement unmet rather than claiming a 0/20.
          const known = row.current != null && !Number.isNaN(row.current);
          const met = known && row.current >= row.target;
          return (
            <span
              key={row.label}
              className={cn(
                'p-1.5 rounded border flex items-center justify-between tabular-nums',
                met
                  ? 'text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/5'
                  : 'text-slate-600 dark:text-slate-400 border-slate-200 dark:border-white/10'
              )}
            >
              {row.label} ({known ? row.current : '—'}/{row.target})
              {met ? <CheckCircle2 className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
            </span>
          );
        })}
      </div>
    </div>
  );
});

export const ProfileSystemRoadmapModal = memo(function ProfileSystemRoadmapModal({
  isOpen,
  onClose,
  profile = {},
  theme = 'dark',
  initialTab = 'levels', // 'levels' | 'citizenship' | 'royals'
  userId = null,
}) {
  const navigate = useNavigate();
  const isDark = theme === 'dark' || theme === 'midnight';
  const { blurEnabled, motionEnabled, tier } = useAdaptiveMaterial();
  const [activeTab, setActiveTab] = useState(initialTab);

  // Synchronize initialTab if changed on open
  React.useEffect(() => {
    if (isOpen && initialTab) setActiveTab(initialTab);
  }, [isOpen, initialTab]);

  React.useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const rawLvl = profile?.level;
  const currentLevel = rawLvl !== null && rawLvl !== undefined && !isNaN(Number(rawLvl)) && Number(rawLvl) > 0 ? Number(rawLvl) : null;
  // An absent XP is unknown, not 0 — a null must not render "Start posting" or
  // a "Max" next-level badge for a profile that has simply not been measured.
  const rawXp = profile?.experience ?? profile?.xp;
  const hasXp = rawXp !== null && rawXp !== undefined && !Number.isNaN(Number(rawXp));
  const currentXp = hasXp ? Number(rawXp) : null;
  const levelInfo = useMemo(
    () => (hasXp || currentLevel !== null) ? getLevelInfo(hasXp ? currentXp : 0) : { level: null, progress: null, nextLevelXp: null },
    [hasXp, currentXp, currentLevel]
  );
  // Unknown dimensions stay null so the eligibility checklist shows '—'
  // instead of a fabricated 0/requirement.
  const num = (v) => (v == null || Number.isNaN(Number(v)) ? null : Number(v));
  const activeDays = num(profile?.activeDaysCount ?? profile?.activeDays);
  const reputation = num(profile?.reputationScore ?? profile?.reputation);
  const contribution = num(profile?.contributionScore ?? profile?.contribution);
  const influence = num(profile?.influenceScore ?? profile?.influence);
  const achievements = profile?.achievementsCount !== undefined
    ? num(profile?.achievementsCount)
    : (Array.isArray(profile?.achievements) ? profile.achievements.length : null);

  const stats = useMemo(() => ({
    level: currentLevel,
    activeDays,
    reputation,
    contribution,
    influence,
    achievements,
    policyStanding: profile?.policyStanding || profile?.accountStatus || null,
  }), [currentLevel, activeDays, reputation, contribution, influence, achievements, profile]);

  const dukeEligibility = useMemo(() => getRoyalEligibility('duke', stats), [stats]);
  const kingEligibility = useMemo(() => getRoyalEligibility('king', stats), [stats]);

  const currentCitizenTier = useMemo(() => currentLevel !== null ? getCitizenTier(currentLevel, activeDays) : null, [currentLevel, activeDays]);
  const currentRankTitle = useMemo(() => currentLevel !== null ? getRankTitle(currentLevel) : null, [currentLevel]);

  // Full-citizenship criteria live in the shared CITIZEN_TIERS table (the
  // "Citizen" tier). Read them; never restate `Level 5` / `7 active days` in JSX.
  const citizenCriteria = useMemo(() => {
    const tier = CITIZEN_TIERS.find((t) => t.tier === 'Citizen') || {};
    return { minLevel: tier.minLevel ?? null, minDays: tier.minDays ?? null };
  }, []);
  const meetsLevelRequirement = currentLevel !== null && citizenCriteria.minLevel !== null && currentLevel >= citizenCriteria.minLevel;
  const meetsDaysRequirement = activeDays !== null && citizenCriteria.minDays !== null && activeDays >= citizenCriteria.minDays;
  const isFullCitizen = meetsLevelRequirement && meetsDaysRequirement;

  if (!isOpen) return null;

  const targetUid = profile?.uid || profile?.id || userId || '';
  const passportUrl = targetUid ? `/passport/${targetUid}` : '/profile/passport';

  const modal = (
    <AnimatePresence>
      <div className="fixed inset-0 z-[9999] flex flex-col overflow-hidden" data-material-tier={tier}>
        {/* Backdrop */}
        <motion.div
          initial={motionEnabled ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          exit={motionEnabled ? { opacity: 0 } : undefined}
          onClick={onClose}
          className={cn(
            "fixed inset-0 bg-black/80",
            blurEnabled ? "backdrop-blur-md" : ""
          )}
        />

        {/* Full-Screen Modal Window */}
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Arvdoul Progression & Citizenship Roadmap"
          initial={motionEnabled ? { opacity: 0, y: 18 } : false}
          animate={{ opacity: 1, y: 0 }}
          exit={motionEnabled ? { opacity: 0, y: 18 } : undefined}
          transition={motionEnabled ? { type: 'spring', damping: 28, stiffness: 320 } : { duration: 0 }}
          className={cn(
            "relative w-full h-full max-w-none max-h-none rounded-none border-0 flex flex-col overflow-hidden z-10 pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)]",
            isDark
              ? "bg-[#03071B] text-white"
              : "bg-[#F6F8FC] text-slate-900"
          )}
        >
          {/* Header */}
          <div className={cn(
            "border-b shrink-0",
            isDark
              ? "border-white/10 bg-[#080F2E]/85"
              : "border-slate-200 bg-white/90"
          )}>
            <div className="w-full max-w-4xl mx-auto p-4 sm:p-6 flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div
                  className="w-12 h-12 rounded-2xl flex items-center justify-center text-white shadow-lg shadow-purple-500/25 shrink-0"
                  style={{ background: BRAND_GRADIENT }}
                >
                  {activeTab === 'royals' ? (
                    <Crown className="w-6 h-6 text-amber-300" aria-hidden="true" />
                  ) : activeTab === 'citizenship' ? (
                    <ShieldCheck className="w-6 h-6 text-cyan-200" aria-hidden="true" />
                  ) : (
                    <Zap className="w-6 h-6 text-white" aria-hidden="true" />
                  )}
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold tracking-widest text-purple-600 dark:text-purple-400 block font-mono">
                    Arvdoul Institutional Framework
                  </span>
                  <h2 className="text-lg sm:text-xl font-black tracking-tight leading-snug">
                    {activeTab === 'levels' && "Level Progression & Feature Unlocks"}
                    {activeTab === 'citizenship' && "Digital Citizenship & Passport Roadmap"}
                    {activeTab === 'royals' && "Royal Family Standing & Privileges"}
                  </h2>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Segmented Tab Navigation */}
          <div className={cn(
            "border-b shrink-0",
            isDark ? "border-white/5 bg-white/[0.02]" : "border-slate-200 bg-white/70"
          )}>
            <div className="w-full max-w-4xl mx-auto p-3 flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveTab('levels')}
                style={activeTab === 'levels' ? { background: BRAND_GRADIENT } : undefined}
                className={cn(
                  "flex-1 min-h-[44px] py-2.5 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer",
                  activeTab === 'levels'
                    ? "text-white shadow-md shadow-purple-500/30"
                    : isDark ? "text-slate-400 hover:bg-white/5" : "text-slate-600 hover:bg-slate-100"
                )}
              >
                <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Levels & Unlocks</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('citizenship')}
                style={activeTab === 'citizenship' ? { background: BRAND_GRADIENT } : undefined}
                className={cn(
                  "flex-1 min-h-[44px] py-2.5 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer",
                  activeTab === 'citizenship'
                    ? "text-white shadow-md shadow-purple-500/30"
                    : isDark ? "text-slate-400 hover:bg-white/5" : "text-slate-600 hover:bg-slate-100"
                )}
              >
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Citizenship & Passport</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('royals')}
                className={cn(
                  "flex-1 min-h-[44px] py-2.5 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer",
                  activeTab === 'royals'
                    ? "bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 shadow-md shadow-amber-500/30"
                    : isDark ? "text-slate-400 hover:bg-white/5" : "text-slate-600 hover:bg-slate-100"
                )}
              >
                <Crown className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Royal Family</span>
              </button>
            </div>
          </div>

          {/* Tab Content Body (Scrollable) */}
          <div className="flex-1 overflow-y-auto overscroll-contain">
            <div className="w-full max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
            {/* The Three Identity Pillars of Arvdoul */}
            <div className={cn(
              "p-4 rounded-2xl border text-xs space-y-2",
              isDark ? "bg-gradient-to-r from-purple-950/40 via-cyan-950/30 to-amber-950/40 border-white/10" : "bg-gradient-to-r from-purple-50 via-cyan-50 to-amber-50 border-slate-200"
            )}>
              <div className="font-extrabold uppercase tracking-wider text-[10px] text-purple-600 dark:text-purple-400 font-mono">
                The Three Pillars of Arvdoul Identity
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="p-2.5 rounded-xl bg-cyan-500/10 border border-cyan-500/20 space-y-1">
                  <div className="font-black text-cyan-700 dark:text-cyan-400 flex items-center gap-1.5 text-xs">
                    <Landmark className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>1. Citizen</span>
                  </div>
                  <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-tight">
                    <strong>Who you are:</strong> You belong to Arvdoul. Belonging, membership, and participation.
                  </p>
                </div>

                <div className="p-2.5 rounded-xl bg-purple-500/10 border border-purple-500/20 space-y-1">
                  <div className="font-black text-purple-700 dark:text-purple-400 flex items-center gap-1.5 text-xs">
                    <Zap className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>2. Level</span>
                  </div>
                  <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-tight">
                    <strong>How you grow:</strong> XP from actions, milestones, and unlocked capabilities.
                  </p>
                </div>

                <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 space-y-1">
                  <div className="font-black text-amber-700 dark:text-amber-400 flex items-center gap-1.5 text-xs">
                    <Crown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>3. Royal Family</span>
                  </div>
                  <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-tight">
                    <strong>Distinguished status:</strong> Exclusive appointed institution of honor, heritage, and leadership.
                  </p>
                </div>
              </div>
            </div>

            {/* TAB 1: LEVELS & UNLOCKS */}
            {activeTab === 'levels' && (
              <div className="space-y-6">
                {/* Current Standing Hero Banner */}
                <div className={cn(
                  "p-4 sm:p-5 rounded-2xl border flex flex-col sm:flex-row items-center justify-between gap-4",
                  isDark ? "bg-[#080F2E]/90 border-white/10" : "bg-white border-purple-100 shadow-sm"
                )}>
                  <div className="flex items-center gap-3">
                    <div
                      className="w-12 h-12 rounded-2xl text-white flex items-center justify-center font-black text-lg shadow-lg shrink-0"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      {currentLevel !== null ? currentLevel : "—"}
                    </div>
                    <div>
                      <div className="text-xs text-purple-600 dark:text-purple-400 font-bold uppercase tracking-wider font-mono">Current Standing</div>
                      <div className="text-base font-black text-slate-900 dark:text-white">
                        {currentLevel !== null ? `Level ${currentLevel} • ${currentRankTitle}` : 'Civic Standing Initializing'}
                      </div>
                      <div className="text-xs text-slate-600 dark:text-slate-400">
                        {currentXp == null ? 'XP not yet recorded' : `${currentXp.toLocaleString()} XP earned across Arvdoul`}
                      </div>
                    </div>
                  </div>

                  <div className="w-full sm:w-48 text-right space-y-1">
                    <div className="flex justify-between text-[11px] font-bold">
                      <span className="text-slate-600 dark:text-slate-400">Next Level</span>
                      <span className="text-cyan-600 dark:text-cyan-400">{levelInfo.progress == null ? '—' : levelInfo.nextLevelXp ? `${levelInfo.nextLevelXp.toLocaleString()} XP` : 'Max'}</span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-white/10 overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${unknownNumber(levelInfo.progress) ?? 0}%`, background: BRAND_GRADIENT }}
                      />
                    </div>
                  </div>
                </div>

                {/* Normative Level Perks List */}
                <div className="space-y-3">
                  <h3 className="text-sm font-extrabold tracking-wide uppercase text-slate-600 dark:text-slate-400 font-mono">
                    Perks & Privileges by Level
                  </h3>

                  <div className="grid grid-cols-1 gap-2.5">
                    {LEVEL_PERKS.map((perk) => {
                      const isUnlocked = currentLevel !== null && currentLevel >= perk.minLevel;
                      return (
                        <div
                          key={`${perk.minLevel}-${perk.title}`}
                          className={cn(
                            "p-3.5 rounded-2xl border transition-all flex items-start justify-between gap-3",
                            isUnlocked
                              ? (isDark ? "bg-white/[0.04] border-purple-500/30" : "bg-white border-purple-200 shadow-sm")
                              : (isDark ? "bg-white/[0.01] border-white/5 opacity-60" : "bg-slate-50 border-slate-200 opacity-60")
                          )}
                        >
                          <div className="flex items-start gap-3">
                            <div className={cn(
                              "w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5",
                              isUnlocked
                                ? isDark ? "bg-purple-500/15 border-purple-400/30 text-purple-300" : "bg-purple-50 border-purple-200 text-purple-700"
                                : isDark ? "bg-white/[0.04] border-white/[0.08] text-slate-400" : "bg-white border-slate-200 text-slate-500"
                            )}>
                              <PerkIcon minLevel={perk.minLevel} title={perk.title} className="w-4 h-4" />
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-sm text-slate-900 dark:text-white">
                                  {perk.title}
                                </span>
                                <span className={cn(
                                  "text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border",
                                  isUnlocked
                                    ? "bg-purple-500/20 text-purple-700 dark:text-purple-300 border-purple-500/40"
                                    : "bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/20"
                                )}>
                                  Level {perk.minLevel}
                                </span>
                              </div>
                              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                                {perk.description}
                              </p>
                            </div>
                          </div>

                          <div className="shrink-0 mt-1">
                            {isUnlocked ? (
                              <div className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-bold text-xs">
                                <CheckCircle2 className="w-4 h-4" />
                                <span className="hidden sm:inline">Active</span>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1 text-slate-500 dark:text-slate-400 font-bold text-xs">
                                <Lock className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline">Lvl {perk.minLevel}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: CITIZENSHIP & DIGITAL PASSPORT */}
            {activeTab === 'citizenship' && (
              <div className="space-y-6">
                {/* Citizenship Path Banner */}
                <div className={cn(
                  "p-5 rounded-2xl border space-y-3",
                  isFullCitizen
                    ? (isDark ? "bg-cyan-950/20 border-cyan-500/30" : "bg-cyan-50 border-cyan-200")
                    : (isDark ? "bg-amber-950/20 border-amber-500/30" : "bg-amber-50 border-amber-200")
                )}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-cyan-400 block">
                        Citizenship — Who You Are
                      </span>
                      <h3 className="text-base font-black text-slate-900 dark:text-white mt-0.5">
                        {currentCitizenTier?.tier || '—'}
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                        Every registered member of Arvdoul is a Citizen. Citizenship represents belonging, identity, membership, and participation in the Arvdoul community.
                      </p>
                    </div>

                    {currentCitizenTier && (
                      <div className={cn(
                        "w-11 h-11 rounded-xl border flex items-center justify-center shrink-0",
                        isDark ? "bg-cyan-500/15 border-cyan-400/30 text-cyan-300" : "bg-cyan-50 border-cyan-200 text-cyan-700"
                      )}>
                        <CitizenTierIcon tier={currentCitizenTier.tier} className="w-5 h-5" />
                      </div>
                    )}
                  </div>

                  {/* Requirements Progress Bar */}
                  <div className="pt-2 border-t border-slate-200 dark:border-white/10 space-y-2">
                    <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Requirement for Full Democratic Citizenship &amp; Official Passport Stamp:
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className={cn(
                        "p-2.5 rounded-xl border flex items-center justify-between",
                        meetsLevelRequirement
                          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                          : isDark ? "bg-white/5 border-white/10 text-slate-400" : "bg-white border-slate-200 text-slate-600"
                      )}>
                        <span>Level {citizenCriteria.minLevel}+ Reached</span>
                        {meetsLevelRequirement ? <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400" /> : <Lock className="w-3.5 h-3.5" />}
                      </div>

                      <div className={cn(
                        "p-2.5 rounded-xl border flex items-center justify-between tabular-nums",
                        meetsDaysRequirement
                          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                          : isDark ? "bg-white/5 border-white/10 text-slate-400" : "bg-white border-slate-200 text-slate-600"
                      )}>
                        <span>{citizenCriteria.minDays} Active Days ({activeDays ?? '—'}/{citizenCriteria.minDays})</span>
                        {meetsDaysRequirement ? <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400" /> : <Lock className="w-3.5 h-3.5" />}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Digital Passport Card CTA */}
                <div className={cn(
                  "p-4 rounded-2xl border flex items-center justify-between gap-4",
                  isDark ? "bg-white/[0.03] border-white/10" : "bg-white border-slate-200 shadow-sm"
                )}>
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-purple-600/20 text-purple-600 dark:text-purple-400 flex items-center justify-center font-bold">
                      <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div>
                      <div className="text-sm font-black">Digital Nation Passport</div>
                      <div className="text-xs text-slate-600 dark:text-slate-400">
                        {isFullCitizen
                          ? "Official Stamp Active • Full Democratic Jurisdiction"
                          : `Resident Dossier • Reach Level ${citizenCriteria.minLevel} with ${citizenCriteria.minDays} active days to Stamp`}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      navigate(passportUrl);
                    }}
                    style={{ background: BRAND_GRADIENT }}
                    className="min-h-[44px] py-2 px-4 rounded-xl text-white text-xs font-bold flex items-center gap-1.5 transition-opacity hover:opacity-95 shrink-0 cursor-pointer shadow-md"
                  >
                    <span>View Passport</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>

                {/* All 6 Citizenship Tiers */}
                <div className="space-y-3">
                  <h3 className="text-sm font-extrabold tracking-wide uppercase text-slate-600 dark:text-slate-400 font-mono">
                    The 6 Sovereign Citizenship Tiers
                  </h3>

                  <div className="space-y-2.5">
                    {CITIZEN_TIERS.map((tierItem) => {
                      const isReached = currentLevel !== null && activeDays !== null && currentLevel >= tierItem.minLevel && activeDays >= tierItem.minDays;
                      return (
                        <div
                          key={tierItem.tier}
                          className={cn(
                            "p-3.5 rounded-2xl border flex items-start justify-between gap-3",
                            isReached
                              ? (isDark ? "bg-white/[0.04] border-cyan-500/30" : "bg-white border-cyan-200 shadow-sm")
                              : (isDark ? "bg-white/[0.01] border-white/5 opacity-60" : "bg-slate-50 border-slate-200 opacity-60")
                          )}
                        >
                          <div className="flex items-start gap-3">
                            <div className={cn(
                              "w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5",
                              isReached
                                ? isDark ? "bg-cyan-500/15 border-cyan-400/30 text-cyan-300" : "bg-cyan-50 border-cyan-200 text-cyan-700"
                                : isDark ? "bg-white/[0.04] border-white/[0.08] text-slate-400" : "bg-white border-slate-200 text-slate-500"
                            )}>
                              <CitizenTierIcon tier={tierItem.tier} className="w-4 h-4" />
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-sm text-slate-900 dark:text-white">
                                  {tierItem.tier}
                                </span>
                                <span className="text-[10px] font-mono text-cyan-700 dark:text-cyan-400 font-bold">
                                  Level {tierItem.minLevel} • {tierItem.minDays} Active Days
                                </span>
                              </div>
                              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                                {tierItem.description}
                              </p>
                            </div>
                          </div>

                          <div className="shrink-0 mt-1">
                            {isReached ? (
                              <CheckCircle2 className="w-4 h-4 text-cyan-500 dark:text-cyan-400" />
                            ) : (
                              <Lock className="w-3.5 h-3.5 text-slate-500" />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: ROYAL FAMILY STANDING */}
            {activeTab === 'royals' && (
              <div className="space-y-6">
                {/* Royal Family Philosophy Banner */}
                <div className={cn(
                  "p-5 rounded-3xl border relative overflow-hidden",
                  isDark
                    ? "bg-gradient-to-br from-amber-950/40 via-purple-950/30 to-slate-950 border-amber-500/40 text-amber-200"
                    : "bg-gradient-to-br from-amber-50 via-purple-50 to-white border-amber-300 text-amber-900"
                )}>
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <span className="text-[10px] uppercase font-bold tracking-widest text-amber-600 dark:text-amber-400 block font-mono">
                        Institutional Sovereignty
                      </span>
                      <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                        The Arvdoul Royal Family System
                      </h3>
                      <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300 max-w-lg">
                        Royal titles are not bought—they are mathematically proven and unlocked through multi-dimensional mastery across civic longevity, reputation, ecosystem contribution, influence, and community trust.
                      </p>
                    </div>

                    <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center shrink-0 text-amber-500 dark:text-amber-300">
                      <Crown className="w-6 h-6" aria-hidden="true" />
                    </div>
                  </div>
                </div>

                {/* 1. DUKE / DUCHESS TIER */}
                <div className={cn(
                  "p-5 rounded-2xl border space-y-4",
                  dukeEligibility.eligible
                    ? (isDark ? "bg-purple-950/30 border-purple-500/40" : "bg-purple-50 border-purple-200")
                    : (isDark ? "bg-white/[0.02] border-white/10" : "bg-white border-slate-200")
                )}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-600 dark:text-purple-300 shrink-0">
                        <Crown className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <div>
                        <h4 className="text-base font-black text-slate-900 dark:text-white">
                          Duke / Duchess of Arvdoul
                        </h4>
                        <span className="text-[11px] font-mono text-purple-600 dark:text-purple-400 font-bold">
                          Level {ROYAL_ELIGIBILITY.duke.minLevel}+ • Sovereign Noble Standing
                        </span>
                      </div>
                    </div>

                    <span className={cn(
                      "text-xs font-bold px-2.5 py-1 rounded-full border",
                      dukeEligibility.eligible
                        ? "bg-purple-500/20 text-purple-700 dark:text-purple-300 border-purple-500/40"
                        : isDark ? "bg-white/5 text-slate-400 border-white/10" : "bg-slate-50 text-slate-600 border-slate-200"
                    )}>
                      {dukeEligibility.eligible ? "Eligible / Active" : "In Progress"}
                    </span>
                  </div>

                  {/* Duke Benefits */}
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider font-mono">
                      Exclusive Duke Privileges (Benefits Others Do Not Have):
                    </div>
                    <ul className="text-xs space-y-1.5 text-slate-600 dark:text-slate-400">
                      <li className="flex items-center gap-2">
                        <CheckCircle2 className="w-3.5 h-3.5 text-purple-500 dark:text-purple-400 shrink-0" />
                        <span><strong>Royal Family badge</strong> on your profile, opening this standing panel.</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <Award className="w-3.5 h-3.5 text-purple-500 dark:text-purple-400 shrink-0" />
                        <span><strong>Duke / Duchess title</strong> presented on your profile across the app.</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <CheckCircle2 className="w-3.5 h-3.5 text-purple-500 dark:text-purple-400 shrink-0" />
                        <span><strong>Royal standing</strong> recorded in your citizenship passport.</span>
                      </li>
                    </ul>
                  </div>

                  <RoyalEligibilityChecklist
                    rule={ROYAL_ELIGIBILITY.duke}
                    level={currentLevel}
                    activeDays={activeDays}
                    reputation={reputation}
                    contribution={contribution}
                    influence={influence}
                    achievements={achievements}
                  />
                </div>

                {/* 2. KING / QUEEN TIER */}
                <div className={cn(
                  "p-5 rounded-2xl border space-y-4",
                  kingEligibility.eligible
                    ? (isDark ? "bg-amber-950/30 border-amber-500/40" : "bg-amber-50 border-amber-200")
                    : (isDark ? "bg-white/[0.02] border-white/10" : "bg-white border-slate-200")
                )}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-300 shrink-0">
                        <Crown className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <div>
                        <h4 className="text-base font-black text-slate-900 dark:text-white">
                          King / Queen of Arvdoul
                        </h4>
                        <span className="text-[11px] font-mono text-amber-600 dark:text-amber-400 font-bold">
                          Level {ROYAL_ELIGIBILITY.king.minLevel}+ • Supreme Sovereign Monarch
                        </span>
                      </div>
                    </div>

                    <span className={cn(
                      "text-xs font-bold px-2.5 py-1 rounded-full border",
                      kingEligibility.eligible
                        ? "bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40"
                        : isDark ? "bg-white/5 text-slate-400 border-white/10" : "bg-slate-50 text-slate-600 border-slate-200"
                    )}>
                      {kingEligibility.eligible ? "Eligible / Monarch" : "In Progress"}
                    </span>
                  </div>

                  {/* King Benefits */}
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider font-mono">
                      Supreme Sovereign Privileges:
                    </div>
                    <ul className="text-xs space-y-1.5 text-slate-600 dark:text-slate-400">
                      <li className="flex items-center gap-2">
                        <Crown className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                        <span><strong>King / Queen title</strong> presented on your profile across the app.</span>
                      </li>
                      <li className="flex items-center gap-2">
                        <Star className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                        <span><strong>Supreme Sovereign standing</strong> recorded in your citizenship passport.</span>
                      </li>
                    </ul>
                  </div>

                  <RoyalEligibilityChecklist
                    rule={ROYAL_ELIGIBILITY.king}
                    level={currentLevel}
                    activeDays={activeDays}
                    reputation={reputation}
                    contribution={contribution}
                    influence={influence}
                    achievements={achievements}
                  />
                </div>
              </div>
            )}
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
});

ProfileSystemRoadmapModal.displayName = 'ProfileSystemRoadmapModal';
export default ProfileSystemRoadmapModal;
