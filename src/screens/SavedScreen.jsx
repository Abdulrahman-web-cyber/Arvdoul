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
import ErrorState from '../design-system/ErrorState.jsx';
import { pickDisplayName, deriveHandle, resolveAvatarUrl } from '../services/profileReadModel.js';
import { cn } from '../lib/utils';
import { LazyImage } from '../components/Shared/LazyImage';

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
      name: pickDisplayName([p.authorName]),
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
      name: pickDisplayName([v.creator?.name]),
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
  const { theme } = useTheme();
  const { user } = useAuth();
  const isDark = theme !== 'light';

  const [items, setItems] = useState([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [savedError, setSavedError] = useState(null);
  const [savedNonce, setSavedNonce] = useState(0);
  const [savedCursors, setSavedCursors] = useState({ posts: null, videos: null });
  const [savedHasMore, setSavedHasMore] = useState(false);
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
    const postPage = postRes.status === 'fulfilled' ? postRes.value : { posts: [], hasMore: false, nextCursor: null };
    const videoPage = videoRes.status === 'fulfilled'
      ? (Array.isArray(videoRes.value) ? { items: videoRes.value, hasMore: false, nextCursor: null } : videoRes.value)
      : { items: [], hasMore: false, nextCursor: null };
    return {
      postItems: (postPage.posts || []).map(mapSavedPost),
      videoItems: (videoPage.items || []).map(mapSavedVideo),
      cursors: { posts: postPage.nextCursor || null, videos: videoPage.nextCursor || null },
      hasMore: Boolean(postPage.hasMore || videoPage.hasMore),
    };
  }, [user?.uid]);

  // Load the first page of saved posts and saved videos.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!user?.uid) { setSavedLoading(false); return; }
      setSavedLoading(true);
      setSavedError(null);
      try {
        const page = await appendSavedPage({ posts: null, videos: null });
        if (cancelled) return;
        setItems([...page.videoItems, ...page.postItems]);
        setSavedCursors(page.cursors);
        setSavedHasMore(page.hasMore);
      } catch (err) {
        // A failed read must not render as "no saved items" — surface a retry.
        if (!cancelled) setSavedError(err?.message || 'Could not load your saved items.');
        if (!cancelled) setItems([]);
      } finally {
        if (!cancelled) setSavedLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [user?.uid, savedNonce, appendSavedPage]);

  const handleLoadMoreSaved = async () => {
    if (!user?.uid || savedLoadingMore || !savedHasMore) return;
    setSavedLoadingMore(true);
    try {
      const page = await appendSavedPage(savedCursors);
      setItems((prev) => {
        const seen = new Set(prev.map((item) => `${item.source}:${item.id}`));
        const next = [...prev];
        [...page.videoItems, ...page.postItems].forEach((item) => {
          const key = `${item.source}:${item.id}`;
          if (!seen.has(key)) { seen.add(key); next.push(item); }
        });
        return next;
      });
      setSavedCursors(page.cursors);
      setSavedHasMore(page.hasMore);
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
      toast.success(`Removed ${ids.length} items from saved`);
    } catch {
      setItems(prevItems);
      setSelectedIds(ids);
      toast.error('Could not remove all selected items');
    }
  };

  // Share item. Videos live at /video/:id and posts at /post/:id — a single
  // `/post/${id}` URL for a saved video produced a 404 link.
  const handleShare = (item) => {
    if (navigator.clipboard) {
      const path = item.source === 'video' ? `/video/${item.id}` : `/post/${item.id}`;
      navigator.clipboard.writeText(`${window.location.origin}${path}`);
      toast.success('Link copied to clipboard');
    }
  };

  return (
    <div className={cn(
      "min-h-screen pb-24 transition-colors duration-200",
      isDark ? "bg-[#0B0F17] text-white" : "bg-gray-50 text-gray-900"
    )}>
      {/* Main Container */}
      <main className="max-w-5xl mx-auto px-4 pt-2">
        {/* In-page toolbar (TopAppBar handles main app title and back navigation) */}
        <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
          <div className="flex items-center gap-2">
            <Bookmark className="w-5 h-5 text-purple-400 fill-purple-400/20" />
            <span className="font-bold text-sm text-slate-700 dark:text-slate-200">Saved Items</span>
            <span className="px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-400 text-xs font-bold">
              {items.length}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => navigate('/collections')}
              className={cn(
                "hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-semibold text-xs border transition-all cursor-pointer",
                isDark ? "bg-white/5 border-white/10 hover:bg-white/10 text-gray-300" : "bg-white border-gray-200 hover:bg-gray-100 text-gray-700"
              )}
            >
              <Folder className="w-3.5 h-3.5 text-purple-400" />
              <span>Folders</span>
            </button>

            <button
              onClick={() => {
                setIsSelectMode(!isSelectMode);
                setSelectedIds([]);
              }}
              className={cn(
                "px-3 py-1.5 rounded-xl font-semibold text-xs border transition-all cursor-pointer",
                isSelectMode
                  ? "bg-purple-600 border-purple-500 text-white"
                  : isDark ? "bg-white/5 border-white/10 text-gray-300" : "bg-white border-gray-200 text-gray-700"
              )}
            >
              {isSelectMode ? 'Cancel' : 'Select'}
            </button>

            <div className="flex items-center rounded-xl p-0.5 border border-white/10 bg-white/5">
              <button
                onClick={() => setViewMode('grid')}
                aria-pressed={viewMode === 'grid'}
                aria-label="Grid view"
                className={cn(
                  "p-1.5 rounded-lg transition-all cursor-pointer",
                  viewMode === 'grid' ? "bg-purple-600 text-white" : "text-gray-400"
                )}
                title="Grid View"
              >
                <Grid className="w-4 h-4" />
              </button>
              <button
                onClick={() => setViewMode('list')}
                aria-pressed={viewMode === 'list'}
                aria-label="List view"
                className={cn(
                  "p-1.5 rounded-lg transition-all cursor-pointer",
                  viewMode === 'list' ? "bg-purple-600 text-white" : "text-gray-400"
                )}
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
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input aria-label="Search saved titles, tags, creators..."
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search saved titles, tags, creators..."
              className={cn(
                "w-full pl-10 pr-4 py-2.5 rounded-2xl border text-sm focus:outline-none focus:ring-2 focus:ring-arvdoul-purple/40",
                isDark ? "bg-white/5 border-white/10 text-white placeholder-gray-500" : "bg-white border-gray-200 text-gray-900 placeholder-gray-400"
              )}
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
            {TYPE_FILTERS.map((tf) => (
              <button
                key={tf.id}
                onClick={() => setActiveTypeFilter(tf.id)}
                aria-pressed={activeTypeFilter === tf.id}
                className={cn(
                  "flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold shrink-0 transition-all border",
                  activeTypeFilter === tf.id
                    ? "bg-purple-600 border-purple-500 text-white shadow-md shadow-purple-500/20"
                    : isDark ? "bg-white/5 border-white/10 text-gray-400 hover:text-white" : "bg-white border-gray-200 text-gray-600 hover:text-black"
                )}
              >
                {tf.icon && <tf.icon className="w-3.5 h-3.5" aria-hidden="true" />}
                {tf.label}
              </button>
            ))}
          </div>
        </div>

        {/* Batch Selection Action Bar */}
        {isSelectMode && selectedIds.length > 0 && (
          <div className="mb-4 p-3 rounded-2xl bg-purple-600 text-white flex items-center justify-between shadow-xl">
            <span className="text-xs font-bold ml-2">
              {selectedIds.length} item{selectedIds.length > 1 ? 's' : ''} selected
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={handleDeleteSelected}
                className="px-3.5 py-1.5 rounded-xl bg-white/20 hover:bg-white/30 text-xs font-bold flex items-center gap-1.5 transition-all"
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
                  isDark ? "bg-white/[0.04] border-white/10" : "bg-gray-100 border-gray-200"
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
            <div className="w-16 h-16 mx-auto rounded-3xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center text-purple-400">
              <Bookmark className="w-8 h-8" />
            </div>
            <h3 className="text-base font-bold">
              {items.length === 0 ? 'Nothing saved yet' : 'No items match your filters'}
            </h3>
            <p className="text-xs text-gray-400 max-w-sm mx-auto">
              {items.length === 0
                ? 'Tap the bookmark icon on any post, video, or spark across ARVDOUL to store it here.'
                : 'Try a different media type or clear your search.'}
            </p>
            {items.length > 0 && (
              <button
                onClick={() => { setActiveTypeFilter('all'); setSearchQuery(''); }}
                className="mt-2 px-4 py-2 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-500 text-white transition-all"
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
                    "group relative aspect-square rounded-2xl overflow-hidden cursor-pointer border transition-all duration-200 shadow-md",
                    isSelected ? "ring-4 ring-purple-500 border-purple-500" : isDark ? "bg-gray-900 border-white/10" : "bg-white border-gray-200"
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
                        ? "bg-gradient-to-br from-purple-950/70 via-[#0d1433] to-blue-950/70 text-white"
                        : "bg-gradient-to-br from-purple-50 via-white to-blue-50 text-slate-900"
                    )}>
                      <div className="w-8 h-8 rounded-xl bg-purple-500/15 border border-purple-500/25 flex items-center justify-center text-purple-400">
                        {item.type === 'video' ? <Film className="w-4 h-4" /> :
                          item.type === 'audio' ? <Music className="w-4 h-4" /> :
                          item.type === 'image' ? <ImageIcon className="w-4 h-4" /> :
                          <FileText className="w-4 h-4" />}
                      </div>
                      <p className="text-xs font-semibold line-clamp-4 leading-relaxed opacity-90">
                        {item.title}
                      </p>
                    </div>
                  )}

                  {/* Type Badge */}
                  <div className="absolute top-2.5 left-2.5 p-1 rounded-lg bg-black/60 backdrop-blur-md text-white text-[10px] font-bold flex items-center gap-1">
                    {item.type === 'video' && <Play className="w-3 h-3 fill-white" />}
                    {item.type === 'audio' && <Music className="w-3 h-3" />}
                    {item.type === 'image' && <ImageIcon className="w-3 h-3" />}
                    {item.duration && <span>{item.duration}</span>}
                  </div>

                  {/* Select Checkbox */}
                  {isSelectMode && (
                    <div className="absolute top-2.5 right-2.5 z-10">
                      {isSelected ? (
                        <CheckSquare className="w-5 h-5 text-purple-400 fill-purple-400" />
                      ) : (
                        <Square className="w-5 h-5 text-white/80" />
                      )}
                    </div>
                  )}

                  {/* Hover Overlay */}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-end p-3 text-white">
                    <p className="text-xs font-bold line-clamp-1">{item.title}</p>
                    <div className="flex items-center justify-between text-[11px] text-gray-300 mt-1">
                      {item.author.username && <span>@{item.author.username}</span>}
                      <div className="flex items-center gap-2">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleShare(item);
                          }}
                          className="hover:text-purple-300"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveItem(item.id, item.title);
                          }}
                          className="hover:text-rose-400"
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
                    isSelected ? "ring-2 ring-purple-500 bg-purple-500/10" : isDark ? "bg-white/5 border-white/10 hover:bg-white/10" : "bg-white border-gray-200 hover:bg-gray-50"
                  )}
                >
                  {isSelectMode && (
                    <div className="shrink-0">
                      {isSelected ? (
                        <CheckSquare className="w-5 h-5 text-purple-400 fill-purple-400" />
                      ) : (
                        <Square className="w-5 h-5 text-gray-400" />
                      )}
                    </div>
                  )}

                  <div className={cn(
                    "w-16 h-16 rounded-xl overflow-hidden shrink-0 relative flex items-center justify-center",
                    isDark ? "bg-gray-900" : "bg-slate-100"
                  )}>
                    {item.thumbnail ? (
                      <LazyImage
                        src={item.thumbnail}
                        alt={item.title}
                        className="w-full h-full object-cover"
                      />
                    ) : item.type === 'video' ? (
                      <Film className="w-5 h-5 text-purple-400" />
                    ) : item.type === 'audio' ? (
                      <Music className="w-5 h-5 text-purple-400" />
                    ) : item.type === 'image' ? (
                      <ImageIcon className="w-5 h-5 text-purple-400" />
                    ) : (
                      <FileText className="w-5 h-5 text-purple-400" />
                    )}
                    {item.type === 'video' && item.thumbnail && (
                      <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                        <Play className="w-4 h-4 fill-white text-white" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <h3 className="font-bold text-sm truncate">{item.title}</h3>
                    <div className="flex items-center gap-2 text-xs text-gray-400 mt-0.5">
                      {item.author.username && <span>@{item.author.username}</span>}
                      <span>•</span>
                      <span>{item.savedAt || '—'}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleShare(item);
                      }}
                      className={cn(
                        "p-2 rounded-xl transition-all",
                        isDark ? "hover:bg-white/10 text-gray-400" : "hover:bg-gray-100 text-gray-600"
                      )}
                    >
                      <Share2 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveItem(item.id, item.title);
                      }}
                      className={cn(
                        "p-2 rounded-xl text-rose-400 transition-all",
                        isDark ? "hover:bg-white/10" : "hover:bg-gray-100"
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
                isDark ? "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10" : "bg-white border-slate-200 text-slate-700 hover:bg-slate-100"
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
