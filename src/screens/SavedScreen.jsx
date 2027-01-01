/**
 * Production-ready saved items manager with collection folders, filters,
 * multi-select batch actions, search, and rich media previews.
 */

import { useState, useEffect, useMemo, useCallback } from "react";
import { useNavigate } from 'react-router-dom';
import { Bookmark, Trash2, Search, Grid, List, Share2, Play, CheckSquare, Square, Folder, Film, Image as ImageIcon, Music, FileText } from "lucide-react";
import { toast } from 'sonner';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT, brandCanvasBackground } from '../design-system/tokens.js';
import ErrorState from '../design-system/ErrorState.jsx';
import { resolveActorName, deriveHandle, resolveAvatarUrl } from '../services/profileReadModel.js';
import { logger } from '../utils/Logger.js';
import { cn } from '../lib/utils';
import { LazyImage } from '../components/Shared/LazyImage';
import { readWarmSaved, writeWarmSaved, patchWarmSaved } from '../utils/localContentCache.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import { copyToClipboard } from '../utils/shareUtils.js';

// Media-type filters. Every option maps to a real saved item type: posts carry
// `type` from `{text,image,video,audio,poll,link}` and saved videos are typed
// `video`. There is no "preset" or "folder" content type — inventing filter
// chips for them produced controls that could only ever show an empty list.
const TYPE_FILTERS = [
  { id: 'all', label: 'All Media' },
  { id: 'video', label: 'Videos', icon: Film },
  { id: 'image', label: 'Images', icon: ImageIcon },
  { id: 'audio', label: 'Audio', icon: Music },
  { id: 'text', label: 'Text', icon: FileText },
];

// A save timestamp arrives as a Firestore Timestamp (posts) or an ISO string
// (videos). Render a real date, and null when it is absent or unparseable so
// the caller shows '—' rather than a fabricated "Recently".
function formatSavedDate(value) {
  if (!value) return null;
  const d = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString();
}

function mapSavedPost(p, i) {
  return {
    id: p.id || `saved-${i}`,
    source: 'post',
    title: p.caption || p.content?.slice(0, 60) || 'Saved post',
    author: {
      name: resolveActorName([p.authorName, p.authorUsername], p.authorId),
      username: deriveHandle(p.authorHandle) || deriveHandle(p.authorUsername) || '',
      avatar: resolveAvatarUrl(p.authorPhoto, p.authorName, p.authorId),
    },
    type: p.type || 'text',
    thumbnail: p.media?.[0]?.thumbnailUrl || p.media?.[0]?.url || p.mediaUrl || p.imageUrl || null,
    savedAt: formatSavedDate(p.savedAt),
    tags: p.hashtags || [],
  };
}

function mapSavedVideo(v, i) {
  return {
    id: v.canonicalPostId || v.videoId || v.id || `saved-video-${i}`,
    videoId: v.videoId || v.id || null,
    canonicalPostId: v.canonicalPostId || v.postId || v.videoId || v.id || null,
    source: 'video',
    title: v.title || 'Saved video',
    author: {
      name: resolveActorName([v.creator?.name, v.creator?.username], v.creator?.id),
      username: deriveHandle(v.creator?.username) || '',
      avatar: resolveAvatarUrl(v.creator?.avatar, v.creator?.name, v.creator?.id),
    },
    type: 'video',
    thumbnail: v.thumbnail || v.thumbnailUrl || null,
    videoUrl: v.videoUrl || '',
    savedAt: formatSavedDate(v.savedAt),
    tags: [],
  };
}

