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
  const isDark = theme === 'dark';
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
        "w-full rounded-2xl border backdrop-blur-xl overflow-hidden",
        isDark
          ? "border-white/[0.08] bg-white/[0.025] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
          : "border-slate-200/90 bg-slate-200/75 shadow-[0_2px_10px_rgba(15,23,42,0.03)]"
      )}
    >
      <div className={cn("grid grid-cols-1 md:grid-cols-3", isDark ? "divide-y md:divide-y-0 md:divide-x divide-white/[0.08]" : "gap-px")}>
        {showFriends && (
          <button
            type="button"
            onClick={() => onFriendClick?.()}
            className={cn(
              "flex items-center gap-3 px-4 py-3 transition-colors cursor-pointer group text-left w-full",
              isDark ? "bg-transparent hover:bg-white/[0.04]" : "bg-white hover:bg-slate-50"
            )}
          >
            <div className="flex items-center -space-x-2 shrink-0">
              {friendsList.length > 0 ? (
                friendsList.map((f, idx) => (
                  <div
                    key={f.id || f.uid || idx}
                    className="w-7 h-7 rounded-full ring-2 ring-white dark:ring-[#03071B] overflow-hidden bg-slate-800"
                    style={{ zIndex: 10 - idx }}
                  >
                    {f.photoURL ? (
                      <LazyImage src={f.photoURL} alt={f.displayName || 'Friend'} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full bg-arvdoul-gradient flex items-center justify-center text-white text-[10px] font-bold">
                        {(f.displayName || f.name || 'U').charAt(0).toUpperCase()}
                      </div>
                    )}
                  </div>
                ))
              ) : (
                <div className="w-7 h-7 rounded-full ring-2 ring-white dark:ring-[#03071B] bg-arvdoul-purple/10 text-arvdoul-purple flex items-center justify-center">
                  <Users className="w-3.5 h-3.5" />
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div className="text-xs font-semibold truncate group-hover:text-arvdoul-purple dark:group-hover:text-purple-300 transition-colors tabular-nums">
                {friendsCount > 0
                  ? `${friendsCountLabel} mutual ${friendsCount === 1 ? 'friend' : 'friends'}`
                  : 'No mutual friends'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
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
                isDark ? "bg-transparent hover:bg-white/[0.04]" : "bg-white hover:bg-slate-50"
              )}
            >
              <div className={cn(
                "w-7 h-7 rounded-lg flex items-center justify-center shrink-0",
                isDark ? "bg-white/[0.06] text-purple-300" : "bg-purple-50 text-arvdoul-purple"
              )}>
                <Users className="w-3.5 h-3.5" />
              </div>

              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold truncate group-hover:text-arvdoul-purple dark:group-hover:text-purple-300 transition-colors">
                  {communitiesCount} shared {communitiesCount === 1 ? 'community' : 'communities'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {communitiesSnippet}
                </div>
              </div>
              {communitiesCount > 1 && (
                <ChevronDown
                  className={cn(
                    "w-3.5 h-3.5 shrink-0 transition-transform",
                    communitiesExpanded && "rotate-180",
                    isDark ? "text-slate-400" : "text-slate-500"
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
                isDark ? "bg-white/[0.06] text-purple-300" : "bg-purple-50 text-arvdoul-purple"
              )}>
                <Users className="w-3.5 h-3.5" />
              </div>

              <div className="min-w-0">
                <div className="text-xs font-semibold truncate">
                  {communitiesCount} shared {communitiesCount === 1 ? 'community' : 'communities'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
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
                ? (isDark ? "bg-emerald-500/15 text-emerald-400" : "bg-emerald-50 text-emerald-600")
                : isFollowing
                ? (isDark ? "bg-purple-500/15 text-purple-300" : "bg-purple-50 text-arvdoul-purple")
                : (isDark ? "bg-white/[0.06] text-slate-400" : "bg-slate-100 text-slate-500")
            )}>
              <UserCheck className="w-3.5 h-3.5" />
            </div>

            <div className="min-w-0">
              <div className={cn(
                "text-xs font-semibold truncate",
                mutualFollow || followsYou
                  ? "text-emerald-600 dark:text-emerald-400"
                  : isFollowing
                  ? "text-arvdoul-purple dark:text-purple-300"
                  : "text-slate-700 dark:text-slate-200"
              )}>
                {mutualFollow
                  ? 'Mutual Connection'
                  : followsYou
                  ? 'Follows You'
                  : isFollowing
                  ? 'Following'
                  : 'Not Connected'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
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
            isDark ? "border-white/[0.08] bg-white/[0.02]" : "border-slate-200/80 bg-white/90"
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
                    ? "bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.1] text-slate-200"
                    : "bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-800"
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
