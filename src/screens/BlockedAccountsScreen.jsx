// src/screens/BlockedAccountsScreen.jsx
//
// Management surface for the safety graph. `blockUser`/`muteUser`/
// `restrictUser` were writable from profile menus, but nothing let a user
// REVIEW or REVERSE a block/mute — a permanent, one-way action. This screen
// lists the viewer's own blocked / muted / restricted edges (all party-readable
// per firestore.rules) and lets them be lifted.
//
// Every list read goes through socialGraphService.listConnections (bounded,
// index-backed, cursor-paged) via userService.get*Users — no ad-hoc graph scan.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldOff, VolumeX, EyeOff, Loader2, ChevronLeft, RefreshCw, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import userService from '../services/userService';
import { getSafeAvatarUrl } from '../utils/avatarUtils';
import { pickHandle, deriveHandle, resolveActorName } from '../services/profileReadModel.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import EmptyState from '../design-system/EmptyState.jsx';
import ErrorState from '../design-system/ErrorState.jsx';
import { Skeleton } from '../components/UI/Skeleton.jsx';
import { cn } from '../lib/utils';
import { LazyImage } from '../components/Shared/LazyImage';

const TABS = [
  { id: 'blocked', label: 'Blocked', icon: ShieldOff, empty: 'You have not blocked anyone.' },
  { id: 'muted', label: 'Muted', icon: VolumeX, empty: 'You have not muted anyone.' },
  { id: 'restricted', label: 'Restricted', icon: EyeOff, empty: 'You have not restricted anyone.' },
];

const FETCHERS = {
  blocked: { list: 'getBlockedUsers', key: 'blockedUsers', remove: 'unblockUser', verb: 'unblocked', action: 'unblock' },
  muted: { list: 'getMutedUsers', key: 'mutedUsers', remove: 'unmuteUser', verb: 'unmuted', action: 'unmute' },
  restricted: { list: 'getRestrictedUsers', key: 'restrictedUsers', remove: 'unrestrictUser', verb: 'unrestricted', action: 'unrestrict' },
};

const PAGE_LIMIT = 40;

