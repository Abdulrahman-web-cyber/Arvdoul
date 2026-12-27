// src/screens/Rankings/RankingsScreen.jsx

import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from 'react-router-dom';
import { useTheme } from '../../context/ThemeContext';
import { tokens, BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useAuth } from '../../context/AuthContext';
import { Trophy, Crown, Medal, ArrowUp, ArrowDown, Minus, Star, Users, Coins, FileText, ShieldCheck, Flame, ChevronRight } from "lucide-react";
import { RANKING_TIME_RANGE, RANKING_CONFIG } from '../../services/rankingService.js';
import rankingService from '../../services/rankingService.js';
import { getStoryService } from '../../services/storyService.js';
import { cn } from '../../lib/utils';
import { pickDisplayName, pickHandle, deriveHandle, resolveActorName } from '../../services/profileReadModel.js';
import ProfileAvatar from '../../components/profile/ProfileAvatar';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

const TabButton = ({ active, onClick, children, icon: Icon }) => (
  <button
    type="button"
    role="tab"
    aria-selected={active}
    onClick={onClick}
    className={cn(
      "relative flex items-center gap-1.5 min-h-[44px] px-3.5 py-2.5 text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0",
      active
        ? "text-arv-ink dark:text-onmedia font-bold"
        : "text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-arv-ink dark:hover:text-arv-ink-muted"
    )}
  >
    {Icon && <Icon className={cn("w-4 h-4 shrink-0", active && "text-[var(--arv-brand-violet)]")} />}
    <span>{children}</span>
    {active && (
      <span
        className="absolute bottom-0 left-2 right-2 h-0.5 rounded-full"
        style={{ background: BRAND_GRADIENT }}
      />
    )}
  </button>
);

const TrendIndicator = ({ trend }) => {
  if (trend == null) {
    // No previous ranking period to compare against — showing "0 / no change"
    // would claim a measured flat trend that was never computed.
    return (
      <span className="inline-flex items-center gap-0.5 text-arv-ink-secondary text-xs font-medium" title="Trend unavailable">
        <Minus className="w-3 h-3" /> —
      </span>
    );
  }
  if (trend > 0) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[var(--arv-success)] text-xs font-bold">
        <ArrowUp className="w-3 h-3" /> +{trend}
      </span>
    );
  } else if (trend < 0) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[var(--arv-error)] text-xs font-bold">
        <ArrowDown className="w-3 h-3" /> {trend}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 text-arv-ink-secondary text-xs font-medium">
      <Minus className="w-3 h-3" /> 0
    </span>
  );
};

const TierBadge = ({ tier }) => (
  <span
    className="px-2 py-0.5 rounded-lg text-[10px] font-black uppercase tracking-wider shadow-sm"
    style={{ backgroundColor: tier.color || tokens.color.brand.violet, color: tokens.color.text.onMedia }}
    aria-label={`Tier: ${tier.name}`}
  >
    {tier.name}
  </span>
);

