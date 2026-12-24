// src/components/vibes/studio/VibeAudienceModal.jsx
//
// Audience & Close Circle picker modal supporting all 6 Part 1 audiences:
//   - public
//   - followers
//   - connections (mutual follow)
//   - close_circle (with inline Close Circle member CRUD)
//   - selected (with live user search picker)
//   - private (Only Me)

import { logger as __log } from '../../../utils/Logger.js';
import { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Globe, Users, UserCheck, Star, UserPlus, Lock, Search, X, Check, Loader2, Trash2, SlidersHorizontal
} from 'lucide-react';
import { cn } from '../../../lib/utils';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';
import { VIBE_AUDIENCES, VIBE_AUDIENCE_OPTIONS } from '../../../config/vibeContracts.js';
import { getStoryService } from '../../../services/storyService';
import { useDialogA11y } from '../../../hooks/useDialogA11y.js';
import { getSafeAvatarUrl } from '../../../utils/avatarUtils';
import { resolveActorName } from '../../../services/profileReadModel.js';
import { LazyImage } from '../../Shared/LazyImage';

const AUDIENCE_ICONS = {
  [VIBE_AUDIENCES.PUBLIC]: Globe,
  [VIBE_AUDIENCES.FOLLOWERS]: Users,
  [VIBE_AUDIENCES.CONNECTIONS]: UserCheck,
  [VIBE_AUDIENCES.CLOSE_CIRCLE]: Star,
  [VIBE_AUDIENCES.SELECTED]: UserPlus,
  [VIBE_AUDIENCES.PRIVATE]: Lock,
};

