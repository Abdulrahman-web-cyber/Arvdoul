/**
 * Production-grade Social Context Bar for Public Profile viewing.
 * Renders mutual friends, shared communities, and reciprocal connection status
 * in a single clean hairline-divided strip (zero nested cards or decorative dots).
 *
 * Strictly fail-closed on capability gates.
 *
 * @component
 */

import { memo, useState } from "react";
import { Users, UserCheck, ChevronDown } from "lucide-react";
import { cn } from '../../lib/utils';
import { LazyImage } from '../../components/Shared/LazyImage';

const ProfileSocialContext = memo(({
  mutualFriends = [],
  mutualFriendsResolved = false,
  mutualFriendsTotal = null,
  mutualFriendsTruncated = false,
  sharedCommunities = [],
  relationship = null,
  isFollowing = false,
  targetName = null,
  theme = 'dark',
  capabilities = null,
  onFriendClick,
  onCommunityClick = null,
}) => {
  const isDark = theme === 'dark' || theme === 'midnight';
  const [communitiesExpanded, setCommunitiesExpanded] = useState(false);

  const communitiesCount = Array.isArray(sharedCommunities) ? sharedCommunities.length : 0;
  const canShowFriends = capabilities?.canViewFriends === true;
  const friendsResolved = mutualFriendsResolved === true;
  const showFriends = canShowFriends && friendsResolved;
  const canShowCommunities = capabilities?.canViewCommunities === true && communitiesCount > 0;
  const canShowRelationship = Boolean(relationship) || isFollowing;

  if (!showFriends && !canShowCommunities && !canShowRelationship) {
    return null;
  }

  // The server reports the measured total and whether its scan caps were hit;
  // the array itself is capped, so its length is not the total.
  const friendsCount = Number.isFinite(mutualFriendsTotal)
    ? mutualFriendsTotal
    : (Array.isArray(mutualFriends) ? mutualFriends.length : 0);
  const friendsCountLabel = `${friendsCount}${mutualFriendsTruncated ? '+' : ''}`;
  const friendsList = Array.isArray(mutualFriends) ? mutualFriends.slice(0, 3) : [];
  const friendNames = friendsList
    .map(f => f.displayName || f.name || f.username || '')
    .filter(Boolean)
    .slice(0, 2)
    .join(', ');

  const communitiesSnippet = sharedCommunities
    .map(c => c.name || c.title || '')
    .filter(Boolean)
    .slice(0, 2)
    .join(', ');

  const followsYou = Boolean(relationship?.isFollower || relationship?.followsYou);
  const mutualFollow = followsYou && isFollowing;

  const canClickCommunity = typeof onCommunityClick === 'function';
  const handleCommunitiesTrigger = () => {
    if (!canClickCommunity || communitiesCount === 0) return;
    if (communitiesCount === 1) {
      onCommunityClick(sharedCommunities[0]);
    } else {
      setCommunitiesExpanded((prev) => !prev);
    }
  };

  return (
    <div
      className={cn(
        "w-full rounded-2xl border backdrop-blur overflow-hidden",
        isDark
          ? "border-white/[0.08] bg-white/[0.025] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
          : "border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] bg-[color-mix(in_srgb,var(--arv-surface-secondary)_75%,transparent)] shadow-[0_2px_10px_rgba(15,23,42,0.03)]"
      )}
    >
      <div className={cn("grid grid-cols-1 md:grid-cols-3", isDark ? "divide-y md:divide-y-0 md:divide-x divide-white/[0.08]" : "gap-px")}>
        {showFriends && (
          <button
            type="button"
            onClick={() => onFriendClick?.()}
            className={cn(
              "flex items-center gap-3 px-4 py-3 transition-colors cursor-pointer group text-left w-full",
              isDark ? "bg-transparent hover:bg-white/[0.04]" : "bg-white hover:bg-[var(--arv-surface-hover)]"
            )}
          >
            <div className="flex items-center -space-x-2 shrink-0">
              {friendsList.length > 0 ? (
                friendsList.map((f, idx) => (
                  <div
                    key={f.id || f.uid || idx}
                    className="w-7 h-7 rounded-full ring-2 ring-white dark:ring-[var(--arv-canvas)] overflow-hidden bg-[var(--arv-bg-dark-elevated)]"
                    style={{ zIndex: 10 - idx }}
                  >
                    {f.photoURL ? (
                      <LazyImage src={f.photoURL} alt={f.displayName || 'Friend'} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full bg-arvdoul-gradient flex items-center justify-center text-onmedia text-[10px] font-bold">
                        {(f.displayName || f.name || 'U').charAt(0).toUpperCase()}
                      </div>
                    )}
                  </div>
                ))
              ) : (
                <div className="w-7 h-7 rounded-full ring-2 ring-white dark:ring-[var(--arv-canvas)] bg-arvdoul-purple/10 text-arvdoul-purple flex items-center justify-center">
                  <Users className="w-3.5 h-3.5" />
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div className="text-xs font-semibold truncate group-hover:text-arvdoul-purple dark:group-hover:text-[var(--arv-brand-violet)] transition-colors tabular-nums">
                {friendsCount > 0
                  ? `${friendsCountLabel} mutual ${friendsCount === 1 ? 'friend' : 'friends'}`
                  : 'No mutual friends'}
              </div>
              <div className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                {friendsCount > 0 && friendNames
                  ? `Including ${friendNames}${friendsCount > 2 ? ` & ${friendsCount - 2} more` : ''}`
                  : 'Connect through common creators'}
              </div>
            </div>
          </button>
        )}

        {canShowCommunities && (
          canClickCommunity ? (
            <button
              type="button"
              onClick={handleCommunitiesTrigger}
              aria-expanded={communitiesCount > 1 ? communitiesExpanded : undefined}
              className={cn(
                "flex items-center gap-3 px-4 py-3 transition-colors cursor-pointer group text-left w-full",
                isDark ? "bg-transparent hover:bg-white/[0.04]" : "bg-white hover:bg-[var(--arv-surface-hover)]"
              )}
            >
              <div className={cn(
                "w-7 h-7 rounded-lg flex items-center justify-center shrink-0",
                isDark ? "bg-white/[0.06] text-[var(--arv-brand-violet)]" : "bg-[var(--arv-surface-selected)] text-arvdoul-purple"
              )}>
                <Users className="w-3.5 h-3.5" />
              </div>

              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold truncate group-hover:text-arvdoul-purple dark:group-hover:text-[var(--arv-brand-violet)] transition-colors">
                  {communitiesCount} shared {communitiesCount === 1 ? 'community' : 'communities'}
                </div>
                <div className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                  {communitiesSnippet}
                </div>
              </div>
              {communitiesCount > 1 && (
                <ChevronDown
                  className={cn(
                    "w-3.5 h-3.5 shrink-0 transition-transform",
                    communitiesExpanded && "rotate-180",
                    isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary"
                  )}
                  aria-hidden="true"
                />
              )}
            </button>
          ) : (
            <div
              className={cn(
                "flex items-center gap-3 px-4 py-3",
                isDark ? "bg-transparent" : "bg-white"
              )}
            >
              <div className={cn(
                "w-7 h-7 rounded-lg flex items-center justify-center shrink-0",
                isDark ? "bg-white/[0.06] text-[var(--arv-brand-violet)]" : "bg-[var(--arv-surface-selected)] text-arvdoul-purple"
              )}>
                <Users className="w-3.5 h-3.5" />
              </div>

              <div className="min-w-0">
                <div className="text-xs font-semibold truncate">
                  {communitiesCount} shared {communitiesCount === 1 ? 'community' : 'communities'}
                </div>
                <div className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                  {communitiesSnippet}
                </div>
              </div>
            </div>
          )
        )}

        {canShowRelationship && (
          <div
            className={cn(
              "flex items-center gap-3 px-4 py-3",
              isDark ? "bg-transparent" : "bg-white",
              (!showFriends || !canShowCommunities) && "md:col-span-1"
            )}
          >
            <div className={cn(
              "w-7 h-7 rounded-lg flex items-center justify-center shrink-0",
              mutualFollow || followsYou
                ? (isDark ? "bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)]" : "bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)]")
                : isFollowing
                ? (isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)]" : "bg-[var(--arv-surface-selected)] text-arvdoul-purple")
                : (isDark ? "bg-white/[0.06] text-arv-ink-muted" : "bg-arv-surface-inset text-arv-ink-secondary")
            )}>
              <UserCheck className="w-3.5 h-3.5" />
            </div>

            <div className="min-w-0">
              <div className={cn(
                "text-xs font-semibold truncate",
                mutualFollow || followsYou
                  ? "text-[var(--arv-success)] dark:text-[var(--arv-success)]"
                  : isFollowing
                  ? "text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]"
                  : "text-arv-ink dark:text-arv-ink"
              )}>
                {mutualFollow
                  ? 'Mutual Connection'
                  : followsYou
                  ? 'Follows You'
                  : isFollowing
                  ? 'Following'
                  : 'Not Connected'}
              </div>
              <div className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                {mutualFollow
                  ? 'You follow each other'
                  : followsYou
                  ? 'Follows your profile'
                  : isFollowing
                  ? `You follow ${targetName || 'this profile'}`
                  : 'Follow to connect'}
              </div>
            </div>
          </div>
        )}
      </div>

      {communitiesExpanded && canClickCommunity && canShowCommunities && communitiesCount > 1 && (
        <div
          className={cn(
            "border-t px-4 py-2.5 flex flex-wrap gap-2",
            isDark ? "border-white/[0.08] bg-white/[0.02]" : "border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] bg-white/90"
          )}
        >
          {sharedCommunities.map((comm, idx) => {
            const label = comm?.name || comm?.title || 'Community';
            const key = comm?.id || comm?.communityId || idx;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onCommunityClick(comm)}
                className={cn(
                  "min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer",
                  isDark
                    ? "bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.1] text-arv-ink-muted"
                    : "bg-arv-canvas-elevated hover:bg-[var(--arv-surface-hover)] border-arv-line text-arv-ink"
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});

ProfileSocialContext.displayName = 'ProfileSocialContext';

export default ProfileSocialContext;
