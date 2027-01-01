import { logger as __log } from '../../utils/Logger.js';
import { logIgnored } from '../../utils/logIgnored.js';
// src/components/profile/ProfileFeedGrid.jsx

import React, { memo, useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { Heart, MessageCircle, Play, Pause, Film, Image as ImageIcon, Bookmark, Share2, Sparkles, Layers, MapPin, Globe, Calendar, Coins, ShieldCheck, Music, Tag, Sliders, Loader2, BarChart2, Link2, Repeat2 } from "lucide-react";
import { cn } from '../../lib/utils';
import { getPerksForLevel } from '../../services/levelSystemService';
import { pickDisplayName, pickHandle, resolveAvatarUrl } from '../../services/profileReadModel.js';
import { sanitizeProfileUrl } from '../../config/profileContracts.js';
import { toast } from 'sonner';
import ProfileCitizenshipCard from './ProfileCitizenshipCard';
import { LazyImage } from '../../components/Shared/LazyImage';
import { RichText } from '../../components/Shared/RichText';
import { TopAppLoadingBanner } from '../../components/Navigation/RouteProgressBar.jsx';
import { ProfileContentSkeleton } from '../../components/UI/Skeleton.jsx';
import ErrorState from '../../design-system/ErrorState.jsx';
import { getPostUrl, shareUrl } from '../../utils/shareUtils.js';
import { countersManager } from '../../utils/CountersManager.js';
import { patchWarmFeedPost } from '../../utils/localContentCache.js';

function resolvePrimaryMediaUrl(item) {
  if (!item) return null;
  if (Array.isArray(item.media) && item.media.length > 0) {
    const first = item.media[0];
    if (typeof first === 'string' && first) return first;
    if (first && typeof first === 'object') {
      const m = first.url || first.mediaURL || first.mediaUrl || first.thumbnailUrl || first.src;
      if (m) return m;
    }
  }
  return (
    item.mediaURL ||
    item.thumbnailUrl ||
    item.mediaUrl ||
    item.imageUrl ||
    item.photoURL ||
    item.coverImage ||
    item.image ||
    null
  );
}

function getMediaCount(item) {
  if (!item) return 0;
  if (Array.isArray(item.media) && item.media.length > 0) return item.media.length;
  return resolvePrimaryMediaUrl(item) ? 1 : 0;
}

function formatSafeDate(raw, options) {
  if (!raw) return null;
  try {
    let d;
    if (typeof raw?.toDate === 'function') d = raw.toDate();
    else if (typeof raw?.seconds === 'number') d = new Date(raw.seconds * 1000);
    else d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleDateString(undefined, options);
  } catch {
    return null;
  }
}

const ProfileFeedGrid = memo(({
  posts = [],
  savedPosts = [],
  taggedPosts = [],
  stories = [],
  activeTab = 'posts',
  viewMode = 'grid',
  loading = false,
  theme = 'light',
  profile,
  onPostClick,
  onOpenTipModal,
  isOwner = false,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  error = null,
  onRetry = null,
}) => {
  const navigate = useNavigate();
  const { user: currentUser } = useAuth();
  const currentUserId = currentUser?.uid || null;
  const isDark = theme === 'dark' || theme === 'midnight';
  const [likedPosts, setLikedPosts] = useState({});
  const [savedMap, setSavedMap] = useState({});
  // The server's reported like state per post. The displayed count must be
  // `serverCount + (viewerLiked - serverLiked)`: the server count already
  // includes the viewer's own like, so adding +1 for a pre-liked post
  // double-counted it. Only a like that flips this session moves the number.
  const [likeBaseline, setLikeBaseline] = useState({});
  const [playingAudioId, setPlayingAudioId] = useState(null);
  const audioElRef = useRef(null);
  // Ids the viewer has toggled this session. The server snapshot can lag (or a
  // mocked/local write may not change it), so it must never clobber a like the
  // viewer just made.
  const touchedLikesRef = useRef(new Set());
  const touchedSavesRef = useRef(new Set());

  useEffect(() => {
    touchedLikesRef.current = new Set();
    touchedSavesRef.current = new Set();
    setLikedPosts({});
    setSavedMap({});
    setLikeBaseline({});
  }, [currentUserId]);

  // Seed like/save state from the real posts (and the viewer's own liked/saved
  // snapshots) instead of assuming nothing is liked. `likedPosts` is only an
  // overlay for the current session, so it never invents a like the server did
  // not record. Keyed on a content signature because the `posts`/`savedPosts`
  // arrays are new identities every render (default `[]` props included) and an
  // identity-keyed effect would re-run forever and revert session likes.
  const seedSignature = useMemo(() => {
    const likeSig = (posts || []).map((p) => `${p?.id}`).join(',');
    const savedSig = (savedPosts || []).map((p) => p?.id).join(',');
    const taggedSig = (taggedPosts || []).map((p) => p?.id).join(',');
    return `${likeSig}|${savedSig}|${taggedSig}`;
  }, [posts, savedPosts, taggedPosts]);

  // The viewer's real like state for the visible posts. No writer ever sets a
  // post-level `isLiked`/`likedByMe`/`hasLiked` flag, so the truth is the
  // viewer's own `users/{uid}/liked_posts` subcollection — resolved in one
  // bounded `documentId() in` read for the whole grid.
  const [serverLikedIds, setServerLikedIds] = useState(() => new Set());
  const [serverSavedIds, setServerSavedIds] = useState(() => new Set());
  useEffect(() => {
    const ids = [...new Set([...(posts || []), ...(savedPosts || []), ...(taggedPosts || [])].map((p) => p?.id).filter(Boolean))];
    if (!currentUserId || ids.length === 0) {
      setServerLikedIds(new Set());
      setServerSavedIds(new Set());
      return undefined;
    }
    let cancelled = false;
    import('../../services/firestoreService.js')
      .then(async ({ firestoreService }) => {
        const [likedSet, savedSet] = await Promise.all([
          firestoreService.getLikedPostIds?.(currentUserId, ids) ?? Promise.resolve(new Set()),
          firestoreService.getSavedPostIds?.(currentUserId, ids) ?? Promise.resolve(new Set()),
        ]);
        if (!cancelled) {
          if (likedSet) setServerLikedIds(likedSet);
          if (savedSet) setServerSavedIds(savedSet);
        }
      })
      .catch(logIgnored('src/components/profile/ProfileFeedGrid.jsx:141'));
    return () => { cancelled = true; };
    // The arrays are new identities every render; seedSignature is their id snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUserId, seedSignature]);

  useEffect(() => {
    const liked = {};
    const baseline = {};
    for (const post of [...(posts || []), ...(savedPosts || []), ...(taggedPosts || [])]) {
      if (!post || !post.id) continue;
      const serverLiked = serverLikedIds.has(post.id);
      baseline[post.id] = serverLiked;
      // A like removed on another surface must clear here too. The old code
      // only copied `true` values, so a stale session like survived a server
      // refresh and inflated the count by one.
      if (!touchedLikesRef.current.has(post.id)) liked[post.id] = serverLiked;
    }
    setLikeBaseline((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, value] of Object.entries(baseline)) {
        if (next[id] !== value) { next[id] = value; changed = true; }
      }
      return changed ? next : prev;
    });
    setLikedPosts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, value] of Object.entries(liked)) {
        if (next[id] !== value) { next[id] = value; changed = true; }
      }
      return changed ? next : prev;
    });
    // Every entry in `savedPosts` or returned by `getSavedPostIds` is saved by
    // the viewer; every other post is explicitly unsaved so a bookmark removed
    // elsewhere cannot survive on screen.
    const saved = {};
    for (const post of [...(posts || []), ...(taggedPosts || [])]) {
      if (post?.id && !touchedSavesRef.current.has(post.id)) saved[post.id] = serverSavedIds.has(post.id);
    }
    for (const post of savedPosts || []) {
      if (post?.id && !touchedSavesRef.current.has(post.id)) saved[post.id] = true;
    }
    setSavedMap((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, value] of Object.entries(saved)) {
        if (next[id] !== value) { next[id] = value; changed = true; }
      }
      return changed ? next : prev;
    });
    // The arrays are new identities every render; seedSignature is their id snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedSignature, serverLikedIds, serverSavedIds]);


  useEffect(() => {
    const onPostMutated = (event) => {
      const detail = event?.detail;
      const postId = detail?.postId;
      if (!postId) return;
      if (typeof detail.liked === 'boolean') {
        touchedLikesRef.current.add(postId);
        setLikedPosts((prev) => (prev[postId] === detail.liked ? prev : { ...prev, [postId]: detail.liked }));
        if (detail.baselineSynced) {
          setLikeBaseline((prev) => (prev[postId] === detail.liked ? prev : { ...prev, [postId]: detail.liked }));
          setServerLikedIds((prev) => {
            const has = prev.has(postId);
            if (has === detail.liked) return prev;
            const next = new Set(prev);
            if (detail.liked) next.add(postId);
            else next.delete(postId);
            return next;
          });
        }
      }
      if (typeof detail.saved === 'boolean') {
        touchedSavesRef.current.add(postId);
        setSavedMap((prev) => (prev[postId] === detail.saved ? prev : { ...prev, [postId]: detail.saved }));
      }
    };
    window.addEventListener('arvdoul:post_mutated', onPostMutated);
    return () => window.removeEventListener('arvdoul:post_mutated', onPostMutated);
  }, []);

  const handleQuickLike = useCallback(async (e, post) => {
    e.stopPropagation();
    const postId = typeof post === 'string' ? post : post?.id;
    if (!postId) return;
    // Identity comes from the live session only; a stale uid can belong to a
    // previous account on a shared device.
    if (!currentUserId) {
      toast.error('Please sign in to like posts');
      return;
    }
    const currentlyLiked = Boolean(likedPosts[postId]);
    const nextLiked = !currentlyLiked;
    // Optimistic overlay first, then the real write; roll back on failure so a
    // failed like never looks successful.
    touchedLikesRef.current.add(postId);
    setLikedPosts((prev) => ({ ...prev, [postId]: nextLiked }));
    try {
      const { firestoreService } = await import('../../services/firestoreService.js');
      const res = nextLiked
        ? await firestoreService.likePost(postId, currentUserId)
        : await firestoreService.unlikePost(postId, currentUserId);
      if (res && res.success === false) {
        throw new Error(res.error || 'Could not update like');
      }
      if (res && res.alreadyLiked) {
        setLikeBaseline((prev) => ({ ...prev, [postId]: true }));
        setServerLikedIds((prev) => new Set([...prev, postId]));
        window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
          detail: { postId, liked: true, baselineSynced: false },
        }));
      } else {
        // Only shift `likeBaseline` when `adjustPostLikes` actually mutated the
        // underlying `post.likes` in store; when `posts` comes from standalone props
        // whose `likes` stayed at the server load count, keeping the initial
        // `likeBaseline` avoids erasing the session +1/-1 delta.
        let baselineSynced = false;
        try {
          const { useProfileStore } = await import('../../store/profileStore.js');
          baselineSynced = Boolean(useProfileStore.getState().adjustPostLikes?.(postId, nextLiked ? 1 : -1));
        } catch (storeErr) {
          logIgnored('src/components/profile/ProfileFeedGrid.jsx:218')(storeErr);
        }
        if (baselineSynced) {
          setLikeBaseline((prev) => ({ ...prev, [postId]: nextLiked }));
          setServerLikedIds((prev) => {
            const next = new Set(prev);
            if (nextLiked) next.add(postId);
            else next.delete(postId);
            return next;
          });
        }
        window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
          detail: { postId, liked: nextLiked, baselineSynced },
        }));
      }
      toast.success(nextLiked ? 'Liked post' : 'Removed like');
    } catch {
      setLikedPosts((prev) => ({ ...prev, [postId]: currentlyLiked }));
      toast.error('Could not update like');
    }
  }, [currentUserId, likedPosts]);

  const handleQuickBookmark = useCallback(async (e, post) => {
    e.stopPropagation();
    const postId = typeof post === 'string' ? post : post?.id;
    if (!postId) return;
    if (!currentUserId) {
      toast.error('Please sign in to save posts');
      return;
    }
    const currentlySaved = Boolean(savedMap[postId]);
    const nextSaved = !currentlySaved;
    touchedSavesRef.current.add(postId);
    setSavedMap((prev) => ({ ...prev, [postId]: nextSaved }));
    try {
      const { firestoreService } = await import('../../services/firestoreService.js');
      const res = nextSaved
        ? await firestoreService.savePost(postId, currentUserId)
        : await firestoreService.unsavePost(postId, currentUserId);
      if (res && res.success === false) {
        throw new Error(res.error || 'Could not update saved post');
      }
      window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
        detail: { postId, saved: nextSaved },
      }));
      toast.success(nextSaved ? 'Post saved' : 'Post removed from saved');
    } catch {
      setSavedMap((prev) => ({ ...prev, [postId]: currentlySaved }));
      toast.error('Could not update saved post');
    }
  }, [currentUserId, savedMap]);

  // Displayed like count = server count + (session like state - server baseline).
  // The server count already contains the viewer's like, so a post that arrived
  // pre-liked shows no change; a like toggled this session moves it by one.
  // An absent server count stays unknown (rendered '—'); only a real number is
  // shifted by the session's like delta.
  const likeCount = useCallback((item) => {
    // `stats.*` is the field the sharded-counter overlay writes. A legacy
    // top-level `likes` can still hold the create-time 0, so it must only be a
    // fallback, never the first choice.
    const raw = item?.stats?.likes ?? item?.likes ?? item?.likesCount;
    const base = raw === null || raw === undefined ? null : Number(raw);
    if (base === null || Number.isNaN(base)) return '—';
    const serverLiked = Boolean(likeBaseline[item?.id]);
    const viewerLiked = Boolean(likedPosts[item?.id]);
    return Math.max(0, base + (viewerLiked ? 1 : 0) - (serverLiked ? 1 : 0));
  }, [likeBaseline, likedPosts]);
  const commentCount = useCallback((item) => {
    const raw = item?.stats?.comments ?? item?.comments ?? item?.commentsCount;
    return raw === null || raw === undefined || Number.isNaN(Number(raw)) ? '—' : Number(raw);
  }, []);
  const shareCount = useCallback((item) => {
    const raw = item?.stats?.shares ?? item?.shares ?? item?.sharesCount;
    return raw === null || raw === undefined || Number.isNaN(Number(raw)) ? null : Number(raw);
  }, []);

  const handleQuickShare = useCallback(async (e, post) => {
    e.stopPropagation();
    const postId = typeof post === 'string' ? post : post?.id;
    if (!postId) return;
    const isVideo = typeof post === 'object' && (
      ['video', 'reel', 'spark'].includes(String(post?.type || '').toLowerCase()) ||
      Boolean(post?.isReel || post?.isSpark || (post?.canonicalPostId && (post?.videoUrl || post?.videoURL)))
    );
    let url = '';
    try {
      url = getPostUrl(postId, { isVideo, canonicalPostId: post?.canonicalPostId });
    } catch {
      return;
    }
    try {
      const result = await shareUrl(url, {
        title: post?.title || 'Arvdoul Post',
        text: post?.content || post?.caption || '',
      });
      if (result.cancelled) return;
      if (result.copied) toast.success('Post link copied to clipboard');
      else if (result.shared) toast.success('Post shared');

      if ((result.shared || result.copied) && currentUserId && postId) {
        const { firestoreService } = await import('../../services/firestoreService.js');
        if (firestoreService.hasUserSharedPost?.(postId, currentUserId)) return;
        const res = await firestoreService.sharePost(postId, currentUserId, {
          channel: result.shared ? 'native' : 'copy',
        });
        if (res?.counted === true) {
          const baseShares = Number(post?.stats?.shares ?? post?.shares ?? post?.sharesCount ?? 0);
          const nextShares = (Number.isFinite(baseShares) ? baseShares : 0) + 1;
          countersManager.seedCachedCounts({ docPath: `posts/${postId}`, stats: { shares: nextShares } });
          patchWarmFeedPost(currentUserId, postId, (p) => ({
            ...p,
            stats: { ...(p.stats || {}), shares: nextShares },
          }));
          window.dispatchEvent(new CustomEvent('arvdoul:post_mutated', {
            detail: { postId, stats: { ...(post?.stats || {}), shares: nextShares } },
          }));
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        __log.warn('[ProfileFeed] share not recorded', err?.message);
        toast.error('Could not share right now');
      }
    }
  }, [currentUserId]);

  // Play/pause a real track. Without a media element the button only toggled an
  // icon, so the "player" never produced sound; the source is the post's stored
  // audio URL (no fallback — a track with no URL cannot be played).
  const handleToggleAudio = useCallback((e, item) => {
    e.stopPropagation();
    const src = item?.audioURL || item?.audioUrl || item?.soundUrl;
    if (!src) {
      toast.error('This track has no audio file attached.');
      return;
    }
    const el = audioElRef.current;
    if (!el) return;
    if (playingAudioId === item.id) {
      el.pause();
      setPlayingAudioId(null);
      return;
    }
    if (el.src !== src) el.src = src;
    el.play().then(() => setPlayingAudioId(item.id)).catch(() => {
      setPlayingAudioId(null);
      toast.error('Could not play this track.');
    });
  }, [playingAudioId]);

  // Pause audio when leaving the audio tab or unmounting the grid
  useEffect(() => {
    if (activeTab !== 'audio' && audioElRef.current) {
      audioElRef.current.pause();
      setPlayingAudioId(null);
    }
  }, [activeTab]);

  useEffect(() => {
    const audioEl = audioElRef.current;
    return () => {
      if (audioEl) {
        audioEl.pause();
        audioEl.src = '';
      }
    };
  }, []);

  // Shown under every paginated grid (posts/reels/videos/photos/audio/tagged).
  // Without it the profile feed silently truncated at the first page.
  const paginationFooter = (onLoadMore && (hasMore || loadingMore)) ? (
    <div className="w-full flex justify-center py-5">
      <button
        type="button"
        onClick={() => onLoadMore?.()}
        disabled={loadingMore}
        className={cn(
          'inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-xl border transition-all active:scale-95 disabled:opacity-60 disabled:cursor-wait',
          isDark ? 'bg-arv-surface-inset border-arv-line text-onmedia hover:bg-arv-surface-inset' : 'bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
        )}
      >
        {loadingMore ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Loading…</span>
          </>
        ) : (
          <span>Load more</span>
        )}
      </button>
    </div>
  ) : null;

  // Handle 'citizenship' tab
  if (activeTab === 'citizenship') {
    return (
      <div className="w-full py-1">
        <ProfileCitizenshipCard
          userId={profile?.id || profile?.userId}
          viewerId={currentUserId}
          profile={profile}
          isOwner={isOwner}
          theme={theme}
        />
      </div>
    );
  }

  // Handle 'about' tab
  if (activeTab === 'about') {
    const hasLevel = profile?.level != null && Number(profile.level) > 0;
    const perks = hasLevel ? (getPerksForLevel(profile.level) || []) : [];
    return (
      <div className="arv-glass-c w-full rounded-2xl p-5 sm:p-7 transition-colors space-y-6">
        <div>
          <h3 className="font-display text-base sm:text-lg font-bold mb-2 tracking-tight">About Citizen</h3>
          <p className="text-sm leading-relaxed text-arv-ink-secondary dark:text-arv-ink">
            {profile?.bio ? (
              <RichText
                text={profile.bio}
                mentionClassName="font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-info)] hover:underline"
                hashtagClassName="font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:underline"
                linkClassName="underline text-[var(--arv-info)] dark:text-[var(--arv-info)] hover:opacity-85 break-all"
              />
            ) : (
              'No bio written yet.'
            )}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-3 border-t border-arv-line dark:border-arv-line">
          <div>
            <h4 className="text-xs font-bold text-arv-ink-secondary dark:text-arv-ink-secondary mb-3 uppercase tracking-wider">
              Citizen Dossier
            </h4>
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center gap-2.5">
                <MapPin className="w-4 h-4 text-[var(--arv-brand-violet)] shrink-0" />
                <span>Location: {profile?.location || 'Not specified'}</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Globe className="w-4 h-4 text-[var(--arv-info)] shrink-0" />
                <span>
                  Website:{' '}
                  {profile?.website ? (() => {
                    const safeHref = sanitizeProfileUrl(profile.website);
                    return safeHref ? (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[var(--arv-info)] hover:underline"
                      >
                        {profile.website}
                      </a>
                    ) : (
                      <span>{profile.website}</span>
                    );
                  })() : (
                    'Not specified'
                  )}
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <Calendar className="w-4 h-4 text-[var(--arv-success)] shrink-0" />
                <span>
                  Citizen Since:{' '}
                  {formatSafeDate(profile?.createdAt, { year: 'numeric', month: 'long' }) || 'Not available'}
                </span>
              </div>
            </div>
          </div>

          <div>
            <h4 className="text-xs font-bold text-arv-ink-secondary dark:text-arv-ink-secondary mb-3 uppercase tracking-wider">
              {hasLevel ? `Unlocked Perks (Tier ${profile.level})` : 'Civic Perks'}
            </h4>
            {perks.length > 0 ? (
              <div className="space-y-2">
                {perks.slice(0, 4).map((perk, i) => (
                  <div key={i} className="flex items-start gap-2 text-xs">
                    <span className="text-base shrink-0">{perk.icon}</span>
                    <div>
                      <span className="font-semibold">{perk.title}</span>
                      <span className="text-arv-ink-muted text-[11px] block">{perk.description}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                Civic privileges become active as progression tiers are achieved.
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Filter items by active tab
  let displayItems = posts;
  if (activeTab === 'saved') {
    displayItems = savedPosts;
  } else if (activeTab === 'reels') {
    displayItems = displayItems.filter(p =>
      p.type === 'reel' ||
      p.type === 'spark' ||
      p.isReel ||
      p.isSpark ||
      (p.type === 'video' && (p.aspectRatio === '9:16' || p.isVertical))
    );
  } else if (activeTab === 'videos') {
    displayItems = displayItems.filter(p =>
      p.type === 'video' ||
      p.type === 'reel' ||
      p.type === 'spark' ||
      Boolean(p.videoURL || p.videoUrl || p.mediaType === 'video') ||
      (Array.isArray(p.media) && p.media.some((m) => m?.type === 'video'))
    );
  } else if (activeTab === 'photos') {
    displayItems = displayItems.filter(p => {
      const isVibe = p.type === 'story' || p.type === 'vibe' || p.isStory || p.isVibe;
      if (isVibe) return false;
      const isVideoOrAudio =
        p.type === 'video' ||
        p.type === 'reel' ||
        p.type === 'spark' ||
        p.type === 'audio' ||
        p.type === 'track' ||
        p.type === 'music' ||
        Boolean(p.videoURL || p.videoUrl || p.audioURL || p.audioUrl || p.soundUrl || p.mediaType === 'video' || p.mediaType === 'audio');
      if (isVideoOrAudio) return false;
      return (
        p.type === 'image' ||
        p.type === 'photo' ||
        p.type === 'gallery' ||
        Boolean(resolvePrimaryMediaUrl(p))
      );
    });
  } else if (activeTab === 'stories') {
    const merged = [...(stories || []), ...displayItems.filter(p =>
      p.type === 'story' ||
      p.type === 'vibe' ||
      p.isStory ||
      p.isVibe
    )];
    const seen = new Set();
    displayItems = merged.filter((item) => {
      if (!item?.id) return true;
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  } else if (activeTab === 'audio') {
    displayItems = displayItems.filter(p =>
      p.type === 'audio' ||
      p.type === 'track' ||
      p.type === 'music' ||
      Boolean(p.audioURL || p.audioUrl || p.waveform || p.bpm || p.soundUrl || p.genre)
    );
  } else if (activeTab === 'tagged') {
    const targetUid = profile?.uid || profile?.id;
    const targetUsername = (profile?.username || '').replace(/^@/, '').toLowerCase();
    const seen = new Set();
    const merged = [...(taggedPosts || []), ...displayItems].filter((p) => {
      if (!p) return false;
      if (p.id) {
        if (seen.has(p.id)) return false;
        seen.add(p.id);
      }
      return true;
    });
    displayItems = merged.filter((p) => {
      const taggedUsersList = Array.isArray(p.taggedUsers) ? p.taggedUsers : [];
      const mentionsList = Array.isArray(p.mentions) ? p.mentions.map((m) => String(m || '').replace(/^@/, '').toLowerCase()) : [];
      const tagsList = Array.isArray(p.tags) ? p.tags.map((t) => String(t || '').replace(/^@/, '').toLowerCase()) : [];
      const isDirectTag = targetUid && taggedUsersList.some((entry) => {
        const eid = typeof entry === 'object' ? (entry?.uid || entry?.id || entry?.userId) : entry;
        return eid === targetUid;
      });
      const isUsernameTag = targetUsername && (
        taggedUsersList.includes(targetUsername) ||
        mentionsList.includes(targetUsername) ||
        tagsList.includes(targetUsername) ||
        (typeof p.content === 'string' && new RegExp(`(^|[^a-zA-Z0-9_.])@${targetUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-zA-Z0-9_])`, 'i').test(p.content))
      );
      return Boolean(isDirectTag || isUsernameTag || p.type === 'tagged');
    });
  } else if (activeTab === 'posts') {
    // Standard posts: exclude dedicated audio tracks and expired vibes to keep categories sharp
    displayItems = displayItems.filter(p => p.type !== 'audio' && p.type !== 'track' && p.type !== 'story' && p.type !== 'vibe');
  }

  // Dual-theme content skeleton matching activeTab/viewMode during initial tab load
  if (loading && displayItems.length === 0) {
    return (
      <div aria-label="Loading profile content" aria-busy="true" className="w-full py-2 space-y-3">
        <TopAppLoadingBanner isAnimating={true} label="Loading profile content..." />
        <ProfileContentSkeleton isDark={isDark} viewMode={viewMode} activeTab={activeTab} />
      </div>
    );
  }

  if (error && displayItems.length === 0) {
    return (
      <div className="arv-glass-c my-2 w-full rounded-[24px] px-4 py-6">
        <ErrorState
          title="Could not load profile content"
          message={error}
          onRetry={onRetry || undefined}
        />
      </div>
    );
  }

  // Empty state handling with tailored actions
  if (displayItems.length === 0) {
    const emptyStates = {
      posts: {
        icon: Layers,
        title: 'No Posts Yet',
        desc: 'Published creations and updates will appear here.',
        cta: isOwner ? 'Create Post' : null,
        action: () => navigate('/create-post'),
      },
      videos: {
        icon: Film,
        title: 'No Videos Yet',
        desc: 'Full-length videos and project clips will be featured here.',
        cta: isOwner ? 'Upload Video' : null,
        action: () => navigate('/create-post'),
      },
      photos: {
        icon: ImageIcon,
        title: 'No Photos Yet',
        desc: 'High-resolution photography and visual artworks appear here.',
        cta: isOwner ? 'Share Photo' : null,
        action: () => navigate('/create-post'),
      },
      stories: {
        icon: Sparkles,
        title: 'No Vibes Yet',
        desc: 'Moments and daily Arvdoul Vibes will appear here.',
        cta: isOwner ? 'Post a Vibe' : null,
        action: () => navigate('/create-story'),
      },
      reels: {
        icon: Film,
        title: 'No Sparks Shared Yet',
        desc: 'Vertical 9:16 Sparks and short clips will be featured here.',
        cta: isOwner ? 'Explore Sparks' : null,
        action: () => navigate('/sparks?view=reels'),
      },
      audio: {
        icon: Music,
        title: 'No Audio Studio Tracks Yet',
        desc: 'Mastered music tracks and sound recordings created in Audio Studio appear here.',
        cta: isOwner ? 'Launch Audio Studio' : null,
        action: () => navigate('/audio-editor'),
      },
      saved: {
        icon: Bookmark,
        title: 'No Saved Bookmarks Yet',
        desc: 'Posts, Sparks, and audio tracks you bookmark will be stored here privately.',
        cta: isOwner ? 'Discover Feed' : null,
        action: () => navigate('/home'),
      },
      tagged: {
        icon: Tag,
        title: 'No Tagged Creations',
        desc: 'Posts and Sparks where this citizen is mentioned will be curated here.',
        cta: null,
        action: null,
      },
    };

    const currentEmpty = emptyStates[activeTab] || emptyStates.posts;
    const EmptyIcon = currentEmpty.icon;

    return (
      <div className="arv-glass-c py-14 px-4 text-center rounded-[24px] space-y-3.5 my-2 w-full">
        <div className="w-11 h-11 mx-auto rounded-2xl bg-arvdoul-purple/10 text-arvdoul-purple flex items-center justify-center">
          <EmptyIcon className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h4 className="font-display text-sm sm:text-base font-bold tracking-tight">{currentEmpty.title}</h4>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary max-w-sm mx-auto">
            {currentEmpty.desc}
          </p>
        </div>
        {currentEmpty.cta && (
          <div className="pt-1">
            <button
              type="button"
              onClick={currentEmpty.action}
              className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold rounded-xl bg-arvdoul-gradient text-onmedia shadow-md hover:brightness-110 active:scale-95 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <span>{currentEmpty.cta}</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  /* ---------------------------------------------------- */
  /* TAB: AUDIO TRACKS VIEW                               */
  /* ---------------------------------------------------- */
  if (activeTab === 'audio') {
    return (
      <>
      {/* Single hidden media element drives every track (only one plays at a
          time). It is required for the play/pause button to actually produce
          sound; the card previously toggled an icon with no audio source. */}
      <audio
        ref={audioElRef}
        onEnded={() => setPlayingAudioId(null)}
        onPause={() => setPlayingAudioId(null)}
        className="hidden"
      />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 w-full">
        {displayItems.map((item, idx) => {
          const isPlaying = playingAudioId === item.id;
          const trackTitle = item.title || item.name || 'Untitled Audio Track';
          // Only render metadata that is actually stored; inventing a duration,
          // BPM or genre made an arbitrary post look like a mastered track.
          const duration = item.duration || null;
          const bpm = item.bpm || null;
          const genre = item.genre || null;
          const waveform = Array.isArray(item.waveform) && item.waveform.length
            ? item.waveform
            : null;
          const hasAudio = Boolean(item.audioURL || item.audioUrl || item.soundUrl);

          return (
            <article
              key={item.id || idx}
              className="arv-glass-c rounded-[22px] p-4 transition-all duration-200 group flex flex-col justify-between gap-3 hover:border-arvdoul-purple/40"
            >
              <div className="flex items-center gap-3">
                {/* Play Button & Vinyl Disc */}
                <button
                  type="button"
                  onClick={(e) => handleToggleAudio(e, item)}
                  disabled={!hasAudio}
                  aria-label={isPlaying ? "Pause track" : "Play track"}
                  className={cn(
                    "w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 shadow-md transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    !hasAudio && "opacity-40 cursor-not-allowed",
                    isPlaying
                      ? "bg-gradient-to-tr from-[var(--arv-brand-violet)] to-[var(--arv-info)] text-onmedia animate-pulse"
                      : "bg-[var(--arv-info)] text-onmedia group-hover:scale-105 cursor-pointer"
                  )}
                >
                  {isPlaying ? <Pause className="w-5 h-5 fill-white" /> : <Play className="w-5 h-5 fill-white ml-0.5" />}
                </button>

                {/* Track Details (opens post) */}
                <button
                  type="button"
                  onClick={() => (onPostClick ? onPostClick(item) : navigate(`/post/${item.id}`))}
                  className="min-w-0 flex-1 text-left cursor-pointer rounded-xl py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <h4 className="text-sm font-bold text-arv-ink dark:text-onmedia truncate group-hover:text-[var(--arv-info)] transition-colors">
                    {trackTitle}
                  </h4>
                  <div className="flex items-center gap-2 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-0.5">
                    {[genre, bpm ? `${bpm} BPM` : null, duration].filter(Boolean).length > 0 ? (
                      [genre, bpm ? `${bpm} BPM` : null, duration]
                        .filter(Boolean)
                        .map((part, i) => (
                          <React.Fragment key={part}>
                            {i > 0 && <span>·</span>}
                            <span>{part}</span>
                          </React.Fragment>
                        ))
                    ) : (
                      <span>{hasAudio ? 'Audio track' : 'No audio attached'}</span>
                    )}
                  </div>
                </button>

                {/* Open in Audio Studio Button */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate('/audio-editor', { state: { audioUrl: item.audioURL || item.audioUrl || item.soundUrl || '', trackId: item.id, title: trackTitle } });
                  }}
                  aria-label="Open in Audio Studio"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-arv-ink-muted hover:text-[var(--arv-info)] hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  title="Open in Audio Studio"
                >
                  <Sliders className="w-4 h-4" />
                </button>
              </div>

              {/* Waveform: the stored bars when the track has them, otherwise a
                  flat idle line. A hardcoded decorative pattern made every track
                  look like it had real waveform data. */}
              <div className="flex items-end gap-1 h-8 px-2 py-1 bg-black/5 dark:bg-arv-surface-inset rounded-xl overflow-hidden">
                {(waveform || new Array(21).fill(12)).map((h, i) => {
                  const value = Number(h) || 0;
                  return (
                    <span
                      key={i}
                      className={cn(
                        "flex-1 rounded-full transition-all duration-300",
                        isPlaying
                          ? "bg-gradient-to-t from-[var(--arv-info)] to-[var(--arv-brand-violet)] animate-pulse"
                          : (isDark ? "bg-[var(--arv-bg-dark-glass)]" : "bg-arv-surface-secondary")
                      )}
                      style={{ height: `${Math.max(4, Math.min(100, value))}%` }}
                    />
                  );
                })}
              </div>

              {/* Track Footer */}
              <div className="flex items-center justify-between text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary pt-1 border-t border-arv-line dark:border-arv-line">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    data-testid={`like-button-${item.id}`}
                    aria-pressed={Boolean(likedPosts[item.id])}
                    aria-label={likedPosts[item.id] ? "Unlike track" : "Like track"}
                    onClick={(e) => handleQuickLike(e, item)}
                    className={cn(
                      "min-h-[36px] px-1.5 flex items-center gap-1 hover:text-[var(--arv-error)] transition-colors cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                      likedPosts[item.id] && "text-[var(--arv-error)]"
                    )}
                  >
                    <Heart className={cn("w-3.5 h-3.5", likedPosts[item.id] && "fill-[var(--arv-error)]")} />
                    <span data-testid={`like-count-${item.id}`}>{likeCount(item)}</span>
                  </button>
                  <div className="flex items-center gap-1">
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>{commentCount(item)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={(e) => handleQuickBookmark(e, item)}
                    aria-label={savedMap[item.id] ? "Remove bookmark" : "Bookmark track"}
                    title={savedMap[item.id] ? "Remove bookmark" : "Bookmark track"}
                    className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-arv-ink-muted hover:text-[var(--arv-info)] hover:bg-[var(--arv-surface-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Bookmark className={cn("w-3.5 h-3.5", savedMap[item.id] && "fill-[var(--arv-info)] text-[var(--arv-info)]")} />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => handleQuickShare(e, item)}
                    aria-label="Share track"
                    title="Share track"
                    className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-arv-ink-muted hover:text-[var(--arv-info)] hover:bg-[var(--arv-surface-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
      {paginationFooter}
      </>
    );
  }

  /* ---------------------------------------------------- */
  /* MODE 1: GRID VIEW                                    */
  /* ---------------------------------------------------- */
  if (viewMode === 'grid') {
    const isReelsTab = activeTab === 'reels';

    return (
      <>
      <div className={cn(
        "grid gap-2.5 sm:gap-3.5 w-full",
        isReelsTab 
          ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4" 
          : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4"
      )}>
        {displayItems.map((item, idx) => {
          const isVibe = activeTab === 'stories' || item.type === 'story' || item.type === 'vibe' || Boolean(item.isStory || item.isVibe);
          const isVid = item.type === 'video' || item.type === 'reel' || item.type === 'spark' || Boolean(item.duration || item.videoURL || item.videoUrl);
          const isReel = isReelsTab || item.type === 'reel' || item.type === 'spark';
          const isPoll = Boolean(item.poll?.options || item.type === 'poll');
          const isEvent = Boolean(item.eventDate || item.type === 'event');
          const isRepost = Boolean(item.repostedPost || item.quotedPost);
          const mediaUrl = resolvePrimaryMediaUrl(item);
          const mediaCount = getMediaCount(item);
          const formattedDate = formatSafeDate(item.createdAt, { month: 'short', day: 'numeric' });
          const openPost = () => {
            if (isVibe) {
              navigate(item.id ? `/stories?storyId=${item.id}` : '/stories');
              return;
            }
            if (onPostClick) {
              onPostClick(item);
              return;
            }
            if (item.type === 'reel' || item.subType === 'reel') {
              navigate(`/sparks?view=reels&reelId=${item.id}`);
              return;
            }
            navigate(isVid ? `/sparks/${item.id}` : `/post/${item.id}`);
          };

          return (
            <article
              key={item.id || idx}
              className={cn(
                "group relative rounded-[20px] sm:rounded-[24px] overflow-hidden border backdrop-blur transition-all duration-300 hover:scale-[1.012] hover:shadow-[0_12px_28px_rgba(0,0,0,0.16)]",
                isDark ? "border-arv-line bg-arv-surface-inset shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]" : "border-arv-line bg-arv-canvas-elevated",
                (isReel || isVibe) ? "aspect-[9/16]" : "aspect-square"
              )}
            >
              <button
                type="button"
                onClick={openPost}
                aria-label={item.title || item.caption || item.text || (isVibe ? 'Open Vibe' : 'Open post')}
                className="w-full h-full block text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                {mediaUrl ? (
                  <LazyImage
                    src={mediaUrl}
                    alt={item.title || item.caption || item.text || 'Media item'}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className={cn(
                    "w-full h-full flex flex-col justify-between p-4 text-left",
                    isVid
                      ? "bg-gradient-to-br from-[var(--arv-bg-dark)] via-[var(--arv-surface-raised)] to-[var(--arv-bg-dark)] text-onmedia"
                      : isDark
                        ? "bg-transparent text-arv-ink-muted"
                        : "bg-arv-surface-inset text-arv-ink"
                  )}>
                    <div className="space-y-1.5 min-w-0">
                      {isPoll && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--arv-brand-violet)]">
                          <BarChart2 className="w-3 h-3" /> Poll
                        </span>
                      )}
                      {isEvent && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--arv-success)]">
                          <Calendar className="w-3 h-3" /> Event
                        </span>
                      )}
                      {isRepost && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--arv-info)]">
                          <Repeat2 className="w-3 h-3" /> Repost
                        </span>
                      )}
                      <span className="text-xs font-medium line-clamp-5 leading-relaxed block">
                        {item.content || item.caption || item.text || item.title || (isVibe ? 'Vibe' : 'Post')}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] font-medium text-arv-ink-secondary dark:text-arv-ink-secondary pt-2 border-t border-arv-line dark:border-arv-line">
                      <div className="flex items-center gap-2.5 sm:hidden tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Heart className="w-3 h-3" />
                          {likeCount(item)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <MessageCircle className="w-3 h-3" />
                          {commentCount(item)}
                        </span>
                      </div>
                      <span className="hidden sm:inline capitalize">{isVibe ? 'Vibe' : (item.type || 'post')}</span>
                      <span className="tabular-nums">{formattedDate || ''}</span>
                    </div>
                  </div>
                )}

                {isVid && (
                  <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-black/60 backdrop-blur text-onmedia flex items-center gap-1 text-[10px] font-bold pointer-events-none">
                    {isReel ? <Film className="w-3 h-3" /> : <Play className="w-3 h-3 fill-white" />}
                    <span>{item.duration || (isReel ? 'Spark' : 'Video')}</span>
                  </div>
                )}

                {!isVid && mediaCount > 1 && (
                  <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-black/60 backdrop-blur text-onmedia flex items-center gap-1 text-[10px] font-bold pointer-events-none">
                    <Layers className="w-3 h-3" />
                    <span>{mediaCount}</span>
                  </div>
                )}

                {isVibe && (
                  <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur text-[var(--arv-brand-violet)] flex items-center gap-1 text-[10px] font-bold pointer-events-none">
                    <Sparkles className="w-3 h-3" />
                    <span>Vibe</span>
                  </div>
                )}

                {/* Tag indicator on tagged tab */}
                {activeTab === 'tagged' && !isVibe && (
                  <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded-md bg-[color-mix(in_srgb,var(--arv-info)_80%,transparent)] backdrop-blur text-onmedia flex items-center gap-1 text-[10px] font-bold pointer-events-none">
                    <Tag className="w-3 h-3" />
                    <span>Tagged</span>
                  </div>
                )}

                {/* Engagement Overlay (non-interactive counters inside card button) */}
                <div
                  className={cn(
                    "absolute inset-0 pointer-events-none transition-opacity flex flex-col text-onmedia",
                    mediaUrl
                      ? "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 bg-gradient-to-t from-black/80 via-transparent to-transparent sm:bg-none sm:bg-black/60 sm:backdrop-blur-[2px] justify-end sm:justify-center items-stretch sm:items-center gap-2 sm:gap-3 p-2.5 sm:p-4"
                      : "opacity-0 group-hover:opacity-100 bg-black/60 backdrop-blur-[2px] justify-center items-center gap-3 p-4"
                  )}
                >
                  <div className="flex items-center gap-3 sm:gap-4">
                    <div className="flex items-center gap-1.5 text-[11px] sm:text-xs font-bold tabular-nums">
                      <Heart className="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-white text-onmedia" />
                      <span>{likeCount(item)}</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] sm:text-xs font-bold tabular-nums">
                      <MessageCircle className="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-white text-onmedia" />
                      <span>{commentCount(item)}</span>
                    </div>
                  </div>
                </div>
              </button>

              {onOpenTipModal && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenTipModal();
                  }}
                  aria-label="Tip creator"
                  className="absolute bottom-2 right-2 z-10 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] text-[var(--arv-warning)] text-[11px] font-semibold border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] cursor-pointer active:scale-95 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Coins className="w-3.5 h-3.5 text-[var(--arv-warning)]" />
                  <span>Tip</span>
                </button>
              )}
            </article>
          );
        })}
      </div>
      {paginationFooter}
      </>
    );
  }

  /* ---------------------------------------------------- */
  /* MODE 2: MASONRY VIEW                                 */
  /* ---------------------------------------------------- */
  if (viewMode === 'masonry') {
    return (
      <>
      <div className="columns-1 sm:columns-2 lg:columns-2 xl:columns-3 gap-4 space-y-4 w-full">
        {displayItems.map((item, idx) => {
          const isVibe = activeTab === 'stories' || item.type === 'story' || item.type === 'vibe' || Boolean(item.isStory || item.isVibe);
          const isVid = item.type === 'video' || item.type === 'reel' || item.type === 'spark' || Boolean(item.videoURL || item.videoUrl);
          const mediaUrl = resolvePrimaryMediaUrl(item);
          const isLiked = Boolean(likedPosts[item.id]);
          const openPost = () => {
            if (isVibe) {
              navigate(item.id ? `/stories?storyId=${item.id}` : '/stories');
              return;
            }
            if (onPostClick) {
              onPostClick(item);
              return;
            }
            if (item.type === 'reel' || item.subType === 'reel') {
              navigate(`/sparks?view=reels&reelId=${item.id}`);
              return;
            }
            navigate(isVid ? `/sparks/${item.id}` : `/post/${item.id}`);
          };

          return (
            <article
              key={item.id || idx}
              className={cn(
                "break-inside-avoid rounded-[24px] overflow-hidden border backdrop-blur transition-all duration-300 hover:shadow-lg group",
                isDark ? "bg-arv-surface-inset border-arv-line hover:border-arv-line shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]" : "bg-arv-canvas-elevated border-arv-line hover:border-[var(--arv-info)]"
              )}
            >
              <button
                type="button"
                onClick={openPost}
                className="w-full text-left block cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                {mediaUrl && (
                  <div className="relative overflow-hidden bg-[var(--arv-bg-dark)]">
                    <LazyImage
                      src={mediaUrl}
                      alt={item.title || item.caption || item.text || 'Media'}
                      className="w-full object-cover max-h-96 group-hover:scale-102 transition-transform duration-300"
                      loading="lazy"
                      referrerPolicy="no-referrer"
                    />
                    {isVid && (
                      <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-md bg-black/60 backdrop-blur text-onmedia flex items-center gap-1 text-[10px] font-bold">
                        <Play className="w-3 h-3 fill-white" />
                        <span>{item.duration || 'Video'}</span>
                      </div>
                    )}
                  </div>
                )}

                {(item.content || item.caption || item.text) && (
                  <div className="px-3.5 pt-3.5 pb-2">
                    <p className={cn(
                      "text-xs leading-relaxed line-clamp-3",
                      isDark ? "text-arv-ink-muted" : "text-arv-ink"
                    )}>
                      {item.content || item.caption || item.text}
                    </p>
                  </div>
                )}
              </button>

              <div className="px-3.5 pb-3 pt-1.5">
                <div className="flex items-center justify-between text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary pt-1.5 border-t border-arv-line dark:border-arv-line">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      data-testid={`like-button-${item.id}`}
                      aria-pressed={isLiked}
                      aria-label={isLiked ? "Unlike post" : "Like post"}
                      onClick={(e) => handleQuickLike(e, item)}
                      className={cn(
                        "min-h-[36px] px-1.5 flex items-center gap-1 hover:text-[var(--arv-error)] transition-colors cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                        isLiked && "text-[var(--arv-error)]"
                      )}
                    >
                      <Heart className={cn("w-3.5 h-3.5", isLiked && "fill-[var(--arv-error)]")} />
                      <span data-testid={`like-count-${item.id}`}>{likeCount(item)}</span>
                    </button>
                    <div className="flex items-center gap-1">
                      <MessageCircle className="w-3.5 h-3.5" />
                      <span>{commentCount(item)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    {onOpenTipModal && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenTipModal();
                        }}
                        className="min-h-[36px] px-2 flex items-center gap-1 rounded-lg text-[11px] font-semibold text-[var(--arv-warning)] hover:text-[var(--arv-warning)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        title="Tip creator"
                      >
                        <Coins className="w-3.5 h-3.5" />
                        <span>Tip</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => handleQuickBookmark(e, item)}
                      aria-label={savedMap[item.id] ? "Remove bookmark" : "Bookmark post"}
                      className={cn(
                        "min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-[var(--arv-surface-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                        savedMap[item.id] ? "text-[var(--arv-info)]" : "text-arv-ink-muted"
                      )}
                      title={savedMap[item.id] ? "Remove bookmark" : "Bookmark post"}
                    >
                      <Bookmark className={cn("w-3.5 h-3.5", savedMap[item.id] && "fill-[var(--arv-info)]")} />
                    </button>

                    <button
                      type="button"
                      onClick={(e) => handleQuickShare(e, item)}
                      aria-label="Share post"
                      className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-[var(--arv-surface-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      title="Share"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
      {paginationFooter}
      </>
    );
  }

  /* ---------------------------------------------------- */
  /* MODE 3: FULL FEED VIEW                               */
  /* ---------------------------------------------------- */
  return (
    <>
    <div className="space-y-5 w-full">
      {displayItems.map((item, idx) => {
        const isVibe = activeTab === 'stories' || item.type === 'story' || item.type === 'vibe' || Boolean(item.isStory || item.isVibe);
        const isVid = item.type === 'video' || item.type === 'reel' || item.type === 'spark' || Boolean(item.videoURL || item.videoUrl);
        const mediaUrl = resolvePrimaryMediaUrl(item);
        const mediaCount = getMediaCount(item);
        const isLiked = Boolean(likedPosts[item.id]);
        const authorName = pickDisplayName([profile?.displayName, item.authorName], { fallback: null })
          || `user ${String(profile?.id || profile?.uid || item.authorId || '').slice(0, 6)}`;
        const authorHandle = pickHandle([profile?.username, item.authorHandle, item.authorUsername]);
        const authorAvatar = resolveAvatarUrl(profile?.photoURL || item.authorAvatar, authorName, profile?.id || profile?.uid || item.authorId);
        const formattedFeedDate = formatSafeDate(item.createdAt, { month: 'short', day: 'numeric' });
        const linkTarget = sanitizeProfileUrl(item.linkUrl || item.externalUrl);
        const pollOptions = Array.isArray(item.poll?.options) ? item.poll.options : (Array.isArray(item.options) ? item.options : null);
        const quote = item.repostedPost || item.quotedPost || null;
        const openPost = () => {
          if (isVibe) {
            navigate(item.id ? `/stories?storyId=${item.id}` : '/stories');
            return;
          }
          if (onPostClick) {
            onPostClick(item);
            return;
          }
          if (item.type === 'reel' || item.subType === 'reel') {
            navigate(`/sparks?view=reels&reelId=${item.id}`);
            return;
          }
          navigate(isVid ? `/sparks/${item.id}` : `/post/${item.id}`);
        };

        return (
          <article
            key={item.id || idx}
            className={cn(
              "rounded-[24px] border backdrop-blur transition-all duration-300 overflow-hidden",
              isDark ? "bg-arv-surface-inset border-arv-line hover:border-arv-line shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]" : "bg-arv-canvas-elevated border-arv-line hover:border-[var(--arv-info)] shadow-[0_10px_28px_rgba(0,0,0,0.08)]"
            )}
          >
            {/* Clickable Header + Body Button */}
            <button
              type="button"
              onClick={openPost}
              className="w-full text-left block cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              {/* Header: Author Info */}
              <div className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full overflow-hidden bg-[var(--arv-bg-dark-elevated)] border border-arv-line shrink-0">
                    {authorAvatar ? (
                      <LazyImage src={authorAvatar} alt={authorName} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center font-bold text-sm text-[var(--arv-brand-violet)]">
                        {authorName.charAt(0)}
                      </div>
                    )}
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-arv-ink dark:text-onmedia leading-tight">
                      {authorName}
                    </h4>
                    <div className="flex items-center gap-1.5 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                      {authorHandle && <span>@{authorHandle}</span>}
                      {authorHandle && formattedFeedDate && <span>·</span>}
                      {formattedFeedDate && <span>{formattedFeedDate}</span>}
                      {isVibe && (
                        <>
                          <span>·</span>
                          <span className="text-[var(--arv-brand-violet)] font-semibold">Vibe</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {profile?.isVerified && (
                    <ShieldCheck className="w-4 h-4 text-[var(--arv-info)]" />
                  )}
                </div>
              </div>

              {/* Post Text Caption */}
              {(item.content || item.caption || item.text) && (
                <div className="px-4 pb-3">
                  <p className="text-sm leading-relaxed text-arv-ink dark:text-arv-ink">
                    {item.content || item.caption || item.text}
                  </p>
                </div>
              )}

              {/* Rich Post Metadata (Polls, Events, External Links, Reposts) */}
              {pollOptions && pollOptions.length > 0 && (
                <div className="px-4 pb-3 space-y-1.5">
                  {pollOptions.slice(0, 4).map((opt, optIdx) => (
                    <div
                      key={opt?.id || optIdx}
                      className={cn(
                        "px-3 py-2 rounded-xl border text-xs font-medium flex items-center justify-between",
                        isDark ? "bg-arv-surface-inset border-arv-line text-arv-ink-muted" : "bg-arv-canvas-elevated border-arv-line text-arv-ink"
                      )}
                    >
                      <span className="truncate">{typeof opt === 'string' ? opt : (opt?.text || opt?.label || `Option ${optIdx + 1}`)}</span>
                      {typeof opt?.votes === 'number' && (
                        <span className="tabular-nums text-[11px] opacity-70 ml-2">{opt.votes}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {item.eventDate && (
                <div className="px-4 pb-3">
                  <div className={cn(
                    "px-3 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-2",
                    isDark ? "bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)]" : "bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[var(--arv-success)] text-[var(--arv-success)]"
                  )}>
                    <Calendar className="w-3.5 h-3.5 shrink-0" />
                    <span>{item.eventTitle || 'Scheduled Event'} · {formatSafeDate(item.eventDate, { month: 'short', day: 'numeric', year: 'numeric' }) || String(item.eventDate)}</span>
                  </div>
                </div>
              )}

              {linkTarget && (
                <div className="px-4 pb-3">
                  <div className={cn(
                    "px-3 py-2 rounded-xl border text-xs flex items-center gap-2 truncate",
                    isDark ? "bg-arv-surface-inset border-arv-line text-[var(--arv-info)]" : "bg-arv-canvas-elevated border-arv-line text-[var(--arv-info)]"
                  )}>
                    <Link2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{linkTarget}</span>
                  </div>
                </div>
              )}

              {quote && (
                <div className="px-4 pb-3">
                  <div className={cn(
                    "p-3 rounded-xl border text-xs space-y-1",
                    isDark ? "bg-arv-surface-inset border-arv-line text-arv-ink-muted" : "bg-arv-canvas-elevated border-arv-line text-arv-ink-secondary"
                  )}>
                    <div className="flex items-center gap-1.5 font-semibold text-[11px] text-[var(--arv-info)]">
                      <Repeat2 className="w-3.5 h-3.5" />
                      <span>{quote.authorName || 'Quoted Creation'}</span>
                    </div>
                    <p className="line-clamp-2">{quote.content || quote.caption || quote.text || 'Shared post'}</p>
                  </div>
                </div>
              )}

              {/* Media Body */}
              {mediaUrl && (
                <div className="relative w-full bg-black max-h-[520px] overflow-hidden flex items-center justify-center">
                  <LazyImage
                    src={mediaUrl}
                    alt={item.title || 'Post media'}
                    className="w-full max-h-[520px] object-contain"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                  {!isVid && mediaCount > 1 && (
                    <div className="absolute top-3 right-3 px-2 py-0.5 rounded-lg bg-black/65 text-onmedia text-xs font-bold flex items-center gap-1">
                      <Layers className="w-3.5 h-3.5" />
                      <span>1 / {mediaCount}</span>
                    </div>
                  )}
                  {isVid && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/30 transition-colors">
                      <div className="w-14 h-14 rounded-full bg-arv-surface-secondary backdrop-blur flex items-center justify-center text-onmedia border border-arv-line shadow-lg">
                        <Play className="w-6 h-6 fill-white ml-0.5" />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </button>

            {/* Footer Actions */}
            <div className="p-4 flex items-center justify-between border-t border-arv-line dark:border-arv-line text-arv-ink-secondary dark:text-arv-ink-secondary">
              <div className="flex items-center gap-5">
                <button
                  type="button"
                  data-testid={`like-button-${item.id}`}
                  aria-pressed={isLiked}
                  aria-label={isLiked ? "Unlike post" : "Like post"}
                  onClick={(e) => handleQuickLike(e, item)}
                  className={cn(
                    "min-h-[36px] px-1.5 flex items-center gap-1.5 text-xs font-semibold hover:text-[var(--arv-error)] transition-colors cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    isLiked && "text-[var(--arv-error)]"
                  )}
                >
                  <Heart className={cn("w-4 h-4", isLiked && "fill-[var(--arv-error)]")} />
                  <span data-testid={`like-count-${item.id}`}>{likeCount(item)}</span>
                </button>

                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <MessageCircle className="w-4 h-4" />
                  <span>{commentCount(item)}</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {onOpenTipModal && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenTipModal();
                    }}
                    className="min-h-[36px] px-2.5 flex items-center gap-1 rounded-lg text-xs font-semibold text-[var(--arv-warning)] hover:text-[var(--arv-warning)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    title="Tip creator"
                  >
                    <Coins className="w-4 h-4" />
                    <span>Tip</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={(e) => handleQuickBookmark(e, item)}
                  aria-label={savedMap[item.id] ? "Remove from saved" : "Bookmark post"}
                  className={cn(
                    "min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-[var(--arv-surface-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    savedMap[item.id] ? "text-[var(--arv-info)]" : "text-arv-ink-muted"
                  )}
                  title={savedMap[item.id] ? "Remove from saved" : "Bookmark post"}
                >
                  <Bookmark className={cn("w-4 h-4", savedMap[item.id] && "fill-[var(--arv-info)]")} />
                </button>

                <button
                  type="button"
                  onClick={(e) => handleQuickShare(e, item)}
                  aria-label="Share post"
                  className="min-h-[36px] px-2 flex items-center gap-1 rounded-lg hover:bg-[var(--arv-surface-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  title="Share post"
                >
                  <Share2 className="w-4 h-4" />
                  {shareCount(item) > 0 && (
                    <span className="text-xs font-semibold tabular-nums">{shareCount(item)}</span>
                  )}
                </button>
              </div>
            </div>
          </article>
        );
      })}
    </div>
    {paginationFooter}
    </>
  );
});

ProfileFeedGrid.displayName = 'ProfileFeedGrid';

export default ProfileFeedGrid;
