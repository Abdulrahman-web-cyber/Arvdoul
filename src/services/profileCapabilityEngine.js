/**
 * Part 1 Master Blueprint (Section 16 & 17) - Centralized Capability & Social Graph Engine.
 * Authoritatively resolves permissions and action capabilities for any viewer-target pair.
 * 
 * No client component should make ad-hoc authorization guesses.
 * All capabilities derive from viewer context, target profile state, resolved relationship,
 * privacy contracts, and safety state.
 */

import { DEFAULT_PROFILE_PRIVACY, canViewProfileSection } from "../config/profileContracts.js";

export const RELATIONSHIP_STATES = Object.freeze({
  NONE: 'NONE',
  FOLLOWING: 'FOLLOWING',
  FOLLOWED_BY: 'FOLLOWED_BY',
  MUTUAL: 'MUTUAL',
  REQUESTED: 'REQUESTED',
  PENDING: 'PENDING',
  BLOCKED: 'BLOCKED',
  BLOCKED_BY: 'BLOCKED_BY',
  MUTED: 'MUTED',
  RESTRICTED: 'RESTRICTED'
});

export const ACCOUNT_STATES = Object.freeze({
  ACTIVE: 'ACTIVE',
  PRIVATE: 'PRIVATE',
  SUSPENDED: 'SUSPENDED',
  DEACTIVATED: 'DEACTIVATED',
  DELETED: 'DELETED',
  RESTRICTED: 'RESTRICTED',
  UNDER_REVIEW: 'UNDER_REVIEW',
  UNAVAILABLE: 'UNAVAILABLE'
});

/**
 * Resolves the primary relationship state enum between two users
 * @param {Object} relationship
 * @returns {string} One of RELATIONSHIP_STATES
 */
export function resolveRelationshipState(relationship = {}) {
  // Explicit, documented precedence. Safety states win over
  // social states; mute is a viewer preference that must survive a follow edge
  // (previously muted+following reported FOLLOWING and lost the mute).
  //   1. blocked (either direction, incl. the aggregate flag)
  //   2. blocked-by
  //   3. restricted
  //   4. muted
  //   5. pending / requested follow
  //   6. mutual / following / followed-by
  //   7. none
  const isBlockedBy = Boolean(relationship.isBlockedBy);
  const isBlocking = relationship.isBlocking !== undefined
    ? Boolean(relationship.isBlocking)
    : Boolean(relationship.isBlocked && !isBlockedBy);
  if (isBlocking) return RELATIONSHIP_STATES.BLOCKED;
  if (isBlockedBy) return RELATIONSHIP_STATES.BLOCKED_BY;
  if (relationship.isBlocked) return RELATIONSHIP_STATES.BLOCKED;
  if (relationship.isRestricted) return RELATIONSHIP_STATES.RESTRICTED;
  if (relationship.isMuted) return RELATIONSHIP_STATES.MUTED;
  if (relationship.requestStatus === 'pending') return RELATIONSHIP_STATES.PENDING;
  if (relationship.requestStatus === 'requested') return RELATIONSHIP_STATES.REQUESTED;
  if (relationship.isMutualFriend || (relationship.isFollowing && relationship.isFollower)) {
    return RELATIONSHIP_STATES.MUTUAL;
  }
  if (relationship.isFollowing) return RELATIONSHIP_STATES.FOLLOWING;
  if (relationship.isFollower) return RELATIONSHIP_STATES.FOLLOWED_BY;
  return RELATIONSHIP_STATES.NONE;
}

/**
 * Resolves comprehensive capabilities for a viewer interacting with a target profile.
 * 
 * @param {Object} params
 * @param {Object} params.viewer - { uid, email, isVerified, ... }
 * @param {Object} params.target - { uid, id, isPrivate, accountStatus, privacy, ... }
 * @param {Object} params.relationship - { isOwner, isFollowing, isFollower, isMutualFriend, isBlocking, isBlockedBy, isBlocked, isMuted, isRestricted, ... }
 * @param {string|null} [params.viewAs] - Optional owner simulation mode: 'public' | 'follower' | 'connection'
 * @returns {Object} Full capability map conforming to Blueprint Section 16
 */
