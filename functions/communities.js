// functions/communities.js — server-authoritative community mutations.
//
// The community document stores membership as a `members` MAP keyed by uid:
//   members: { [uid]: { role, joinedAt, permissions } }
// and derived counters (`stats.memberCount`), privilege data (`members.*.role`)
// and moderation state (`moderation.bannedUsers`, slow mode, content approval)
// all live on that one document.
//
// Letting the client write it directly is not an option: a rule that lets a
// user add themselves to `members` also lets them write `role: 'owner'`. So
// every mutation is resolved here — the caller's role is read from the
// document, the patch is applied with the Admin SDK (which bypasses rules),
// and privileged actions are audited. `firestore.rules` now denies all client
// writes to `communities/{id}`; this module is the only writer.
//
// Before this module existed the client wrote the document directly and every
// call was denied, because the rule keyed on an `ownerId` field the client
// never wrote — so creating, joining and moderating a community all failed
// silently behind a generic "Insufficient permissions" toast.

const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const { checkRateLimit } = require('./rateLimit');
const { getUserIdFromContext } = require('./auth');
const { writeAudit } = require('./admin');
const { readAllEdgeIds, readMutualBlockIds } = require('./graphHelpers');
const { buildPostSearchTokens } = require('./searchTokens');

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

const MAX_COMMUNITY_READ = 200;
const COMMUNITY_ROLES = ['owner', 'admin', 'moderator', 'contributor', 'member', 'restricted'];
const MODERATION_ACTIONS = {
  ban: ['owner', 'admin', 'moderator'],
  unban: ['owner', 'admin', 'moderator'],
  slow_mode: ['owner', 'admin', 'moderator'],
  slow_mode_off: ['owner', 'admin', 'moderator'],
  content_approval_on: ['owner', 'admin'],
  content_approval_off: ['owner', 'admin'],
};

function httpError(code, message) {
  return new functions.https.HttpsError(code, message);
}

/** Blocked (both directions) + muted authors whose channel content must not surface. */
async function resolveHiddenChannelAuthors(uid) {
  if (!uid) return new Set();
  const [blocked, muted] = await Promise.all([
    readMutualBlockIds(uid),
    readAllEdgeIds('mutes', 'muterId', 'mutedId', uid),
  ]);
  return new Set([...blocked, ...muted]);
}


/** Loads the community or throws; returns `{ ref, data }`. */
async function loadCommunity(communityId) {
  if (!communityId || typeof communityId !== 'string') {
    throw httpError('invalid-argument', 'A communityId is required.');
  }
  const ref = db.doc(`communities/${communityId}`);
  const snap = await ref.get();
  if (!snap.exists || snap.data().isDeleted === true) {
    throw httpError('not-found', 'Community not found.');
  }
  return { ref, data: snap.data() };
}

function roleOf(community, uid) {
  return community.members?.[uid]?.role || null;
}

function assertRole(community, uid, allowed) {
  const role = roleOf(community, uid);
  if (!role || !allowed.includes(role)) {
    throw httpError('permission-denied', 'Insufficient permissions.');
  }
  return role;
}

// ----------------------------------------------------------------------
//  createCommunity
// ----------------------------------------------------------------------
exports.createCommunity = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'createCommunity', 5, 60000);

  const payload = data || {};
  const name = cleanText(payload.name, 80);
  if (!name) throw httpError('invalid-argument', 'A community name is required.');

  const requestedSettings = payload.settings && typeof payload.settings === 'object'
    ? payload.settings
    : {};
  const settings = {
    defaultRole: ['member', 'contributor'].includes(requestedSettings.defaultRole)
      ? requestedSettings.defaultRole
      : 'member',
    joinApproval: requestedSettings.joinApproval === true || payload.joinApproval === true,
    inviteOnly: requestedSettings.inviteOnly === true || payload.inviteOnly === true,
    discoveryEnabled: requestedSettings.discoveryEnabled !== false && payload.discoveryEnabled !== false,
  };
  const privacy = ['public', 'private', 'secret'].includes(payload.privacy) ? payload.privacy : 'public';
  // The create wizard sends the moderation choices; ignoring them created every
  // community with content approval / slow mode off regardless of the form.
  const requestedModeration = payload.moderation && typeof payload.moderation === 'object'
    ? payload.moderation
    : {};
  const moderation = {
    slowMode: requestedModeration.slowMode === true,
    slowModeDelay: requestedModeration.slowMode === true
      ? Math.max(1, Math.min(Number(requestedModeration.slowModeDelay) || 10, 3600))
      : 0,
    contentApproval: requestedModeration.contentApproval === true,
    bannedUsers: [],
  };

  const tags = Array.isArray(payload.tags)
    ? [...new Set(payload.tags.map((tag) => cleanText(String(tag || '').replace(/^#+/, '').toLowerCase(), 30)).filter(Boolean))].slice(0, 10)
    : [];

  const ref = db.collection('communities').doc();
  const community = {
    id: ref.id,
    name,
    description: cleanText(payload.description, 1000),
    rules: cleanText(payload.rules, 4000),
    avatar: cleanText(payload.avatar, 500),
    cover: cleanText(payload.cover, 500),
    privacy,
    tags,
    members: {
      [uid]: { role: 'owner', joinedAt: FieldValue.serverTimestamp(), permissions: ['all'] },
    },
    spaces: [
      { name: 'General', type: 'discussion', description: 'General discussion', isDefault: true },
      { name: 'Announcements', type: 'announcements', description: 'Official announcements', isDefault: true },
    ],
    channels: [{ name: 'general', description: 'General chat', isDefault: true }],
    stats: { memberCount: 1, postCount: 0, eventCount: 0, activityScore: 100 },
    moderation,
    settings,
    // The directory/recommendation queries filter on the TOP-LEVEL flag, so it
    // must be written here and kept in sync with settings.discoveryEnabled.
    discoveryEnabled: settings.discoveryEnabled,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    createdBy: uid,
    isDeleted: false,
  };
  await ref.set(community);
  await seedDefaultCommunityChannels(ref, uid);
  await db.doc(`users/${uid}`).set(
    { communityCount: FieldValue.increment(1), joinedCommunities: FieldValue.arrayUnion(ref.id), updatedAt: FieldValue.serverTimestamp() },
    { merge: true }
  );

  return { id: ref.id, ...community, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
});

// ----------------------------------------------------------------------
//  updateCommunitySettings — owner/admin edits profile + settings
// ----------------------------------------------------------------------
function cleanCommunityMediaUrl(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href.slice(0, 500);
    }
  } catch {
    return null;
  }
  return null;
}

exports.updateCommunitySettings = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'updateCommunitySettings', 30, 60000);

  const { communityId, updates } = data || {};
  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);

  const patch = { updatedAt: FieldValue.serverTimestamp() };
  const u = updates || {};
  if (typeof u.name === 'string') patch.name = cleanText(u.name, 80);
  if (typeof u.description === 'string') patch.description = cleanText(u.description, 1000);
  if (typeof u.rules === 'string') patch.rules = cleanText(u.rules, 4000);
  if (typeof u.avatar === 'string') {
    const safeAvatar = cleanCommunityMediaUrl(u.avatar);
    if (safeAvatar === null) throw httpError('invalid-argument', 'Community avatar URL must use http or https.');
    patch.avatar = safeAvatar;
  }
  if (typeof u.cover === 'string') {
    const safeCover = cleanCommunityMediaUrl(u.cover);
    if (safeCover === null) throw httpError('invalid-argument', 'Community cover URL must use http or https.');
    patch.cover = safeCover;
  }
  if (['public', 'private', 'secret'].includes(u.privacy)) patch.privacy = u.privacy;
  if (u.settings && typeof u.settings === 'object') {
    const existingSettings = community.settings && typeof community.settings === 'object' ? community.settings : {};
    const nextSettings = { ...existingSettings };
    if (typeof u.settings.joinApproval === 'boolean') nextSettings.joinApproval = u.settings.joinApproval;
    if (typeof u.settings.inviteOnly === 'boolean') nextSettings.inviteOnly = u.settings.inviteOnly;
    if (typeof u.settings.discoveryEnabled === 'boolean') {
      nextSettings.discoveryEnabled = u.settings.discoveryEnabled;
      patch.discoveryEnabled = u.settings.discoveryEnabled;
    }
    if (typeof u.settings.defaultRole === 'string') {
      if (!['member', 'contributor'].includes(u.settings.defaultRole)) {
        throw httpError('invalid-argument', 'defaultRole must be member or contributor.');
      }
      nextSettings.defaultRole = u.settings.defaultRole;
    }
    patch.settings = nextSettings;
  }

  await ref.update(patch);
  return { success: true };
});

