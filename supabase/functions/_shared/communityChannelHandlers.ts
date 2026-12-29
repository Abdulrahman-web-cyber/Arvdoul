// supabase/functions/_shared/communityChannelHandlers.ts
//
// Authoritative Community Spaces, Member Permissions, Community Posts/Approval Queue,
// Community Structured Channels + Messages, and Event Ticket Refunds / Cancellations.
// Executed inside `community-events-gateway`.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreDeleteDoc,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  parseTimestampMs,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import {
  GatewayHttpError,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

function requireAdminCreds(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function cleanText(raw: unknown, maxLen: number): string {
  return String(raw || '').replace(/<[^>]*>/g, '').trim().slice(0, maxLen);
}

function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href.slice(0, 2048) : null;
  } catch {
    return null;
  }
}

function roleOf(community: Record<string, unknown>, uid: string): string | null {
  const members = (community.members && typeof community.members === 'object')
    ? community.members as Record<string, { role?: string }>
    : {};
  return members[uid]?.role || null;
}

function assertRole(community: Record<string, unknown>, uid: string, allowed: string[]): void {
  const role = roleOf(community, uid);
  if (!role || !allowed.includes(role)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Insufficient community permissions.');
  }
}

async function loadCommunity(communityIdRaw: unknown): Promise<{ id: string; data: Record<string, unknown> }> {
  const communityId = typeof communityIdRaw === 'string' ? communityIdRaw.trim() : '';
  if (!communityId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'communityId is required.');
  const doc = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
  if (!doc || doc.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');
  return { id: communityId, data: doc };
}

function buildPostSearchTokens({
  content = '',
  hashtags = [],
  authorName = '',
  authorUsername = '',
}: {
  content?: string;
  hashtags?: string[];
  authorName?: string;
  authorUsername?: string;
}): string[] {
  const out = new Set<string>();
  const addTokens = (text: string) => {
    for (const part of String(text || '').toLowerCase().split(/[^a-z0-9_]+/)) {
      if (part.length >= 2) out.add(part.slice(0, 40));
    }
  };
  addTokens(content);
  addTokens(authorName);
  addTokens(authorUsername);
  for (const h of hashtags) addTokens(h);
  return [...out].slice(0, 40);
}

async function resolveHiddenAuthorSet(uid: string): Promise<Set<string>> {
  const [outBlocks, inBlocks, mutes] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'EQUAL', value: { stringValue: uid } } },
      limit: 500,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'EQUAL', value: { stringValue: uid } } },
      limit: 500,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'mutes' }],
      where: { fieldFilter: { field: { fieldPath: 'muterId' }, op: 'EQUAL', value: { stringValue: uid } } },
      limit: 500,
    }, { useAdmin: true }).catch(() => []),
  ]);
  const hidden = new Set<string>();
  for (const r of outBlocks) if (r.blockedId) hidden.add(String(r.blockedId));
  for (const r of inBlocks) if (r.blockerId) hidden.add(String(r.blockerId));
  for (const r of mutes) if (r.mutedId) hidden.add(String(r.mutedId));
  return hidden;
}

async function writeCommunityAudit(
  actorUid: string,
  action: string,
  targetId: string,
  details: Record<string, unknown>,
  targetType = 'community',
): Promise<void> {
  const auditId = `aud_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  await firestorePatchDoc(`moderation_logs/${auditId}`, {
    actorId: actorUid,
    actorUid,
    action,
    targetId,
    targetType,
    details,
    createdAt: new Date(),
  }, { useAdmin: true }).catch(() => null);
}

// ---------------------------------------------------------------------------
// Spaces & Permissions
// ---------------------------------------------------------------------------
export async function handleAddCommunitySpace(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `addCommunitySpace:${caller.uid}`, 30, 60);

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  assertRole(community, caller.uid, ['owner', 'admin']);
  const spaceObj = (body.space && typeof body.space === 'object') ? body.space as Record<string, unknown> : {};
  const name = cleanText(spaceObj.name, 60);
  if (!name) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A space name is required.');

  const newSpace = {
    id: `space_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name,
    type: ['discussion', 'announcements', 'qa', 'events'].includes(String(spaceObj.type || '')) ? String(spaceObj.type) : 'discussion',
    description: cleanText(spaceObj.description, 300),
    isDefault: false,
    createdAt: new Date().toISOString(),
  };

  const spaces = Array.isArray(community.spaces) ? [...community.spaces, newSpace] : [newSpace];
  await firestorePatchDoc(`communities/${communityId}`, { spaces, updatedAt: new Date() }, {
    useAdmin: true,
    fieldPaths: ['spaces', 'updatedAt'],
  });
  return { success: true, space: newSpace };
}

export async function handleRemoveCommunitySpace(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `removeCommunitySpace:${caller.uid}`, 30, 60);

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  assertRole(community, caller.uid, ['owner', 'admin']);
  const spaceId = typeof body.spaceId === 'string' ? body.spaceId.trim() : '';
  const spaces = Array.isArray(community.spaces) ? community.spaces as Array<Record<string, unknown>> : [];
  const space = spaces.find((s) => s.id === spaceId);
  if (!space) throw new GatewayHttpError(404, 'functions/not-found', 'Space not found.');
  if (space.isDefault) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Cannot remove a default space.');

  await firestorePatchDoc(`communities/${communityId}`, {
    spaces: spaces.filter((s) => s.id !== spaceId),
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: ['spaces', 'updatedAt'] });
  return { success: true };
}