export function resolveCapabilities({ viewer, target, relationship = {}, viewAs = null }) {
  const viewerUid = viewer?.uid || null;
  const targetUid = target?.uid || target?.id || null;
  const isActualOwner = Boolean(viewerUid && targetUid && viewerUid === targetUid);

  // If owner is simulating another perspective using "View As"
  let effectiveRelation = 'PUBLIC';
  let isSimulatedOwner = isActualOwner;

  if (isActualOwner && viewAs) {
    if (viewAs === 'public') {
      effectiveRelation = 'PUBLIC';
      isSimulatedOwner = false;
    } else if (viewAs === 'follower') {
      effectiveRelation = 'FOLLOWER';
      isSimulatedOwner = false;
    } else if (viewAs === 'connection') {
      effectiveRelation = 'CONNECTION';
      isSimulatedOwner = false;
    }
  } else if (isActualOwner) {
    effectiveRelation = 'OWNER';
  } else if (relationship.isMutualFriend) {
    effectiveRelation = 'CONNECTION';
  } else if (relationship.isFollowing) {
    effectiveRelation = 'FOLLOWER';
  } else {
    effectiveRelation = 'PUBLIC';
  }

  // Account lifecycle checks
  const accountState = (target?.accountStatus || target?.accountState || ACCOUNT_STATES.ACTIVE).toUpperCase();
  const isAccountActive = accountState === ACCOUNT_STATES.ACTIVE;
  const isSuspendedOrDeleted = accountState === ACCOUNT_STATES.SUSPENDED || 
                               accountState === ACCOUNT_STATES.DELETED || 
                               accountState === ACCOUNT_STATES.DEACTIVATED;

  // Block & Safety enforcement
  const isBlockedBy = Boolean(relationship.isBlockedBy);
  const isBlocking = relationship.isBlocking !== undefined
    ? Boolean(relationship.isBlocking)
    : Boolean(relationship.isBlocked && !isBlockedBy);
  const isBlocked = Boolean(isBlocking || isBlockedBy || relationship.isBlocked);
  const isMuted = Boolean(relationship.isMuted);
  const isRestricted = Boolean(relationship.isRestricted);

  const perspective = viewAs || (isActualOwner ? 'owner' : effectiveRelation.toLowerCase());

  // Target privacy model
  const isPrivateAccount = Boolean(target?.isPrivate);
  const targetPrivacy = target?.privacy || DEFAULT_PROFILE_PRIVACY;

  // If blocked or account is unavailable/deleted, profile access is strictly restricted
  if (isBlocked || isSuspendedOrDeleted) {
    return {
      isOwner: isSimulatedOwner,
      perspective,
      canViewProfile: isActualOwner && !isBlockedBy,
      canViewIdentity: isActualOwner && !isBlockedBy,
      canViewCreatorInfo: isActualOwner && !isBlockedBy,
      canViewContent: false,
      canViewFollowers: false,
      canViewFollowing: false,
      canViewFriends: false,
      canViewEconomicStatus: false,
      canFollow: false,
      canUnfollow: false,
      canMessage: false,
      canCall: false,
      canTip: false,
      canSubscribe: false,
      canSupport: false,
      canShare: !isSuspendedOrDeleted && !isBlocked,
      canReport: !isActualOwner && !isSuspendedOrDeleted,
      canBlock: !isActualOwner && !isBlocking,
      canUnblock: isBlocking,
      canMute: !isActualOwner && !isMuted,
      canUnmute: isMuted,
      canRestrict: !isActualOwner && !isRestricted,
      canUnrestrict: isRestricted,
      canEditProfile: isSimulatedOwner,
      canViewAnalytics: false,
      canViewAs: isActualOwner,
      isBlocked,
      isBlocking,
      isBlockedBy,
      isMuted,
      isRestricted,
      effectiveRelation,
      accountState
    };
  }

  // Content visibility
  // If private account: visible only if owner, follower, or connection
  const hasAccessToPrivateProfile = isSimulatedOwner || 
    effectiveRelation === 'FOLLOWER' || 
    effectiveRelation === 'CONNECTION';

  const canViewContent = (!isPrivateAccount || hasAccessToPrivateProfile) && isAccountActive;

  // Section-specific granular permissions using authoritative profileContracts
  // `profileInfo` gates the descriptive identity card (bio/location/website/
  // links/pronouns/…). It is NOT tied to canViewContent: on a private account a
  // follower has content access anyway, and a public viewer may read the card
  // unless the owner narrowed the scope. The owner always sees their own card.
  const canViewIdentity = isSimulatedOwner || canViewProfileSection('profileInfo', targetPrivacy, effectiveRelation);
  // `creatorInfo` gates the creator suite surface (category, business contact,
  // patronage note, creator standing). Like `profileInfo` it is a standalone
  // scope, not tied to canViewContent.
  const canViewCreatorInfo = isSimulatedOwner || canViewProfileSection('creatorInfo', targetPrivacy, effectiveRelation);
  const canViewFollowers = canViewProfileSection('followersList', targetPrivacy, effectiveRelation) && canViewContent;
  const canViewFollowing = canViewProfileSection('followingList', targetPrivacy, effectiveRelation) && canViewContent;
  // A friend is a mutual follow, so the friends surface is visible only when BOTH
  // underlying graphs are. Resolving it here (rather than re-deriving it in each
  // surface) keeps the friends tab, the metrics grid and the /friends route from
  // drifting apart.
  const canViewFriends = canViewFollowers && canViewFollowing;
  const canViewActivity = canViewProfileSection('activity', targetPrivacy, effectiveRelation) && canViewContent;
  const canViewAchievements = canViewProfileSection('achievements', targetPrivacy, effectiveRelation) && canViewContent;
  const canViewTitles = canViewProfileSection('titles', targetPrivacy, effectiveRelation) && canViewContent;
  const canViewCommunities = canViewProfileSection('communities', targetPrivacy, effectiveRelation) && canViewContent;
  const canViewCollections = canViewProfileSection('collections', targetPrivacy, effectiveRelation) && canViewContent;
  // All gated sections require canViewContent so the capability map can never
  // report a section visible while content itself is restricted.
  const canViewLinks = canViewProfileSection('links', targetPrivacy, effectiveRelation) && canViewContent;
  const canViewPresence = canViewProfileSection('presence', targetPrivacy, effectiveRelation) && canViewContent;
  const canViewEconomicStatus = isSimulatedOwner || (canViewProfileSection('economicStatus', targetPrivacy, effectiveRelation) && canViewContent);

  // Follow / Unfollow actions
  const isFollowing = Boolean(relationship.isFollowing);
  const isPendingRequest = relationship.requestStatus === 'pending';
  const canFollow = !isActualOwner && !isFollowing && !isPendingRequest && isAccountActive;
  const canUnfollow = !isActualOwner && isFollowing && isAccountActive;
  const canCancelRequest = !isActualOwner && isPendingRequest && isAccountActive;

  // Messaging: Allowed if authenticated, not blocked, not restricted, and account is active
  // If private account, only followers/connections can message unless target explicitly allows
  const canMessage = Boolean(
    viewerUid && 
    !isActualOwner && 
    !isBlocked && 
    !isRestricted && 
    isAccountActive && 
    (!isPrivateAccount || hasAccessToPrivateProfile)
  );

  return {
    isOwner: isSimulatedOwner,
    perspective,
    canViewProfile: true,
    canViewIdentity,
    canViewCreatorInfo,
    canViewContent,
    canViewFollowers,
    canViewFollowing,
    canViewFriends,
    canViewActivity,
    canViewAchievements,
    canViewTitles,
    canViewCommunities,
    canViewCollections,
    canViewLinks,
    canViewPresence,
    canViewEconomicStatus,
    canFollow,
    canUnfollow,
    canCancelRequest,
    canMessage,
    canCall: Boolean(!isActualOwner && !isBlocked && !isRestricted && isAccountActive),
    canTip: Boolean(!isActualOwner && !isBlocked && isAccountActive),
    canSubscribe: !isActualOwner && isAccountActive,
    canSupport: !isActualOwner && isAccountActive,
    canShare: true,
    canReport: !isActualOwner,
    canBlock: !isActualOwner && !isBlocking,
    canUnblock: isBlocking,
    canMute: !isActualOwner && !isMuted,
    canUnmute: isMuted,
    canRestrict: !isActualOwner && !isRestricted,
    canUnrestrict: isRestricted,
    canEditProfile: isSimulatedOwner,
    canViewAnalytics: isSimulatedOwner,
    canViewAs: isActualOwner,
    isBlocked: false,
    isBlocking: false,
    isBlockedBy: false,
    isMuted,
    isRestricted,
    effectiveRelation,
    accountState
  };
}