// ----------------------------------------------------------------------
//  deleteCommunity — soft delete, owner only
// ----------------------------------------------------------------------
exports.deleteCommunity = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'deleteCommunity', 10, 60000);

  const { communityId } = data || {};
  const { ref, data: community } = await loadCommunity(communityId);
  if (community.createdBy !== uid && roleOf(community, uid) !== 'owner') {
    throw httpError('permission-denied', 'Only the owner can delete this community.');
  }

  await ref.update({ isDeleted: true, deletedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  await db.doc(`users/${uid}`).set(
    { communityCount: FieldValue.increment(-1), joinedCommunities: FieldValue.arrayRemove(communityId), updatedAt: FieldValue.serverTimestamp() },
    { merge: true }
  );
  return { success: true };
});

// ----------------------------------------------------------------------
//  join / leave / request / approve / reject
// ----------------------------------------------------------------------
async function notifyCommunityJoinRequest(community, communityId, requesterUid) {
  const reviewers = [...new Set([
    community.createdBy,
    ...Object.entries(community.members || {})
      .filter(([, member]) => ['owner', 'admin', 'moderator'].includes(member?.role))
      .map(([id]) => id),
  ])].filter((id) => id && id !== requesterUid).slice(0, 50);
  if (reviewers.length === 0) return;

  const requesterSnap = await db.doc(`users/${requesterUid}`).get().catch(() => null);
  const requester = requesterSnap?.exists ? requesterSnap.data() || {} : {};
  const requesterName = requester.displayName || requester.username || null;
  const actionUrl = `/community/${communityId}?tab=moderation`;
  await Promise.all(reviewers.map((reviewerId) => writeNotification(reviewerId, {
    type: 'community_join_request',
    title: 'New community join request',
    message: requesterName
      ? `${requesterName} requested to join "${community.name || 'your community'}".`
      : `A user requested to join "${community.name || 'your community'}".`,
    senderId: requesterUid,
    senderName: requesterName || undefined,
    actionUrl,
    metadata: { communityId, requesterId: requesterUid, actionUrl },
  }).catch((err) => logger.warn('community join request notification failed', {
    communityId,
    reviewerId,
    error: err.message,
  }))));
}

exports.joinCommunity = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'joinCommunity', 30, 60000);

  const { communityId } = data || {};
  const { ref, data: community } = await loadCommunity(communityId);
  if (community.members?.[uid]) return { success: true, alreadyMember: true, requiresApproval: false };
  if (community.privacy === 'secret') throw httpError('permission-denied', 'Cannot join a secret community.');
  if (community.moderation?.bannedUsers?.includes(uid)) {
    throw httpError('permission-denied', 'You are banned from this community.');
  }

  // Private communities, explicit join approval and invite-only all mean the same thing
  // at this entry point: membership is not granted until an owner/admin
  // approves. Previously the member entry and the pending request were written
  // together, which granted access immediately while leaving a request row.
  const requiresApproval = community.settings?.joinApproval === true
    || community.privacy === 'private'
    || community.settings?.inviteOnly === true;
  if (requiresApproval && community.pendingRequests?.[uid]) {
    return { success: true, requiresApproval: true, alreadyPending: true };
  }

  if (requiresApproval) {
    const pendingSnap = await ref.collection('join_requests').doc(uid).get().catch(() => null);
    if (pendingSnap?.exists) {
      return { success: true, requiresApproval: true, alreadyPending: true };
    }
    await ref.collection('join_requests').doc(uid).set({
      userId: uid,
      requestedAt: FieldValue.serverTimestamp(),
      status: 'pending',
    });
    await notifyCommunityJoinRequest(community, communityId, uid);
    return { success: true, requiresApproval: true };
  }

  const patch = {
    [`members.${uid}`]: { role: community.settings?.defaultRole || 'member', joinedAt: FieldValue.serverTimestamp(), permissions: [] },
    'stats.memberCount': FieldValue.increment(1),
    updatedAt: FieldValue.serverTimestamp(),
  };
  // Legacy documents stored the queue as a map on the community. Delete that
  // entry on auto-join; the queue itself now lives in `join_requests/*`, which
  // the rules expose only to community staff and the requester.
  if (community.pendingRequests?.[uid]) {
    patch[`pendingRequests.${uid}`] = FieldValue.delete();
  }

  await ref.update(patch);
  await ref.collection('join_requests').doc(uid).delete().catch(() => null);
  await db.doc(`users/${uid}`).set(
    { joinedCommunities: FieldValue.arrayUnion(communityId), updatedAt: FieldValue.serverTimestamp() },
    { merge: true }
  );
  return { success: true, requiresApproval: false };
});