export async function handleUpdateMemberPermissions(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `updateMemberPermissions:${caller.uid}`, 60, 60);

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  assertRole(community, caller.uid, ['owner', 'admin']);
  const targetUserId = typeof body.targetUserId === 'string' ? body.targetUserId.trim() : '';
  if (!targetUserId || !Array.isArray(body.permissions)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'targetUserId and permissions[] are required.');
  }
  const members = (community.members && typeof community.members === 'object')
    ? community.members as Record<string, Record<string, unknown>>
    : {};
  if (!members[targetUserId]) throw new GatewayHttpError(404, 'functions/not-found', 'That user is not a member.');

  const cleaned = body.permissions.filter((p): p is string => typeof p === 'string').slice(0, 50);
  await firestorePatchDoc(`communities/${communityId}`, {
    members: {
      [targetUserId]: { ...members[targetUserId], permissions: cleaned },
    },
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: [`members.${targetUserId}.permissions`, 'updatedAt'] });
  return { success: true };
}

// ---------------------------------------------------------------------------
// Community Posts & Moderation Queue
// ---------------------------------------------------------------------------
export async function handleCreateCommunityPost(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `createCommunityPost:${caller.uid}`, 60, 60);

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  const role = roleOf(community, caller.uid);
  if (!role) throw new GatewayHttpError(403, 'functions/permission-denied', 'Must be a member to post.');
  const banned = Array.isArray((community.moderation as Record<string, unknown> | undefined)?.bannedUsers)
    ? (community.moderation as Record<string, unknown[]>).bannedUsers.map(String)
    : [];
  if (banned.includes(caller.uid)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'You are banned from this community.');
  }

  const post = (body.post && typeof body.post === 'object') ? body.post as Record<string, unknown> : {};
  const content = cleanText(post.content, 2200);
  if (!content && !(Array.isArray(post.media) && post.media.length)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A post needs text or media.');
  }

  const requestedPostId = cleanText(post.clientPostId || post.id, 160);
  const postId = requestedPostId && !requestedPostId.includes('/')
    ? requestedPostId
    : `cpost_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;

  if (requestedPostId) {
    const existing = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true }).catch(() => null);
    if (existing) {
      if (existing.authorId !== caller.uid) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'This post id is already in use.');
      }
      return { success: true, idempotentHit: true, post: { ...existing, id: postId } };
    }
  }

  const userData = (await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true }).catch(() => null)) || {};
  const cleanMedia = Array.isArray(post.media)
    ? post.media.slice(0, 10).map((raw, idx) => {
        if (!raw || typeof raw !== 'object') return null;
        const m = raw as Record<string, unknown>;
        const url = safeHttpUrl(m.url);
        if (!url) return null;
        const thumb = safeHttpUrl(m.thumbnail);
        const cover = safeHttpUrl(m.coverUrl);
        return {
          url,
          type: cleanText(m.type, 20) || 'image',
          name: cleanText(m.name, 140) || '',
          alt: cleanText(m.alt, 500) || '',
          order: typeof m.order === 'number' ? m.order : idx,
          ...(thumb ? { thumbnail: thumb } : {}),
          ...(cover ? { coverUrl: cover } : {}),
          ...(typeof m.duration === 'number' && Number.isFinite(m.duration) ? { duration: m.duration } : {}),
        };
      }).filter((x): x is NonNullable<typeof x> => x !== null)
    : [];

  const postType = cleanText(post.type, 30) || 'text';
  const normalizedHashtags = Array.isArray(post.hashtags)
    ? [...new Set(post.hashtags.map((t) => cleanText(String(t || '').replace(/^#+/, '').toLowerCase(), 50)).filter(Boolean))].slice(0, 30)
    : [];
  const authorName = cleanText(userData.displayName || userData.username, 120) || '';
  const authorUsername = cleanText(userData.username, 60) || '';
  const eng = (post.engagementControls && typeof post.engagementControls === 'object')
    ? post.engagementControls as Record<string, unknown>
    : {};
  const commentsOff = eng.commentMode === 'off';
  const enableComments = !commentsOff && post.enableComments !== false && post.allowComments !== false && eng.enableComments !== false;
  const mod = (community.moderation && typeof community.moderation === 'object') ? community.moderation as Record<string, unknown> : {};
  const now = new Date();
  const scheduledMs = post.scheduledTime ? Date.parse(String(post.scheduledTime)) : NaN;
  const status = mod.contentApproval ? 'pending' : (Number.isFinite(scheduledMs) && scheduledMs > Date.now() ? 'scheduled' : 'published');

  const firstMediaUrl = cleanMedia[0]?.url || '';
  const videoMedia = cleanMedia.find((m) => m.type === 'video');
  const firstThumb = cleanMedia[0]?.thumbnail || cleanMedia[0]?.coverUrl || firstMediaUrl;

  const newPost: Record<string, unknown> = {
    id: postId,
    authorId: caller.uid,
    authorIsPrivate: userData.isPrivate === true,
    authorName,
    authorUsername,
    authorPhoto: safeHttpUrl(userData.photoURL) || '',
    communityId,
    content,
    contentJSON: post.contentJSON && typeof post.contentJSON === 'object' ? post.contentJSON : null,
    type: postType,
    media: cleanMedia,
    mediaUrl: safeHttpUrl(post.mediaUrl) || firstMediaUrl,
    videoUrl: safeHttpUrl(post.videoUrl) || videoMedia?.url || '',
    thumbnailUrl: safeHttpUrl(post.thumbnailUrl) || firstThumb,
    visibility: 'community',
    enableComments,
    commentsEnabled: enableComments,
    allowComments: enableComments,
    enableGifts: post.enableGifts !== false && eng.enableGifts !== false,
    allowSharing: post.allowSharing !== false && eng.enableShares !== false,
    stats: { likes: 0, comments: 0, shares: 0, saves: 0, views: 0 },
    reactions: { like: 0, love: 0, laugh: 0, celebrate: 0, support: 0, insightful: 0 },
    hashtags: normalizedHashtags,
    mentions: Array.isArray(post.mentions) ? post.mentions.slice(0, 30) : [],
    searchTokens: buildPostSearchTokens({ content, hashtags: normalizedHashtags, authorName, authorUsername }),
    createdAt: now,
    updatedAt: now,
    publishedAt: status === 'published' ? now : null,
    scheduledTime: Number.isFinite(scheduledMs) ? new Date(scheduledMs) : null,
    expiresAt: (() => {
      const expMs = parseTimestampMs(post.expiresAt);
      return Number.isFinite(expMs) ? new Date(expMs) : null;
    })(),
    status,
    isDeleted: false,
  };

  if (postType === 'poll' && post.poll && typeof post.poll === 'object') {
    const p = post.poll as Record<string, unknown>;
    newPost.poll = {
      question: cleanText(p.question || content, 300),
      options: Array.isArray(p.options)
        ? p.options.slice(0, 10).map((opt, idx) => {
            const o = (opt && typeof opt === 'object') ? opt as Record<string, unknown> : null;
            const rawText = typeof opt === 'string' ? opt : o?.text;
            const rawId = o?.id ? String(o.id) : `opt_${idx}`;
            return {
              id: (cleanText(rawId, 40) || `opt_${idx}`).replace(/[^A-Za-z0-9_-]/g, '_'),
              text: cleanText(rawText, 120),
              votes: 0,
            };
          }).filter((o) => o.text)
        : [],
      totalVotes: 0,
      allowMultiple: Boolean(p.allowMultiple),
      closesAt: p.closesAt || null,
    };
  }
  if (postType === 'question') {
    const q = (post.question && typeof post.question === 'object') ? post.question as Record<string, unknown> : {};
    newPost.question = {
      text: cleanText(q.text || q.title || content, 500),
      title: cleanText(q.title || q.text || content, 300),
      details: cleanText(q.details || '', 2000),
      bounty: 0,
      closed: false,
      acceptedAnswerId: null,
      answers: [],
      totalAnswers: 0,
      bestAnswerId: null,
    };
  }

  await firestorePatchDoc(`posts/${postId}`, newPost, { useAdmin: true });
  return {
    success: true,
    post: { ...newPost, createdAt: now.toISOString(), updatedAt: now.toISOString() },
  };
}

export async function handleGetPendingCommunityPosts(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `getPendingCommunityPosts:${caller.uid}`, 60, 60);

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  assertRole(community, caller.uid, ['owner', 'admin', 'moderator']);

  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'posts' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'communityId' }, op: 'EQUAL', value: { stringValue: communityId } } },
          { fieldFilter: { field: { fieldPath: 'visibility' }, op: 'EQUAL', value: { stringValue: 'community' } } },
          { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
          { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' }],
    limit: 50,
  }, { useAdmin: true });

  return {
    success: true,
    posts: rows.map((r) => ({ id: r.__id, ...r })),
  };
}

export async function handleModerateCommunityPost(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `moderateCommunityPost:${caller.uid}`, 60, 60);

  const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (!postId || !['approve', 'reject', 'remove'].includes(action)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId and action (approve|reject|remove) are required.');
  }

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  assertRole(community, caller.uid, ['owner', 'admin', 'moderator']);

  const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true });
  if (!post) throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
  if (post.communityId !== communityId) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'That post does not belong to this community.');
  }
  if (post.isDeleted === true && action !== 'remove') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Post has been deleted.');
  }

  const now = new Date();
  const patch: Record<string, unknown> = { moderatedBy: caller.uid, moderatedAt: now, updatedAt: now };
  if (action === 'approve') {
    if (post.status === 'published') return { success: true, alreadyPublished: true };
    if (post.status !== 'pending') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Only a pending post can be approved.');
    }
    const schedMs = post.scheduledTime ? Date.parse(String(post.scheduledTime)) : NaN;
    const publishNow = !(Number.isFinite(schedMs) && schedMs > Date.now());
    patch.status = publishNow ? 'published' : 'scheduled';
    patch.moderationStatus = 'approved';
    patch.publishedAt = publishNow ? now : null;
  } else if (action === 'reject') {
    if (post.status !== 'pending') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'Only a pending post can be rejected.');
    }
    patch.status = 'rejected';
    patch.moderationStatus = 'rejected';
  } else {
    patch.status = 'deleted';
    patch.isDeleted = true;
    patch.deletedAt = now;
    patch.deletedBy = caller.uid;
    patch.moderationStatus = 'removed';
  }

  await firestorePatchDoc(`posts/${postId}`, patch, { useAdmin: true, fieldPaths: Object.keys(patch) });
  if (post.authorId && post.authorId !== caller.uid) {
    const label = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'removed';
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: String(post.authorId),
      type: 'community_post_moderation',
      title: `Community post ${label}`,
      message: `Your post in "${cleanText(community.name, 80) || 'a community'}" was ${label}.`,
      senderId: caller.uid,
      actionUrl: `/post/${postId}`,
      metadata: { postId, communityId, action },
    }).catch(() => null);
  }

  await writeCommunityAudit(caller.uid, `community_post_${action}`, postId, {
    communityId,
    authorId: post.authorId || null,
  }, 'post');
  return { success: true, status: patch.status };
}

// ---------------------------------------------------------------------------
// Community Channels & Messages
// ---------------------------------------------------------------------------
const DEFAULT_CHANNELS = [
  { id: 'general', name: 'general', type: 'discussion', description: 'General community discussion', isDefault: true, order: 1 },
  { id: 'announcements', name: 'announcements', type: 'announcements', description: 'Official leadership broadcasts', isDefault: true, order: 2 },
  { id: 'events', name: 'events', type: 'events', description: 'Upcoming gatherings & event updates', isDefault: true, order: 3 },
];

export async function handleGetCommunityChannels(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `getCommunityChannels:${caller.uid}`, 60, 60);

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  const membership = roleOf(community, caller.uid);
  if (community.privacy === 'secret' && !membership) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'This community is private.');
  }
  if (community.privacy === 'private' && !membership) {
    return { success: true, channels: [] };
  }

  let rows = await firestoreRunQuery(`communities/${communityId}`, {
    from: [{ collectionId: 'channels' }],
    orderBy: [{ field: { fieldPath: 'order' }, direction: 'ASCENDING' }],
    limit: 50,
  }, { useAdmin: true });

  if (rows.length === 0) {
    const now = new Date();
    await firestoreCommitWrites(
      DEFAULT_CHANNELS.map((ch) => ({
        update: {
          name: fullFirestoreDocResourceName(`communities/${communityId}/channels/${ch.id}`),
          fields: encodeFirestoreFields({
            ...ch,
            communityId,
            slug: ch.id,
            isLocked: false,
            slowModeSeconds: 0,
            messageCount: 0,
            createdBy: community.createdBy || caller.uid,
            createdAt: now,
            updatedAt: now,
          }),
        },
      })),
    );
    rows = await firestoreRunQuery(`communities/${communityId}`, {
      from: [{ collectionId: 'channels' }],
      orderBy: [{ field: { fieldPath: 'order' }, direction: 'ASCENDING' }],
      limit: 50,
    }, { useAdmin: true });
  }

  return { success: true, channels: rows.map((d) => ({ id: d.__id, ...d })) };
}

export async function handleCreateCommunityChannel(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `createCommunityChannel:${caller.uid}`, 15, 60);

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  assertRole(community, caller.uid, ['owner', 'admin']);

  const cleanedName = cleanText(body.name, 48).toLowerCase().replace(/[^a-z0-9-_ ]/g, '').trim();
  const type = String(body.type || 'discussion').trim();
  if (!cleanedName) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid channel name is required.');
  if (!['discussion', 'announcements', 'events'].includes(type)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'type must be discussion, announcements, or events.');
  }

  const existing = await firestoreRunQuery(`communities/${communityId}`, {
    from: [{ collectionId: 'channels' }],
    limit: 30,
  }, { useAdmin: true });
  if (existing.length >= 25) {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'Maximum channel limit (25) reached for this community.');
  }

  const channelId = `ch_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  const channelDoc = {
    id: channelId,
    communityId,
    name: cleanedName,
    slug: cleanedName.replace(/\s+/g, '-'),
    type,
    description: cleanText(body.description || '', 240),
    isDefault: false,
    isLocked: false,
    slowModeSeconds: Math.min(Math.max(0, Number(body.slowModeSeconds) || 0), 3600),
    order: existing.length + 1,
    messageCount: 0,
    createdBy: caller.uid,
    createdAt: now,
    updatedAt: now,
  };
  await firestorePatchDoc(`communities/${communityId}/channels/${channelId}`, channelDoc, { useAdmin: true });
  await writeCommunityAudit(caller.uid, 'community_channel_created', communityId, { channelId, name: cleanedName, type }, 'community');
  return { success: true, channel: { ...channelDoc, createdAt: now.toISOString(), updatedAt: now.toISOString() } };
}