const RankCard = ({ rank, item, isDark, vibeRing = null, onStoryPress = null }) => {
  const navigate = useNavigate();

  const getRankBadge = (rankVal) => {
    switch (rankVal) {
      case 1:
        return (
          <div className="w-8 h-8 rounded-full bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)] flex items-center justify-center border border-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] shadow-sm">
            <Crown className="w-4 h-4 fill-[var(--arv-warning)]" />
          </div>
        );
      case 2:
        return (
          <div className="w-8 h-8 rounded-full bg-[color-mix(in_srgb,var(--arv-surface-secondary)_20%,transparent)] text-arv-ink-muted flex items-center justify-center border border-[color-mix(in_srgb,var(--arv-border-subtle)_40%,transparent)] shadow-sm">
            <Medal className="w-4 h-4" />
          </div>
        );
      case 3:
        return (
          <div className="w-8 h-8 rounded-full bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)] flex items-center justify-center border border-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] shadow-sm">
            <Medal className="w-4 h-4" />
          </div>
        );
      default:
        return <span className="font-mono text-xs font-bold text-arv-ink-muted">#{rankVal}</span>;
    }
  };

  const handleClick = () => {
    if (item.userId) {
      navigate(`/profile/${item.userId}`);
    } else if (item.communityId) {
      navigate(`/community/${item.communityId}`);
    }
  };

  const actorObj = item.user || item.community;
  const actorId = item.userId || item.user?.id || item.user?.uid || '';
  const actorName = resolveActorName([item.user?.displayName, item.community?.name], actorId || item.id);
  const hasStory = Boolean(item.userId && vibeRing?.hasStory);

  return (
    <div role="listitem">
      <div
        role="button"
        tabIndex={0}
        onClick={(e) => {
          if (e.target instanceof Element && e.target.closest('button, a')) return;
          handleClick();
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !(e.target instanceof Element && e.target.closest('button, a'))) {
            e.preventDefault();
            handleClick();
          }
        }}
        className={cn(
          "w-full min-h-[44px] text-left flex items-center gap-3.5 p-3.5 sm:p-4 rounded-2xl border transition-all cursor-pointer active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
          rank <= 3
            ? isDark
              ? "bg-[var(--arv-surface-selected)] border-[color-mix(in_srgb,var(--arv-brand-violet)_35%,transparent)] shadow-md"
              : "bg-[color-mix(in_srgb,var(--arv-surface-selected)_50%,transparent)] border-[var(--arv-brand-violet)] shadow-sm"
            : isDark
            ? "bg-arv-surface-raised hover:bg-[var(--arv-surface-selected)] border-white/[0.08]"
            : "bg-white hover:bg-[var(--arv-surface-hover)] border-arv-line"
        )}
        aria-label={`Rank ${rank}: ${pickDisplayName([item.user?.displayName, item.user?.username, item.community?.name], { fallback: (item.user?.uid || item.user?.id) ? `user ${String(item.user.uid || item.user.id).slice(0, 6)}` : '—' })}`}
      >
        {/* Rank Indicator */}
        <div className="w-8 text-center shrink-0 flex items-center justify-center tabular-nums">
          {getRankBadge(rank)}
        </div>

        {/* Avatar with Vibe Story Ring */}
        <ProfileAvatar
          src={actorObj?.photoURL || actorObj?.avatar}
          name={actorName}
          userId={actorId}
          size={44}
          hasStory={hasStory}
          hasUnseen={Boolean(vibeRing?.hasUnseen)}
          onStoryPress={hasStory && onStoryPress && item.userId ? () => onStoryPress(item.userId) : undefined}
          onPress={handleClick}
        />

        {/* Info */}
        <div className="flex-1 min-w-0">
          <h4 className="font-bold text-xs sm:text-sm truncate flex items-center gap-1.5 text-arv-ink dark:text-onmedia">
            <span className="truncate">{actorName}</span>
            {item.badge && <TierBadge tier={item.badge} />}
          </h4>
          <p className="text-arv-ink-secondary dark:text-arv-ink-secondary text-xs truncate font-mono">
            @{pickHandle([item.user?.username]) || deriveHandle(item.community?.name) || 'unknown'}
          </p>
        </div>

        {/* Score & Trend */}
        <div className="text-right shrink-0 tabular-nums">
          <div className="font-black text-sm sm:text-base text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]">
            {typeof item.score === 'number' ? item.score.toLocaleString() : '—'}
          </div>
          <TrendIndicator trend={item.trend} />
        </div>

        <ChevronRight className="w-4 h-4 text-arv-ink-muted opacity-50 shrink-0" />
      </div>
    </div>
  );
};