exports.requestToJoin = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'requestToJoin', 30, 60000);

  const { communityId } = data || {};
  const { ref, data: community } = await loadCommunity(communityId);
  if (community.moderation?.bannedUsers?.includes(uid)) {
    throw httpError('permission-denied', 'You are banned from this community.');
  }
  if (community.members?.[uid]) throw httpError('failed-precondition', 'Already a member.');
  if (community.privacy !== 'private') throw httpError('failed-precondition', 'This community does not require approval.');

  const pendingRef = ref.collection('join_requests').doc(uid);
  const pendingSnap = await pendingRef.get().catch(() => null);
  if (pendingSnap?.exists) return { success: true, alreadyPending: true };
  await pendingRef.set({
    userId: uid,
    requestedAt: FieldValue.serverTimestamp(),
    status: 'pending',
  });
  await notifyCommunityJoinRequest(community, communityId, uid);
  return { success: true };
});

exports.leaveCommunity = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'leaveCommunity', 30, 60000);

  const { communityId, targetUserId } = data || {};
  const { ref, data: community } = await loadCommunity(communityId);
  // A target other than the caller is a KICK, which needs owner/admin. This is
  // the same entry point the "Remove member" button uses, so the check must
  // live here rather than trusting the client's `canManage`.
  const isKick = Boolean(targetUserId) && targetUserId !== uid;
  const memberId = isKick ? targetUserId : uid;
  if (isKick) assertRole(community, uid, ['owner', 'admin']);

  const membership = community.members?.[memberId];
  if (!membership) throw httpError('failed-precondition', 'Not a member.');
  if (membership.role === 'owner') {
    throw httpError('failed-precondition', 'The owner cannot be removed. Transfer ownership or delete the community.');
  }

  await ref.update({
    [`members.${memberId}`]: FieldValue.delete(),
    'stats.memberCount': FieldValue.increment(-1),
    updatedAt: FieldValue.serverTimestamp(),
  });
  await db.doc(`users/${memberId}`).set(
    { joinedCommunities: FieldValue.arrayRemove(communityId), updatedAt: FieldValue.serverTimestamp() },
    { merge: true }
  );
  if (isKick) await writeAudit(uid, 'community_member_removed', communityId, { targetUserId: memberId }, 'community');
  return { success: true };
});

exports.approveJoinRequest = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'approveJoinRequest', 60, 60000);

  const { communityId, requesterId } = data || {};
  if (!requesterId) throw httpError('invalid-argument', 'requesterId is required.');
  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);
  if (community.moderation?.bannedUsers?.includes(requesterId)) {
    throw httpError('permission-denied', 'That user is banned from this community.');
  }
  const pendingRef = ref.collection('join_requests').doc(requesterId);
  const pendingSnap = await pendingRef.get().catch(() => null);
  const legacyPending = Boolean(community.pendingRequests?.[requesterId]);
  if (!pendingSnap?.exists && !legacyPending) throw httpError('not-found', 'No pending request from that user.');
  if (community.members?.[requesterId]) {
    // A concurrent approval or an auto-join already granted membership; do not
    // increment memberCount a second time.
    await pendingRef.delete().catch(() => null);
    if (legacyPending) {
      await ref.update({ [`pendingRequests.${requesterId}`]: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
    }
    return { success: true, alreadyMember: true };
  }

  const patch = {
    [`members.${requesterId}`]: { role: community.settings?.defaultRole || 'member', joinedAt: FieldValue.serverTimestamp(), permissions: [] },
    'stats.memberCount': FieldValue.increment(1),
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (legacyPending) patch[`pendingRequests.${requesterId}`] = FieldValue.delete();
  await ref.update(patch);
  await pendingRef.delete().catch(() => null);
  await db.doc(`users/${requesterId}`).set(
    { joinedCommunities: FieldValue.arrayUnion(communityId), updatedAt: FieldValue.serverTimestamp() },
    { merge: true }
  );
  return { success: true };
});

exports.rejectJoinRequest = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'rejectJoinRequest', 60, 60000);

  const { communityId, requesterId } = data || {};
  if (!requesterId) throw httpError('invalid-argument', 'requesterId is required.');
  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);

  await ref.collection('join_requests').doc(requesterId).delete().catch(() => null);
  if (community.pendingRequests?.[requesterId]) {
    await ref.update({
      [`pendingRequests.${requesterId}`]: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  return { success: true };
});

// ----------------------------------------------------------------------
//  roles & permissions
// ----------------------------------------------------------------------
exports.assignCommunityRole = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'assignCommunityRole', 60, 60000);

  const { communityId, targetUserId, role } = data || {};
  if (!targetUserId || !COMMUNITY_ROLES.includes(role)) {
    throw httpError('invalid-argument', 'targetUserId and a valid role are required.');
  }
  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);
  if (!community.members?.[targetUserId]) throw httpError('not-found', 'That user is not a member.');
  if (community.members[targetUserId].role === 'owner') throw httpError('failed-precondition', 'Cannot modify the owner role.');
  // Only an owner may mint another admin/owner-level role.
  if (role === 'admin' && roleOf(community, uid) !== 'owner') {
    throw httpError('permission-denied', 'Only the owner can grant admin.');
  }

  await ref.update({ [`members.${targetUserId}.role`]: role, updatedAt: FieldValue.serverTimestamp() });
  await writeAudit(uid, 'community_role_assigned', communityId, { targetUserId, role }, 'community');
  return { success: true };
});

exports.updateMemberPermissions = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'updateMemberPermissions', 60, 60000);

  const { communityId, targetUserId, permissions } = data || {};
  if (!targetUserId || !Array.isArray(permissions)) {
    throw httpError('invalid-argument', 'targetUserId and permissions[] are required.');
  }
  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);
  if (!community.members?.[targetUserId]) throw httpError('not-found', 'That user is not a member.');

  const cleaned = permissions.filter((p) => typeof p === 'string').slice(0, 50);
  await ref.update({ [`members.${targetUserId}.permissions`]: cleaned, updatedAt: FieldValue.serverTimestamp() });
  return { success: true };
});

