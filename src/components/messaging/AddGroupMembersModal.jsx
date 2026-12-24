// src/components/messaging/AddGroupMembersModal.jsx

import { useState, useEffect, useMemo, useCallback } from 'react';
import { useDebounce } from 'use-debounce';
import { toast } from 'sonner';
import { Search, Check, X, Loader2, UserPlus, CheckCircle2, Users } from 'lucide-react';
import Dialog from '../UI/Dialog.jsx';
import { LazyImage } from '../Shared/LazyImage.jsx';
import { getMessagingService } from '../../services/messagesService.js';
import userService from '../../services/userService.js';
import { getSocialGraphService } from '../../services/socialGraphService.js';
import { readWarmConnections, readWarmConversations } from '../../utils/localContentCache.js';
import { getSafeAvatarUrl } from '../../utils/avatarUtils.js';
import { pickDisplayName } from '../../services/profileReadModel.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { cn } from '../../lib/utils.js';

function normalizeCandidate(raw, selfUid, source = 'directory') {
  if (!raw || typeof raw !== 'object') return null;
  const uid = raw.uid || raw.id || raw.peerId;
  if (!uid || uid === selfUid) return null;
  const displayName = pickDisplayName([raw.displayName, raw.name, raw.username], {
    fallback: `user ${String(uid).slice(0, 6)}`,
  });
  return {
    uid,
    id: uid,
    displayName,
    username: raw.username || raw.handle || null,
    photoURL: getSafeAvatarUrl(raw.photoURL || raw.avatar, displayName, uid),
    isVerified: Boolean(raw.isVerified || raw.verified),
    source,
  };
}