export default function SavedScreen() {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { user, authInitialized } = useAuth();
  const { tier: materialTier, blurEnabled } = useAdaptiveMaterial();

  const [warmSaved] = useState(() => (user?.uid ? readWarmSaved(user.uid) : null));
  const hasWarmSaved = Array.isArray(warmSaved?.items) && warmSaved.items.length > 0;
  const [items, setItems] = useState(() => (hasWarmSaved ? warmSaved.items : []));
  const [savedLoading, setSavedLoading] = useState(() => !hasWarmSaved);
  const [savedError, setSavedError] = useState(null);
  const [savedNonce, setSavedNonce] = useState(0);
  const [savedCursors, setSavedCursors] = useState({ posts: null, videos: null });
  const [savedHasMore, setSavedHasMore] = useState(() => Boolean(warmSaved?.hasMore));
  const [savedLoadingMore, setSavedLoadingMore] = useState(false);

  const appendSavedPage = useCallback(async (cursors) => {
    const [{ getFirestoreService }, { getVideoService }] = await Promise.all([
      import('../services/firestoreService.js'),
      import('../services/videoService.js'),
    ]);
    const [postRes, videoRes] = await Promise.allSettled([
      getFirestoreService().getSavedPosts(user.uid, { limit: 30, startAfter: cursors.posts || undefined }),
      getVideoService().getSavedVideos(user.uid, { limit: 30, startAfter: cursors.videos || undefined }),
    ]);
    if (postRes.status === 'rejected' && videoRes.status === 'rejected') {
      throw new Error(postRes.reason?.message || videoRes.reason?.message || 'Could not load saved items');
    }
    const errors = [];
    if (postRes.status === 'rejected') {
      errors.push({ source: 'posts', error: postRes.reason?.message });
      logger.warn('[SavedScreen] saved posts read failed', { error: postRes.reason?.message });
    }
    if (videoRes.status === 'rejected') {
      errors.push({ source: 'videos', error: videoRes.reason?.message });
      logger.warn('[SavedScreen] saved videos read failed', { error: videoRes.reason?.message });
    }
    const postPage = postRes.status === 'fulfilled' ? postRes.value : { posts: [], hasMore: false, nextCursor: null };
    const videoPage = videoRes.status === 'fulfilled'
      ? (Array.isArray(videoRes.value) ? { items: videoRes.value, hasMore: false, nextCursor: null } : videoRes.value)
      : { items: [], hasMore: false, nextCursor: null };
    return {
      postItems: (postPage.posts || []).map(mapSavedPost),
      videoItems: (videoPage.items || []).map(mapSavedVideo),
      cursors: { posts: postPage.nextCursor || null, videos: videoPage.nextCursor || null },
      hasMore: Boolean(postPage.hasMore || videoPage.hasMore),
      errors,
    };
  }, [user?.uid]);

  // Load the first page of saved posts and saved videos.
  useEffect(() => {
    if (!authInitialized) return undefined;
    let cancelled = false;
    const load = async () => {
      if (!user?.uid) { setSavedLoading(false); return; }
      const cached = readWarmSaved(user.uid);
      const hasWarm = Array.isArray(cached?.items) && cached.items.length > 0;
      if (hasWarm) {
        setItems((prev) => (prev.length > 0 ? prev : cached.items));
        setSavedHasMore((prev) => prev || Boolean(cached.hasMore));
      }
      setSavedLoading(!hasWarm);
      setSavedError(null);
      try {
        const page = await raceWithTimeout(appendSavedPage({ posts: null, videos: null }), 10000);
        if (cancelled) return;
        const firstPage = [...page.videoItems, ...page.postItems];
        setItems(firstPage);
        setSavedCursors(page.cursors);
        setSavedHasMore(page.hasMore);
        writeWarmSaved(user.uid, { items: firstPage, hasMore: page.hasMore });
        if (page.errors?.length) {
          toast.error('Some saved items could not be loaded.');
        }
      } catch (err) {
        if (cancelled) return;
        if (hasWarm) {
          toast.error('Showing saved items from this device; refresh failed.');
        } else {
          // A failed read must not render as "no saved items" — surface a retry.
          setSavedError(err?.message || 'Could not load your saved items.');
          setItems([]);
        }
      } finally {
        if (!cancelled) setSavedLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [authInitialized, user?.uid, savedNonce, appendSavedPage, hasWarmSaved]);

  const handleLoadMoreSaved = async () => {
    if (!user?.uid || savedLoadingMore || !savedHasMore) return;
    setSavedLoadingMore(true);
    try {
      const page = await appendSavedPage(savedCursors);
      const seen = new Set(items.map((item) => `${item.source}:${item.id}`));
      const merged = [...items];
      [...page.videoItems, ...page.postItems].forEach((item) => {
        const key = `${item.source}:${item.id}`;
        if (!seen.has(key)) { seen.add(key); merged.push(item); }
      });
      setItems(merged);
      writeWarmSaved(user.uid, { items: merged, hasMore: page.hasMore });
      setSavedCursors(page.cursors);
      setSavedHasMore(page.hasMore);
      if (page.errors?.length) {
        toast.error('Some more saved items could not be loaded.');
      }
    } catch (err) {
      toast.error(err?.message || 'Could not load more saved items');
    } finally {
      setSavedLoadingMore(false);
    }
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'list'
  const [selectedIds, setSelectedIds] = useState([]);
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [activeTypeFilter, setActiveTypeFilter] = useState('all'); // 'all' | 'video' | 'image' | 'audio' | 'text'

  // Filtered items
  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      // Type filter
      if (activeTypeFilter !== 'all' && item.type !== activeTypeFilter) {
        return false;
      }
      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesTitle = item.title.toLowerCase().includes(q);
        const matchesAuthor = item.author.name.toLowerCase().includes(q);
        const matchesTag = item.tags?.some(t => t.toLowerCase().includes(q));
        if (!matchesTitle && !matchesAuthor && !matchesTag) return false;
      }
      return true;
    });
  }, [items, activeTypeFilter, searchQuery]);

  // Remove single item. Optimistic, but persisted — a local-only removal
  // reappears on reload, so the "Removed" toast would be a lie.
  const handleRemoveItem = async (id, title) => {
    if (!user?.uid) {
      toast.error('Please sign in to manage saved items');
      return;
    }
    const prevItems = items;
    const item = prevItems.find((i) => i.id === id);
    setItems((prev) => prev.filter((i) => i.id !== id));
    try {
      if (item?.source === 'video') {
        const { getVideoService } = await import('../services/videoService.js');
        await getVideoService().unsaveVideo(id, user.uid);
      } else {
        const { getFirestoreService } = await import('../services/firestoreService.js');
        await getFirestoreService().unsavePost(id, user.uid);
      }
      patchWarmSaved(user.uid, [id]);
      toast.success(`Removed "${title}" from saved`);
    } catch {
      setItems(prevItems);
      toast.error('Could not remove from saved');
    }
  };

  // Toggle selection
  const handleToggleSelect = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  // Delete all selected (optimistic + persisted, same reason as above).
  const handleDeleteSelected = async () => {
    if (selectedIds.length === 0) return;
    if (!user?.uid) {
      toast.error('Please sign in to manage saved items');
      return;
    }
    const ids = [...selectedIds];
    const prevItems = items;
    setItems((prev) => prev.filter((i) => !ids.includes(i.id)));
    setSelectedIds([]);
    setIsSelectMode(false);
    try {
      const { getFirestoreService } = await import('../services/firestoreService.js');
      const { getVideoService } = await import('../services/videoService.js');
      const svc = getFirestoreService();
      const videoSvc = getVideoService();
      await Promise.all(ids.map((id) => {
        const item = prevItems.find((i) => i.id === id);
        return item?.source === 'video' ? videoSvc.unsaveVideo(id, user.uid) : svc.unsavePost(id, user.uid);
      }));
      patchWarmSaved(user.uid, ids);
      toast.success(`Removed ${ids.length} items from saved`);
    } catch {
      setItems(prevItems);
      setSelectedIds(ids);
      toast.error('Could not remove all selected items');
    }
  };

  // Share item. Sparks live at the canonical /sparks/:id and posts at /post/:id —
  // sharing a saved video as `/post/${id}` resolves to a 404.
  const handleShare = async (item) => {
    const path = item.source === 'video' ? `/sparks/${item.id}` : `/post/${item.id}`;
    try {
      await copyToClipboard(`${window.location.origin}${path}`);
      toast.success('Link copied to clipboard');
    } catch (error) {
      toast.error(error?.message || 'Could not copy the link.');
    }
  };

  return (
    <div
      data-material-tier={materialTier}
      className={cn(
        "min-h-[100dvh] pb-24 transition-colors duration-200",
        isDark ? "text-onmedia" : "text-arv-ink"
      )}
      style={{ background: brandCanvasBackground(isDark) }}
    >
      {/* Main Container */}
      <main className="max-w-5xl mx-auto px-4 pt-3">
        {/* In-page toolbar (TopAppBar handles main app title and back navigation) */}
        <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
          <div className="flex items-center gap-2">
            <Bookmark className="w-5 h-5 text-arvdoul-purple fill-arvdoul-purple/20" />
            <span className="font-bold text-sm text-arv-ink dark:text-arv-ink">Saved Items</span>
            <span className="px-2 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] text-xs font-bold tabular-nums">
              {items.length}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('/collections')}
              className={cn(
                "flex items-center gap-1.5 px-3.5 min-h-[44px] rounded-xl font-semibold text-xs border transition-all cursor-pointer",
                isDark ? "bg-white/5 border-white/10 hover:bg-white/10 text-arv-ink-muted" : "bg-white border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink"
              )}
            >
              <Folder className="w-4 h-4 text-arvdoul-purple" />
              <span>Folders</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSelectMode(!isSelectMode);
                setSelectedIds([]);
              }}
              className={cn(
                "px-3.5 min-h-[44px] rounded-xl font-semibold text-xs border transition-all cursor-pointer",
                isSelectMode
                  ? "border-transparent text-onmedia shadow-sm"
                  : isDark ? "bg-white/5 border-white/10 text-arv-ink-muted" : "bg-white border-arv-line text-arv-ink"
              )}
              style={isSelectMode ? { background: BRAND_GRADIENT } : undefined}
            >
              {isSelectMode ? 'Cancel' : 'Select'}
            </button>

            <div className={cn(
              "flex items-center rounded-xl p-0.5 border",
              isDark ? "border-white/10 bg-white/5" : "border-arv-line bg-white"
            )}>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-pressed={viewMode === 'grid'}
                aria-label="Grid view"
                className={cn(
                  "min-w-[40px] min-h-[40px] rounded-lg flex items-center justify-center transition-all cursor-pointer",
                  viewMode === 'grid' ? "text-onmedia" : "text-arv-ink-muted"
                )}
                style={viewMode === 'grid' ? { background: BRAND_GRADIENT } : undefined}
                title="Grid View"
              >
                <Grid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-pressed={viewMode === 'list'}
                aria-label="List view"
                className={cn(
                  "min-w-[40px] min-h-[40px] rounded-lg flex items-center justify-center transition-all cursor-pointer",
                  viewMode === 'list' ? "text-onmedia" : "text-arv-ink-muted"
                )}
                style={viewMode === 'list' ? { background: BRAND_GRADIENT } : undefined}
                title="List View"
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
        {/* Search & Type Filters */}
        <div className="flex flex-col sm:flex-row gap-3 mb-4">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-arv-ink-muted" />
            <input
              aria-label="Search saved titles, tags, creators..."
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search saved titles, tags, creators..."
              className={cn(
                "w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-2xl border text-sm focus:outline-none focus:ring-2 focus:ring-arvdoul-purple/40",
                isDark ? "bg-white/5 border-white/10 text-onmedia placeholder:text-arv-ink-muted" : "bg-white border-arv-line text-arv-ink placeholder:text-arv-ink-muted"
              )}
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
            {TYPE_FILTERS.map((tf) => (
              <button
                type="button"
                key={tf.id}
                onClick={() => setActiveTypeFilter(tf.id)}
                aria-pressed={activeTypeFilter === tf.id}
                className={cn(
                  "flex items-center gap-1.5 px-3.5 min-h-[44px] rounded-xl text-xs font-bold shrink-0 transition-all border cursor-pointer",
                  activeTypeFilter === tf.id
                    ? "border-transparent text-onmedia shadow-md"
                    : isDark ? "bg-white/5 border-white/10 text-arv-ink-muted hover:text-onmedia" : "bg-white border-arv-line text-arv-ink-secondary hover:text-arv-ink"
                )}
                style={activeTypeFilter === tf.id ? { background: BRAND_GRADIENT } : undefined}
              >
                {tf.icon && <tf.icon className="w-3.5 h-3.5" aria-hidden="true" />}
                {tf.label}
              </button>
            ))}
          </div>
        </div>

        {/* Batch Selection Action Bar */}
        {isSelectMode && selectedIds.length > 0 && (
          <div
            className="mb-4 p-3 rounded-2xl text-onmedia flex items-center justify-between shadow-xl"
            style={{ background: BRAND_GRADIENT }}
          >
            <span className="text-xs font-bold ml-2 tabular-nums">
              {selectedIds.length} item{selectedIds.length > 1 ? 's' : ''} selected
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDeleteSelected}
                className="min-h-[44px] px-4 rounded-xl bg-white/20 hover:bg-white/30 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>
        )}

        {/* Items Display */}
        {savedLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3" aria-busy="true" aria-label="Loading saved items">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div
                key={`saved-sk-${i}`}
                className={cn(
                  "aspect-square rounded-2xl border animate-pulse",
                  isDark ? "bg-white/[0.04] border-white/10" : "bg-arv-surface-inset border-arv-line"
                )}
              />
            ))}
          </div>
        ) : savedError ? (
          <ErrorState
            title="Could not load your saved items"
            message={savedError}
            onRetry={() => setSavedNonce((n) => n + 1)}
          />
        ) : filteredItems.length === 0 ? (
          <div className="text-center py-16 space-y-3">
            <div className="w-16 h-16 mx-auto rounded-3xl bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)] flex items-center justify-center text-[var(--arv-brand-violet)]">
              <Bookmark className="w-8 h-8" />
            </div>
            <h3 className="text-base font-bold">
              {items.length === 0 ? 'Nothing saved yet' : 'No items match your filters'}
            </h3>
            <p className="text-xs text-arv-ink-muted max-w-sm mx-auto">
              {items.length === 0
                ? 'Tap the bookmark icon on any post, video, or spark across ARVDOUL to store it here.'
                : 'Try a different media type or clear your search.'}
            </p>
            {items.length > 0 && (
              <button
                type="button"
                onClick={() => { setActiveTypeFilter('all'); setSearchQuery(''); }}
                className="mt-2 px-4 min-h-[44px] rounded-xl text-xs font-bold text-onmedia transition-opacity hover:opacity-95 cursor-pointer"
                style={{ background: BRAND_GRADIENT }}
              >
                Clear filters
              </button>
            )}
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {filteredItems.map((item) => {
              const isSelected = selectedIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (isSelectMode) {
                      handleToggleSelect(item.id);
                    } else {
                      navigate(item.source === 'video' || item.type === 'video'
                        ? `/sparks/${item.canonicalPostId || item.id}`
                        : `/post/${item.id}`);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (isSelectMode) handleToggleSelect(item.id);
                      else navigate(item.source === 'video' || item.type === 'video'
                        ? `/sparks/${item.canonicalPostId || item.id}`
                        : `/post/${item.id}`);
                    }
                  }}
                  className={cn(
                    "group relative aspect-square rounded-2xl overflow-hidden cursor-pointer border transition-all duration-200 shadow-md focus:outline-none focus:ring-2 focus:ring-arvdoul-purple",
                    isSelected ? "ring-4 ring-[var(--arv-focus-ring)] border-[var(--arv-brand-violet)]" : isDark ? "bg-arv-surface-raised border-white/10" : "bg-white border-arv-line"
                  )}
                >
                  {item.thumbnail ? (
                    <LazyImage
                      src={item.thumbnail}
                      alt={item.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <div className={cn(
                      "w-full h-full p-4 flex flex-col justify-between",
                      isDark
                        ? "bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-brand-violet)_70%,transparent)] via-[#0d1433] to-[color-mix(in_srgb,var(--arv-info)_70%,transparent)] text-onmedia"
                        : "bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-brand-violet)_15%,transparent)] via-white to-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] text-arv-ink"
                    )}>
                      <div className="w-8 h-8 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_25%,transparent)] flex items-center justify-center text-[var(--arv-brand-violet)]">
                        {item.type === 'video' ? <Film className="w-4 h-4" /> :
                          item.type === 'audio' ? <Music className="w-4 h-4" /> :
                          item.type === 'image' ? <ImageIcon className="w-4 h-4" /> :
                          <FileText className="w-4 h-4" />}
                      </div>
                      <p className="text-xs font-semibold line-clamp-3 leading-relaxed opacity-90 pb-8">
                        {item.title}
                      </p>
                    </div>
                  )}

                  {/* Type Badge */}
                  <div className={cn(
                    "absolute top-2.5 left-2.5 p-1.5 rounded-lg text-onmedia text-[10px] font-bold flex items-center gap-1",
                    blurEnabled ? "bg-black/60 backdrop-blur" : "bg-black/80"
                  )}>
                    {item.type === 'video' && <Play className="w-3 h-3 fill-white" />}
                    {item.type === 'audio' && <Music className="w-3 h-3" />}
                    {item.type === 'image' && <ImageIcon className="w-3 h-3" />}
                    {item.duration && <span>{item.duration}</span>}
                  </div>

                  {/* Select Checkbox */}
                  {isSelectMode && (
                    <div className="absolute top-2.5 right-2.5 z-10">
                      {isSelected ? (
                        <CheckSquare className="w-5 h-5 text-[var(--arv-brand-violet)] fill-[var(--arv-brand-violet)]" />
                      ) : (
                        <Square className="w-5 h-5 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]" />
                      )}
                    </div>
                  )}

                  {/* Always-accessible footer scrim + controls (works on touch & desktop) */}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent flex flex-col justify-end p-2.5 pt-8 text-onmedia">
                    <p className="text-xs font-bold line-clamp-1">{item.title}</p>
                    <div className="flex items-center justify-between text-[11px] text-arv-ink-muted mt-1 gap-1">
                      <span className="truncate">{item.author.username ? `@${item.author.username}` : (item.savedAt || '')}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleShare(item);
                          }}
                          aria-label={`Share ${item.title}`}
                          className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-white/15 hover:text-[var(--arv-brand-violet)] cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveItem(item.id, item.title);
                          }}
                          aria-label={`Remove ${item.title} from saved`}
                          className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-white/15 hover:text-[var(--arv-error)] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredItems.map((item) => {
              const isSelected = selectedIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  onClick={() => {
                    if (isSelectMode) {
                      handleToggleSelect(item.id);
                    } else {
                      navigate(item.source === 'video' || item.type === 'video'
                        ? `/sparks/${item.canonicalPostId || item.id}`
                        : `/post/${item.id}`);
                    }
                  }}
                  className={cn(
                    "flex items-center gap-3 p-3 rounded-2xl border cursor-pointer transition-all",
                    isSelected ? "ring-2 ring-[var(--arv-focus-ring)] bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)]" : isDark ? "bg-white/5 border-white/10 hover:bg-white/10" : "bg-white border-arv-line hover:bg-[var(--arv-surface-hover)]"
                  )}
                >
                  {isSelectMode && (
                    <div className="shrink-0">
                      {isSelected ? (
                        <CheckSquare className="w-5 h-5 text-[var(--arv-brand-violet)] fill-[var(--arv-brand-violet)]" />
                      ) : (
                        <Square className="w-5 h-5 text-arv-ink-muted" />
                      )}
                    </div>
                  )}

                  <div className={cn(
                    "w-16 h-16 rounded-xl overflow-hidden shrink-0 relative flex items-center justify-center",
                    isDark ? "bg-[var(--arv-bg-dark)]" : "bg-arv-surface-inset"
                  )}>
                    {item.thumbnail ? (
                      <LazyImage
                        src={item.thumbnail}
                        alt={item.title}
                        className="w-full h-full object-cover"
                      />
                    ) : item.type === 'video' ? (
                      <Film className="w-5 h-5 text-[var(--arv-brand-violet)]" />
                    ) : item.type === 'audio' ? (
                      <Music className="w-5 h-5 text-[var(--arv-brand-violet)]" />
                    ) : item.type === 'image' ? (
                      <ImageIcon className="w-5 h-5 text-[var(--arv-brand-violet)]" />
                    ) : (
                      <FileText className="w-5 h-5 text-[var(--arv-brand-violet)]" />
                    )}
                    {item.type === 'video' && item.thumbnail && (
                      <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                        <Play className="w-4 h-4 fill-white text-onmedia" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <h3 className="font-bold text-sm truncate">{item.title}</h3>
                    <div className="flex items-center gap-2 text-xs text-arv-ink-muted mt-0.5">
                      {item.author.username && <span>@{item.author.username}</span>}
                      <span>•</span>
                      <span>{item.savedAt || '—'}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleShare(item);
                      }}
                      className={cn(
                        "p-2 rounded-xl transition-all",
                        isDark ? "hover:bg-white/10 text-arv-ink-muted" : "hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary"
                      )}
                    >
                      <Share2 className="w-4 h-4" />
                    </button>
                    <button type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveItem(item.id, item.title);
                      }}
                      className={cn(
                        "p-2 rounded-xl text-[var(--arv-error)] transition-all",
                        isDark ? "hover:bg-white/10" : "hover:bg-[var(--arv-surface-hover)]"
                      )}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!savedLoading && !savedError && savedHasMore && (
          <div className="flex justify-center py-5">
            <button
              type="button"
              onClick={handleLoadMoreSaved}
              disabled={savedLoadingMore}
              className={cn(
                "min-h-[44px] px-5 rounded-2xl text-xs font-semibold border transition-colors disabled:opacity-50",
                isDark ? "bg-white/5 border-white/10 text-arv-ink-muted hover:bg-white/10" : "bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
              )}
            >
              {savedLoadingMore ? 'Loading more…' : 'Load more saved items'}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
