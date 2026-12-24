// src/screens/CreatePost/sections/PublishingIdentitySection.jsx
import { logger as __log } from '../../../utils/Logger.js';
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext.jsx';
import { useCreatePostServices, useCreatePostState } from '../CreatePostContext.jsx';
import { INPUT_CLASS, SURFACE_GLASS_CLASS } from '../createPostConstants.js';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';
import { pickDisplayName, deriveHandle } from '../../../services/profileReadModel.js';
import { getCommunityService } from '../../../services/communityService.js';
import { LazyImage } from '../../../components/Shared/LazyImage.jsx';

const IDENTITY_MODES = [
  { id: 'personal', label: 'Personal Profile' },
  { id: 'creator', label: 'Creator Channel' },
  { id: 'community', label: 'Community Context' },
];

export default function PublishingIdentitySection() {
  const { user } = useAuth();
  const { state, dispatch } = useCreatePostState();
  const { searchUsers } = useCreatePostServices();
  const [collabQuery, setCollabQuery] = useState('');
  const [collabResults, setCollabResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [communities, setCommunities] = useState([]);
  const [loadingCommunities, setLoadingCommunities] = useState(false);

  const meta = state.identityMeta || {};
  const collaborators = Array.isArray(meta.collaborators) ? meta.collaborators : [];
  const authorName = pickDisplayName([user?.displayName, user?.username], { fallback: 'You' });
  const handle = deriveHandle(user?.username) || deriveHandle(user?.email) || 'citizen';

  useEffect(() => {
    if (meta.publishAs !== 'community' || !user?.uid) return undefined;
    let active = true;
    setLoadingCommunities(true);
    getCommunityService()
      .getUserCommunities(user.uid)
      .then((list) => {
        if (active) setCommunities(Array.isArray(list) ? list.filter((c) => c && !c.isDeleted) : []);
      })
      .catch((err) => {
        __log.warn('[PublishingIdentitySection] Community list unavailable:', err?.message);
      })
      .finally(() => {
        if (active) setLoadingCommunities(false);
      });
    return () => {
      active = false;
    };
  }, [meta.publishAs, user?.uid]);

  const handleSearch = async (val) => {
    setCollabQuery(val);
    const trimmed = val.trim();
    if (trimmed.length < 2) {
      setCollabResults([]);
      return;
    }
    setSearching(true);
    try {
      const users = await searchUsers(trimmed);
      setCollabResults(
        (users || []).filter(
          (u) => u?.uid !== user?.uid && !collaborators.some((c) => c.uid === u.uid)
        )
      );
    } catch (err) {
      __log.warn('[PublishingIdentitySection] Collaborator search failed:', err?.message);
      setCollabResults([]);
    } finally {
      setSearching(false);
    }
  };

  const addCollaborator = (u) => {
    const next = [
      ...collaborators,
      {
        uid: u.uid || u.id,
        displayName: u.displayName || u.name || u.username || 'Collaborator',
        username: u.username || '',
      },
    ].slice(0, 10);
    dispatch({ type: 'SET_IDENTITY_META', payload: { collaborators: next } });
    setCollabQuery('');
    setCollabResults([]);
  };

  const removeCollaborator = (uid) => {
    dispatch({
      type: 'SET_IDENTITY_META',
      payload: { collaborators: collaborators.filter((c) => c.uid !== uid) },
    });
  };

  return (
    <section
      id="composer-section-identity"
      aria-labelledby="heading-identity"
      className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-xl bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center font-bold text-xs tabular-nums">
            02
          </span>
          <div>
            <h3 id="heading-identity" className="text-sm font-semibold text-arv-ink dark:text-arv-ink">
              Publishing Identity
            </h3>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              Author context, co-authors, and destination
            </p>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3 p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
        {user?.photoURL ? (
          <LazyImage
            src={user.photoURL}
            alt={authorName}
            className="w-10 h-10 rounded-full object-cover shrink-0"
          />
        ) : (
          <div className="w-10 h-10 rounded-full bg-arvdoul-indigo/12 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_16%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center font-bold text-sm shrink-0">
            {authorName[0]?.toUpperCase() || 'U'}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-arv-ink dark:text-arv-ink truncate">{authorName}</p>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">@{handle}</p>
        </div>
      </div>

      <div>
        <span className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-2">
          Publish as
        </span>
        <div className="grid grid-cols-3 gap-2">
          {IDENTITY_MODES.map((mode) => {
            const active = (meta.publishAs || 'personal') === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => dispatch({ type: 'SET_IDENTITY_META', payload: { publishAs: mode.id } })}
                style={active ? { background: BRAND_GRADIENT } : undefined}
                className={`min-h-[44px] px-2.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                  active
                    ? 'text-onmedia border-transparent shadow-sm'
                    : 'bg-arv-canvas-elevated dark:bg-arv-surface-raised text-arv-ink dark:text-arv-ink border-arv-line dark:border-white/[0.08]'
                }`}
              >
                {mode.label}
              </button>
            );
          })}
        </div>
      </div>

      {meta.publishAs === 'community' && (
        <div className="space-y-2.5 p-3 rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_75%,transparent)] dark:bg-arv-surface-raised">
          {loadingCommunities ? (
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">Loading your joined communities...</p>
          ) : communities.length > 0 ? (
            <div>
              <label
                htmlFor="identity-community-select"
                className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-1.5"
              >
                Select Joined Community
              </label>
              <select
                id="identity-community-select"
                value={meta.communityDestinationId || ''}
                onChange={(e) =>
                  dispatch({
                    type: 'SET_IDENTITY_META',
                    payload: { communityDestinationId: e.target.value || null },
                  })
                }
                className={INPUT_CLASS}
              >
                <option value="">Choose a community...</option>
                {communities.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.title || c.id}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div>
            <label
              htmlFor="identity-community-id"
              className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-1.5"
            >
              {communities.length > 0 ? 'Or Enter Community ID Manually' : 'Community Destination ID'}
            </label>
            <input
              id="identity-community-id"
              type="text"
              value={meta.communityDestinationId || ''}
              onChange={(e) =>
                dispatch({
                  type: 'SET_IDENTITY_META',
                  payload: { communityDestinationId: e.target.value.trim() || null },
                })
              }
              placeholder="Enter community slug or ID"
              className={INPUT_CLASS}
            />
          </div>
        </div>
      )}

      <div className="space-y-2">
        <label
          htmlFor="identity-collaborators"
          className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink"
        >
          Tag Co-Authors / Collaborators
        </label>
        <div className="relative">
          <input
            id="identity-collaborators"
            type="text"
            value={collabQuery}
            onChange={(e) => handleSearch(e.target.value)}
            placeholder="Search creators by name or @handle..."
            className={INPUT_CLASS}
          />
          {searching && (
            <span className="text-[11px] text-arv-ink-muted mt-1 block">Searching creators...</span>
          )}
          {collabResults.length > 0 && (
            <div className="mt-1.5 rounded-xl border border-arv-line dark:border-white/[0.09] bg-white dark:bg-arv-surface-raised shadow-lg max-h-40 overflow-y-auto divide-y divide-[var(--arv-border-subtle)] dark:divide-white/[0.06]">
              {collabResults.map((u) => (
                <button
                  key={u.uid || u.id}
                  type="button"
                  onClick={() => addCollaborator(u)}
                  className="w-full text-left px-3 py-2 text-xs hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised flex items-center justify-between"
                >
                  <span className="font-semibold text-arv-ink dark:text-arv-ink">
                    {u.displayName || u.name || u.username}
                  </span>
                  {u.username && (
                    <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">@{u.username}</span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {collaborators.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {collaborators.map((c) => (
              <div
                key={c.uid}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_16%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] text-xs font-semibold"
              >
                <span>{c.displayName || `@${c.username}`}</span>
                <button
                  type="button"
                  onClick={() => removeCollaborator(c.uid)}
                  aria-label={`Remove collaborator ${c.displayName}`}
                  className="p-0.5 rounded hover:bg-arvdoul-indigo/15 dark:hover:bg-[color-mix(in_srgb,var(--arv-brand-electric)_20%,transparent)]"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