// ----------------------------------------------------------------------
//  spaces
// ----------------------------------------------------------------------
exports.addCommunitySpace = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'addCommunitySpace', 30, 60000);

  const { communityId, space } = data || {};
  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);
  const name = cleanText(space?.name, 60);
  if (!name) throw httpError('invalid-argument', 'A space name is required.');

  const newSpace = {
    id: `space_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name,
    type: ['discussion', 'announcements', 'qa', 'events'].includes(space?.type) ? space.type : 'discussion',
    description: cleanText(space?.description, 300),
    isDefault: false,
    createdAt: new Date().toISOString(),
  };
  await ref.update({ spaces: FieldValue.arrayUnion(newSpace), updatedAt: FieldValue.serverTimestamp() });
  return { success: true, space: newSpace };
});

exports.removeCommunitySpace = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'removeCommunitySpace', 30, 60000);

  const { communityId, spaceId } = data || {};
  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);
  const space = (community.spaces || []).find((s) => s.id === spaceId);
  if (!space) throw httpError('not-found', 'Space not found.');
  if (space.isDefault) throw httpError('failed-precondition', 'Cannot remove a default space.');

  await ref.update({
    spaces: (community.spaces || []).filter((s) => s.id !== spaceId),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return { success: true };
});

// ----------------------------------------------------------------------
//  moderation (community moderators, NOT platform admins)
// ----------------------------------------------------------------------
exports.communityModerate = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'communityModerate', 60, 60000);

  const { communityId, action, targetUserId = null, reason = '', delay = 0 } = data || {};
  const allowedRoles = MODERATION_ACTIONS[action];
  if (!allowedRoles) throw httpError('invalid-argument', `Unknown community action "${action}".`);

  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, allowedRoles);
  if ((action === 'ban' || action === 'unban') && !targetUserId) {
    throw httpError('invalid-argument', 'targetUserId is required.');
  }
  if (action === 'ban' && community.members?.[targetUserId]?.role === 'owner') {
    throw httpError('failed-precondition', 'Cannot ban the owner.');
  }

  const patch = { updatedAt: FieldValue.serverTimestamp() };
  let wasMemberOnBan = false;
  if (action === 'ban') {
    wasMemberOnBan = Boolean(community.members?.[targetUserId]);
    patch[`members.${targetUserId}`] = FieldValue.delete();
    patch[`pendingRequests.${targetUserId}`] = FieldValue.delete();
    patch['moderation.bannedUsers'] = FieldValue.arrayUnion(targetUserId);
    if (wasMemberOnBan) {
      patch['stats.memberCount'] = FieldValue.increment(-1);
    }
  } else if (action === 'unban') {
    patch['moderation.bannedUsers'] = FieldValue.arrayRemove(targetUserId);
  } else if (action === 'slow_mode') {
    patch['moderation.slowMode'] = true;
    patch['moderation.slowModeDelay'] = Math.max(1, Math.min(Number(delay) || 0, 3600));
  } else if (action === 'slow_mode_off') {
    patch['moderation.slowMode'] = false;
    patch['moderation.slowModeDelay'] = 0;
  } else if (action === 'content_approval_on') {
    patch['moderation.contentApproval'] = true;
  } else if (action === 'content_approval_off') {
    patch['moderation.contentApproval'] = false;
  }

  await ref.update(patch);
  if (action === 'ban') {
    await ref.collection('join_requests').doc(targetUserId).delete().catch(() => null);
  }
  if (action === 'ban' && wasMemberOnBan) {
    await db.doc(`users/${targetUserId}`).set(
      { joinedCommunities: FieldValue.arrayRemove(communityId), updatedAt: FieldValue.serverTimestamp() },
      { merge: true }
    );
  }
  await writeAudit(
    uid,
    `community_${action}`,
    communityId,
    { communityName: community.name || null, targetUserId: targetUserId || null, reason: cleanText(reason, 500) },
    'community'
  );
  return { success: true, communityId, action };
});

// ----------------------------------------------------------------------
//  createCommunityPost — authoritative membership + content-approval gate
//
//  The post document itself is client-creatable (the `posts` rule pins
//  authorId/authorIsPrivate), but `status: 'pending'` must be decided by the
//  community's content-approval setting, not by the caller, so it is resolved
//  here. The community's derived counters (`stats.postCount`/`activityScore`)
//  are NOT written here — `functions/communityPostCounters.js#onCommunityPostWrite`
//  is their single writer (a net-delta trigger), so a delete/unpublish also
//  decrements them (N451).
// ----------------------------------------------------------------------
exports.createCommunityPost = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'createCommunityPost', 60, 60000);

  const { communityId, post } = data || {};
  const { data: community } = await loadCommunity(communityId);
  const membership = community.members?.[uid];
  if (!membership) throw httpError('permission-denied', 'Must be a member to post.');
  if (community.moderation?.bannedUsers?.includes(uid)) {
    throw httpError('permission-denied', 'You are banned from this community.');
  }

  // Match the `posts` create rule bound (2200) — a callable bypasses rules,
  // so a longer community post would be the one document class the feed's
  // read-cost bound does not cover.
  const content = cleanText(post?.content, 2200);
  if (!content && !(Array.isArray(post?.media) && post.media.length)) {
    throw httpError('invalid-argument', 'A post needs text or media.');
  }

  const userSnap = await db.doc(`users/${uid}`).get();
  const userData = userSnap.exists ? userSnap.data() || {} : {};
  const authorIsPrivate = userData.isPrivate === true;

  const safeHttpUrl = (val) => {
    if (typeof val !== 'string' || !val.trim()) return null;
    try {
      const u = new URL(val.trim());
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString().slice(0, 2048) : null;
    } catch {
      return null;
    }
  };

  const cleanMedia = Array.isArray(post?.media)
    ? post.media.slice(0, 10).map((m, idx) => {
        if (!m || typeof m !== 'object') return null;
        const url = safeHttpUrl(m.url);
        if (!url) return null;
        const thumbnail = safeHttpUrl(m.thumbnail);
        const coverUrl = safeHttpUrl(m.coverUrl);
        return {
          url,
          type: cleanText(m.type, 20) || 'image',
          name: cleanText(m.name, 140) || '',
          alt: cleanText(m.alt, 500) || '',
          order: typeof m.order === 'number' ? m.order : idx,
          ...(thumbnail ? { thumbnail } : {}),
          ...(coverUrl ? { coverUrl } : {}),
          ...(typeof m.duration === 'number' && Number.isFinite(m.duration) ? { duration: m.duration } : {}),
        };
      }).filter(Boolean)
    : [];

  const postType = cleanText(post?.type, 30) || 'text';
  const normalizedHashtags = Array.isArray(post?.hashtags)
    ? [...new Set(post.hashtags.map((t) => cleanText(String(t || '').replace(/^#+/, '').toLowerCase(), 50)).filter(Boolean))].slice(0, 30)
    : [];

  const requestedPostId = cleanText(post?.clientPostId || post?.id, 160);
  const postRef = requestedPostId && !requestedPostId.includes('/')
    ? db.collection('posts').doc(requestedPostId)
    : db.collection('posts').doc();
  if (requestedPostId) {
    const existing = await postRef.get();
    if (existing.exists) {
      const existingData = existing.data() || {};
      if (existingData.authorId !== uid) {
        throw httpError('permission-denied', 'This post id is already in use.');
      }
      return {
        success: true,
        idempotentHit: true,
        post: { ...existingData, id: postRef.id },
      };
    }
  }
  const newPost = {
    id: postRef.id,
    authorId: uid,
    authorIsPrivate,
    // Author identity comes from the authenticated profile, never the request
    // body: a member could otherwise post as "Admin" with any avatar.
    authorName: cleanText(userData.displayName || userData.username, 120) || '',
    authorUsername: cleanText(userData.username, 60) || '',
    authorPhoto: safeHttpUrl(userData.photoURL) || '',
    communityId,
    content,
    contentJSON: post?.contentJSON && typeof post.contentJSON === 'object' ? post.contentJSON : null,
    type: postType,
    media: cleanMedia,
    mediaUrl: safeHttpUrl(post?.mediaUrl) || cleanMedia[0]?.url || '',
    videoUrl: safeHttpUrl(post?.videoUrl) || cleanMedia.find((m) => m.type === 'video')?.url || '',
    thumbnailUrl: safeHttpUrl(post?.thumbnailUrl) || cleanMedia[0]?.thumbnail || cleanMedia[0]?.coverUrl || cleanMedia[0]?.url || '',
    ...(postType === 'poll' && post?.poll && {
      poll: {
        // Same bound as the `posts` create rule (a callable bypasses rules).
        question: cleanText(post.poll.question || content, 300),
        options: Array.isArray(post.poll.options)
          ? post.poll.options.slice(0, 10).map((opt, idx) => {
              const rawText = typeof opt === 'string' ? opt : opt?.text;
              const rawId = typeof opt === 'object' && opt?.id ? opt.id : `opt_${idx}`;
              return {
                id: (cleanText(rawId, 40) || `opt_${idx}`).replace(/[^A-Za-z0-9_-]/g, '_'),
                text: cleanText(rawText, 120),
                votes: 0,
              };
            }).filter((o) => o.text)
          : [],
        totalVotes: 0,
        allowMultiple: Boolean(post.poll.allowMultiple),
        closesAt: post.poll.closesAt || null,
      },
    }),
    ...(postType === 'question' && {
      question: {
        text: cleanText(post?.question?.text || post?.question?.title || content, 500),
        title: cleanText(post?.question?.title || post?.question?.text || content, 300),
        details: cleanText(post?.question?.details || '', 2000),
        // A new question starts unanswered; bounty/closure/acceptance are
        // written only by the Q&A callables after publish.
        bounty: 0,
        closed: false,
        acceptedAnswerId: null,
        answers: [],
        totalAnswers: 0,
        bestAnswerId: null,
      },
    }),
    ...(postType === 'link' && post?.link && safeHttpUrl(post.link.url) && {
      link: {
        url: safeHttpUrl(post.link.url),
        title: cleanText(post.link.title || post.link.metadata?.title, 200) || '',
        description: cleanText(post.link.description || post.link.metadata?.description, 500) || '',
        image: safeHttpUrl(post.link.image || post.link.thumbnail || post.link.metadata?.image) || '',
        domain: cleanText(post.link.domain || post.link.metadata?.domain, 120) || '',
      },
    }),
    ...(postType === 'event' && post?.event && {
      event: {
        id: cleanText(post.event.id, 80) || null,
        title: cleanText(post.event.title, 160),
        description: cleanText(post.event.description, 2000),
        date: post.event.date || null,
        endDate: post.event.endDate || null,
        location: cleanText(post.event.location, 240),
        locationData: post.event.locationData || null,
        timezone: cleanText(post.event.timezone, 80) || null,
        coverImage: safeHttpUrl(post.event.coverImage) || '',
        rsvpEnabled: post.event.rsvpEnabled !== false,
        capacity: typeof post.event.capacity === 'number' && post.event.capacity > 0 ? post.event.capacity : null,
      },
    }),
    ...(postType === 'audio' && post?.audio && safeHttpUrl(post.audio.url) && {
      audio: {
        url: safeHttpUrl(post.audio.url),
        title: cleanText(post.audio.title, 140) || 'Untitled Audio',
        artist: cleanText(post.audio.artist, 100) || '',
        genre: cleanText(post.audio.genre, 50) || '',
        duration: typeof post.audio.duration === 'number' ? post.audio.duration : 0,
        ...(safeHttpUrl(post.audio.coverUrl) ? { coverUrl: safeHttpUrl(post.audio.coverUrl) } : {}),
      },
    }),
    ...(post?.location && typeof post.location === 'object' && {
      location: {
        name: cleanText(post.location.name || post.location.label || '', 200),
        ...(typeof post.location.lat === 'number' ? { lat: post.location.lat } : {}),
        ...(typeof post.location.lng === 'number' ? { lng: post.location.lng } : {}),
      },
    }),
    visibility: 'community',
    ...(post?.identityMeta && typeof post.identityMeta === 'object' ? { identityMeta: post.identityMeta } : {}),
    ...(post?.distributionSettings && typeof post.distributionSettings === 'object'
      ? { distributionSettings: post.distributionSettings }
      : {}),
    ...(post?.engagementControls && typeof post.engagementControls === 'object'
      ? { engagementControls: post.engagementControls }
      : {}),
    ...(post?.commercialDisclosure && typeof post.commercialDisclosure === 'object'
      ? { commercialDisclosure: post.commercialDisclosure }
      : {}),
    ...(post?.partnership && typeof post.partnership === 'object'
      ? { partnership: post.partnership }
      : {}),
    ...(post?.creatorPrograms && typeof post.creatorPrograms === 'object'
      ? { creatorPrograms: post.creatorPrograms }
      : {}),
    ...(post?.safetyAccessibility && typeof post.safetyAccessibility === 'object'
      ? { safetyAccessibility: post.safetyAccessibility }
      : {}),
    ...(post?.lifecycleSettings && typeof post.lifecycleSettings === 'object'
      ? { lifecycleSettings: post.lifecycleSettings }
      : {}),
    enableComments:
      post?.engagementControls?.commentMode === 'off'
        ? false
        : (post?.enableComments !== false && post?.allowComments !== false && post?.engagementControls?.enableComments !== false),
    commentsEnabled:
      post?.engagementControls?.commentMode === 'off'
        ? false
        : (post?.enableComments !== false && post?.allowComments !== false && post?.engagementControls?.enableComments !== false),
    allowComments:
      post?.engagementControls?.commentMode === 'off'
        ? false
        : (post?.allowComments !== false && post?.enableComments !== false && post?.engagementControls?.enableComments !== false),
    enableGifts:
      post?.enableGifts !== false &&
      post?.engagementControls?.enableGifts !== false &&
      post?.creatorPrograms?.enableGiftsForPost !== false,
    allowSharing: post?.allowSharing !== false && post?.engagementControls?.enableShares !== false,
    stats: { likes: 0, comments: 0, shares: 0, saves: 0, views: 0 },
    reactions: { like: 0, love: 0, laugh: 0, celebrate: 0, support: 0, insightful: 0 },
    hashtags: normalizedHashtags,
    mentions: Array.isArray(post?.mentions) ? post.mentions.slice(0, 30) : [],
    // Community posts bypass the client composer, so the server must stamp the
    // same discovery tokens the client create path writes; otherwise every
    // community post is invisible to search.
    searchTokens: buildPostSearchTokens({
      content,
      hashtags: normalizedHashtags,
      authorName: cleanText(userData.displayName || userData.username, 120) || '',
      authorUsername: cleanText(userData.username, 60) || '',
    }),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    publishedAt: FieldValue.serverTimestamp(),
    scheduledTime: post?.scheduledTime && !Number.isNaN(new Date(post.scheduledTime).getTime())
      ? new Date(post.scheduledTime)
      : null,
    // Canonical post shape: `expiresAt` is present (null = never expires) so the
    // client's `postReadableByViewer` get-rule never hits an absent field.
    expiresAt: post?.expiresAt && !Number.isNaN(new Date(post.expiresAt).getTime())
      ? new Date(post.expiresAt)
      : null,
    status: community.moderation?.contentApproval
      ? 'pending'
      : (post?.scheduledTime && new Date(post.scheduledTime).getTime() > Date.now() ? 'scheduled' : 'published'),
    isDeleted: false,
  };
  await postRef.set(newPost);

  return { success: true, post: { ...newPost, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } };
});

// ----------------------------------------------------------------------
//  community post approval queue
//
//  `contentApproval` makes `createCommunityPost` write `status: 'pending'`.
//  Without a reviewer path that status was terminal: the post never appeared in
//  the feed, never counted, and the setting was a dead control. These callables
//  are the reviewer surface.
// ----------------------------------------------------------------------
exports.getPendingCommunityPosts = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getPendingCommunityPosts', 60, 60000);

  const { communityId } = data || {};
  const { data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin', 'moderator']);

  const snap = await db.collection('posts')
    .where('communityId', '==', communityId)
    .where('visibility', '==', 'community')
    .where('status', '==', 'pending')
    .where('isDeleted', '==', false)
    .orderBy('createdAt', 'asc')
    .limit(50)
    .get();

  return {
    success: true,
    posts: snap.docs.map((d) => {
      const row = d.data() || {};
      return {
        id: d.id,
        ...row,
        createdAt: row.createdAt?.toDate?.()?.toISOString?.() || null,
      };
    }),
  };
});

exports.moderateCommunityPost = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'moderateCommunityPost', 60, 60000);

  const { communityId, postId, action } = data || {};
  if (!postId || typeof postId !== 'string') {
    throw httpError('invalid-argument', 'postId is required.');
  }
  if (!['approve', 'reject', 'remove'].includes(action)) {
    throw httpError('invalid-argument', 'action must be approve, reject or remove.');
  }

  const { data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin', 'moderator']);

  const postRef = db.collection('posts').doc(postId);
  const postSnap = await postRef.get();
  if (!postSnap.exists) throw httpError('not-found', 'Post not found.');
  const post = postSnap.data() || {};
  if (post.communityId !== communityId) {
    throw httpError('permission-denied', 'That post does not belong to this community.');
  }
  if (post.isDeleted === true && action !== 'remove') {
    throw httpError('failed-precondition', 'Post has been deleted.');
  }

  const patch = {
    moderatedBy: uid,
    moderatedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (action === 'approve') {
    if (post.status === 'published') return { success: true, alreadyPublished: true };
    if (post.status !== 'pending') {
      throw httpError('failed-precondition', 'Only a pending post can be approved.');
    }
    // A scheduled post stays scheduled after approval; the single scheduled
    // publisher flips it when due. Publishing it here would surface it early.
    const scheduledMs = post.scheduledTime?.toMillis?.()
      ?? (post.scheduledTime ? new Date(post.scheduledTime).getTime() : NaN);
    const publishNow = !(Number.isFinite(scheduledMs) && scheduledMs > Date.now());
    patch.status = publishNow ? 'published' : 'scheduled';
    patch.moderationStatus = 'approved';
    patch.publishedAt = publishNow ? FieldValue.serverTimestamp() : null;
  } else if (action === 'reject') {
    if (post.status !== 'pending') {
      throw httpError('failed-precondition', 'Only a pending post can be rejected.');
    }
    patch.status = 'rejected';
    patch.moderationStatus = 'rejected';
  } else {
    patch.status = 'deleted';
    patch.isDeleted = true;
    patch.deletedAt = FieldValue.serverTimestamp();
    patch.deletedBy = uid;
    patch.moderationStatus = 'removed';
  }
  await postRef.update(patch);

  if (post.authorId && post.authorId !== uid) {
    const actionLabel = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'removed';
    await writeNotification(post.authorId, {
      type: 'community_post_moderation',
      title: `Community post ${actionLabel}`,
      message: `Your post in "${cleanText(community.name, 80) || 'a community'}" was ${actionLabel}.`,
      senderId: uid,
      actionUrl: `/post/${postId}`,
      metadata: { postId, communityId, action, actionUrl: `/post/${postId}` },
    }).catch((err) => logger.warn('community post moderation notification failed', {
      postId,
      authorId: post.authorId,
      error: err.message,
    }));
  }

  await writeAudit(uid, `community_post_${action}`, postId, {
    communityId,
    authorId: post.authorId || null,
  }, 'post');

  return { success: true, status: patch.status };
});

// ----------------------------------------------------------------------
//  getMyCommunities — server-side read so a user's membership list does not
//  depend on a dynamic field-path query that Firestore rules cannot express.
// ----------------------------------------------------------------------
exports.getMyCommunities = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getMyCommunities', 60, 60000);

  const snap = await db
    .collection('communities')
    .where(`members.${uid}.role`, 'in', COMMUNITY_ROLES)
    .where('isDeleted', '==', false)
    .limit(MAX_COMMUNITY_READ)
    .get();
  return { success: true, communities: snap.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

// ======================================================================
//  PART 2: STRUCTURED COMMUNITY CHANNELS, MESSAGES & MODERATION
// ======================================================================
const { awardXpSafe } = require('./xpAward');
const { logger } = require('./logger');
const { writeNotification } = require('./notificationWriter');
const { cleanText } = require('./validation');

const DEFAULT_CHANNELS = [
  { id: 'general', name: 'general', type: 'discussion', description: 'General community discussion', isDefault: true, order: 1 },
  { id: 'announcements', name: 'announcements', type: 'announcements', description: 'Official leadership broadcasts', isDefault: true, order: 2 },
  { id: 'events', name: 'events', type: 'events', description: 'Upcoming gatherings & event updates', isDefault: true, order: 3 },
];

async function seedDefaultCommunityChannels(communityRef, creatorUid) {
  const batch = db.batch();
  for (const ch of DEFAULT_CHANNELS) {
    const chRef = communityRef.collection('channels').doc(ch.id);
    batch.set(chRef, {
      ...ch,
      communityId: communityRef.id,
      slug: ch.id,
      isLocked: false,
      slowModeSeconds: 0,
      messageCount: 0,
      createdBy: creatorUid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  }
  await batch.commit();
}

exports.getCommunityChannels = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getCommunityChannels', 60, 60000);

  const { communityId } = data || {};
  const { ref, data: community } = await loadCommunity(communityId);
  const membership = community.members?.[uid];

  if (community.privacy === 'secret' && !membership) {
    throw httpError('permission-denied', 'This community is private.');
  }
  if (community.privacy === 'private' && !membership) {
    return { success: true, channels: [] };
  }

  let snap = await ref.collection('channels').orderBy('order', 'asc').limit(50).get();
  if (snap.empty) {
    await seedDefaultCommunityChannels(ref, community.createdBy || uid);
    snap = await ref.collection('channels').orderBy('order', 'asc').limit(50).get();
  }

  const channels = snap.docs.map((d) => ({
    id: d.id,
    ...d.data(),
    createdAt: d.data().createdAt?.toDate?.()?.toISOString?.() || null,
    updatedAt: d.data().updatedAt?.toDate?.()?.toISOString?.() || null,
  }));
  return { success: true, channels };
});

exports.createCommunityChannel = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'createCommunityChannel', 15, 60000);

  const { communityId, name, type = 'discussion', description = '', slowModeSeconds = 0 } = data || {};
  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);

  const cleanedName = cleanText(name, 48).toLowerCase().replace(/[^a-z0-9-_ ]/g, '').trim();
  if (!cleanedName) throw httpError('invalid-argument', 'A valid channel name is required.');
  if (!['discussion', 'announcements', 'events'].includes(type)) {
    throw httpError('invalid-argument', 'type must be discussion, announcements, or events.');
  }

  const slug = cleanedName.replace(/\s+/g, '-');
  const existing = await ref.collection('channels').limit(30).get();
  if (existing.size >= 25) {
    throw httpError('failed-precondition', 'Maximum channel limit (25) reached for this community.');
  }

  const chRef = ref.collection('channels').doc();
  const channelDoc = {
    id: chRef.id,
    communityId,
    name: cleanedName,
    slug,
    type,
    description: cleanText(description, 240),
    isDefault: false,
    isLocked: false,
    slowModeSeconds: Math.min(Math.max(0, Number(slowModeSeconds) || 0), 3600),
    order: existing.size + 1,
    messageCount: 0,
    createdBy: uid,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  await chRef.set(channelDoc);
  await writeAudit(uid, 'community_channel_created', communityId, { channelId: chRef.id, name: cleanedName, type }, 'community');
  return { success: true, channel: { ...channelDoc, createdAt: new Date().toISOString() } };
});

