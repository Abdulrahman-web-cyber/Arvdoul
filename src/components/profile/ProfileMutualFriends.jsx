/**
 * Shows mutual friends and social context bar (3-section card).
 * Fully aligned with Image 2 design.
 * 
 * @component
 */

import { memo } from "react";
import ProfileSocialContext from './ProfileSocialContext';

const ProfileMutualFriends = memo(({
  mutualFriends = [],
  mutualFriendsResolved = false,
  mutualFriendsTotal = null,
  mutualFriendsTruncated = false,
  sharedCommunities = [],
  relationship = null,
  isFollowing = false,
  targetName = null,
  theme = 'light',
  capabilities = null,
  onFriendPress,
  onCommunityPress = null,
}) => {
  return (
    <ProfileSocialContext
      mutualFriends={mutualFriends}
      mutualFriendsResolved={mutualFriendsResolved}
      mutualFriendsTotal={mutualFriendsTotal}
      mutualFriendsTruncated={mutualFriendsTruncated}
      sharedCommunities={sharedCommunities}
      relationship={relationship}
      isFollowing={isFollowing}
      targetName={targetName}
      theme={theme}
      capabilities={capabilities}
      onFriendClick={onFriendPress}
      onCommunityClick={onCommunityPress}
    />
  );
});

ProfileMutualFriends.displayName = 'ProfileMutualFriends';

export default ProfileMutualFriends;