export default function RankingsScreen() {
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { user } = useAuth();
  const { tier, blurEnabled } = useAdaptiveMaterial();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('creators');
  const [activeCategory, setActiveCategory] = useState('followers');
  const [rankings, setRankings] = useState([]);
  const [loading, setLoading] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState(null);
  const [vibeRingMap, setVibeRingMap] = useState(() => new Map());
  const vibeRingCheckedRef = useRef(new Set());

  const handleOpenVibe = useCallback((vibeUserId) => {
    if (vibeUserId) {
      navigate('/stories', { state: { vibeUserId } });
    }
  }, [navigate]);

  // Fetch rankings
  const fetchRankings = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      let data = [];
      
      switch (activeTab) {
        case 'creators':
          data = await rankingService.getCreatorRankings(activeCategory, RANKING_TIME_RANGE, offset, user?.uid);
          break;
        case 'wealth':
          data = await rankingService.getWealthRankings(activeCategory, RANKING_TIME_RANGE, offset, user?.uid);
          break;
        case 'reputation':
          data = await rankingService.getReputationRankings(activeCategory, RANKING_TIME_RANGE, offset, user?.uid);
          break;
        case 'communities':
          data = await rankingService.getCommunityRankings(activeCategory, RANKING_TIME_RANGE, offset, user?.uid);
          break;
        case 'rising':
          data = await rankingService.getRisingCreators(RANKING_TIME_RANGE, offset, user?.uid);
          break;
        default:
          data = [];
      }

      if (offset === 0) {
        setRankings(data);
      } else {
        setRankings((prev) => [...prev, ...data]);
      }
      
      setHasMore(data.length >= RANKING_CONFIG.PAGE_SIZE);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [activeTab, activeCategory, offset, user?.uid]);

  useEffect(() => {
    fetchRankings();
  }, [fetchRankings]);

  useEffect(() => {
    vibeRingCheckedRef.current = new Set();
    setVibeRingMap(new Map());
  }, [user?.uid]);

  useEffect(() => {
    if (activeTab === 'communities' || !Array.isArray(rankings) || rankings.length === 0) return undefined;
    const pendingIds = rankings
      .map((r) => r?.userId)
      .filter((id) => id && !vibeRingCheckedRef.current.has(id))
      .slice(0, 40);
    if (pendingIds.length === 0) return undefined;

    let cancelled = false;
    pendingIds.forEach((id) => vibeRingCheckedRef.current.add(id));
    getStoryService()
      .getUserVibeRingStates(pendingIds, user?.uid || null)
      .then((resMap) => {
        if (cancelled || !(resMap instanceof Map) || resMap.size === 0) return;
        setVibeRingMap((prev) => {
          const next = new Map(prev);
          resMap.forEach((val, k) => next.set(k, val));
          return next;
        });
      })
      .catch(() => {
        pendingIds.forEach((id) => vibeRingCheckedRef.current.delete(id));
      });
    return () => { cancelled = true; };
  }, [rankings, activeTab, user?.uid]);

  useEffect(() => {
    setOffset(0);
    setRankings([]);
  }, [activeTab, activeCategory]);

  const handleTabChange = (nextTab) => {
    const defaultCategoryByTab = {
      creators: 'followers',
      wealth: 'coins',
      reputation: 'xp',
      communities: 'members',
      rising: 'all',
    };
    setActiveTab(nextTab);
    setActiveCategory(defaultCategoryByTab[nextTab] || 'followers');
  };

  const handleLoadMore = () => {
    setOffset((prev) => prev + RANKING_CONFIG.PAGE_SIZE);
  };

  const getCategories = () => {
    switch (activeTab) {
      case 'creators':
        return Object.values(RANKING_CONFIG.CATEGORIES.CREATORS);
      case 'wealth':
        return Object.values(RANKING_CONFIG.CATEGORIES.WEALTH);
      case 'reputation':
        return Object.values(RANKING_CONFIG.CATEGORIES.REPUTATION);
      case 'communities':
        return Object.values(RANKING_CONFIG.CATEGORIES.COMMUNITIES);
      default:
        return [];
    }
  };

  // Keyed by the board ids `RANKING_CONFIG.CATEGORIES` actually exposes.
  const CATEGORY_ICONS = {
    followers: Users,
    revenue: Coins,
    coins: Coins,
    xp: Star,
    members: Users,
    posts: FileText,
  };
  const getCategoryIcon = (category) => CATEGORY_ICONS[category] || Trophy;

  return (
    <div className={cn(
      "min-h-[100dvh] pb-24 transition-colors",
      'arv-page'
    )}>
      {/* Sub-Tabs Toolbar (TopAppBar handles main app title and back navigation) */}
      <div
        data-material-tier={tier}
        className={cn(
          "sticky top-0 z-20 border-b transition-colors",
          blurEnabled ? "backdrop-blur" : "",
          isDark
            ? (blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-white/[0.08]" : "bg-arv-canvas border-white/[0.08]")
            : (blurEnabled ? "bg-white/90 border-arv-line" : "bg-white border-arv-line")
        )}
      >
        <div className="max-w-4xl mx-auto px-4 flex items-center justify-between gap-3">
          {/* Main underline tabs */}
          <div role="tablist" aria-label="Ranking categories" className="flex gap-1 overflow-x-auto no-scrollbar">
            <TabButton
              active={activeTab === 'creators'}
              onClick={() => handleTabChange('creators')}
              icon={Star}
            >
              Creators
            </TabButton>
            <TabButton
              active={activeTab === 'wealth'}
              onClick={() => handleTabChange('wealth')}
              icon={Coins}
            >
              Treasury
            </TabButton>
            <TabButton
              active={activeTab === 'reputation'}
              onClick={() => handleTabChange('reputation')}
              icon={ShieldCheck}
            >
              Reputation
            </TabButton>
            <TabButton
              active={activeTab === 'communities'}
              onClick={() => handleTabChange('communities')}
              icon={Users}
            >
              Communities
            </TabButton>
            <TabButton
              active={activeTab === 'rising'}
              onClick={() => handleTabChange('rising')}
              icon={Flame}
            >
              Rising
            </TabButton>
          </div>

          <div className="flex items-center gap-2 shrink-0 py-1.5">
            <button
              type="button"
              onClick={() => navigate('/perks')}
              className="min-h-[44px] text-xs font-bold px-3.5 py-2 rounded-xl text-onmedia shadow-sm hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
              style={{ background: BRAND_GRADIENT }}
            >
              Perks &amp; Rewards
            </button>
          </div>
        </div>
      </div>

      {/* Content */}
      <main className="max-w-4xl mx-auto p-4 sm:p-6 space-y-4">
        {/* Category filters */}
        {activeTab !== 'rising' && (
          <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
            {getCategories().map((cat) => {
              const IconComp = getCategoryIcon(cat.id);
              const selected = activeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  className={cn(
                    "min-h-[44px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-all cursor-pointer",
                    selected
                      ? "text-onmedia shadow-sm"
                      : isDark
                      ? "bg-arv-surface-raised text-arv-ink-muted hover:text-onmedia border border-white/[0.08]"
                      : "bg-white text-arv-ink-secondary hover:text-arv-ink border border-arv-line"
                  )}
                  style={selected ? { background: BRAND_GRADIENT } : undefined}
                  aria-label={`Filter by ${cat.name}`}
                >
                  <IconComp className="w-3.5 h-3.5 shrink-0" />
                  <span>{cat.name}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-center justify-end">
          <span className="text-[11px] font-mono text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
            {loading && rankings.length === 0
              ? 'Loading rankings…'
              : `${rankings.length} ${activeTab === 'communities' ? 'Communities' : 'Citizens'} on this page`}
          </span>
        </div>

        {/* Loading state */}
        {loading && rankings.length === 0 && (
          <div className="flex items-center justify-center py-16">
            <div className="animate-spin w-8 h-8 border-2 border-[var(--arv-brand-violet)] border-t-transparent rounded-full" />
          </div>
        )}

        {/* Error state */}
        {error && (
          <div className="bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] rounded-2xl p-4 text-center space-y-2">
            <p className="text-xs text-[var(--arv-error)]">{error}</p>
            <button
              type="button"
              onClick={fetchRankings}
              className="min-h-[44px] px-4 py-2 bg-[var(--arv-error)] hover:bg-[var(--arv-error)] rounded-xl text-xs font-bold text-onmedia transition-colors cursor-pointer whitespace-nowrap"
            >
              Retry
            </button>
          </div>
        )}

        {/* Rankings list */}
        <div className="space-y-2.5" role="list" aria-label="Rankings list">
          {rankings.map((item) => (
            <RankCard
              key={`${item.rank}-${item.userId || item.communityId}`}
              rank={item.rank}
              item={item}
              isDark={isDark}
              vibeRing={item.userId ? vibeRingMap.get(item.userId) : null}
              onStoryPress={handleOpenVibe}
            />
          ))}
        </div>

        {/* Empty state */}
        {!loading && rankings.length === 0 && !error && (
          <div className="text-center py-16 space-y-3">
            <Trophy className="w-12 h-12 text-arv-ink-secondary mx-auto opacity-40" />
            <h3 className="text-sm font-bold text-arv-ink-secondary dark:text-arv-ink-secondary">No rankings yet in this category</h3>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">Live rankings update as citizens participate across Arvdoul.</p>
          </div>
        )}

        {/* Load more */}
        {hasMore && rankings.length > 0 && (
          <div className="pt-4 text-center">
            <button
              type="button"
              onClick={handleLoadMore}
              disabled={loading}
              className={cn(
                "min-h-[44px] px-6 py-2.5 rounded-2xl text-xs font-bold transition-all cursor-pointer disabled:opacity-50 border whitespace-nowrap",
                isDark
                  ? "bg-arv-surface-raised border-white/[0.1] text-onmedia hover:bg-white/[0.06]"
                  : "bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
              )}
            >
              {loading ? 'Loading...' : 'Load More Citizens'}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}

export { RANKING_CONFIG };