export default function AddGroupMembersModal({
  isOpen,
  onClose,
  conversationId,
  currentUserId,
  existingMemberIds = [],
  onMembersAdded,
}) {
  const { isDark } = useTheme();
  const { tier } = useAdaptiveMaterial();

  const existingSet = useMemo(
    () => new Set((Array.isArray(existingMemberIds) ? existingMemberIds : []).filter(Boolean)),
    [existingMemberIds]
  );

  const [query, setQuery] = useState('');
  const [debouncedQuery] = useDebounce(query, 260);
  const [directory, setDirectory] = useState([]);
  const [loadingDirectory, setLoadingDirectory] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [presenceMap, setPresenceMap] = useState(() => new Map());
  const [selectedUsers, setSelectedUsers] = useState([]);
  const [submitting, setSubmitting] = useState(false);

  // Reset transient state when opened
  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setSearchResults([]);
    setSearchError(null);
    setSelectedUsers([]);
  }, [isOpen]);

  // Preload Friends + Recent direct contacts + Following/Suggestions
  useEffect(() => {
    if (!isOpen || !currentUserId) return undefined;
    let cancelled = false;

    const dedup = new Map();
    const pushList = (items, source) => {
      (Array.isArray(items) ? items : []).forEach((item) => {
        const norm = normalizeCandidate(item, currentUserId, source);
        if (norm && !dedup.has(norm.uid)) {
          dedup.set(norm.uid, norm);
        }
      });
    };

    const warmConns = readWarmConnections(currentUserId, currentUserId);
    if (Array.isArray(warmConns?.friends)) {
      pushList(warmConns.friends, 'friend');
    }
    const warmConvs = readWarmConversations(currentUserId);
    if (Array.isArray(warmConvs?.conversations)) {
      pushList(
        warmConvs.conversations
          .filter((c) => !c.isAd && c.type === 'direct' && c.peerId && c.peerId !== currentUserId)
          .slice(0, 12)
          .map((c) => ({
            uid: c.peerId,
            displayName: c.name,
            photoURL: c.avatar || c.photoURL,
            isVerified: c.verified,
          })),
        'recent'
      );
    }
    if (dedup.size > 0) {
      setDirectory(Array.from(dedup.values()));
    }

    const loadDirectory = async () => {
      if (dedup.size === 0) setLoadingDirectory(true);
      try {
        const [friendsRes, followingRes, suggRes] = await Promise.allSettled([
          userService.getFriends(currentUserId, { limit: 40 }),
          typeof userService.getFollowing === 'function'
            ? userService.getFollowing(currentUserId, { viewerId: currentUserId, limit: 30 })
            : Promise.resolve(null),
          typeof userService.getSuggestions === 'function'
            ? userService.getSuggestions(currentUserId, 20)
            : Promise.resolve(null),
        ]);
        if (cancelled) return;

        if (friendsRes.status === 'fulfilled' && friendsRes.value?.friends) {
          pushList(friendsRes.value.friends, 'friend');
        }
        if (followingRes.status === 'fulfilled') {
          const fl = followingRes.value?.following || followingRes.value?.friends || [];
          pushList(fl, 'following');
        }
        if (suggRes.status === 'fulfilled') {
          const sl = suggRes.value?.suggestions || (Array.isArray(suggRes.value) ? suggRes.value : []);
          pushList(sl, 'suggested');
        }

        const list = Array.from(dedup.values());
        setDirectory(list);

        const ids = list.map((u) => u.uid).slice(0, 45);
        if (ids.length > 0) {
          const pMap = await getSocialGraphService().getPresenceMap(ids).catch(() => null);
          if (!cancelled && pMap instanceof Map) {
            setPresenceMap(pMap);
          }
        }
      } finally {
        if (!cancelled) setLoadingDirectory(false);
      }
    };

    loadDirectory();
    return () => {
      cancelled = true;
    };
  }, [isOpen, currentUserId]);

  // Debounced server search
  useEffect(() => {
    if (!isOpen) return undefined;
    const trimmed = debouncedQuery.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      setSearchError(null);
      setSearching(false);
      return undefined;
    }

    let cancelled = false;
    setSearching(true);
    setSearchError(null);

    userService
      .searchUsers(trimmed, { limit: 20 })
      .then((res) => {
        if (cancelled) return;
        const normalized = (res?.users || [])
          .map((u) => normalizeCandidate(u, currentUserId, 'search'))
          .filter(Boolean);
        setSearchResults(normalized);
      })
      .catch((err) => {
        if (cancelled) return;
        setSearchError(err?.message || 'Search failed. Try again.');
        setSearchResults([]);
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, debouncedQuery, currentUserId]);

  const visibleCandidates = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return directory;
    const localMatches = directory.filter(
      (u) =>
        u.displayName.toLowerCase().includes(trimmed) ||
        (u.username && u.username.toLowerCase().includes(trimmed))
    );
    const merged = new Map();
    localMatches.forEach((u) => merged.set(u.uid, u));
    searchResults.forEach((u) => {
      if (!merged.has(u.uid)) merged.set(u.uid, u);
    });
    return Array.from(merged.values());
  }, [directory, searchResults, query]);

  const selectedIds = useMemo(() => new Set(selectedUsers.map((u) => u.uid)), [selectedUsers]);

  const toggleSelect = useCallback(
    (candidate) => {
      if (!candidate || existingSet.has(candidate.uid)) return;
      setSelectedUsers((prev) =>
        prev.some((u) => u.uid === candidate.uid)
          ? prev.filter((u) => u.uid !== candidate.uid)
          : [...prev, candidate]
      );
    },
    [existingSet]
  );

  const handleConfirmAdd = async () => {
    if (selectedUsers.length === 0 || submitting || !conversationId || !currentUserId) return;
    setSubmitting(true);
    try {
      const svc = getMessagingService();
      const targetIds = selectedUsers.map((u) => u.uid);
      const res = await svc.addParticipants(conversationId, targetIds, currentUserId);
      const addedIds = Array.isArray(res?.addedIds) && res.addedIds.length > 0
        ? res.addedIds
        : targetIds.slice(0, res?.added || targetIds.length);
      const addedUsers = selectedUsers.filter((u) => addedIds.includes(u.uid));
      const skippedCount = Array.isArray(res?.skipped) ? res.skipped.length : 0;

      if (addedUsers.length > 0) {
        toast.success(
          skippedCount > 0
            ? `Added ${addedUsers.length} member${addedUsers.length === 1 ? '' : 's'} (${skippedCount} couldn't be added)`
            : `Added ${addedUsers.length} member${addedUsers.length === 1 ? '' : 's'} to the group`
        );
        onMembersAdded?.(addedUsers, res);
        onClose?.();
      } else {
        toast.error(res?.skipped?.[0]?.reason || 'Could not add the selected members');
      }
    } catch (err) {
      toast.error(err?.message || 'Could not add members to the group');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Add Group Members"
      size="md"
      className={cn(
        isDark ? '!bg-arv-surface-inset !border-white/10 !text-onmedia' : '!bg-white !border-arv-line !text-arv-ink'
      )}
    >
      <div className="space-y-4" data-material-tier={tier}>
        {/* Search Input */}
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 opacity-45" aria-hidden="true" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search friends, followers, or @username..."
            aria-label="Search users to add"
            className={cn(
              'w-full pl-10 pr-9 py-2.5 rounded-xl text-sm outline-none border transition-colors',
              isDark
                ? 'bg-white/5 border-white/10 text-onmedia placeholder:text-arv-ink-secondary focus:border-[var(--arv-brand-violet)]'
                : 'bg-arv-surface-inset border-arv-line text-arv-ink placeholder:text-arv-ink-muted focus:border-[var(--arv-brand-violet)]'
            )}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full opacity-60 hover:opacity-100"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Selected Chips */}
        {selectedUsers.length > 0 && (
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto py-0.5">
            {selectedUsers.map((u) => (
              <button
                key={u.uid}
                type="button"
                onClick={() => toggleSelect(u)}
                className={cn(
                  'inline-flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-full text-xs font-semibold border transition-colors',
                  isDark
                    ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_30%,transparent)]'
                    : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)] hover:bg-[var(--arv-surface-selected)]'
                )}
              >
                <LazyImage
                  src={u.photoURL}
                  alt=""
                  className="w-5 h-5 rounded-full object-cover"
                />
                <span className="max-w-[120px] truncate">{u.displayName}</span>
                <X className="w-3 h-3 opacity-70" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}

        {/* Directory & Search Results */}
        <div className="max-h-[45vh] overflow-y-auto space-y-1.5 pr-0.5">
          {(loadingDirectory || searching) && visibleCandidates.length === 0 && (
            <div className="flex items-center justify-center gap-2 py-8 text-xs opacity-70">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--arv-brand-violet)]" aria-hidden="true" />
              <span>{searching ? 'Searching Arvdoul people...' : 'Loading contacts...'}</span>
            </div>
          )}

          {!searching && searchError && (
            <div className="py-3 px-3 rounded-xl text-xs bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] border border-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]">
              {searchError}
            </div>
          )}

          {!loadingDirectory && !searching && visibleCandidates.length === 0 && !searchError && (
            <div className="py-8 text-center space-y-2 opacity-65">
              <Users className="w-8 h-8 mx-auto opacity-50" aria-hidden="true" />
              <p className="text-xs font-semibold">
                {query.trim().length > 0
                  ? 'No matching people found'
                  : 'Type a name or @username to find people to add'}
              </p>
            </div>
          )}

          {visibleCandidates.map((candidate) => {
            const alreadyInGroup = existingSet.has(candidate.uid);
            const isSelected = selectedIds.has(candidate.uid);
            const presence = presenceMap.get(candidate.uid);
            const isOnline = Boolean(presence?.online || presence?.isOnline);

            return (
              <button
                key={candidate.uid}
                type="button"
                disabled={alreadyInGroup || submitting}
                onClick={() => toggleSelect(candidate)}
                className={cn(
                  'w-full flex items-center justify-between gap-3 p-2.5 rounded-2xl border text-left transition-all',
                  alreadyInGroup
                    ? isDark
                      ? 'bg-white/[0.02] border-white/[0.05] opacity-55 cursor-default'
                      : 'bg-arv-canvas-elevated border-arv-line opacity-60 cursor-default'
                    : isSelected
                      ? isDark
                        ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_45%,transparent)]'
                        : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)]'
                      : isDark
                        ? 'bg-white/[0.03] border-white/[0.06] hover:bg-white/[0.07]'
                        : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] hover:bg-[var(--arv-surface-hover)]'
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative shrink-0">
                    <LazyImage
                      src={candidate.photoURL}
                      alt={candidate.displayName}
                      className="w-10 h-10 rounded-full object-cover"
                    />
                    {isOnline && (
                      <span
                        aria-label="Online"
                        className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-[var(--arv-success)] ring-2 ring-white dark:ring-[var(--arv-surface-inset)]"
                      />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold truncate">{candidate.displayName}</span>
                      {candidate.isVerified && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
                      )}
                    </div>
                    <p className="text-[11px] opacity-65 truncate">
                      {candidate.username ? `@${candidate.username}` : candidate.source === 'friend' ? 'Friend' : 'Arvdoul member'}
                    </p>
                  </div>
                </div>

                {alreadyInGroup ? (
                  <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_15%,transparent)] opacity-80 shrink-0">
                    In group
                  </span>
                ) : (
                  <span
                    className={cn(
                      'w-6 h-6 rounded-full flex items-center justify-center border shrink-0 transition-colors',
                      isSelected
                        ? 'text-onmedia border-transparent'
                        : isDark
                          ? 'border-white/25 bg-white/5'
                          : 'border-arv-line bg-white'
                    )}
                    style={isSelected ? { background: BRAND_GRADIENT } : undefined}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className={cn(
              'min-h-[44px] px-4 rounded-xl text-xs font-semibold transition-colors',
              isDark ? 'bg-white/10 hover:bg-white/15 text-arv-ink-muted' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
            )}
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={handleConfirmAdd}
            disabled={selectedUsers.length === 0 || submitting}
            style={selectedUsers.length > 0 ? { background: BRAND_GRADIENT } : undefined}
            className={cn(
              'min-h-[44px] px-5 rounded-xl text-xs font-bold flex items-center gap-2 transition-all disabled:opacity-45',
              selectedUsers.length > 0
                ? 'text-onmedia shadow-sm hover:brightness-105'
                : isDark
                  ? 'bg-white/10 text-arv-ink-muted'
                  : 'bg-arv-surface-secondary text-arv-ink-secondary'
            )}
          >
            {submitting ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <UserPlus className="w-4 h-4" aria-hidden="true" />
            )}
            <span>
              {submitting
                ? 'Adding...'
                : selectedUsers.length > 0
                  ? `Add ${selectedUsers.length} Member${selectedUsers.length === 1 ? '' : 's'}`
                  : 'Select members'}
            </span>
          </button>
        </div>
      </div>
    </Dialog>
  );
}
