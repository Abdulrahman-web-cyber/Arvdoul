import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const store = read('src/store/profileStore.js');
const ownerProfile = read('src/screens/Profile/ProfileMyScreen.jsx');
const publicProfile = read('src/screens/Profile/ProfilePublicScreen.jsx');
const userService = read('src/services/userService.js');
const connections = read('src/screens/Profile/ConnectionsScreen.jsx');
const preview = read('src/screens/Profile/ProfilePreviewScreen.jsx');
const about = read('src/screens/Profile/AboutScreen.jsx');
const creatorDashboard = read('src/screens/Profile/CreatorDashboardScreen.jsx');
const analyticsStore = read('src/store/analyticsStore.js');
const socialGraph = read('src/services/socialGraphService.js');
const accountDeletion = read('functions/user.js');

describe('profile cache and unknown-value isolation', () => {
  test('device-local optimistic posts never widen a visitor profile query', () => {
    const start = store.indexOf('const localUserPosts');
    const end = store.indexOf('if (localUserPosts.length > 0)', start);
    const merge = store.slice(start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(merge).toMatch(/viewerId === userId/);
    expect(merge).toMatch(/p\.authorId === userId/);
    expect(merge).toMatch(/p\.isDeleted !== true/);
    expect(merge).toMatch(/p\.status !== 'scheduled'/);
  });

  test('connections identity is sourced only from AuthContext and failed reads withhold lists', () => {
    expect(connections).toContain('const currentUser = authUser || null');
    expect(connections).toContain('const currentUserId = authUser?.uid || null');
    expect(connections).not.toContain('getStoredUid');
    expect(connections).not.toContain('storeUser');
    expect(connections).toContain('if (!profile)');
    expect(connections).toContain('setPermissionDenied(true)');
    expect(connections).toContain('setFollowers([])');
    expect(connections).toContain('setFriends([])');
  });

  test('optimistic follow actions cannot mutate a different route target', () => {
    expect(store).toContain('followStatusTargetId: null');
    expect(store).toContain('state.followStatusTargetId = resolvedUid || userId');
    expect(store).toContain('get().followStatusTargetId === followingId');
    expect(store).toContain("(state.profile?.uid || state.profile?.id) === followingId");
    expect(store).toContain("if ((state.profile?.uid || state.profile?.id) !== followingId) return");
  });

  test('store optimistic profile update deep-merges privacy scopes', () => {
    expect(store).toContain('privacy: { ...(state.profile.privacy || {}), ...updates.privacy }');
  });

  test('updating one privacy scope merges onto the stored privacy map', () => {
    expect(userService).toContain('validateProfileUpdate(updates, { partialPrivacy: true })');
    expect(userService).toContain('...(storedProfile?.privacy || {})');
  });

  test('a missing account is a not-found state, never a fabricated shell profile', () => {
    expect(store).toContain('if (!profile && !isOwner)');
    expect(store).toContain('This profile is unavailable or may have been deleted.');
    expect(store).toContain('state.profile = isOwner ? fallbackProfile : null');
  });

  test('public profile follow controls never trust denormalized profile flags', () => {
    expect(publicProfile).toContain('relationship?.isFollowing ?? storeFollowStatus?.isFollowing ?? false');
    expect(publicProfile).not.toContain('profileData?.isFollowing');
    expect(publicProfile).toContain('isMatchingTarget && currentUserId');
  });

  test('connection pagination fails closed and discards responses after a target switch', () => {
    const start = connections.indexOf('const hydrateFollowStates');
    const end = connections.indexOf('}, [currentUserId]);', start);
    expect(connections.slice(start, end)).not.toContain('catch (e)');
    expect(connections).toContain('targetKeyRef.current !== requestedTargetId');
    expect(connections).toContain('if (!isMounted) return');
  });

  test('a profile refresh invalidates every secondary loader from the previous target', () => {
    const start = store.indexOf('loadProfile: async');
    const end = store.indexOf('const runLoad', start);
    const loader = store.slice(start, end);
    expect(loader).toContain("state.loadSeq[key] = (state.loadSeq[key] || 0) + 1");
    for (const key of ['posts', 'highlights', 'saved', 'shop', 'stories', 'level', 'balance', 'position', 'followStatus', 'mutualFriends']) {
      expect(loader).toContain("'" + key + "'");
    }
  });

  test('suggestions exclude the full followed set and pending friend requests', () => {
    expect(socialGraph).toContain("_collectEdgesBounded(userId, 'following', 5000)");
    expect(socialGraph).toContain("col(this.firestore, 'friend_requests')");
    expect(socialGraph).toContain('for (const snap of [pendingReqSnap, pendingFriendSnap])');
  });

  test('recommendation cache is limit-scoped and never caches a failure', () => {
    expect(userService).toContain('const recommendationCacheKey = `${userId}_${size}`');
    expect(userService).toContain('this.recommendationCache.set(recommendationCacheKey');
    expect(userService).not.toContain('this.recommendationCache.set(userId,');
    expect(userService).toContain('success: res?.success !== false');
  });

  test('account deletion removes previous username redirect rows', () => {
    expect(accountDeletion).toContain("deleteByField('previous_usernames', 'userId')");
  });

  test('a block sweeps a follow that commits during the transaction', () => {
    expect(userService).toContain('post-block follow sweep failed');
    expect(userService).toContain('block-residual-follow');
  });

  test('suggestions exclude the paged following set or withhold', () => {
    expect(socialGraph).toContain("_collectEdgesBounded(userId, 'following', 5000)");
    expect(socialGraph).toContain('following exclusion scan incomplete; suggestions withheld');
  });

  test('a rename invalidates the old username cache and claims the new one', () => {
    expect(userService).toContain('if (oldUsername) this.usernameCache.delete(oldUsername);');
    expect(userService).toContain('this.usernameCache.set(newUsername, { available: false, userId, timestamp: Date.now() });');
  });

  test('a denied mutual-friends read is unresolved, not an empty list', () => {
    expect(store).toContain("if (result?.success === false || result?.permissionDenied)");
    expect(store).toContain('if (mutualResult?.success !== false && !mutualResult?.permissionDenied)');
  });

  test('graph mutations drop the cached profile projection', () => {
    expect(userService).toContain('invalidateProfileCache?.(userId)');
    expect(userService).toContain("invalidate-profile-swr");
  });

  test('graph mutations clear every limit-scoped recommendation entry', () => {
    expect(userService).toContain("key.startsWith(`${userId}_`)");
    expect(userService).not.toContain('this.recommendationCache.delete(userId);');
  });

  test('block closes pending friend requests and unmute/unblock remove legacy edge ids', () => {
    expect(userService).toContain('_deletePairEdgeDocs');
    expect(userService).toContain("_deletePairEdgeDocs('blocks'");
    expect(userService).toContain("_deletePairEdgeDocs('mutes'");
    expect(userService).toContain("_deletePairEdgeDocs('restricts'");
    expect(userService).toContain("transaction.update(friendReqA, { status: 'cancelled'");
    expect(userService).toContain("transaction.update(friendReqB, { status: 'blocked'");
  });

  test('follower/following/friend lists enforce the target list scope', () => {
    expect(userService).toContain('_connectionListGate(targetUid, viewerId');
    expect(userService).toContain("'canViewFollowersList'");
    expect(userService).toContain("'canViewFollowingList'");
    expect(userService).toContain("'canViewFriendsList'");
    expect(userService).toContain("_connectionListGate(otherUserId, userId, 'canViewFriendsList')");
  });

  test('a partial friend page is never written as the total', () => {
    expect(connections).toContain('if (hasMoreFriends) return;');
    expect(connections).not.toContain('Math.max(existing, loadedFriends.length)');
  });

  test('mutual connections filter hidden authors through the resolved viewer', () => {
    expect(socialGraph).toContain('const canReadSafety = Boolean(effectiveViewerId');
    expect(socialGraph).toContain('this.getHiddenAuthorIds(effectiveViewerId)');
    expect(socialGraph).toContain('id !== effectiveViewerId && !hidden.has(id)');
  });

  test('profile store viewer identity comes from AuthContext parameters, not persisted UID mirrors', () => {
    expect(store).toContain('viewerUid: null');
    expect(store).toContain('state.viewerUid = currentUserId || null');
    expect(store).not.toContain('getStoredUid');
    expect(store).not.toContain('getStoredUser');
    expect(store).toContain('state.followStatusTargetId = resolvedUid || userId');
    expect(store).toContain('appStoreUser?.uid === currentUserId');
  });

  test('profile preview never renders a profile cached for a different authenticated UID', () => {
    expect(preview).toContain('const currentUserId = authUser?.uid || null');
    expect(preview).toContain('authInitialized');
    expect(preview).toContain('if (!authInitialized || propLoading || (!effectiveProfile && currentUserId))');
    expect(preview).toContain('explicitProfileId === currentUserId');
    expect(preview).toContain('storeProfileId === currentUserId');
    expect(preview).not.toContain('getStoredUid');
    expect(preview).not.toContain('getStoredUser');
    expect(preview).not.toContain('storeUser');
  });

  test('owner-only local posts are excluded from public/follower perspective previews', () => {
    expect(store).toMatch(/viewerId === userId && \(!options\.viewAs \|\| options\.viewAs === 'owner'\)/);
    expect(ownerProfile).toMatch(/store\.loadPosts\(uid, \{[\s\S]*viewAs: mode/);
    expect(ownerProfile).toContain("isFollowing: mode === 'follower' || mode === 'connection'");
  });

  test('profile story hydration requires an explicit matching author', () => {
    const start = store.indexOf('const userStories = rawList.filter');
    const end = store.indexOf('if (!get()._isLoadCurrent', start);
    const filter = store.slice(start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(filter).toMatch(/s\.userId === userId/);
    expect(filter).toMatch(/s\.authorId === userId/);
    expect(filter).toMatch(/s\.ownerId === userId/);
    expect(filter).toMatch(/s\.uid === userId/);
    expect(filter).not.toMatch(/!s\.userId|!s\.authorId|!s\.uid/);
  });

  test('profile surfaces wait for Firebase auth restoration before treating a viewer as anonymous', () => {
    for (const source of [publicProfile, connections, about, creatorDashboard]) {
      expect(source).toContain('authInitialized');
    }
    expect(publicProfile).toContain('if (!authInitialized)');
    expect(connections).toContain('if (!authInitialized)');
    expect(about).toContain('if (!authInitialized)');
    expect(creatorDashboard).toContain('if (!authInitialized) return');
  });

  test('visitor profile is withheld when relationship and block state cannot be verified', () => {
    expect(publicProfile).toContain('const [relationshipResolved, setRelationshipResolved] = useState(false)');
    expect(publicProfile).toContain('const [relationshipError, setRelationshipError] = useState(false)');
    expect(publicProfile).toContain("relSettled[0].status !== 'fulfilled' || !relSettled[0].value");
    expect(publicProfile).toContain('setRelationshipError(true)');
    expect(publicProfile).toContain('!relationshipResolved && !relationshipError');
    expect(publicProfile).toContain('setRelationshipResolved(true)');
    expect(publicProfile).toContain('Profile Access Could Not Be Verified');
    expect(publicProfile).toContain('Its contents and actions are withheld until that check succeeds.');
    expect(publicProfile).not.toContain('userService.areFriends(currentUserId, resolvedUid)');
  });

  test('profile friend-request state uses participant-scoped point reads, not inbox scans', () => {
    const start = userService.indexOf('async getFriendRequestStatus(');
    const end = userService.indexOf('async getFriendRequests(', start);
    const method = userService.slice(start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(method).toContain('getDoc(sentRef)');
    expect(method).toContain('getDoc(receivedRef)');
    expect(publicProfile).toContain('userService.getFriendRequestStatus(currentUserId, resolvedUid)');
    expect(publicProfile).not.toContain("userService.getFriendRequests(currentUserId, 'sent')");
    expect(publicProfile).not.toContain("userService.getFriendRequests(currentUserId, 'received')");
    expect(publicProfile).toContain('setRelationshipError(true)');
  });

  test('About screen does not trust stale identity or unresolved relationship state', () => {
    expect(about).toContain('const currentUserId = authUser?.uid || null');
    expect(about).toContain('storeProfileMatchesTarget');
    expect(about).toContain('relationshipError');
    expect(about).toContain('Profile Access Could Not Be Verified');
    expect(about).not.toContain('getStoredUid');
    expect(about).not.toContain('getStoredUser');
    expect(about).not.toContain('storeUser');
  });

  test('analytics results cannot overwrite or render another account timeframe', () => {
    expect(analyticsStore).toContain('analyticsUserId: null');
    expect(analyticsStore).toContain('analyticsTimeframe: null');
    expect(analyticsStore).toContain('const requestId = (get().requestSeq || 0) + 1');
    expect(analyticsStore).toContain('get().requestSeq !== requestId || get().analyticsUserId !== userId');
    expect(analyticsStore).toContain('state.requestSeq = nextSeq');
    expect(ownerProfile).toContain('state.analyticsUserId === currentUserId && state.analyticsTimeframe === state.timeframe ? state.analytics : null');
    expect(creatorDashboard).toContain('analyticsState.analyticsUserId === currentUserId && analyticsState.analyticsTimeframe === timeframe');
  });

  test('creator dashboard requires the authenticated creator identity', () => {
    expect(creatorDashboard).toContain('const currentUserId = authUser?.uid || null');
    expect(creatorDashboard).toContain('resolveCreatorFlag');
    expect(creatorDashboard).toContain("navigate('/login', { replace: true })");
    expect(creatorDashboard).toContain("navigate('/profile', { replace: true })");
    expect(creatorDashboard).not.toContain('getStoredUid');
    expect(creatorDashboard).toContain('userProfile?.uid === currentUserId');
  });

  test('unknown wallet balance is not initialized as a measured zero', () => {
    expect(store).toMatch(/balance: null,/);
    expect(store).toContain("typeof baseResolvedProfile.coins === 'number' && Number.isFinite(baseResolvedProfile.coins)");
    expect(store).toContain("balanceSettled.status === 'fulfilled' && typeof balanceSettled.value === 'number'");
  });

  test('profile refresh clears stale XP instead of carrying it forward', () => {
    expect(store).toContain('state.experience = rawBaseXp !== null && Number.isFinite(Number(rawBaseXp)) ? Number(rawBaseXp) : null');
  });

  test('unknown XP and coin balance remain unavailable until numeric data exists', () => {
    expect(ownerProfile).toContain('withCoins: false');
    expect(ownerProfile).toContain('const toNumber = (value) => {');
    expect(ownerProfile).toContain('if (!text) return null;');
    expect(ownerProfile).toContain('Number.isFinite(parsed) ? parsed : null');
    expect(ownerProfile).toContain('coins: resolvedCoins');
    expect(ownerProfile).toContain('resolvedExperience !== null');
  });
});