export default function BlockedAccountsScreen() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { theme, isDark: resolvedIsDark } = useTheme();
  const isDark = typeof resolvedIsDark === 'boolean' ? resolvedIsDark : theme !== 'light';
  const uid = user?.uid;

  const [activeTab, setActiveTab] = useState('blocked');
  const [searchQuery, setSearchQuery] = useState('');
  const [state, setState] = useState({
    loading: true,
    loadingMore: false,
    error: null,
    items: [],
    hasMore: false,
    nextCursor: null,
  });
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async (tab, { cursor = null, append = false } = {}) => {
    if (!uid) return;
    const { list, key } = FETCHERS[tab];
    setState((s) => ({
      ...s,
      loading: !append,
      loadingMore: append,
      error: append ? s.error : null,
    }));
    try {
      const res = await userService[list](uid, { limit: PAGE_LIMIT, startAfter: cursor });
      if (res?.success === false) {
        setState((s) => ({
          ...s,
          loading: false,
          loadingMore: false,
          error: res.error || 'Could not load this list.',
          items: append ? s.items : [],
        }));
        return;
      }
      const incoming = Array.isArray(res?.[key]) ? res[key] : [];
      setState((s) => {
        const merged = append ? [...s.items] : [];
        const seen = new Set(merged.map((it) => it.id || it.uid));
        for (const row of incoming) {
          const id = row?.id || row?.uid;
          if (id && !seen.has(id)) {
            seen.add(id);
            merged.push(row);
          }
        }
        return {
          loading: false,
          loadingMore: false,
          error: null,
          items: merged,
          hasMore: Boolean(res?.hasMore && res?.nextCursor),
          nextCursor: res?.nextCursor || null,
        };
      });
    } catch (err) {
      setState((s) => ({
        ...s,
        loading: false,
        loadingMore: false,
        error: err?.message || 'Could not load this list.',
        items: append ? s.items : [],
      }));
    }
  }, [uid]);

  useEffect(() => {
    setSearchQuery('');
    load(activeTab);
  }, [activeTab, load]);

  useEffect(() => {
    if (typeof window === 'undefined' || !uid) return undefined;
    const onSafetyChanged = (e) => {
      const detail = e?.detail || {};
      if (detail.actorId && detail.actorId !== uid) return;
      const targetId = detail.targetId;
      if (!targetId) return;
      if (detail.action === 'unblock' && activeTab === 'blocked') {
        setState((s) => ({ ...s, items: s.items.filter((i) => (i.id || i.uid) !== targetId) }));
      } else if (detail.action === 'unmute' && activeTab === 'muted') {
        setState((s) => ({ ...s, items: s.items.filter((i) => (i.id || i.uid) !== targetId) }));
      } else if ((detail.action === 'block' && activeTab === 'blocked') || (detail.action === 'mute' && activeTab === 'muted')) {
        load(activeTab);
      }
    };
    window.addEventListener('arvdoul:author_hidden', onSafetyChanged);
    return () => window.removeEventListener('arvdoul:author_hidden', onSafetyChanged);
  }, [activeTab, load, uid]);

  const handleLift = async (item) => {
    const { remove, verb } = FETCHERS[activeTab];
    const targetId = item.id || item.uid;
    if (!targetId) return;
    setBusyId(targetId);
    try {
      const res = await userService[remove](uid, targetId);
      if (res?.success === false) throw new Error(res.error || 'Action failed');
      setState((s) => ({ ...s, items: s.items.filter((i) => (i.id || i.uid) !== targetId) }));
      toast.success(`Account ${verb}.`);
    } catch (err) {
      toast.error(err?.message || 'Could not update this account.');
      load(activeTab);
    } finally {
      setBusyId(null);
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return state.items;
    return state.items.filter((item) => {
      const id = item.id || item.uid || '';
      const name = resolveActorName([item.displayName, item.name], id).toLowerCase();
      const handle = (pickHandle([item.username]) || deriveHandle(name) || '').toLowerCase();
      return name.includes(q) || handle.includes(q);
    });
  }, [searchQuery, state.items]);

  const card = isDark ? 'bg-white/[0.03] border-white/10' : 'bg-white border-gray-200';
  const text = isDark ? 'text-white' : 'text-gray-900';
  const muted = isDark ? 'text-gray-400' : 'text-gray-500';
  const activeTabMeta = TABS.find((t) => t.id === activeTab);

  return (
    <div className={cn('min-h-screen pb-24', isDark ? 'bg-[#03071B]' : 'bg-[#F6F8FC]')}>
      <header
        className={cn(
          'sticky top-0 z-10 backdrop-blur-xl border-b px-4 py-3 flex items-center gap-3',
          isDark ? 'bg-[#03071B]/85 border-white/10' : 'bg-white/85 border-gray-200'
        )}
      >
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Go back"
          className={cn('min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full transition', isDark ? 'hover:bg-white/10' : 'hover:bg-black/5', text)}
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <h1 className={cn('text-lg font-bold flex-1', text)}>Blocked &amp; muted accounts</h1>
      </header>

      <div className="max-w-2xl mx-auto px-4 pt-4">
        <p className={cn('text-sm mb-4', muted)}>
          Manage the accounts you have blocked, muted, or restricted. Lifting a block restores
          normal visibility for both accounts.
        </p>

        <div role="tablist" aria-label="Safety lists" className="flex gap-2 mb-4">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={isActive}
                onClick={() => setActiveTab(tab.id)}
                style={isActive ? { background: BRAND_GRADIENT } : undefined}
                className={cn(
                  'flex-1 min-h-[44px] flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-sm font-semibold border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                  isActive
                    ? 'text-white border-transparent shadow-sm'
                    : cn(isDark ? 'bg-white/5 border-white/10 hover:bg-white/10' : 'bg-white border-gray-200 hover:bg-gray-50', text)
                )}
              >
                <Icon className="w-4 h-4" aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {!state.loading && !state.error && state.items.length > 0 && (
          <div className="relative mb-4">
            <Search className={cn('w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none', muted)} aria-hidden="true" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Filter ${activeTab} accounts`}
              aria-label={`Filter ${activeTab} accounts`}
              className={cn(
                'w-full min-h-[44px] pl-10 pr-10 rounded-xl border text-sm transition focus:outline-none focus:ring-2 focus:ring-arvdoul-purple-500',
                isDark
                  ? 'bg-white/[0.04] border-white/10 text-white placeholder-gray-500'
                  : 'bg-white border-gray-200 text-gray-900 placeholder-gray-400'
              )}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear filter"
                className={cn('absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg', muted)}
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        )}

        <div className={cn('rounded-2xl border p-4', card)}>
          {state.loading ? (
            <div className="space-y-3" aria-busy="true" aria-label="Loading accounts">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="w-12 h-12 rounded-xl" />
                  <div className="flex-1 space-y-2">
                    <Skeleton height={12} width="40%" />
                    <Skeleton height={10} width="25%" />
                  </div>
                </div>
              ))}
            </div>
          ) : state.error ? (
            <ErrorState
              title="Could not load this list"
              message={state.error}
              onRetry={() => load(activeTab)}
            />
          ) : state.items.length === 0 ? (
            <EmptyState
              icon={activeTabMeta.icon}
              title={activeTabMeta.empty}
              description="Accounts you act on from a profile will appear here."
            />
          ) : filteredItems.length === 0 ? (
            <EmptyState
              icon={Search}
              title="No matching accounts"
              description={`No ${activeTab} account matches "${searchQuery.trim()}".`}
            />
          ) : (
            <>
              <ul className="space-y-2.5">
                {filteredItems.map((item) => {
                  const id = item.id || item.uid;
                  const name = resolveActorName([item.displayName, item.name], id);
                  const handle = pickHandle([item.username]) || deriveHandle(name);
                  const avatar = getSafeAvatarUrl(item.photoURL, name, id);
                  const busy = busyId === id;
                  return (
                    <li key={id} className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => navigate(`/profile/${id}`)}
                        className="flex items-center gap-3 min-w-0 flex-1 text-left min-h-[44px]"
                      >
                        <LazyImage
                          src={avatar}
                          alt=""
                          className="w-12 h-12 rounded-xl object-cover border border-white/10 shrink-0"
                          onError={(e) => { e.target.src = getSafeAvatarUrl(null, name, id); }}
                        />
                        <div className="min-w-0">
                          <p className={cn('text-sm font-bold truncate', text)}>{name}</p>
                          {handle && <p className={cn('text-xs font-mono truncate', muted)}>@{handle}</p>}
                        </div>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleLift(item)}
                        className={cn(
                          'shrink-0 min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                          isDark ? 'border-white/20 hover:bg-white/10 text-white' : 'border-gray-300 hover:bg-gray-100 text-gray-800'
                        )}
                      >
                        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                        {activeTab === 'blocked' ? 'Unblock' : activeTab === 'muted' ? 'Unmute' : 'Unrestrict'}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {state.hasMore && state.nextCursor && !searchQuery.trim() && (
                <div className="pt-4 mt-4 border-t border-white/10 flex justify-center">
                  <button
                    type="button"
                    disabled={state.loadingMore}
                    onClick={() => load(activeTab, { cursor: state.nextCursor, append: true })}
                    className={cn(
                      'min-h-[44px] inline-flex items-center gap-2 rounded-xl border px-5 py-2 text-xs font-bold transition disabled:opacity-50',
                      isDark ? 'border-white/15 bg-white/5 hover:bg-white/10 text-white' : 'border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-800'
                    )}
                  >
                    {state.loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Load more
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
