/**
 * Deep preview mode for the user's profile before or after editing.
 * Supports toggling between Owner Perspective and Visitor Perspective.
 * Displays hero identity, metric strip, highlights, and tabbed feed content.
 * 
 * @component
 */

import { logIgnored } from '../../utils/logIgnored.js';
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useNavigate, useLocation } from 'react-router-dom';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useLayoutChrome } from '../../context/LayoutChromeContext.jsx';
import { useProfileStore } from '../../store/profileStore';
import { cn } from '../../lib/utils';
import { Edit3, ShieldCheck } from "lucide-react";
import { ErrorBoundary } from '../../components/ErrorBoundary';
import ScreenHeader from '../../components/Shared/ScreenHeader.jsx';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import ProfileHeroSection from '../../components/profile/ProfileHeroSection';
import ProfileProgression from '../../components/profile/ProfileProgression';
import ProfileMetricsGrid from '../../components/profile/ProfileMetricsGrid';
import ProfileHighlightsSection from '../../components/profile/ProfileHighlightsSection';
import ProfileTabsBar from '../../components/profile/ProfileTabsBar';
import ProfileFeedGrid from '../../components/profile/ProfileFeedGrid';
import { ProfileSkeleton } from '../../components/UI/Skeleton.jsx';
import {
  deriveProfileIdentity,
  projectProfileForViewer,
} from '../../services/profileReadModel.js';
import { resolveCapabilities } from '../../services/profileCapabilityEngine';
import { shareProfile } from '../../utils/shareUtils';
import { toast } from 'sonner';

const PERSPECTIVES = [
  { id: 'owner', label: 'Owner', desc: 'Your full private profile experience.' },
  { id: 'public', label: 'Public', desc: 'Simulating how strangers and public search visitors see your profile.' },
  { id: 'follower', label: 'Follower', desc: 'Simulating how approved followers see your profile.' },
  { id: 'connection', label: 'Connection', desc: 'Simulating how mutual friends and close connections see your profile.' },
];

/**
 * ProfilePreviewScreen Component
 */
