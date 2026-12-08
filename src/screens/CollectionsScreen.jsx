/**
 * Production-ready collections management with custom folders, cover art,
 * privacy controls, batch organization, and live item counts.
 */
import { logger as __log } from '../utils/Logger.js';

import { useState, useEffect } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { FolderOpen, Plus, Trash2, Folder, Lock, X, FolderPlus } from "lucide-react";
import { toast } from 'sonner';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import ErrorState from '../design-system/ErrorState.jsx';
import EmptyState from '../design-system/EmptyState.jsx';
import { cn } from '../lib/utils';
import { unknownNumber } from '../lib/unknownNumber.js';
import { useConfirm } from '../components/Shared/ConfirmProvider.jsx';
import { LazyImage } from '../components/Shared/LazyImage';

export default function CollectionsScreen() {
  const { theme } = useTheme();
  const isDark = theme !== 'light';
  const { user } = useAuth();
  const confirm = useConfirm();

  const [collections, setCollections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [openFolder, setOpenFolder] = useState(null);
  const [folderItems, setFolderItems] = useState([]);
  const [folderLoading, setFolderLoading] = useState(false);
  const [folderError, setFolderError] = useState(null);

  // Load collections from collectionsService (Firestore-backed)
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!user?.uid) { setLoading(false); return; }
      setLoading(true);
      setLoadError(null);
      try {
        const { default: collectionsService } = await import('../services/collectionsService.js');
        const res = await collectionsService.getCollections(user?.uid, { cacheFirst: false });
        if (cancelled) return;
        if (res && res.success === false) throw new Error(res.error || 'Could not load collections.');
        const mapped = (res.collections || []).map((c) => ({
          id: c.id,
          title: c.name || c.title || 'Untitled',
          description: c.description || '',
          itemCount: unknownNumber(c.itemCount),
          cover: c.coverUrl || '/assets/default-profile.png',
          lastUpdated: c.updatedAt
            ? new Date(c.updatedAt.toDate ? c.updatedAt.toDate() : c.updatedAt).toLocaleDateString()
            : null,
        }));
        setCollections(mapped);
      } catch (err) {
        if (cancelled) return;
        // Surface the failure with a retry; an empty grid would read as
        // "you have no collections" when the read actually failed.
        setLoadError(err?.message || 'Could not load your collections.');
        setCollections([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [user?.uid, reloadNonce]);

  // Create Collection ( persists via collectionsService)
  const handleCreateCollection = async (e) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      toast.error('Please enter a collection title');
      return;
    }
    try {
      const { default: collectionsService } = await import('../services/collectionsService.js');
      const res = await collectionsService.createCollection(user?.uid, {
        name: newTitle.trim(),
        description: newDesc.trim() || 'Custom curated collection',
      });
      if (!res.success) throw new Error(res.error || 'Failed to create');
      toast.success(`Created collection "${newTitle}"! 📁`);
      setNewTitle('');
      setNewDesc('');
      setShowCreateModal(false);
      // Reload from the server so the list reflects the real state
      const reload = await collectionsService.getCollections(user?.uid, { cacheFirst: false });
      if (reload.success) {
        setCollections((reload.collections || []).map((c) => ({
          id: c.id,
          title: c.name || c.title || 'Untitled',
          description: c.description || '',
          itemCount: unknownNumber(c.itemCount),
          cover: c.coverUrl || '/assets/default-profile.png',
          lastUpdated: c.updatedAt
            ? new Date(c.updatedAt.toDate ? c.updatedAt.toDate() : c.updatedAt).toLocaleDateString()
            : null,
        })));
      }
    } catch (err) {
      __log.error(err);
      toast.error(err.message || 'Failed to create collection');
    }
  };

  // A folder's contents. The card used to navigate to `/saved`, which lists
  // every saved item and ignores the folder — so a collection's items could be
  // added (VideoBottomSheet) but never seen or removed. `getCollectionItems`
  // and `removeFromCollection` existed with no caller.
  const openCollection = async (collection) => {
    setOpenFolder(collection);
    setFolderItems([]);
    setFolderLoading(true);
    setFolderError(null);
    try {
      const { default: collectionsService } = await import('../services/collectionsService.js');
      const res = await collectionsService.getCollectionItems(user?.uid, collection.id, { limit: 50 });
      if (res?.success === false) throw new Error(res.error || 'Could not load folder contents.');
      setFolderItems(Array.isArray(res?.items) ? res.items : []);
    } catch (err) {
      __log.error(err);
      setFolderError(err.message || 'Could not load folder contents.');
    } finally {
      setFolderLoading(false);
    }
  };

  const handleRemoveItem = async (item) => {
    if (!openFolder) return;
    const previous = folderItems;
    setFolderItems((prev) => prev.filter((i) => i.id !== item.id));
    try {
      const { default: collectionsService } = await import('../services/collectionsService.js');
      await collectionsService.removeFromCollection(user?.uid, openFolder.id, item.id);
      setCollections((prev) => prev.map((c) => (
        c.id === openFolder.id && typeof c.itemCount === 'number'
          ? { ...c, itemCount: Math.max(0, c.itemCount - 1) }
          : c
      )));
    } catch (err) {
      __log.error(err);
      setFolderItems(previous);
      toast.error(err.message || 'Could not remove item');
    }
  };

  // Delete Collection
  const handleDeleteCollection = async (id, title) => {
    const ok = await confirm({ title: 'Delete folder?', description: `"${title}" will be permanently removed.`, confirmText: 'Delete', tone: 'danger' });
    if (!ok) return;
    try {
      const { default: collectionsService } = await import('../services/collectionsService.js');
      await collectionsService.deleteCollection(user?.uid, id);
      setCollections((prev) => prev.filter((c) => c.id !== id));
      toast.success(`Deleted folder "${title}"`);
    } catch (err) {
      __log.error(err);
      toast.error(err.message || 'Failed to delete collection');
    }
  };

  return (
    <div className={cn(
      "min-h-screen pb-24 transition-colors duration-200",
      isDark ? "bg-[#0B0F17] text-white" : "bg-gray-50 text-gray-900"
    )}>
      {/* Main Grid */}
      <main className="max-w-5xl mx-auto px-4 pt-2">
        {/* In-page toolbar (TopAppBar handles main app title and back navigation) */}
        <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <FolderOpen className="w-5 h-5 text-purple-400" />
              <span className="font-bold text-sm text-slate-800 dark:text-slate-100">Collections Folders</span>
            </div>
            <p className="text-xs text-gray-400 mt-0.5">
              Organize your saved posts, sparks and creative audio presets into personal folders.
            </p>
          </div>

          <button
            onClick={() => setShowCreateModal(true)}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl font-bold text-xs bg-gradient-to-r from-purple-600 to-indigo-600 text-white hover:opacity-95 shadow-md shadow-purple-500/20 cursor-pointer active:scale-95 transition-all"
          >
            <Plus className="w-4 h-4" />
            <span>New Folder</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
          {/* Create New Folder Card */}
          <button
            onClick={() => setShowCreateModal(true)}
            className={cn(
              "group aspect-[4/3] rounded-3xl border-2 border-dashed flex flex-col items-center justify-center p-6 text-center transition-all cursor-pointer",
              isDark ? "border-white/15 bg-white/[0.02] hover:border-purple-500/50 hover:bg-purple-500/5" : "border-gray-300 bg-white hover:border-purple-500 hover:bg-purple-50"
            )}
          >
            <div className="w-12 h-12 rounded-2xl bg-purple-500/20 flex items-center justify-center text-purple-400 mb-3 group-hover:scale-110 transition-transform">
              <FolderPlus className="w-6 h-6" />
            </div>
            <h3 className="font-bold text-sm">Create New Folder</h3>
            <p className="text-xs text-gray-400 mt-1">Group assets by theme</p>
          </button>

          {/* Loading skeletons — the empty grid below would otherwise read as
              "you have no collections" before the first read resolves. */}
          {loading && [0, 1, 2].map((i) => (
            <div
              key={`sk-${i}`}
              aria-hidden="true"
              className={cn(
                "aspect-[4/3] rounded-3xl border animate-pulse",
                isDark ? "bg-white/[0.04] border-white/10" : "bg-gray-100 border-gray-200"
              )}
            />
          ))}

          {/* Collection Cards */}
          {!loading && collections.map((c) => (
            <div
              key={c.id}
              onClick={() => openCollection(c)}
              className={cn(
                "group relative aspect-[4/3] rounded-3xl overflow-hidden cursor-pointer border transition-all duration-300 shadow-lg flex flex-col justify-end p-5",
                isDark ? "bg-gray-900 border-white/10" : "bg-white border-gray-200"
              )}
            >
              {/* Cover Background */}
              <LazyImage
                src={c.cover}
                alt={c.title}
                className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-black/10" />

              {/* Badges Top Bar */}
              <div className="absolute top-3.5 left-3.5 right-3.5 flex items-center justify-between z-10">
                <span
                  className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/60 backdrop-blur-md text-[11px] font-bold text-white border border-white/10"
                  title="Folders are private to your account."
                >
                  <Lock className="w-3 h-3 text-amber-400" />
                  <span>Only you</span>
                </span>

                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteCollection(c.id, c.title);
                  }}
                  className="p-1.5 rounded-full bg-black/60 backdrop-blur-md text-gray-300 hover:text-rose-400 transition-colors"
                  title="Delete Folder"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Content Bottom */}
              <div className="relative z-10 text-white space-y-1">
                <div className="flex items-center gap-2">
                  <Folder className="w-4 h-4 text-purple-400" />
                  <h3 className="font-bold text-base leading-tight truncate">{c.title}</h3>
                </div>
                <p className="text-xs text-gray-300 line-clamp-1">{c.description}</p>
                <div className="flex items-center justify-between text-[11px] text-gray-400 pt-1 font-semibold">
                  <span>{c.itemCount === null ? '— items' : `${c.itemCount} items`}</span>
                  <span>Updated {c.lastUpdated || '—'}</span>
                </div>
              </div>
            </div>
          ))}
        </div>

        <AnimatePresence>
          {openFolder && (
            <motion.div
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 24 }}
              className={cn(
                'mt-6 rounded-3xl border p-4',
                isDark ? 'bg-white/[0.03] border-white/10' : 'bg-white border-gray-200'
              )}
              role="region"
              aria-label={`Contents of ${openFolder.title}`}
            >
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-bold text-sm flex items-center gap-2">
                  <Folder className="w-4 h-4 text-purple-400" />
                  {openFolder.title}
                </h2>
                <button
                  type="button"
                  onClick={() => setOpenFolder(null)}
                  aria-label="Close folder"
                  className="p-1.5 rounded-full hover:bg-white/10"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {folderLoading && (
                <p className="text-xs text-gray-400">Loading folder contents…</p>
              )}
              {!folderLoading && folderError && (
                <p className="text-xs text-rose-400">{folderError}</p>
              )}
              {!folderLoading && !folderError && folderItems.length === 0 && (
                <p className="text-xs text-gray-400">
                  Nothing saved in this folder yet. Save a post or Spark into it to see it here.
                </p>
              )}
              <ul className="space-y-2">
                {folderItems.map((item) => {
                  const snap = item.snapshot || {};
                  const label = snap.title || snap.caption || snap.content || 'Saved item';
                  return (
                    <li
                      key={item.id}
                      className={cn(
                        'flex items-center gap-3 rounded-2xl px-3 py-2',
                        isDark ? 'bg-white/[0.04]' : 'bg-gray-50'
                      )}
                    >
                      <span className="flex-1 min-w-0 truncate text-xs font-medium">{label}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(item)}
                        aria-label={`Remove ${label} from ${openFolder.title}`}
                        className="p-1.5 rounded-full text-gray-400 hover:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>

        {!loading && loadError && (
          <div className="mt-4">
            <ErrorState
              title="Could not load your collections"
              message={loadError}
              onRetry={() => setReloadNonce((n) => n + 1)}
            />
          </div>
        )}

        {!loading && !loadError && collections.length === 0 && (
          <div className="mt-4">
            <EmptyState
              title="No collections yet"
              description="Create a folder to organize your saved posts, sparks and audio presets."
            />
          </div>
        )}
      </main>

      {/* Create Modal */}
      <AnimatePresence>
        {showCreateModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className={cn(
                "w-full max-w-md p-6 rounded-3xl border shadow-2xl space-y-4",
                isDark ? "bg-[#111622] border-white/15 text-white" : "bg-white border-gray-200 text-gray-900"
              )}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-lg">
                  <FolderPlus className="w-5 h-5 text-purple-400" />
                  <span>Create Collection Folder</span>
                </div>
                <button
                  onClick={() => setShowCreateModal(false)}
                  className="p-1.5 rounded-full hover:bg-white/10"
                >
                  <X className="w-5 h-5 text-gray-400" />
                </button>
              </div>

              <form onSubmit={handleCreateCollection} className="space-y-4">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-gray-400 mb-1.5">
                    Folder Name
                  </label>
                  <input aria-label="e.g. 3D Spatial Shaders, Audio Loops"
                    type="text"
                    required
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="e.g. 3D Spatial Shaders, Audio Loops"
                    className={cn(
                      "w-full px-4 py-2.5 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-arvdoul-purple",
                      isDark ? "bg-white/5 border-white/10 text-white" : "bg-white border-gray-300 text-gray-900"
                    )}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-gray-400 mb-1.5">
                    Description (Optional)
                  </label>
                  <input aria-label="Short summary of folder contents..."
                    type="text"
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                    placeholder="Short summary of folder contents..."
                    className={cn(
                      "w-full px-4 py-2.5 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-arvdoul-purple",
                      isDark ? "bg-white/5 border-white/10 text-white" : "bg-white border-gray-300 text-gray-900"
                    )}
                  />
                </div>

                <div className="flex items-center gap-2.5 p-3 rounded-2xl bg-white/5 border border-white/10">
                  <Lock className="w-4 h-4 text-amber-400" />
                  <div>
                    <p className="text-xs font-bold">Private to your account</p>
                    <p className="text-[11px] text-gray-400">
                      Folders are stored in your account. Nothing here is published to other users.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(false)}
                    className={cn(
                      "flex-1 py-2.5 rounded-xl font-bold text-xs transition-all",
                      isDark ? "bg-white/10 text-gray-300 hover:bg-white/20" : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                    )}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-2.5 rounded-xl font-bold text-xs bg-gradient-to-r from-purple-600 to-indigo-600 text-white hover:opacity-95 shadow-md shadow-purple-500/20"
                  >
                    Create Folder
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