exports.updateCommunityChannel = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'updateCommunityChannel', 25, 60000);

  const { communityId, channelId, name, description, isLocked, slowModeSeconds } = data || {};
  if (!channelId) throw httpError('invalid-argument', 'channelId is required.');

  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);

  const chRef = ref.collection('channels').doc(channelId);
  const chSnap = await chRef.get();
  if (!chSnap.exists) throw httpError('not-found', 'Channel not found.');

  const patch = { updatedAt: FieldValue.serverTimestamp() };
  if (typeof name === 'string' && name.trim()) patch.name = cleanText(name, 48).toLowerCase();
  if (typeof description === 'string') patch.description = cleanText(description, 240);
  if (typeof isLocked === 'boolean') patch.isLocked = isLocked;
  if (slowModeSeconds !== undefined) patch.slowModeSeconds = Math.min(Math.max(0, Number(slowModeSeconds) || 0), 3600);

  await chRef.update(patch);
  return { success: true, channelId };
});

exports.deleteCommunityChannel = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'deleteCommunityChannel', 10, 60000);

  const { communityId, channelId } = data || {};
  if (!channelId) throw httpError('invalid-argument', 'channelId is required.');

  const { ref, data: community } = await loadCommunity(communityId);
  assertRole(community, uid, ['owner', 'admin']);

  const chRef = ref.collection('channels').doc(channelId);
  const chSnap = await chRef.get();
  if (!chSnap.exists) throw httpError('not-found', 'Channel not found.');
  if (chSnap.data().isDefault) throw httpError('failed-precondition', 'Default community channels cannot be deleted.');

  await chRef.delete();
  await writeAudit(uid, 'community_channel_deleted', communityId, { channelId }, 'community');
  return { success: true, channelId };
});