export default function ProfilePreviewScreen({
  profile: propProfile,
  loading: propLoading = false,
  onBack,
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { hasTopAppBar } = useLayoutChrome();
  const { blurEnabled } = useAdaptiveMaterial();
  const theme = (rawTheme === 'dark' || rawTheme === 'midnight')
    ? rawTheme
    : (resolvedTheme || (ctxIsDark ? 'dark' : 'light'));
  const isDark = Boolean(ctxIsDark || theme === 'dark' || theme === 'midnight');

  const { user: authUser, authInitialized } = useAuth();

  const storeProfile = useProfileStore((state) => state.profile);
  const storePosts = useProfileStore((state) => state.posts);
  const storePostsLoading = useProfileStore((state) => state.postsLoading);
  const storePostsCount = useProfileStore((state) => state.postsCount);
  const storePostsHasMore = useProfileStore((state) => state.postsHasMore);
  const storePostsError = useProfileStore((state) => state.postsError);
  const storeTaggedPosts = useProfileStore((state) => state.taggedPosts);
  const storeTaggedLoading = useProfileStore((state) => state.taggedLoading);
  const storeHighlights = useProfileStore((state) => state.highlights);
  const storeHighlightsError = useProfileStore((state) => state.highlightsError);
  const storeStories = useProfileStore((state) => state.stories);
  const storeStoriesLoading = useProfileStore((state) => state.storiesLoading);
  const storeStoriesError = useProfileStore((state) => state.storiesError);
  const storeTaggedError = useProfileStore((state) => state.taggedError);
  const storeSavedPosts = useProfileStore((state) => state.savedPosts);
  const storeSavedLoading = useProfileStore((state) => state.savedLoading);
  const storeSavedError = useProfileStore((state) => state.savedError);
  const storeFollowStatus = useProfileStore((state) => state.followStatus);
  const loadProfile = useProfileStore((state) => state.loadProfile);

  const [activeTab, setActiveTab] = useState('posts');
  const [viewPerspective, setViewPerspective] = useState('owner'); // 'owner' | 'public' | 'follower' | 'connection'
  const postsPerspectiveRef = useRef(null);
  const [viewMode, setViewMode] = useState(() => {
    try {
      return localStorage.getItem('arvdoul_profile_view_mode') || 'grid';
    } catch {
      return 'grid';
    }
  });

  const handleViewModeChange = useCallback((mode) => {
    setViewMode(mode);
    try {
      localStorage.setItem('arvdoul_profile_view_mode', mode);
    } catch (error) { logIgnored('src/screens/Profile/ProfilePreviewScreen.jsx:83')(error);
      /* view-mode preference */
    }
  }, []);

  const currentUserId = authUser?.uid || null;

  // Resolve active profile from props, location.state, store, or auth
  const explicitProfile = propProfile || location.state?.profile || null;
  const explicitProfileId = explicitProfile?.uid || explicitProfile?.id || null;
  const storeProfileId = storeProfile?.uid || storeProfile?.id || null;
  const rawProfile = (explicitProfileId && explicitProfileId === currentUserId ? explicitProfile : null)
    || (storeProfileId && storeProfileId === currentUserId ? storeProfile : null)
    || authUser
    || null;

  const loadPosts = useProfileStore((state) => state.loadPosts);
  const loadHighlights = useProfileStore((state) => state.loadHighlights);
  const loadStories = useProfileStore((state) => state.loadStories);
  const loadTaggedPosts = useProfileStore((state) => state.loadTaggedPosts);
  const loadSavedPosts = useProfileStore((state) => state.loadSavedPosts);

  useEffect(() => {
    if (!currentUserId) return;
    const snap = useProfileStore.getState();
    const matchesOwner = snap.profile && (snap.profile.uid === currentUserId || snap.profile.id === currentUserId);
    if (!rawProfile || !matchesOwner) {
      loadProfile(currentUserId, currentUserId);
    }
    const perspectiveChanged = postsPerspectiveRef.current !== viewPerspective;
    if (perspectiveChanged || !matchesOwner || (!snap.posts?.length && !snap.postsLoading && snap.postsCount === null)) {
      loadPosts(currentUserId, {
        limit: 12,
        ...(perspectiveChanged ? { force: true } : {}),
        viewAs: viewPerspective === 'owner' ? null : viewPerspective,
        isFollowing: viewPerspective === 'follower' || viewPerspective === 'connection',
        isMutualFriend: viewPerspective === 'connection',
      });
      postsPerspectiveRef.current = viewPerspective;
    }
    if (!matchesOwner || (!snap.highlights?.length && !snap.highlightsLoading)) {
      loadHighlights(currentUserId);
    }
    if (!matchesOwner || (!snap.stories?.length && !snap.storiesLoading)) {
      loadStories(currentUserId);
    }
    if (!matchesOwner || (!snap.taggedPosts?.length && !snap.taggedLoading)) {
      loadTaggedPosts(currentUserId);
    }
  }, [rawProfile, currentUserId, viewPerspective, loadProfile, loadPosts, loadHighlights, loadStories, loadTaggedPosts]);

  useEffect(() => {
    if (!currentUserId || viewPerspective !== 'owner' || activeTab !== 'saved') return;
    const snap = useProfileStore.getState();
    const ownerMatches = snap.profile && (snap.profile.uid === currentUserId || snap.profile.id === currentUserId);
    if (ownerMatches && !snap.savedLoading && !snap.savedPosts?.length && !snap.savedError) {
      loadSavedPosts(currentUserId);
    }
  }, [activeTab, currentUserId, viewPerspective, loadSavedPosts]);

  const effectiveProfile = useMemo(() => {
    if (!rawProfile && !currentUserId) return null;
    const p = rawProfile || {};
    const livePostCount = Array.isArray(storePosts)
      ? storePosts.filter((item) => !item?.isDeleted && item?.status !== 'scheduled').length
      : 0;
    const reconciledPostCount =
      typeof storePostsCount === 'number' && Number.isFinite(storePostsCount)
        ? Math.max(storePostsCount, livePostCount)
        : typeof p.postCount === 'number' && (p.postCount > 0 || !storePosts?.length)
          ? p.postCount
          : storePostsHasMore === false && storePosts
            ? livePostCount
            : p.postCount;

    const identity = deriveProfileIdentity(p, {
      viewer: authUser || {},
      handleCandidates: [p.username],
      handleFallbacks: [authUser?.email],
      handleFallback: null,
      displayCandidates: [p.displayName, p.name],
      displayFallback: null,
      followerCandidates: [p.followerCount, p.followersCount],
      followingCandidates: [p.followingCount],
      postCandidates: [reconciledPostCount, p.postCount, storePosts?.length],
      levelCandidates: [p.level, p.creatorLevel],
      coinCandidates: [p.coins, p.coinBalance],
      userId: currentUserId,
    });
    const isExplicitCreator = Boolean(
      p.isCreator === true ||
      p.creatorStatus === 'approved' ||
      (typeof p.creatorTier === 'string' &&
        !['', 'standard', 'none', 'basic'].includes(p.creatorTier.toLowerCase()))
    );
    return {
      ...p,
      ...identity,
      isExplicitCreator,
      bio: p.bio || '',
      location: p.location || '',
      website: p.website || '',
      isPrivate: Boolean(p.isPrivate),
    };
  }, [rawProfile, currentUserId, authUser, storePosts, storePostsCount, storePostsHasMore]);

  const isOwnerMode = viewPerspective === 'owner';

  const capabilities = useMemo(() => {
    const isOwnerView = viewPerspective === 'owner';
    return resolveCapabilities({
      viewer: isOwnerView ? authUser : { uid: `preview_${viewPerspective}_visitor` },
      target: effectiveProfile,
      // Preview must project the real relationship, never assert one to make a
      // perspective look populated. A private profile viewed as "follower" by a
      // non-follower correctly stays masked.
      relationship: isOwnerView
        ? { isOwner: true }
        : {
            isOwner: false,
            isFollowing: storeFollowStatus?.isFollowing === true,
            isFollower: storeFollowStatus?.isFollower === true,
            isMutualFriend: storeFollowStatus?.isMutualFriend === true,
            requestStatus: storeFollowStatus?.requestStatus ?? null,
          },
      viewAs: isOwnerView ? null : viewPerspective,
    });
  }, [
    authUser,
    effectiveProfile,
    viewPerspective,
    storeFollowStatus?.isFollowing,
    storeFollowStatus?.isFollower,
    storeFollowStatus?.isMutualFriend,
    storeFollowStatus?.requestStatus,
  ]);

  // Apply the capability decision once; the view layer never re-derives it.
  const projectedProfile = useMemo(
    () => projectProfileForViewer(effectiveProfile, capabilities, { isOwner: isOwnerMode }),
    [effectiveProfile, capabilities, isOwnerMode]
  );

  const canViewContent = isOwnerMode || capabilities?.canViewContent === true;
  // The store may still hold the previously viewed member's content on the
  // first paint. Never attribute it to the signed-in owner.
  const storeBelongsToOwner = Boolean(currentUserId && storeProfileId === currentUserId);
  const visibleHighlights = canViewContent && storeBelongsToOwner ? (storeHighlights || []) : [];
  const visiblePosts = canViewContent && storeBelongsToOwner ? (storePosts || []) : [];
  const visibleTaggedPosts = canViewContent && storeBelongsToOwner ? (storeTaggedPosts || []) : [];
  const visibleStories = canViewContent && storeBelongsToOwner ? (storeStories || []) : [];
  const visibleSavedPosts = isOwnerMode && storeBelongsToOwner ? (storeSavedPosts || []) : [];
  const activeContentError = (() => {
    if (!canViewContent) return null;
    if (activeTab === 'saved') return storeSavedError;
    if (activeTab === 'stories') return storeStoriesError;
    if (activeTab === 'tagged') return storeTaggedError;
    return storePostsError || storeHighlightsError;
  })();
  const retryActiveContent = () => {
    if (!currentUserId) return;
    if (activeTab === 'saved') return loadSavedPosts(currentUserId);
    if (activeTab === 'stories') return loadStories(currentUserId);
    if (activeTab === 'tagged') return loadTaggedPosts(currentUserId);
    return loadPosts(currentUserId, { limit: 12, force: true });
  };

  const handleBack = () => {
    if (onBack) {
      onBack();
    } else {
      navigate(-1);
    }
  };

  const handleEdit = () => {
    navigate('/profile/edit');
  };

  const handleShare = useCallback(async () => {
    try {
      const target = projectedProfile || { id: currentUserId, uid: currentUserId };
      const result = await shareProfile(target);
      if (result?.copied) {
        toast.success('Profile link copied to clipboard');
      }
    } catch {
      toast.error('Could not share profile');
    }
  }, [projectedProfile, currentUserId]);

  if (!authInitialized || propLoading || (!effectiveProfile && currentUserId)) {
    return (
      <div className={cn(
        'min-h-[100dvh] pb-20 pt-2',
        'arv-page'
      )}>
        <ProfileSkeleton isDark={isDark} />
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <div className={cn(
        'min-h-[100dvh] pb-24 transition-colors',
        'arv-page'
      )}>
        {/* Perspective Selector Header (inline panel inside MainLayout, ScreenHeader standalone) */}
        {hasTopAppBar ? (
          <header className="max-w-[1160px] mx-auto px-3 sm:px-6 lg:px-8 pt-2 sm:pt-4">
            <div
              className={cn(
                'flex items-center justify-between gap-2.5 flex-wrap px-3 sm:px-4 py-2.5 rounded-2xl border',
                blurEnabled ? 'backdrop-blur' : '',
                isDark
                  ? 'bg-arv-surface-inset border-arv-line shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                  : 'bg-arv-canvas-elevated border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-xs'
              )}
            >
              <div
                role="group"
                aria-label="Preview perspective"
                className={cn(
                  'flex items-center gap-1 p-1 rounded-2xl border overflow-x-auto no-scrollbar',
                  isDark ? 'bg-arv-surface-inset border-arv-line' : 'bg-[color-mix(in_srgb,var(--arv-surface-inset)_90%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
                )}
              >
                {PERSPECTIVES.map((p) => {
                  const active = viewPerspective === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setViewPerspective(p.id)}
                      className={cn(
                        'min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-xl transition-all cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        active
                          ? 'bg-arvdoul-gradient text-onmedia shadow-sm'
                          : 'text-arv-ink-secondary dark:text-arv-ink hover:text-arv-ink dark:hover:text-onmedia'
                      )}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={handleEdit}
                className="min-h-[40px] px-4 py-2 rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-all shadow-sm bg-arvdoul-gradient text-onmedia hover:opacity-95 cursor-pointer shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit Profile</span>
              </button>
            </div>
          </header>
        ) : (
          <ScreenHeader
            title="Profile Preview"
            onBack={handleBack}
            className="flex-wrap"
            actions={
              <div className="flex items-center gap-2 flex-wrap">
                <div
                  role="group"
                  aria-label="Preview perspective"
                  className={cn(
                    'flex items-center gap-1 p-1 rounded-2xl border overflow-x-auto no-scrollbar',
                    isDark ? 'bg-arv-surface-inset border-arv-line' : 'bg-[color-mix(in_srgb,var(--arv-surface-inset)_90%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
                  )}
                >
                  {PERSPECTIVES.map((p) => {
                    const active = viewPerspective === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setViewPerspective(p.id)}
                        className={cn(
                          'min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-xl transition-all cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                          active
                            ? 'bg-arvdoul-gradient text-onmedia shadow-sm'
                            : 'text-arv-ink-secondary dark:text-arv-ink hover:text-arv-ink dark:hover:text-onmedia'
                        )}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={handleEdit}
                  className="min-h-[40px] px-4 py-2 rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-all shadow-sm bg-arvdoul-gradient text-onmedia hover:opacity-95 cursor-pointer shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Edit Profile</span>
                </button>
              </div>
            }
          />
        )}

        {/* Main Preview Container */}
        <div className="max-w-[1160px] mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-6">
          {/* Banner notification for Non-Owner Perspectives */}
          {viewPerspective !== 'owner' && (
            <div className={cn(
              "px-4 py-2.5 rounded-2xl border text-xs font-medium flex items-center gap-2",
              isDark ? "bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] text-[var(--arv-warning)]" : "bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[var(--arv-warning)] text-[var(--arv-warning)]"
            )}>
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>{PERSPECTIVES.find((p) => p.id === viewPerspective)?.desc}</span>
            </div>
          )}

          {/* 1. Hero Identity Header */}
          <ProfileHeroSection
            profile={projectedProfile}
            isOwner={isOwnerMode}
            level={projectedProfile?.level ?? null}
            theme={theme}
            onBack={hasTopAppBar ? undefined : handleBack}
            onEditProfile={handleEdit}
            onShare={handleShare}
            capabilities={capabilities}
          />

          {/* 2. Key Metrics Grid */}
          <ProfileMetricsGrid
            theme={theme}
            profile={projectedProfile}
            capabilities={capabilities}
            showCoins={false}
          />

          {/* 3. Citizen Progression */}
          <ProfileProgression
            level={projectedProfile?.level ?? null}
            experience={projectedProfile?.experience}
            streak={projectedProfile?.activeStreak}
            reputation={projectedProfile?.reputation}
            showLevel={projectedProfile?.showLevel !== false}
            showReputation={projectedProfile?.showReputation !== false}
            showStreak={projectedProfile?.showStreak !== false}
            isOwner={isOwnerMode}
            theme={theme}
          />

          {/* 4. Story Highlights / Vibes Carousel */}
          <ProfileHighlightsSection
            highlights={visibleHighlights}
            userId={currentUserId}
            isOwner={isOwnerMode}
            managedByParent
            theme={theme}
          />

          {/* 5. Tabs Strip */}
          <ProfileTabsBar
            activeTab={activeTab}
            onTabChange={setActiveTab}
            viewMode={viewMode}
            onViewModeChange={handleViewModeChange}
            isOwner={isOwnerMode}
            theme={theme}
            counts={(() => {
              const list = visiblePosts.filter(
                (p) => p && typeof p === 'object' && p.isDeleted !== true && p.status !== 'deleted' && p.status !== 'scheduled'
              );
              const pagesComplete = storePostsHasMore !== true;
              const typeOf = (p) => String(p.type || '').toLowerCase();
              const vibePosts = list.filter((p) => {
                const t = typeOf(p);
                return t === 'story' || t === 'vibe' || p.isStory === true || p.isVibe === true;
              });
              const mergedVibeIds = new Set([
                ...(visibleStories.map((s) => s?.id).filter(Boolean)),
                ...vibePosts.map((p) => p?.id).filter(Boolean),
              ]);
              const derivedPosts = list.filter((p) => {
                const t = typeOf(p);
                return t !== 'audio' && t !== 'track' && t !== 'story' && t !== 'vibe' && p.isStory !== true && p.isVibe !== true;
              }).length;
              // A page of 12 is not the total. Prefer the server aggregate;
              // otherwise omit the count until pagination has finished.
              const authoritativePosts = Number(projectedProfile?.postCount);
              const postsCount = Number.isSafeInteger(authoritativePosts) && authoritativePosts >= derivedPosts
                ? authoritativePosts
                : (pagesComplete ? derivedPosts : undefined);
              return {
                posts: postsCount,
                videos: pagesComplete ? list.filter((p) => {
                  const t = typeOf(p);
                  return t === 'video' || t === 'reel' || t === 'spark' || Boolean(p.videoURL || p.videoUrl || p.mediaType === 'video');
                }).length : undefined,
                reels: pagesComplete ? list.filter((p) => {
                  const t = typeOf(p);
                  return t === 'reel' || t === 'spark' || p.isReel === true || p.isSpark === true;
                }).length : undefined,
                photos: pagesComplete ? list.filter((p) => {
                  const t = typeOf(p);
                  const isVidOrAudio = t === 'video' || t === 'reel' || t === 'spark' || t === 'audio' || t === 'track' || Boolean(p.videoURL || p.videoUrl || p.audioURL || p.audioUrl);
                  return !isVidOrAudio && (t === 'image' || t === 'photo' || t === 'gallery' || Boolean(p.mediaURL || p.imageUrl || (Array.isArray(p.media) && p.media.length > 0)));
                }).length : undefined,
                stories: Math.max(mergedVibeIds.size, visibleStories.length),
                audio: pagesComplete ? list.filter((p) => {
                  const t = typeOf(p);
                  return t === 'audio' || t === 'track' || t === 'music' || Boolean(p.audioURL || p.audioUrl);
                }).length : undefined,
                saved: visibleSavedPosts.filter((p) => p && typeof p === 'object' && p.isDeleted !== true && p.status !== 'deleted' && p.status !== 'scheduled').length,
                tagged: visibleTaggedPosts.filter((p) => p && typeof p === 'object' && p.isDeleted !== true && p.status !== 'deleted' && p.status !== 'scheduled').length,
              };
            })()}
          />

          {/* 6. Feed & Tab Content */}
          <ProfileFeedGrid
            posts={visiblePosts}
            savedPosts={visibleSavedPosts}
            taggedPosts={visibleTaggedPosts}
            stories={visibleStories}
            activeTab={activeTab}
            viewMode={viewMode}
            loading={Boolean(
              canViewContent && (
                (activeTab === 'saved' && storeSavedLoading) ||
                (activeTab === 'stories' && storeStoriesLoading) ||
                (activeTab === 'tagged' && storeTaggedLoading) ||
                (activeTab !== 'saved' && activeTab !== 'stories' && activeTab !== 'tagged' && storePostsLoading)
              )
            )}
            error={activeContentError}
            onRetry={retryActiveContent}
            theme={theme}
            profile={projectedProfile}
            isOwner={isOwnerMode}
          />
        </div>
      </div>
    </ErrorBoundary>
  );
}