export async function handleUpdateCommunityChannel(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `updateCommunityChannel:${caller.uid}`, 25, 60);

  const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
  if (!channelId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'channelId is required.');

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  assertRole(community, caller.uid, ['owner', 'admin']);

  const ch = await firestoreGetDoc(`communities/${communityId}/channels/${channelId}`, { useAdmin: true });
  if (!ch) throw new GatewayHttpError(404, 'functions/not-found', 'Channel not found.');

  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if (typeof body.name === 'string' && body.name.trim()) patch.name = cleanText(body.name, 48).toLowerCase();
  if (typeof body.description === 'string') patch.description = cleanText(body.description, 240);
  if (typeof body.isLocked === 'boolean') patch.isLocked = body.isLocked;
  if (body.slowModeSeconds !== undefined) patch.slowModeSeconds = Math.min(Math.max(0, Number(body.slowModeSeconds) || 0), 3600);

  await firestorePatchDoc(`communities/${communityId}/channels/${channelId}`, patch, {
    useAdmin: true,
    fieldPaths: Object.keys(patch),
  });
  return { success: true, channelId };
}

export async function handleDeleteCommunityChannel(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `deleteCommunityChannel:${caller.uid}`, 10, 60);

  const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
  if (!channelId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'channelId is required.');

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  assertRole(community, caller.uid, ['owner', 'admin']);

  const ch = await firestoreGetDoc(`communities/${communityId}/channels/${channelId}`, { useAdmin: true });
  if (!ch) throw new GatewayHttpError(404, 'functions/not-found', 'Channel not found.');
  if (ch.isDefault) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Default community channels cannot be deleted.');

  await firestoreDeleteDoc(`communities/${communityId}/channels/${channelId}`);
  await writeCommunityAudit(caller.uid, 'community_channel_deleted', communityId, { channelId }, 'community');
  return { success: true, channelId };
}