exports.getChannelMessages = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getChannelMessages', 90, 60000);

  const { communityId, channelId, limit: rawLimit = 40, beforeId = null } = data || {};
  if (!channelId) throw httpError('invalid-argument', 'channelId is required.');

  const { ref, data: community } = await loadCommunity(communityId);
  const membership = community.members?.[uid];
  if ((community.privacy === 'private' || community.privacy === 'secret') && !membership) {
    throw httpError('permission-denied', 'Membership required to read private community channels.');
  }
  if (community.moderation?.bannedUsers?.includes(uid)) {
    throw httpError('permission-denied', 'You are banned from this community.');
  }

  const pageLimit = Math.min(Math.max(1, Number(rawLimit) || 40), 50);
  let q = ref.collection('channels').doc(channelId).collection('messages')
    .orderBy('createdAt', 'desc')
    .limit(pageLimit);

  if (beforeId && typeof beforeId === 'string') {
    const cursorSnap = await ref.collection('channels').doc(channelId).collection('messages').doc(beforeId).get();
    if (cursorSnap.exists) q = q.startAfter(cursorSnap);
  }

  const snap = await q.get();
  const hiddenAuthors = await resolveHiddenChannelAuthors(uid);
  const messages = snap.docs
    .filter((d) => d.data().isDeleted !== true)
    .map((d) => ({
      id: d.id,
      ...d.data(),
      createdAt: d.data().createdAt?.toDate?.()?.toISOString?.() || null,
    }))
    .filter((message) => !message.senderId || !hiddenAuthors.has(message.senderId))
    .reverse();

  return { success: true, messages, hasMore: snap.size === pageLimit };
});

