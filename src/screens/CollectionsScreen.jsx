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
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT, brandCanvasBackground } from '../design-system/tokens.js';
import ErrorState from '../design-system/ErrorState.jsx';
import { cn } from '../lib/utils';
import { unknownNumber } from '../lib/unknownNumber.js';
import { useConfirm } from '../components/Shared/ConfirmProvider.jsx';
import { LazyImage } from '../components/Shared/LazyImage';
import { useDialogA11y } from '../hooks/useDialogA11y.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

export default function CollectionsScreen() {
  const { isDark } = useTheme();
  const { user, authInitialized } = useAuth();
  const { tier: materialTier, blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const confirm = useConfirm();

  const [collections, setCollections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const createDialog = useDialogA11y({ open: showCreateModal, onClose: () => setShowCreateModal(false) });
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [openFolder, setOpenFolder] = useState(null);
  const [folderItems, setFolderItems] = useState([]);
  const [folderLoading, setFolderLoading] = useState(false);
  const [folderError, setFolderError] = useState(null);

  // Load collections from collectionsService (Firestore-backed)
  useEffect(() => {
    if (!authInitialized) return undefined;
    let cancelled = false;
    const load = async () => {
      if (!user?.uid) { setLoading(false); return; }
      setLoading(true);
      setLoadError(null);
      try {
        const { getCollectionsService } = await import('../services/collectionsService.js');
        const collectionsService = getCollectionsService();
        const res = await raceWithTimeout(
          collectionsService.getCollections(user?.uid, { cacheFirst: false }),
          10000,
          { timeoutError: 'Loading collections timed out.' }
        );
        if (cancelled) return;
        if (res && res.success === false) throw new Error(res.error || 'Could not load collections.');
        const mapped = (res.collections || []).map((c) => ({
          id: c.id,
          title: c.name || c.title || 'Untitled',
          description: c.description || '',
          itemCount: unknownNumber(c.itemCount),
          cover: c.coverUrl || null,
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
  }, [user?.uid, authInitialized, reloadNonce]);

  // Create Collection ( persists via collectionsService)
  const handleCreateCollection = async (e) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      toast.error('Please enter a collection title');
      return;
    }
    try {
      const { getCollectionsService } = await import('../services/collectionsService.js');
      const collectionsService = getCollectionsService();
      const res = await collectionsService.createCollection(user?.uid, {
        name: newTitle.trim(),
        description: newDesc.trim() || 'Custom curated collection',
      });
      if (!res.success) throw new Error(res.error || 'Failed to create');
      toast.success(`Created collection "${newTitle.trim()}"`);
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
          cover: c.coverUrl || null,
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
      const { getCollectionsService } = await import('../services/collectionsService.js');
      const collectionsService = getCollectionsService();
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
      const { getCollectionsService } = await import('../services/collectionsService.js');
      const collectionsService = getCollectionsService();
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
      const { getCollectionsService } = await import('../services/collectionsService.js');
      const collectionsService = getCollectionsService();
      await collectionsService.deleteCollection(user?.uid, id);
      setCollections((prev) => prev.filter((c) => c.id !== id));
      toast.success(`Deleted folder "${title}"`);
    } catch (err) {
      __log.error(err);
      toast.error(err.message || 'Failed to delete collection');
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
      {/* Main Grid */}
      <main className="max-w-5xl mx-auto px-4 pt-3">
        {/* In-page toolbar (TopAppBar handles main app title and back navigation) */}
        <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <FolderOpen className="w-5 h-5 text-arvdoul-purple" />
              <span className="font-bold text-sm text-arv-ink dark:text-arv-ink">Collections Folders</span>
            </div>
            <p className={cn("text-xs mt-0.5", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
              Organize your saved posts, sparks and creative audio presets into personal folders.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="flex items-center gap-1.5 px-4 min-h-[44px] rounded-xl font-bold text-xs text-onmedia hover:opacity-95 shadow-md cursor-pointer active:scale-95 transition-all"
            style={{ background: BRAND_GRADIENT }}
          >
            <Plus className="w-4 h-4" />
            <span>New Folder</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
          {/* Create New Folder Card */}
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className={cn(
              "group aspect-[4/3] rounded-3xl border-2 border-dashed flex flex-col items-center justify-center p-6 text-center transition-all cursor-pointer",
              isDark ? "border-white/15 bg-white/[0.02] hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_5%,transparent)]" : "border-arv-line bg-white hover:border-[var(--arv-brand-violet)] hover:bg-[var(--arv-surface-selected)]"
            )}
          >
            <div className="w-12 h-12 rounded-2xl bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] flex items-center justify-center text-[var(--arv-brand-violet)] mb-3 group-hover:scale-110 transition-transform">
              <FolderPlus className="w-6 h-6" />
            </div>
            <h3 className="font-bold text-sm">Create New Folder</h3>
            <p className={cn("text-xs mt-1", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>Group assets by theme</p>
          </button>

          {/* Loading skeletons — the empty grid below would otherwise read as
              "you have no collections" before the first read resolves. */}
          {loading && [0, 1, 2].map((i) => (
            <div
              key={`sk-${i}`}
              aria-hidden="true"
              className={cn(
                "relative aspect-[4/3] rounded-3xl border overflow-hidden p-5 flex flex-col justify-end gap-3 animate-pulse",
                isDark ? "bg-white/[0.04] border-white/10" : "bg-white border-arv-line"
              )}
            >
              <div className={cn("h-7 w-24 rounded-full", isDark ? "bg-white/10" : "bg-arv-surface-secondary")} />
              <div className={cn("h-14 w-14 rounded-2xl", isDark ? "bg-white/[0.07]" : "bg-arv-surface-inset")} />
              <div className={cn("h-4 w-2/3 rounded-lg", isDark ? "bg-white/10" : "bg-arv-surface-secondary")} />
              <div className={cn("h-3 w-1/2 rounded-lg", isDark ? "bg-white/[0.07]" : "bg-arv-surface-inset")} />
              <div className={cn("absolute top-4 right-4 h-6 w-16 rounded-full", isDark ? "bg-white/[0.07]" : "bg-arv-surface-inset")} />
            </div>
          ))}

          {/* Collection Cards */}
          {!loading && collections.map((c) => (
            <div
              key={c.id}
              role="button"
              tabIndex={0}
              onClick={() => openCollection(c)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openCollection(c);
                }
              }}
              className={cn(
                "group relative aspect-[4/3] rounded-3xl overflow-hidden cursor-pointer border transition-all duration-300 shadow-lg flex flex-col justify-end p-5 focus:outline-none focus:ring-2 focus:ring-arvdoul-purple",
                isDark ? "bg-arv-surface-raised border-white/10" : "bg-white border-arv-line"
              )}
            >
              {/* Cover Background — a folder without art gets the brand wash,
                  never another surface's default avatar. */}
              {c.cover ? (
                <LazyImage
                  src={c.cover}
                  alt={c.title}
                  className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="absolute inset-0 flex items-center justify-center"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <FolderOpen className="w-16 h-16 text-[color-mix(in_srgb,var(--arv-text-on-media)_25%,transparent)] group-hover:scale-105 transition-transform duration-500" />
                </div>
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-black/10" />

              {/* Badges Top Bar */}
              <div className="absolute top-3 left-3 right-3 flex items-center justify-between z-10">
                <span
                  className={cn(
                    "flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold text-onmedia border border-white/10",
                    blurEnabled ? "bg-black/60 backdrop-blur" : "bg-black/80"
                  )}
                  title="Folders are private to your account."
                >
                  <Lock className="w-3 h-3 text-[var(--arv-warning)]" />
                  <span>Only you</span>
                </span>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteCollection(c.id, c.title);
                  }}
                  aria-label={`Delete folder ${c.title}`}
                  className={cn(
                    "min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-arv-ink-muted hover:text-[var(--arv-error)] transition-colors cursor-pointer",
                    blurEnabled ? "bg-black/60 backdrop-blur" : "bg-black/80"
                  )}
                  title="Delete Folder"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              {/* Content Bottom */}
              <div className="relative z-10 text-onmedia space-y-1">
                <div className="flex items-center gap-2">
                  <Folder className="w-4 h-4 text-[var(--arv-brand-violet)]" />
                  <h3 className="font-bold text-base leading-tight truncate">{c.title}</h3>
                </div>
                <p className="text-xs text-arv-ink-muted line-clamp-1">{c.description}</p>
                <div className="flex items-center justify-between text-[11px] text-arv-ink-muted pt-1 font-semibold">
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
              initial={motionEnabled ? { opacity: 0, y: 24 } : false}
              animate={{ opacity: 1, y: 0 }}
              exit={motionEnabled ? { opacity: 0, y: 24 } : undefined}
              className={cn(
                'mt-6 rounded-3xl border p-4',
                isDark ? 'bg-arv-surface-raised border-white/10' : 'bg-white border-arv-line shadow-sm'
              )}
              role="region"
              aria-label={`Contents of ${openFolder.title}`}
            >
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-bold text-sm flex items-center gap-2">
                  <Folder className="w-4 h-4 text-arvdoul-purple" />
                  {openFolder.title}
                </h2>
                <button
                  type="button"
                  onClick={() => setOpenFolder(null)}
                  aria-label="Close folder"
                  className={cn(
                    "min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center cursor-pointer",
                    isDark ? "hover:bg-white/10" : "hover:bg-[var(--arv-surface-hover)]"
                  )}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {folderLoading && (
                <p className={cn("text-xs", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>Loading folder contents…</p>
              )}
              {!folderLoading && folderError && (
                <p className="text-xs text-[var(--arv-error)]">{folderError}</p>
              )}
              {!folderLoading && !folderError && folderItems.length === 0 && (
                <p className={cn("text-xs", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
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
                        isDark ? 'bg-white/[0.04]' : 'bg-arv-canvas-elevated'
                      )}
                    >
                      <span className="flex-1 min-w-0 truncate text-xs font-medium">{label}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(item)}
                        aria-label={`Remove ${label} from ${openFolder.title}`}
                        className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-arv-ink-muted hover:text-[var(--arv-error)] cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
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
      </main>

      {/* Create Modal */}
      <AnimatePresence>
        {showCreateModal && (
          <div
            onClick={() => setShowCreateModal(false)}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 arv-media-overlay"
          >
            <motion.div
              initial={motionEnabled ? { scale: 0.94, opacity: 0 } : false}
              animate={{ scale: 1, opacity: 1 }}
              exit={motionEnabled ? { scale: 0.94, opacity: 0 } : undefined}
              onClick={(e) => e.stopPropagation()}
              ref={createDialog.dialogRef}
              onKeyDown={createDialog.handleKeyDown}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-label="Create Collection Folder"
              className={cn(
                "arv-glass-f w-full max-w-md p-6 rounded-3xl space-y-4",
                isDark ? "text-onmedia" : "text-arv-ink"
              )}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-lg">
                  <FolderPlus className="w-5 h-5 text-arvdoul-purple" />
                  <span>Create Collection Folder</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  aria-label="Close modal"
                  className={cn(
                    "min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center cursor-pointer",
                    isDark ? "hover:bg-white/10 text-arv-ink-muted" : "hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary"
                  )}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleCreateCollection} className="space-y-4">
                <div>
                  <label className={cn("block text-xs font-bold uppercase tracking-wider mb-1.5", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                    Folder Name
                  </label>
                  <input
                    aria-label="Folder name"
                    type="text"
                    required
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="e.g. Inspiration, Audio Loops"
                    className={cn(
                      "w-full min-h-[44px] px-4 py-2.5 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-arvdoul-purple",
                      isDark ? "bg-white/5 border-white/10 text-onmedia" : "bg-white border-arv-line text-arv-ink"
                    )}
                  />
                </div>

                <div>
                  <label className={cn("block text-xs font-bold uppercase tracking-wider mb-1.5", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                    Description (Optional)
                  </label>
                  <input
                    aria-label="Folder description"
                    type="text"
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                    placeholder="Short summary of folder contents..."
                    className={cn(
                      "w-full min-h-[44px] px-4 py-2.5 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-arvdoul-purple",
                      isDark ? "bg-white/5 border-white/10 text-onmedia" : "bg-white border-arv-line text-arv-ink"
                    )}
                  />
                </div>

                <div className={cn(
                  "flex items-center gap-2.5 p-3 rounded-2xl border",
                  isDark ? "bg-white/5 border-white/10" : "bg-arv-canvas-elevated border-arv-line"
                )}>
                  <Lock className="w-4 h-4 text-[var(--arv-warning)] shrink-0" />
                  <div>
                    <p className="text-xs font-bold">Private to your account</p>
                    <p className={cn("text-[11px]", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                      Folders are stored in your account. Nothing here is published to other users.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(false)}
                    className={cn(
                      "flex-1 min-h-[44px] py-2.5 rounded-xl font-bold text-xs transition-all cursor-pointer",
                      isDark ? "bg-white/10 text-arv-ink-muted hover:bg-white/20" : "bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-pressed)]"
                    )}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="flex-1 min-h-[44px] py-2.5 rounded-xl font-bold text-xs text-onmedia hover:opacity-95 shadow-md cursor-pointer"
                    style={{ background: BRAND_GRADIENT }}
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