export async function handleGetChannelMessages(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `getChannelMessages:${caller.uid}`, 90, 60);

  const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
  if (!channelId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'channelId is required.');

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  const membership = roleOf(community, caller.uid);
  if ((community.privacy === 'private' || community.privacy === 'secret') && !membership) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Membership required to read private community channels.');
  }
  const banned = Array.isArray((community.moderation as Record<string, unknown> | undefined)?.bannedUsers)
    ? (community.moderation as Record<string, unknown[]>).bannedUsers.map(String)
    : [];
  if (banned.includes(caller.uid)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'You are banned from this community.');
  }

  const pageLimit = Math.min(Math.max(1, Number(body.limit) || 40), 50);
  const beforeDoc = typeof body.beforeId === 'string' && body.beforeId.trim()
    ? await firestoreGetDoc(`communities/${communityId}/channels/${channelId}/messages/${body.beforeId.trim()}`, { useAdmin: true }).catch(() => null)
    : null;

  const queryObj: Record<string, unknown> = {
    from: [{ collectionId: 'messages' }],
    orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
    limit: pageLimit,
  };
  if (beforeDoc?.createdAt) {
    queryObj.startAt = { values: [{ timestampValue: String(beforeDoc.createdAt) }], before: false };
  }

  const [rows, hiddenAuthors] = await Promise.all([
    firestoreRunQuery(`communities/${communityId}/channels/${channelId}`, queryObj, { useAdmin: true }),
    resolveHiddenAuthorSet(caller.uid),
  ]);

  const messages = rows
    .filter((d) => d.isDeleted !== true)
    .map((d): Record<string, unknown> => ({ id: d.__id, ...d }))
    .filter((m) => !m.senderId || !hiddenAuthors.has(String(m.senderId)))
    .reverse();

  return { success: true, messages, hasMore: rows.length === pageLimit };
}