export default function VibeAudienceModal({
  open,
  isDark,
  userId,
  audience,
  selectedUsers = [],
  onSelectAudience,
  onChangeSelectedUsers,
  interactionControls = [],
  policyOptions = [],
  initialTab = 'audience',
  onClose,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const { dialogRef, handleKeyDown } = useDialogA11y({ open, onClose });
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(null);

  const [closeCircleMembers, setCloseCircleMembers] = useState([]);
  const [circleLoading, setCircleLoading] = useState(false);
  const [circleBusyId, setCircleBusyId] = useState(null);
  const [circleError, setCircleError] = useState(null);
  const [managingCircle, setManagingCircle] = useState(false);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab === 'interactions' && interactionControls.length > 0 ? 'interactions' : 'audience');
    }
  }, [open, initialTab, interactionControls.length]);

  const loadCloseCircle = useCallback(async () => {
    if (!userId) return;
    setCircleLoading(true);
    setCircleError(null);
    try {
      const res = await getStoryService().getCloseCircle(userId);
      const ids = Array.isArray(res) ? res : (res?.memberIds || []);
      if (ids.length === 0) {
        setCloseCircleMembers([]);
        return;
      }
      if (Array.isArray(res?.members) && res.members.length > 0) {
        setCloseCircleMembers(
          res.members.map((p) => {
            const id = p.id || p.uid;
            const name = resolveActorName([p.displayName, p.name, p.username], id);
            return {
              id,
              name,
              username: p.username || '',
              avatar: getSafeAvatarUrl(p.photoURL, name, id),
            };
          })
        );
        return;
      }
      const { getSocialGraphService } = await import('../../../services/socialGraphService.js');
      const profiles = await getSocialGraphService()
        .hydrateProfiles(ids, { viewerId: userId })
        .catch(() => []);
      const byId = new Map(profiles.map((p) => [p.id, p]));
      setCloseCircleMembers(
        ids.map((id) => {
          const p = byId.get(id) || {};
          const name = resolveActorName([p.displayName, p.name, p.username], id);
          return {
            id,
            name,
            username: p.username || '',
            avatar: getSafeAvatarUrl(p.photoURL, name, id),
          };
        })
      );
    } catch (err) {
      __log.warn('[VibeAudienceModal] failed loading Close Circle:', err?.message || err);
      setCircleError(err?.message || 'Could not load Close Circle.');
      setCloseCircleMembers([]);
    } finally {
      setCircleLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    if (open && (audience === VIBE_AUDIENCES.CLOSE_CIRCLE || managingCircle)) {
      loadCloseCircle();
    }
  }, [open, audience, managingCircle, loadCloseCircle]);

  useEffect(() => {
    if (!open || !searchTerm.trim()) {
      setSearchResults([]);
      setSearchError(null);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const { getUserService } = await import('../../../services/userService.js');
        const res = await getUserService().searchUsers(searchTerm.trim(), 12);
        if (cancelled) return;
        const rows = (Array.isArray(res) ? res : (res?.users || []))
          .filter((u) => (u.uid || u.id) !== userId)
          .map((u) => {
            const id = u.uid || u.id;
            const name = resolveActorName([u.displayName, u.name, u.username], id);
            return {
              id,
              name,
              username: u.username || '',
              avatar: getSafeAvatarUrl(u.photoURL, name, id),
            };
          });
        setSearchResults(rows);
      } catch (err) {
        __log.warn('[VibeAudienceModal] user search failed:', err?.message || err);
        if (!cancelled) {
          setSearchError(err?.message || 'Could not search users right now.');
          setSearchResults([]);
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, searchTerm, userId]);

  const toggleSelectedUser = (u) => {
    const exists = selectedUsers.some((item) => item.id === u.id);
    if (exists) {
      onChangeSelectedUsers(selectedUsers.filter((item) => item.id !== u.id));
    } else {
      onChangeSelectedUsers([...selectedUsers, u]);
    }
  };

  const handleAddToCloseCircle = async (u) => {
    if (!userId || !u?.id || circleBusyId) return;
    setCircleBusyId(u.id);
    setCircleError(null);
    try {
      await getStoryService().addToCloseCircle(userId, u.id);
      setCloseCircleMembers((prev) => (prev.some((m) => m.id === u.id) ? prev : [...prev, u]));
    } catch (err) {
      setCircleError(err?.message || 'Could not add member to Close Circle.');
    } finally {
      setCircleBusyId(null);
    }
  };

  const handleRemoveFromCloseCircle = async (memberId) => {
    if (!userId || !memberId || circleBusyId) return;
    setCircleBusyId(memberId);
    setCircleError(null);
    try {
      await getStoryService().removeFromCloseCircle(userId, memberId);
      setCloseCircleMembers((prev) => prev.filter((m) => m.id !== memberId));
    } catch (err) {
      setCircleError(err?.message || 'Could not remove member from Close Circle.');
    } finally {
      setCircleBusyId(null);
    }
  };

  const showUserPicker =
    audience === VIBE_AUDIENCES.SELECTED ||
    (audience === VIBE_AUDIENCES.CLOSE_CIRCLE && managingCircle);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 arv-media-overlay flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={onClose}
        >
          <motion.div
            ref={dialogRef}
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 24, opacity: 0 }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleKeyDown}
            role="dialog"
            aria-modal="true"
            aria-label="Choose Vibe audience"
            tabIndex={-1}
            className={cn(
              'w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 border shadow-2xl max-h-[85vh] flex flex-col backdrop-blur',
              isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-inset)_95%,transparent)] border-white/15 text-onmedia' : 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] border-arv-line text-arv-ink'
            )}
          >
            <div className={cn(
              'flex items-center justify-between pb-3 border-b',
              isDark ? 'border-white/10' : 'border-arv-line'
            )}>
              <div>
                <h3 className="text-base font-bold">
                  {activeTab === 'interactions' ? 'Vibe Interactions' : 'Who can view this Vibe?'}
                </h3>
                <p className={cn('text-xs', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                  {activeTab === 'interactions'
                    ? 'Control who can reply, react, share, or send gifts.'
                    : 'Enforced server-side for feeds, profiles, and direct views.'}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close audience picker"
                className={cn(
                  'w-11 h-11 rounded-full flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'hover:bg-white/10 text-arv-ink-muted' : 'hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_70%,transparent)] text-arv-ink'
                )}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {interactionControls.length > 0 && policyOptions.length > 0 && (
              <div
                role="tablist"
                aria-label="Vibe privacy sections"
                className={cn(
                  'mt-3 p-1 rounded-2xl border grid grid-cols-2 gap-1',
                  isDark ? 'bg-white/[0.04] border-white/10' : 'bg-white border-arv-line'
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'audience'}
                  onClick={() => setActiveTab('audience')}
                  className={cn(
                    'min-h-[44px] rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    activeTab === 'audience'
                      ? 'text-onmedia shadow-sm'
                      : isDark
                        ? 'text-arv-ink-muted hover:bg-white/[0.06]'
                        : 'text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                  )}
                  style={activeTab === 'audience' ? { background: BRAND_GRADIENT } : undefined}
                >
                  <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Audience</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'interactions'}
                  onClick={() => setActiveTab('interactions')}
                  className={cn(
                    'min-h-[44px] rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    activeTab === 'interactions'
                      ? 'text-onmedia shadow-sm'
                      : isDark
                        ? 'text-arv-ink-muted hover:bg-white/[0.06]'
                        : 'text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                  )}
                  style={activeTab === 'interactions' ? { background: BRAND_GRADIENT } : undefined}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Interactions</span>
                </button>
              </div>
            )}

            <div className="overflow-y-auto py-3 space-y-2 pr-1">
              {activeTab === 'interactions' && interactionControls.length > 0 ? (
                <div className="space-y-2.5">
                  {interactionControls.map((control) => (
                    <div
                      key={control.id}
                      className={cn(
                        'p-3.5 rounded-2xl border space-y-2',
                        isDark ? 'bg-white/[0.04] border-white/10' : 'bg-white border-arv-line'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold">Who can {control.label.toLowerCase()}</span>
                        <select
                          aria-label={`Who can ${control.label.toLowerCase()}`}
                          value={control.value}
                          onChange={(event) => control.onChange(event.target.value)}
                          className={cn(
                            'min-h-[44px] rounded-xl border px-3 text-xs font-bold outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple cursor-pointer',
                            isDark
                              ? 'bg-arv-canvas border-white/15 text-onmedia'
                              : 'bg-arv-canvas border-arv-line text-arv-ink'
                          )}
                        >
                          {policyOptions.map((option) => (
                            <option key={option.id} value={option.id}>{option.label || option.shortLabel}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ))}
                  <p className={cn('text-[11px] px-1 leading-relaxed', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                    Defaults come from your Privacy Settings and can be customized per Vibe.
                  </p>
                </div>
              ) : (
                <>
              {VIBE_AUDIENCE_OPTIONS.map((opt) => {
                const Icon = AUDIENCE_ICONS[opt.id] || Globe;
                const active = audience === opt.id;
                return (
                  <button
                    type="button"
                    key={opt.id}
                    aria-pressed={active}
                    onClick={() => onSelectAudience(opt.id)}
                    className={cn(
                      'w-full min-h-[56px] flex items-center justify-between gap-3 p-3 rounded-2xl border text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      active
                        ? isDark
                          ? 'bg-white/10 border-white/40 text-onmedia'
                          : 'bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] border-[var(--arv-info)] text-arv-ink'
                        : isDark
                          ? 'bg-white/[0.03] border-white/10 text-arv-ink-muted hover:bg-white/[0.06]'
                          : 'bg-arv-canvas-elevated border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                    )}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={cn(
                          'w-9 h-9 rounded-xl flex items-center justify-center shrink-0',
                          active ? 'text-onmedia' : isDark ? 'bg-white/10 text-arv-ink-muted' : 'bg-white text-arv-ink border border-arv-line'
                        )}
                        style={active ? { background: BRAND_GRADIENT } : undefined}
                      >
                        <Icon className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-bold">{opt.label}</p>
                        <p className={cn('text-xs line-clamp-1', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                          {opt.description}
                        </p>
                      </div>
                    </div>
                    <div
                      className={cn(
                        'w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0',
                        active
                          ? 'border-[var(--arv-info)] bg-[var(--arv-info)] text-onmedia'
                          : isDark ? 'border-white/30' : 'border-arv-line'
                      )}
                    >
                      {active && <Check className="w-3 h-3" aria-hidden="true" />}
                    </div>
                  </button>
                );
              })}

              {/* Close Circle Summary / Toggle Manager */}
              {audience === VIBE_AUDIENCES.CLOSE_CIRCLE && (
                <div className={cn(
                  'mt-3 p-3 rounded-2xl border space-y-2.5',
                  isDark ? 'bg-white/[0.04] border-white/10' : 'bg-arv-canvas-elevated border-arv-line'
                )}>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold tabular-nums">
                      Close Circle ({circleLoading ? '…' : closeCircleMembers.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setManagingCircle((v) => !v)}
                      className={cn(
                        'min-h-[44px] px-2.5 rounded-xl text-xs font-bold hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        isDark ? 'text-[var(--arv-info)]' : 'text-[var(--arv-info)]'
                      )}
                    >
                      {managingCircle ? 'Done editing' : 'Edit members'}
                    </button>
                  </div>
                  {circleError && (
                    <div role="alert" className={cn('flex items-center justify-between gap-2 text-xs', isDark ? 'text-[var(--arv-error)]' : 'text-[var(--arv-error)]')}>
                      <span>{circleError}</span>
                      <button type="button" onClick={loadCloseCircle} className="min-h-[44px] px-2 underline font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
                        Retry
                      </button>
                    </div>
                  )}
                  {closeCircleMembers.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {closeCircleMembers.map((m) => (
                        <span
                          key={m.id}
                          className={cn(
                            'inline-flex items-center gap-1.5 pl-2.5 pr-1 min-h-[44px] py-1 rounded-full text-xs font-semibold',
                            isDark ? 'bg-white/10 text-onmedia' : 'bg-white border border-arv-line text-arv-ink'
                          )}
                        >
                          <LazyImage src={m.avatar} alt="" className="w-5 h-5 rounded-full object-cover" />
                          <span>{m.name}</span>
                          {managingCircle && (
                            <button
                              type="button"
                              disabled={circleBusyId === m.id}
                              onClick={() => handleRemoveFromCloseCircle(m.id)}
                              aria-label={`Remove ${m.name} from Close Circle`}
                              className="w-11 h-11 rounded-full flex items-center justify-center text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] hover:text-[var(--arv-error)] cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Selected Users Chips */}
              {audience === VIBE_AUDIENCES.SELECTED && (
                <div className={cn(
                  'mt-3 p-3 rounded-2xl border space-y-2',
                  isDark ? 'bg-white/[0.04] border-white/10' : 'bg-arv-canvas-elevated border-arv-line'
                )}>
                  <span className="text-xs font-bold block tabular-nums">
                    Selected Recipients ({selectedUsers.length})
                  </span>
                  {selectedUsers.length === 0 ? (
                    <p className={cn('text-xs', isDark ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-warning)]')}>
                      Search and pick at least one person below.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedUsers.map((u) => (
                        <button
                          type="button"
                          key={u.id}
                          onClick={() => toggleSelectedUser(u)}
                          className={cn(
                            'inline-flex items-center gap-1.5 pl-2.5 pr-3 min-h-[44px] py-1.5 rounded-full text-xs font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                            isDark ? 'bg-white/15 text-onmedia' : 'bg-white border border-arv-line text-arv-ink'
                          )}
                        >
                          <LazyImage src={u.avatar} alt="" className="w-5 h-5 rounded-full object-cover" />
                          <span>{u.name}</span>
                          <X className="w-3.5 h-3.5 opacity-70" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* User Search Input & Results */}
              {showUserPicker && (
                <div className="pt-2 space-y-2">
                  <div className={cn(
                    'flex items-center gap-2 px-3 py-2 rounded-xl border',
                    isDark ? 'bg-white/5 border-white/15' : 'bg-white border-arv-line'
                  )}>
                    <Search className="w-4 h-4 text-arv-ink-muted" aria-hidden="true" />
                    <input
                      type="text"
                      aria-label="Search users to add"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Search by name or @username…"
                      className="w-full bg-transparent text-xs outline-none placeholder:text-arv-ink-secondary"
                    />
                  </div>
                  {searchError && (
                    <p className="text-xs text-[var(--arv-error)] px-1">{searchError}</p>
                  )}
                  {searching ? (
                    <div className="flex items-center justify-center py-3 text-xs opacity-70 gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Searching…
                    </div>
                  ) : searchResults.length > 0 && (
                    <div className="space-y-1 max-h-40 overflow-y-auto">
                      {searchResults.map((u) => {
                        const isPicked = audience === VIBE_AUDIENCES.SELECTED
                          ? selectedUsers.some((s) => s.id === u.id)
                          : closeCircleMembers.some((m) => m.id === u.id);
                        return (
                            <button
                              type="button"
                              key={u.id}
                              disabled={circleBusyId === u.id}
                              onClick={() => {
                                if (audience === VIBE_AUDIENCES.SELECTED) toggleSelectedUser(u);
                                else if (isPicked) handleRemoveFromCloseCircle(u.id);
                                else handleAddToCloseCircle(u);
                              }}
                              className={cn(
                                'w-full min-h-[44px] flex items-center justify-between p-2 rounded-xl text-left text-xs transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                                isDark ? 'hover:bg-white/10' : 'hover:bg-[var(--arv-surface-hover)]'
                              )}
                            >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <LazyImage src={u.avatar} alt={u.name} className="w-8 h-8 rounded-full object-cover" />
                              <div className="min-w-0">
                                <p className="font-bold truncate">{u.name}</p>
                                {u.username && <p className="text-[11px] opacity-65 truncate">@{u.username}</p>}
                              </div>
                            </div>
                            <span className={cn(
                              'px-2.5 py-1 rounded-lg font-bold text-[11px]',
                              isPicked
                                ? 'bg-[var(--arv-info)] text-onmedia'
                                : isDark ? 'bg-white/10 text-onmedia' : 'bg-arv-surface-secondary text-arv-ink'
                            )}>
                              {isPicked ? 'Added' : 'Add'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
                </>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              className="mt-2 w-full min-h-[44px] py-3 rounded-2xl text-onmedia font-bold text-sm shadow-lg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              Confirm Audience
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
