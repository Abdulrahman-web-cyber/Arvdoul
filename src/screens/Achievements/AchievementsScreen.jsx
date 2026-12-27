// src/screens/Achievements/AchievementsScreen.jsx
//
// Server-validated, categorized, auditable, zero-pill design.

import { useState, useEffect, useCallback, useMemo } from "react";
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import achievementService from '../../services/achievementService';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { AchievementIcon } from '../../components/Shared/ProgressionIcons.jsx';
import { CheckCircle2, Lock, Sparkles, Share2, Search, X, Loader2, RefreshCw } from "lucide-react";
import { toast } from 'sonner';
import { copyToClipboard } from '../../utils/shareUtils.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';
import { raceWithTimeout } from '../../utils/raceWithTimeout.js';

const CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'progression', label: 'Progression' },
  { id: 'creation', label: 'Creation' },
  { id: 'creator', label: 'Creator' },
  { id: 'community', label: 'Community' },
  { id: 'social', label: 'Social & Graph' },
  { id: 'economy', label: 'Economy' },
  { id: 'citizenship', label: 'Citizenship' },
  { id: 'historical', label: 'Historical' },
];

export default function AchievementsScreen() {
  const { user, userProfile, authInitialized } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [evaluating, setEvaluating] = useState(false);
  const [achievements, setAchievements] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [filterMode, setFilterMode] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [inspectingItem, setInspectingItem] = useState(null);
  const inspectDialog = useDialogA11y({ open: Boolean(inspectingItem), onClose: () => setInspectingItem(null) });

  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));

  const loadAchievements = useCallback(async ({ forceProfile = false } = {}) => {
    if (!authInitialized) return;
    if (!user?.uid) {
      setLoading(false);
      return;
    }
    setLoadError(null);
    try {
      let source = userProfile || user;
      if (forceProfile || !userProfile?.level) {
        const { getUserService } = await import('../../services/userService.js');
        const freshProfile = await raceWithTimeout(
          getUserService().getUserProfile(user.uid, user.uid).catch(() => null),
          6000,
          { fallback: null }
        );
        if (freshProfile) source = freshProfile;
      }

      const items = await raceWithTimeout(
        achievementService.getEnrichedAchievements(user.uid, {
          level: source.level,
          activeStreak: source.activeStreak,
          activeDaysCount: source.activeDaysCount,
          postsCount: source.postsCount ?? source.postCount,
          likesCount: source.likesCount,
          commentsCount: source.commentsCount,
          friendsCount: source.friendsCount,
          storiesCount: source.storiesCount,
          pollVotesCount: source.pollVotesCount,
          giftsSentCount: source.giftsSentCount,
          profilesVisitedCount: source.profilesVisitedCount,
          lifetimeCoinsEarned: source.lifetimeCoinsEarned ?? source.totalEarned,
        }),
        10000,
        { timeoutError: 'Loading achievements timed out.' }
      );
      setAchievements(items);
    } catch {
      setLoadError('Failed to load achievements.');
      toast.error('Failed to load achievements');
    } finally {
      setLoading(false);
    }
  }, [user, userProfile, authInitialized]);

  useEffect(() => {
    loadAchievements();
  }, [loadAchievements]);

  useEffect(() => {
    if (!user?.uid) return;
    const onProgressionUpdate = (event) => {
      const targetUid = event?.detail?.userId;
      if (targetUid && targetUid !== user.uid) return;
      achievementService.invalidate(user.uid);
      loadAchievements({ forceProfile: true });
    };
    window.addEventListener('arvdoul:xp_updated', onProgressionUpdate);
    window.addEventListener('arvdoul:level_up', onProgressionUpdate);
    return () => {
      window.removeEventListener('arvdoul:xp_updated', onProgressionUpdate);
      window.removeEventListener('arvdoul:level_up', onProgressionUpdate);
    };
  }, [user?.uid, loadAchievements]);

  const handleEvaluate = async () => {
    if (!user?.uid || evaluating) return;
    setEvaluating(true);
    try {
      const res = await achievementService.evaluateAchievements(user.uid);
      if (res?.newlyEarnedCount > 0) {
        toast.success(`Unlocked ${res.newlyEarnedCount} new achievement${res.newlyEarnedCount > 1 ? 's' : ''}!`);
        await loadAchievements();
      } else {
        toast.info('Achievements up to date. Keep participating to unlock more!');
      }
    } catch {
      toast.error('Could not verify milestones right now');
    } finally {
      setEvaluating(false);
    }
  };

  const filteredItems = useMemo(() => {
    return achievements.filter((item) => {
      if (selectedCategory !== 'all' && item.category !== selectedCategory) return false;
      if (filterMode === 'unlocked' && !item.unlocked) return false;
      if (filterMode === 'locked' && item.unlocked) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          item.title.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [achievements, selectedCategory, filterMode, searchQuery]);

  const stats = useMemo(() => {
    const unlocked = achievements.filter((a) => a.unlocked);
    const totalPoints = unlocked.reduce((acc, a) => acc + (a.points || 0), 0);
    return {
      unlockedCount: unlocked.length,
      totalCount: achievements.length,
      totalPoints,
      percentage: achievements.length > 0 ? Math.round((unlocked.length / achievements.length) * 100) : 0,
    };
  }, [achievements]);

  if (loading) {
    return (
      <div className={`min-h-[100dvh] pb-24 flex items-center justify-center ${'arv-page'}`}>
        <Loader2 className="w-8 h-8 animate-spin text-[var(--arv-brand-violet)]" aria-label="Loading achievements" />
      </div>
    );
  }

  return (
    <div className={`min-h-[100dvh] pb-24 transition-colors duration-200 ${'arv-page'}`}>
      <main className="max-w-4xl mx-auto px-4 py-4 sm:py-5 space-y-6">
        {/* Utility Toolbar */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="text-xs font-semibold flex items-center gap-2 tabular-nums">
            <span className={isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}>
              {stats.unlockedCount} of {stats.totalCount} unlocked
            </span>
            <span aria-hidden="true" className="text-arv-ink-muted">·</span>
            <span className={isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}>
              {stats.totalPoints.toLocaleString()} points
            </span>
          </div>

          <button
            type="button"
            onClick={handleEvaluate}
            disabled={evaluating}
            className="min-h-[44px] flex items-center gap-1.5 px-4 py-2 rounded-xl text-onmedia text-xs font-semibold transition-opacity hover:opacity-95 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            style={{ background: BRAND_GRADIENT }}
          >
            <Sparkles className={`w-3.5 h-3.5 ${evaluating ? 'animate-spin' : ''}`} />
            <span>{evaluating ? 'Checking…' : 'Check Milestones'}</span>
          </button>
        </div>

        {loadError && (
          <div className={`p-4 rounded-2xl border flex items-center justify-between gap-3 ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-[var(--arv-error)]' : 'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[var(--arv-error)] text-[var(--arv-error)]'}`}>
            <span className="text-xs font-semibold">{loadError}</span>
            <button
              type="button"
              onClick={() => loadAchievements({ forceProfile: true })}
              className={`min-h-[44px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer ${isDark ? 'border-white/15 bg-white/10 text-onmedia' : 'border-[var(--arv-error)] bg-white text-[var(--arv-error)]'}`}
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Summary Card */}
        <section
          aria-labelledby="achievements-summary"
          className={`p-6 rounded-3xl border ${
            isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.08]' : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <span className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}>
                Honor Roll
              </span>
              <h2 id="achievements-summary" className="text-2xl font-bold tracking-tight mt-0.5 tabular-nums">
                {stats.percentage}% Completed
              </h2>
              <p className={`text-xs mt-1 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                Verified record of civic, creative, and economic contributions to Arvdoul.
              </p>
            </div>

            <div className="flex items-center gap-6 text-sm tabular-nums">
              <div>
                <span className="text-xs text-arv-ink-secondary block">Total Points</span>
                <span className={`text-lg font-bold ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}>{stats.totalPoints}</span>
              </div>
              <div>
                <span className="text-xs text-arv-ink-secondary block">Earned</span>
                <span className="text-lg font-bold text-[var(--arv-success)]">{stats.unlockedCount}</span>
              </div>
              <div>
                <span className="text-xs text-arv-ink-secondary block">Locked</span>
                <span className="text-lg font-bold text-arv-ink-secondary">{stats.totalCount - stats.unlockedCount}</span>
              </div>
            </div>
          </div>

          <div className={`mt-5 h-2 w-full rounded-full overflow-hidden ${isDark ? 'bg-white/[0.08]' : 'bg-arv-surface-secondary'}`}>
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{ width: `${stats.percentage}%`, background: BRAND_GRADIENT }}
            />
          </div>
        </section>

        {/* Search & Filter Mode */}
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <div className={`flex-1 flex items-center px-3.5 min-h-[44px] rounded-2xl border ${
              isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.08]' : 'bg-white border-arv-line'
            }`}>
              <Search className="w-4 h-4 text-arv-ink-muted mr-2 shrink-0" />
              <input
                aria-label="Search achievements..."
                type="text"
                placeholder="Search achievements..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="bg-transparent text-xs sm:text-sm w-full outline-none py-2"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery('')} aria-label="Clear search" className="p-1.5 text-arv-ink-muted cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className={`flex items-center rounded-2xl p-1 border shrink-0 ${
              isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/[0.08]' : 'bg-white border-arv-line'
            }`}>
              {['all', 'unlocked', 'locked'].map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setFilterMode(mode)}
                  className={`min-h-[44px] text-xs capitalize px-3 py-1.5 rounded-xl whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    filterMode === mode
                      ? isDark
                        ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)] font-semibold'
                        : 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)] font-semibold'
                      : isDark
                        ? 'text-arv-ink-muted hover:text-onmedia'
                        : 'text-arv-ink-secondary hover:text-arv-ink'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {/* Underline Category Tabs */}
          <div
            role="tablist"
            aria-label="Achievement categories"
            className={`flex items-center overflow-x-auto no-scrollbar border-b ${isDark ? 'border-white/[0.08]' : 'border-arv-line'}`}
          >
            {CATEGORIES.map((cat) => {
              const active = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`relative min-h-[44px] text-xs px-3 py-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? isDark ? 'text-onmedia font-semibold' : 'text-arv-ink font-semibold'
                      : isDark ? 'text-arv-ink-muted hover:text-arv-ink-muted' : 'text-arv-ink-secondary hover:text-arv-ink'
                  }`}
                >
                  <span>{cat.label}</span>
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

        {/* Achievement Grid */}
        <section aria-label="Achievements list" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setInspectingItem(item)}
              className={`p-4 rounded-2xl border text-left flex items-start gap-3.5 transition-colors cursor-pointer ${
                item.unlocked
                  ? isDark
                    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)]'
                    : 'bg-white border-[var(--arv-brand-violet)] hover:border-[var(--arv-brand-violet)] shadow-sm'
                  : isDark
                    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_50%,transparent)] border-white/[0.06] opacity-70 hover:opacity-100'
                    : 'bg-white/70 border-arv-line opacity-75 hover:opacity-100'
              }`}
            >
              <div
                className={`shrink-0 p-2.5 rounded-xl ${
                  item.unlocked
                    ? isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)]' : 'bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)]'
                    : isDark ? 'bg-white/[0.05] text-arv-ink-muted' : 'bg-arv-surface-inset text-arv-ink-secondary'
                }`}
                aria-hidden="true"
              >
                <AchievementIcon category={item.category} rarity={item.rarity} className="w-5 h-5" />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold truncate">{item.title}</h3>
                  {item.unlocked ? (
                    <CheckCircle2 className="w-4 h-4 text-[var(--arv-success)] shrink-0" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 text-arv-ink-muted shrink-0" />
                  )}
                </div>

                <p className={`text-xs mt-1 line-clamp-2 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>{item.description}</p>

                <div className={`mt-2.5 pt-2 border-t flex items-center justify-between text-xs tabular-nums ${isDark ? 'border-white/[0.08] text-arv-ink-muted' : 'border-arv-line text-arv-ink-secondary'}`}>
                  <span>{item.rarity} · {item.points} pts</span>
                  {item.unlocked ? (
                    <span className="text-[var(--arv-success)] font-medium">Unlocked</span>
                  ) : item.progress == null ? (
                    <span>Locked</span>
                  ) : (
                    <span>{item.progress}% progress</span>
                  )}
                </div>
              </div>
            </button>
          ))}

          {filteredItems.length === 0 && (
            <div className="col-span-full py-12 text-center text-sm text-arv-ink-secondary">
              No achievements found matching your criteria.
            </div>
          )}
        </section>
      </main>

      {/* Detail Inspection Modal */}
      {inspectingItem && (
        <div
          ref={inspectDialog.dialogRef}
          onKeyDown={inspectDialog.handleKeyDown}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Achievement details"
          className="fixed inset-0 z-50 arv-media-overlay flex items-center justify-center p-4"
        >
          <div
            className={`arv-glass-f max-w-md w-full p-6 rounded-3xl ${
              isDark ? 'text-onmedia' : 'text-arv-ink'
            }`}
          >
            <div className="flex items-start justify-between">
              <div className={`w-12 h-12 rounded-2xl border flex items-center justify-center ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)]' : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)]'}`}>
                <AchievementIcon category={inspectingItem.category} rarity={inspectingItem.rarity} className="w-6 h-6" />
              </div>
              <button
                type="button"
                onClick={() => setInspectingItem(null)}
                aria-label="Close dialog"
                className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-arv-ink-muted hover:text-arv-ink dark:hover:text-onmedia cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mt-4">
              <span className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}>
                {inspectingItem.category} · {inspectingItem.rarity}
              </span>
              <h3 className="text-xl font-bold mt-1">{inspectingItem.title}</h3>
              <p className={`text-sm mt-2 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>{inspectingItem.description}</p>
            </div>

            <div className={`mt-5 p-4 rounded-2xl border space-y-2 text-xs ${isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]' : 'bg-arv-canvas-elevated border-arv-line'}`}>
              <div className="flex justify-between">
                <span className="text-arv-ink-secondary">Honor Points</span>
                <span className={`font-semibold tabular-nums ${isDark ? 'text-[var(--arv-brand-violet)]' : 'text-[var(--arv-brand-violet)]'}`}>{inspectingItem.points} pts</span>
              </div>
              <div className="flex justify-between">
                <span className="text-arv-ink-secondary">Status</span>
                <span className={inspectingItem.unlocked ? 'text-[var(--arv-success)] font-semibold' : 'text-arv-ink-secondary'}>
                  {inspectingItem.unlocked ? 'Verified & Granted' : 'In Progress'}
                </span>
              </div>
              {inspectingItem.earnedAt && (
                <div className="flex justify-between">
                  <span className="text-arv-ink-secondary">Granted Date</span>
                  <span>{new Date(inspectingItem.earnedAt).toLocaleDateString()}</span>
                </div>
              )}
            </div>

            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={async () => {
                  const statusLabel = inspectingItem.unlocked ? 'unlocked' : 'am pursuing';
                  const proofText = `I ${statusLabel} "${inspectingItem.title}" (+${inspectingItem.points} Honor Points) on Arvdoul! ${window.location.origin}/achievements`;
                  const copied = await copyToClipboard(proofText);
                  if (copied) {
                    toast.success('Achievement proof copied to clipboard');
                    setInspectingItem(null);
                  } else {
                    toast.warning('Could not copy achievement proof right now');
                  }
                }}
                className="flex-1 min-h-[44px] py-2.5 rounded-xl text-onmedia text-xs font-semibold transition-opacity hover:opacity-95 flex items-center justify-center gap-1.5 cursor-pointer"
                style={{ background: BRAND_GRADIENT }}
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share Proof</span>
              </button>
              <button
                type="button"
                onClick={() => setInspectingItem(null)}
                className={`min-h-[44px] px-4 py-2.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                  isDark ? 'border-white/15 hover:bg-white/5 text-arv-ink-muted' : 'border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                }`}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