export async function handleSendChannelMessage(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `sendChannelMessage:${caller.uid}`, 40, 60);

  const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
  if (!channelId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'channelId is required.');

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  const role = roleOf(community, caller.uid);
  if (!role || role === 'restricted') {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Active community membership required to post.');
  }
  const mod = (community.moderation && typeof community.moderation === 'object') ? community.moderation as Record<string, unknown> : {};
  const banned = Array.isArray(mod.bannedUsers) ? mod.bannedUsers.map(String) : [];
  if (banned.includes(caller.uid)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'You are banned from this community.');
  }

  const ch = await firestoreGetDoc(`communities/${communityId}/channels/${channelId}`, { useAdmin: true });
  if (!ch) throw new GatewayHttpError(404, 'functions/not-found', 'Channel not found.');
  const isStaff = ['owner', 'admin', 'moderator'].includes(role);
  if (ch.type === 'announcements' && !isStaff) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only community leaders and moderators can post in Announcements.');
  }
  if (ch.isLocked && !isStaff) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'This channel is currently locked.');
  }

  const slowDelay = Number(ch.slowModeSeconds || mod.slowModeDelay || 0);
  if (slowDelay > 0 && !isStaff) {
    await enforceRateLimit(supabase, `ch_slow_${communityId}_${channelId}:${caller.uid}`, 1, Math.max(1, Math.round(slowDelay)));
  }

  const cleanedContent = cleanText(body.content || '', 4000);
  const sharedContent = body.sharedContent && typeof body.sharedContent === 'object' ? body.sharedContent : null;
  if (!cleanedContent && !sharedContent) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Message text or shared content is required.');
  }

  const user = (await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true }).catch(() => null)) || {};
  const msgId = `cmsg_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  const type = ['text', 'image', 'event_share', 'announcement'].includes(String(body.type || ''))
    ? String(body.type)
    : 'text';

  const msgDoc = {
    id: msgId,
    communityId,
    channelId,
    senderId: caller.uid,
    senderName: user.displayName || user.username || null,
    senderPhoto: user.photoURL || null,
    senderRole: role,
    type,
    content: cleanedContent,
    sharedContent,
    isPinned: false,
    isDeleted: false,
    createdAt: now,
  };

  await firestoreCommitWrites([
    {
      update: {
        name: fullFirestoreDocResourceName(`communities/${communityId}/channels/${channelId}/messages/${msgId}`),
        fields: encodeFirestoreFields(msgDoc),
      },
      currentDocument: { exists: false },
    },
    {
      update: {
        name: fullFirestoreDocResourceName(`communities/${communityId}/channels/${channelId}`),
        fields: encodeFirestoreFields({ lastMessageAt: now, updatedAt: now }),
      },
      updateMask: { fieldPaths: ['lastMessageAt', 'updatedAt'] },
      updateTransforms: [{ fieldPath: 'messageCount', increment: { integerValue: '1' } }],
    },
  ]);

  if (ch.type === 'announcements') {
    const members = (community.members && typeof community.members === 'object') ? Object.keys(community.members) : [];
    const recipientIds = members.filter((id) => id !== caller.uid).slice(0, 100);
    await Promise.allSettled(
      recipientIds.map((memberId) =>
        dispatchAuthoritativeNotification(supabase, {
          recipientId: memberId,
          type: 'community_announcement',
          title: `${String(community.name || 'Community')} · #${String(ch.name || 'announcements')}`,
          message: cleanedContent.slice(0, 140),
          senderId: caller.uid,
          actionUrl: `/community/${communityId}?tab=channels&channel=${channelId}`,
          metadata: { communityId, channelId, messageId: msgId },
        }),
      ),
    );
  }

  return { success: true, message: { ...msgDoc, createdAt: now.toISOString() } };
}