exports.sendChannelMessage = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'sendChannelMessage', 40, 60000);

  const { communityId, channelId, content = '', type = 'text', sharedContent = null } = data || {};
  if (!channelId) throw httpError('invalid-argument', 'channelId is required.');

  const { ref, data: community } = await loadCommunity(communityId);
  const role = roleOf(community, uid);
  if (!role || role === 'restricted') {
    throw httpError('permission-denied', 'Active community membership required to post.');
  }
  if (community.moderation?.bannedUsers?.includes(uid)) {
    throw httpError('permission-denied', 'You are banned from this community.');
  }

  const chRef = ref.collection('channels').doc(channelId);
  const chSnap = await chRef.get();
  if (!chSnap.exists) throw httpError('not-found', 'Channel not found.');
  const channel = chSnap.data();

  const isStaff = ['owner', 'admin', 'moderator'].includes(role);
  if (channel.type === 'announcements' && !isStaff) {
    throw httpError('permission-denied', 'Only community leaders and moderators can post in Announcements.');
  }
  if (channel.isLocked && !isStaff) {
    throw httpError('permission-denied', 'This channel is currently locked.');
  }

  const slowDelay = Number(channel.slowModeSeconds || community.moderation?.slowModeDelay || 0);
  if (slowDelay > 0 && !isStaff) {
    await checkRateLimit(uid, `ch_slow_${communityId}_${channelId}`, 1, slowDelay * 1000);
  }

  const cleanedContent = cleanText(content, 4000);
  if (!cleanedContent && !sharedContent) {
    throw httpError('invalid-argument', 'Message text or shared content is required.');
  }

  const userSnap = await db.doc(`users/${uid}`).get();
  const u = userSnap.exists ? userSnap.data() : {};
  const msgRef = chRef.collection('messages').doc();

  const msgDoc = {
    id: msgRef.id,
    communityId,
    channelId,
    senderId: uid,
    senderName: u.displayName || u.username || null,
    senderPhoto: u.photoURL || null,
    senderRole: role,
    type: ['text', 'image', 'event_share', 'announcement'].includes(type) ? type : 'text',
    content: cleanedContent,
    sharedContent: sharedContent && typeof sharedContent === 'object' ? sharedContent : null,
    isPinned: false,
    isDeleted: false,
    createdAt: FieldValue.serverTimestamp(),
  };

  await msgRef.set(msgDoc);
  await chRef.update({
    messageCount: FieldValue.increment(1),
    lastMessageAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  // Anti-spam gated XP: only substantive contributions (>=12 chars) earn bounded daily XP
  if (cleanedContent.length >= 12) {
    await awardXpSafe(uid, 'community_channel_contribution', { source: `${communityId}:${channelId}:${msgRef.id}` });
  }

  // Broadcast announcement notifications (respecting recipient communityAnnouncements opt-out & mutes)
  if (channel.type === 'announcements') {
    const memberIds = Object.keys(community.members || {}).filter((id) => id !== uid).slice(0, 100);
    // One batched read for the recipients' preferences instead of one `get`
    // per member (100 sequential round trips inside a single message write).
    const settingsById = new Map();
    try {
      const snaps = await db.getAll(...memberIds.map((id) => db.collection('user_settings').doc(id)));
      snaps.forEach((snap) => { if (snap?.exists) settingsById.set(snap.id, snap.data() || {}); });
    } catch (err) {
      logger.warn('community announcement preference batch read failed', { error: err.message });
    }
    await Promise.allSettled(
      memberIds.map(async (memberId) => {
        const settings = settingsById.get(memberId) || {};
        const prefs = settings.notificationPreferences || null;
        if (prefs?.communityAnnouncements === false) return;
        // A community/channel mute is a real control: it must stop delivery,
        // not just persist a flag nothing reads.
        const mutes = settings.communityMutes?.[communityId] || null;
        if (mutes?.muted === true) return;
        if (Array.isArray(mutes?.mutedChannels) && mutes.mutedChannels.includes(channelId)) return;
        await writeNotification(memberId, {
          type: 'community_announcement',
          title: `${community.name} · #${channel.name}`,
          message: cleanedContent.slice(0, 140),
          senderId: uid,
          senderName: msgDoc.senderName,
          // Without a destination the tap was inert (N638): the inbox routed
          // only on postId/videoId/storyId/actionUrl and this type has none.
          actionUrl: `/community/${communityId}?tab=channels&channel=${channelId}`,
          metadata: { communityId, channelId, messageId: msgRef.id },
        }).catch((err) => logger.warn('community announcement notif failed', { memberId, error: err.message }));
      })
    );
  }

  return {
    success: true,
    message: { ...msgDoc, createdAt: new Date().toISOString() },
  };
});