/**
 * Client-side preflight matching `firestore.rules` `profileSectionReadable(uid, 'presence', 'FOLLOWERS')`.
 * Prevents emitting guaranteed `permission-denied` `user_presence` reads for non-followers or private profiles.
 */
export function canReadPresence(rawUser, targetUid, viewerUid, edge = null) {
  if (!viewerUid || !targetUid) return false;
  if (viewerUid === targetUid) return true;
  // A block is terminal for presence too: one party must not observe whether
  // the other is online, even when the presence scope is EVERYONE.
  if (edge?.isBlocked || edge?.isBlocking || edge?.isBlockedBy) return false;
  if (!rawUser) return false;
  const isPrivate = rawUser.isPrivate === true;
  const isFollower = Boolean(edge?.isFollowing);
  const isConnection = Boolean(edge?.isMutualFriend || (isFollower && edge?.isFollower));
  if (isPrivate && !isFollower && !isConnection) return false;
  const scope = String(rawUser.privacy?.presence || 'FOLLOWERS').toUpperCase();
  if (scope === 'EVERYONE') return true;
  if (scope === 'FOLLOWERS') return isFollower || isConnection;
  if (scope === 'CONNECTIONS') return isConnection;
  return false;
}

export default {
  RELATIONSHIP_STATES,
  ACCOUNT_STATES,
  resolveRelationshipState,
  resolveCapabilities,
  canReadPresence
};