export async function handleModerateChannelMessage(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `moderateChannelMessage:${caller.uid}`, 40, 60);

  const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
  const messageId = typeof body.messageId === 'string' ? body.messageId.trim() : '';
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (!channelId || !messageId || !['pin', 'unpin', 'delete'].includes(action)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'communityId, channelId, messageId, and action (pin|unpin|delete) required.');
  }

  const { id: communityId, data: community } = await loadCommunity(body.communityId);
  const role = roleOf(community, caller.uid);
  const isStaff = Boolean(role && ['owner', 'admin', 'moderator'].includes(role));

  const msg = await firestoreGetDoc(`communities/${communityId}/channels/${channelId}/messages/${messageId}`, { useAdmin: true });
  if (!msg) throw new GatewayHttpError(404, 'functions/not-found', 'Message not found.');

  if (action === 'delete') {
    if (!isStaff && msg.senderId !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Only staff or the message author can delete this message.');
    }
    if (msg.isDeleted !== true) {
      const now = new Date();
      await firestoreCommitWrites([
        {
          update: {
            name: fullFirestoreDocResourceName(`communities/${communityId}/channels/${channelId}/messages/${messageId}`),
            fields: encodeFirestoreFields({ isDeleted: true, deletedBy: caller.uid, deletedAt: now }),
          },
          updateMask: { fieldPaths: ['isDeleted', 'deletedBy', 'deletedAt'] },
        },
        {
          update: {
            name: fullFirestoreDocResourceName(`communities/${communityId}/channels/${channelId}`),
            fields: encodeFirestoreFields({ updatedAt: now }),
          },
          updateMask: { fieldPaths: ['updatedAt'] },
          updateTransforms: [{ fieldPath: 'messageCount', increment: { integerValue: '-1' } }],
        },
      ]);
    }
  } else {
    if (!isStaff) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Only community leaders and moderators can pin messages.');
    }
    await firestorePatchDoc(`communities/${communityId}/channels/${channelId}/messages/${messageId}`, {
      isPinned: action === 'pin',
      pinnedBy: caller.uid,
    }, { useAdmin: true, fieldPaths: ['isPinned', 'pinnedBy'] });
  }

  if (isStaff) {
    await writeCommunityAudit(caller.uid, `channel_message_${action}`, communityId, { channelId, messageId }, 'community');
  }
  return { success: true, messageId, action };
}