exports.moderateChannelMessage = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'moderateChannelMessage', 40, 60000);

  const { communityId, channelId, messageId, action } = data || {};
  if (!channelId || !messageId || !['pin', 'unpin', 'delete'].includes(action)) {
    throw httpError('invalid-argument', 'communityId, channelId, messageId, and action (pin|unpin|delete) required.');
  }

  const { ref, data: community } = await loadCommunity(communityId);
  const role = roleOf(community, uid);
  const isStaff = ['owner', 'admin', 'moderator'].includes(role);

  const msgRef = ref.collection('channels').doc(channelId).collection('messages').doc(messageId);
  const msgSnap = await msgRef.get();
  if (!msgSnap.exists) throw httpError('not-found', 'Message not found.');
  const msg = msgSnap.data();

  if (action === 'delete') {
    if (!isStaff && msg.senderId !== uid) {
      throw httpError('permission-denied', 'Only staff or the message author can delete this message.');
    }
    if (msg.isDeleted !== true) {
      await msgRef.update({ isDeleted: true, deletedBy: uid, deletedAt: FieldValue.serverTimestamp() });
      // Keep the channel's message count a net count; a delete is a real
      // removal from the channel, not just a hidden row.
      await ref.collection('channels').doc(channelId).update({
        messageCount: FieldValue.increment(-1),
        updatedAt: FieldValue.serverTimestamp(),
      }).catch((err) => logger.warn('channel message count decrement failed', {
        communityId,
        channelId,
        error: err.message,
      }));
    }
  } else {
    if (!isStaff) {
      throw httpError('permission-denied', 'Only community leaders and moderators can pin messages.');
    }
    await msgRef.update({ isPinned: action === 'pin', pinnedBy: uid });
  }

  if (isStaff) {
    await writeAudit(uid, `channel_message_${action}`, communityId, { channelId, messageId }, 'community');
  }
  return { success: true, messageId, action };
});