// ---------------------------------------------------------------------------
// Event Ticket Refunds & Cancellations
// ---------------------------------------------------------------------------
export async function executeTicketRefund(
  supabase: SupabaseClient,
  {
    ticketId,
    callerUid,
    callerIsAdmin,
    reason,
  }: { ticketId: string; callerUid: string; callerIsAdmin: boolean; reason: string },
): Promise<Record<string, unknown>> {
  const ticket = await firestoreGetDoc(`event_tickets/${ticketId}`, { useAdmin: true });
  if (!ticket) throw new GatewayHttpError(404, 'functions/not-found', 'Ticket not found.');

  if (ticket.userId !== callerUid && ticket.organizerId !== callerUid && !callerIsAdmin) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the ticket holder, organizer, or admin may refund this ticket.');
  }
  if (ticket.status === 'refunded') {
    return {
      alreadyRefunded: true,
      ticketId,
      eventId: ticket.eventId,
      userId: ticket.userId,
      coinsRefunded: 0,
      wasSeat: false,
    };
  }
  if (ticket.status !== 'active') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', `Ticket cannot be refunded in status "${String(ticket.status)}".`);
  }

  const coinsPaid = Math.max(0, Math.round(Number(ticket.coinsPaid) || 0));
  const creatorShareMinor = Math.max(0, Math.round(Number(ticket.creatorEarningsMinor) || 0));
  const buyerId = String(ticket.userId || '');
  const now = new Date();

  let newBuyerBalance: number | null = null;
  if (coinsPaid > 0 && buyerId) {
    const { data: ledgerRes, error: ledgerErr } = await supabase.rpc('arvdoul_apply_ledger_entry', {
      p_idempotency_key: `event_ticket_refund_${ticketId}`,
      p_entry_type: 'event_ticket_refund',
      p_currency: 'COIN',
      p_debit_uid: 'system:event_ticket_refund',
      p_credit_uid: buyerId,
      p_amount_minor: coinsPaid,
      p_actor_uid: callerUid,
      p_reference_type: 'event_ticket',
      p_reference_id: ticketId,
      p_provider: 'internal',
      p_metadata: { eventId: ticket.eventId, reason },
    });
    if (ledgerErr) {
      throw new GatewayHttpError(500, 'functions/internal', ledgerErr.message);
    }
    const row = (Array.isArray(ledgerRes) ? ledgerRes[0] : ledgerRes) as Record<string, unknown> | null;
    if (row?.credit_balance_after != null) {
      newBuyerBalance = Number(row.credit_balance_after);
    }
  }

  const writes: Array<Record<string, unknown>> = [
    {
      update: {
        name: fullFirestoreDocResourceName(`event_tickets/${ticketId}`),
        fields: encodeFirestoreFields({
          status: 'refunded',
          refundReason: reason.slice(0, 300),
          refundedBy: callerUid,
          refundedAt: now,
          updatedAt: now,
        }),
      },
      updateMask: { fieldPaths: ['status', 'refundReason', 'refundedBy', 'refundedAt', 'updatedAt'] },
    },
  ];

  if (coinsPaid > 0 && buyerId && newBuyerBalance != null) {
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`users_private/${buyerId}`),
        fields: encodeFirestoreFields({ coins: newBuyerBalance, updatedAt: now }),
      },
      updateMask: { fieldPaths: ['coins', 'updatedAt'] },
    });
  }

  if (ticket.organizerId && creatorShareMinor > 0) {
    const bal = await firestoreGetDoc(`creator_balances/${String(ticket.organizerId)}`, { useAdmin: true }).catch(() => null);
    if (bal) {
      let rem = creatorShareMinor;
      const pending = Math.max(0, Math.round(Number(bal.pendingMinor) || 0));
      const available = Math.max(0, Math.round(Number(bal.availableMinor) || 0));
      const dedPending = Math.min(pending, rem);
      rem -= dedPending;
      const dedAvailable = Math.min(available, rem);
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`creator_balances/${String(ticket.organizerId)}`),
          fields: encodeFirestoreFields({
            pendingMinor: pending - dedPending,
            availableMinor: available - dedAvailable,
            updatedAt: now,
          }),
        },
        updateMask: { fieldPaths: ['pendingMinor', 'availableMinor', 'updatedAt'] },
      });
    }
  }

  await firestoreCommitWrites(writes);

  const eventId = ticket.eventId ? String(ticket.eventId) : '';
  let wasSeat = false;
  if (eventId && buyerId) {
    const eventDoc = await firestoreGetDoc(`events/${eventId}`, { useAdmin: true }).catch(() => null);
    if (eventDoc) {
      const attendees = (eventDoc.attendees && typeof eventDoc.attendees === 'object')
        ? { ...(eventDoc.attendees as Record<string, Record<string, unknown>>) }
        : {};
      const attendee = attendees[buyerId];
      wasSeat = attendee?.status === 'registered' || attendee?.status === 'checked_in';
      delete attendees[buyerId];
      const patch: Record<string, unknown> = { attendees, updatedAt: now };
      const maskFields = ['attendees', 'updatedAt'];
      const transforms: Array<Record<string, unknown>> = [];
      if (wasSeat) {
        transforms.push({ fieldPath: 'stats.attendeeCount', increment: { integerValue: '-1' } });
        const ticketsObj = (eventDoc.tickets && typeof eventDoc.tickets === 'object')
          ? (eventDoc.tickets as Record<string, unknown>)
          : null;
        if (ticketsObj && Array.isArray(ticketsObj.tiers) && ticket.tierName) {
          const targetLower = String(ticket.tierName).trim().toLowerCase();
          let updatedOne = false;
          const nextTiers = (ticketsObj.tiers as Array<Record<string, unknown>>).map((t) => {
            if (!updatedOne && String(t?.name || '').trim().toLowerCase() === targetLower) {
              updatedOne = true;
              return { ...t, soldCount: Math.max(0, Number(t?.soldCount || 0) - 1) };
            }
            return t;
          });
          if (updatedOne) {
            patch.tickets = { ...ticketsObj, tiers: nextTiers };
            maskFields.push('tickets');
          }
        }
      }
      await firestoreCommitWrites([
        {
          update: {
            name: fullFirestoreDocResourceName(`events/${eventId}`),
            fields: encodeFirestoreFields(patch),
          },
          updateMask: { fieldPaths: maskFields },
          ...(transforms.length > 0 ? { updateTransforms: transforms } : {}),
        },
        {
          update: {
            name: fullFirestoreDocResourceName(`users/${buyerId}`),
            fields: encodeFirestoreFields({ updatedAt: now }),
          },
          updateMask: { fieldPaths: ['updatedAt'] },
          updateTransforms: [
            { fieldPath: 'attendingEvents', removeAllFromArray: { values: [{ stringValue: eventId }] } },
          ],
        },
      ]).catch(() => null);
    }
  }

  return {
    success: true,
    alreadyRefunded: false,
    ticketId,
    eventId,
    userId: buyerId,
    coinsRefunded: coinsPaid,
    wasSeat,
  };
}

export async function handleRefundEventTicket(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `refundEventTicket:${caller.uid}`, 15, 60);

  const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
  const ticketId = typeof body.ticketId === 'string' && body.ticketId.trim()
    ? body.ticketId.trim()
    : (eventId ? `${eventId}_${caller.uid}` : '');
  if (!ticketId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'ticketId or eventId is required.');

  const reason = cleanText(body.reason || 'requested_by_user', 300) || 'requested_by_user';
  const callerIsAdmin = await checkIsAdminCaller(caller);
  const result = await executeTicketRefund(supabase, {
    ticketId,
    callerUid: caller.uid,
    callerIsAdmin,
    reason,
  });

  if (callerIsAdmin && result.userId && result.userId !== caller.uid && !result.alreadyRefunded) {
    await writeCommunityAudit(caller.uid, 'admin_refund_event_ticket', ticketId, {
      eventId: result.eventId || eventId || null,
      targetUserId: result.userId,
      coinsRefunded: result.coinsRefunded || 0,
      reason,
    }, 'event_ticket');
  }
  return result;
}

export async function handleCancelEventAndRefundTickets(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `cancelEventAndRefundTickets:${caller.uid}`, 10, 60);

  const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
  if (!eventId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'eventId is required.');

  const reason = cleanText(body.reason || 'event_cancelled_by_organizer', 300) || 'event_cancelled_by_organizer';
  const callerIsAdmin = await checkIsAdminCaller(caller);
  const eventDoc = await firestoreGetDoc(`events/${eventId}`, { useAdmin: true });
  if (!eventDoc) throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');

  if (eventDoc.organizerId !== caller.uid && !callerIsAdmin) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the event organizer or an admin can cancel this event.');
  }

  if (eventDoc.status !== 'cancelled') {
    const now = new Date();
    await firestorePatchDoc(`events/${eventId}`, {
      status: 'cancelled',
      cancellationReason: reason,
      cancelledAt: now,
      cancelledBy: caller.uid,
      updatedAt: now,
    }, { useAdmin: true, fieldPaths: ['status', 'cancellationReason', 'cancelledAt', 'cancelledBy', 'updatedAt'] });
  }

  let refundedCount = 0;
  let failedCount = 0;
  let totalCoinsRefunded = 0;

  const tickets = await firestoreRunQuery('', {
    from: [{ collectionId: 'event_tickets' }],
    where: { fieldFilter: { field: { fieldPath: 'eventId' }, op: 'EQUAL', value: { stringValue: eventId } } },
    limit: 500,
  }, { useAdmin: true });

  for (const tDoc of tickets) {
    if (tDoc.status !== 'active' || !tDoc.__id) continue;
    try {
      const res = await executeTicketRefund(supabase, {
        ticketId: String(tDoc.__id),
        callerUid: caller.uid,
        callerIsAdmin: true,
        reason,
      });
      if (!res.alreadyRefunded) {
        refundedCount += 1;
        totalCoinsRefunded += Number(res.coinsRefunded || 0);
        if (res.userId) {
          await dispatchAuthoritativeNotification(supabase, {
            recipientId: String(res.userId),
            type: 'event_update',
            senderId: 'system',
            title: 'Event cancelled — ticket refunded',
            message: `"${String(eventDoc.title || 'Event')}" was cancelled. ${Number(res.coinsRefunded || 0)} coins have been returned to your wallet.`,
            actionUrl: `/event/${eventId}`,
            metadata: { eventId, ticketId: tDoc.__id, coinsRefunded: res.coinsRefunded || 0 },
          }).catch(() => null);
        }
      }
    } catch {
      failedCount += 1;
    }
  }

  if (callerIsAdmin && eventDoc.organizerId !== caller.uid) {
    await writeCommunityAudit(caller.uid, 'admin_cancel_event_and_refund', eventId, {
      organizerId: eventDoc.organizerId || null,
      refundedCount,
      failedCount,
      totalCoinsRefunded,
      reason,
    }, 'event');
  }

  return {
    success: failedCount === 0,
    eventId,
    status: 'cancelled',
    refundedCount,
    failedCount,
    totalCoinsRefunded,
  };
}
