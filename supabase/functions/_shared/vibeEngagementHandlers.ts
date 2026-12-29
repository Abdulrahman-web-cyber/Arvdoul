// supabase/functions/_shared/vibeEngagementHandlers.ts
//
// Authoritative Arvdoul Vibes engagement & analytics handlers:
//   - reactToVibe (atomic curated semantic reactions + stats breakdown)
//   - replyToVibe (direct DM thread message delivery + story_replies + stats.replies)
//   - shareVibe (direct/group chat delivery + daily deduped link sharing + stats.shares)
//   - recordVibeEngagement (deduped view/completion/replay tracking + milestones)
//   - getVibeInsights (creator/admin-only viewer/reactor/gift/reply breakdown, block-filtered)

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreDocExists,
  firestoreGetDoc,
  firestoreRunAggregationQuery,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  isFirestoreConflictError,
  parseTimestampMs,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

const VIBE_REACTION_KEYS = new Set(['like', 'love', 'laugh', 'celebrate', 'wow', 'support', 'sad']);
const VIBE_REACTION_LABELS: Record<string, string> = {
  like: 'Like',
  love: 'Love',
  laugh: 'Laugh',
  celebrate: 'Celebrate',
  wow: 'Wow',
  support: 'Support',
  sad: 'Sad',
};
const VIBE_LEGACY_REACTION_MAP: Record<string, string> = {
  '👍': 'like',
  '❤️': 'love',
  '❤': 'love',
  '♥': 'love',
  '♥️': 'love',
  '💖': 'love',
  '😂': 'laugh',
  '🤣': 'laugh',
  '👏': 'celebrate',
  '🔥': 'celebrate',
  '🎉': 'celebrate',
  '😮': 'wow',
  '🤩': 'wow',
  '🤝': 'support',
  '💎': 'support',
  '🙌': 'support',
  '😢': 'sad',
  '😭': 'sad',
};
const VIBE_MILESTONES = [25, 100, 500, 1000];

function requireAdminCreds(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function stripVibeText(value: unknown, maxLen = 500): string {
  if (typeof value !== 'string') return '';
  return value.replace(/<[^>]*>/g, '').trim().slice(0, maxLen);
}

export function normalizeVibeReactionKey(input: unknown): string | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (VIBE_REACTION_KEYS.has(lower)) return lower;
  return VIBE_LEGACY_REACTION_MAP[trimmed] || null;
}

async function hasRestrictEdge(restricterId: string, restrictedId: string): Promise<boolean> {
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'restricts' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'restricterId' }, op: 'EQUAL', value: { stringValue: restricterId } } },
          { fieldFilter: { field: { fieldPath: 'restrictedId' }, op: 'EQUAL', value: { stringValue: restrictedId } } },
        ],
      },
    },
    limit: 1,
  }, { useAdmin: true });
  return rows.length > 0;
}

async function isMutualBlockedOrRestricted(uidA: string, uidB: string): Promise<boolean> {
  if (!uidA || !uidB || uidA === uidB) return false;
  if (await checkBlockedPairServer(uidA, uidB)) return true;
  try {
    const [r1, r2] = await Promise.all([
      hasRestrictEdge(uidA, uidB),
      hasRestrictEdge(uidB, uidA),
    ]);
    return r1 || r2;
  } catch {
    return true;
  }
}

async function hasFollowEdge(followerId: string, followingId: string): Promise<boolean> {
  if (!followerId || !followingId) return false;
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'follows' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: followerId } } },
          { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: followingId } } },
        ],
      },
    },
    limit: 1,
  }, { useAdmin: true });
  return rows.length > 0;
}

async function satisfiesVibeScope(
  ownerId: string,
  viewerId: string,
  scope: unknown,
  storyData: Record<string, unknown> = {},
): Promise<boolean> {
  if (!ownerId || !viewerId) return false;
  if (ownerId === viewerId) return true;
  const s = String(scope || 'everyone').toLowerCase();
  if (s === 'nobody' || s === 'private') return false;
  if (s === 'everyone' || s === 'public') return true;
  if (s === 'selected') {
    return Array.isArray(storyData.selectedUserIds) && storyData.selectedUserIds.map(String).includes(viewerId);
  }
  if (s === 'followers') {
    return hasFollowEdge(viewerId, ownerId);
  }
  if (s === 'connections' || s === 'friends') {
    const pairId = viewerId < ownerId ? `${viewerId}_${ownerId}` : `${ownerId}_${viewerId}`;
    const [f1, f2, pairExists] = await Promise.all([
      hasFollowEdge(viewerId, ownerId),
      hasFollowEdge(ownerId, viewerId),
      firestoreDocExists(`friend_pairs/${pairId}`, { useAdmin: true }).catch(() => false),
    ]);
    return (f1 && f2) || pairExists;
  }
  if (s === 'close_circle' || s === 'close_friends') {
    return firestoreDocExists(`users/${ownerId}/close_circle/${viewerId}`, { useAdmin: true }).catch(() => false);
  }
  return false;
}

async function resolveVibeForViewer(
  vibeId: string,
  viewerId: string,
): Promise<{ ok: true; story: Record<string, unknown> } | { ok: false; reason: string; story?: Record<string, unknown> }> {
  if (!vibeId) return { ok: false, reason: 'not_found' };
  const story = await firestoreGetDoc(`stories/${vibeId}`, { useAdmin: true });
  if (!story) return { ok: false, reason: 'not_found' };

  const ownerId = String(story.userId || story.ownerId || story.authorId || '');
  if (!ownerId) return { ok: false, reason: 'not_found' };

  if (story.isDeleted === true || story.status === 'removed' || story.moderationStatus === 'rejected') {
    return { ok: false, reason: 'removed', story };
  }
  const expiresMs = parseTimestampMs(story.expiresAt);
  if (ownerId !== viewerId && (story.status === 'expired' || (Number.isFinite(expiresMs) && expiresMs > 0 && expiresMs <= Date.now()))) {
    return { ok: false, reason: 'expired', story };
  }
  if (await isMutualBlockedOrRestricted(viewerId, ownerId)) {
    return { ok: false, reason: 'blocked', story };
  }

  const visibility = String(story.visibility || story.privacy || 'public').toLowerCase();
  const visible = await satisfiesVibeScope(ownerId, viewerId, visibility, story);
  if (!visible) {
    return { ok: false, reason: 'unauthorized', story };
  }

  if (visibility === 'public' && ownerId !== viewerId) {
    if (story.authorIsPrivate === true) {
      if (!(await hasFollowEdge(viewerId, ownerId))) {
        return { ok: false, reason: 'unauthorized', story };
      }
    } else {
      const ownerDoc = await firestoreGetDoc(`users/${ownerId}`, { useAdmin: true }).catch(() => null);
      if (ownerDoc?.isPrivate === true && !(await hasFollowEdge(viewerId, ownerId))) {
        return { ok: false, reason: 'unauthorized', story };
      }
    }
  }

  return { ok: true, story: { ...story, id: vibeId, userId: ownerId } };
}

async function canSendDirectMessage(senderId: string, recipientId: string): Promise<boolean> {
  if (!senderId || !recipientId || senderId === recipientId) return false;
  if (await checkBlockedPairServer(senderId, recipientId)) return false;

  const recipientDoc = await firestoreGetDoc(`users/${recipientId}`, { useAdmin: true }).catch(() => null);
  if (!recipientDoc) return false;

  const reqs = await firestoreBatchGetDocs(
    [`message_requests/${recipientId}_${senderId}`, `message_requests/${senderId}_${recipientId}`],
    { useAdmin: true },
  ).catch(() => ({} as Record<string, Record<string, unknown> | null>));
  for (const doc of Object.values(reqs)) {
    if (doc?.status === 'accepted') return true;
  }

  const settings = (recipientDoc.settings && typeof recipientDoc.settings === 'object')
    ? (recipientDoc.settings as Record<string, unknown>)
    : {};
  const privacy = (settings.privacy && typeof settings.privacy === 'object')
    ? (settings.privacy as Record<string, unknown>)
    : {};
  const scope = String(privacy.allowDMs || 'everyone').toLowerCase();
  if (scope === 'none') return false;
  if (scope === 'everyone') return true;
  if (scope === 'friends') {
    const [f1, f2] = await Promise.all([
      hasFollowEdge(senderId, recipientId),
      hasFollowEdge(recipientId, senderId),
    ]);
    return f1 && f2;
  }
  if (scope === 'followers') {
    return hasFollowEdge(senderId, recipientId);
  }
  return true;
}

function buildVibePreviewPayload(story: Record<string, unknown>): Record<string, unknown> {
  const media = (story.media && typeof story.media === 'object') ? (story.media as Record<string, unknown>) : {};
  const thumb =
    (typeof media.coverUrl === 'string' && media.coverUrl) ||
    (story.type === 'image' && typeof media.url === 'string' ? media.url : null) ||
    (typeof media.thumbnailUrl === 'string' ? media.thumbnailUrl : null) ||
    (typeof story.thumbnailUrl === 'string' ? story.thumbnailUrl : null) ||
    null;
  const expMs = parseTimestampMs(story.expiresAt);
  return {
    type: 'vibe',
    vibeId: String(story.id || story.__id || ''),
    storyId: String(story.id || story.__id || ''),
    creatorId: String(story.userId || story.ownerId || ''),
    mediaType: String(story.type || 'image'),
    previewUrl: thumb,
    caption: stripVibeText(story.content || story.caption || '', 120),
    backgroundColor: typeof story.backgroundColor === 'string' ? story.backgroundColor : null,
    expiresAtMs: Number.isFinite(expMs) && expMs > 0 ? expMs : null,
  };
}

async function notifyVibeEventSafely(
  supabase: SupabaseClient,
  params: {
    recipientId: string;
    senderId: string | null;
    senderName?: string | null;
    type: string;
    title: string;
    message: string;
    privateMessage?: string | null;
    metadata?: Record<string, unknown>;
    actionUrl: string;
    dedupKey?: string | null;
    storyVisibility?: string;
  },
): Promise<void> {
  const {
    recipientId,
    senderId,
    senderName = null,
    type,
    title,
    message,
    privateMessage = null,
    metadata = {},
    actionUrl,
    dedupKey = null,
    storyVisibility = 'public',
  } = params;
  if (!recipientId) return;
  if (senderId && recipientId === senderId) return;
  if (senderId && await checkBlockedPairServer(recipientId, senderId)) return;

  if (dedupKey) {
    const cleanKey = dedupKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 140);
    try {
      await firestoreCommitWrites([
        {
          update: {
            name: fullFirestoreDocResourceName(`vibe_idempotency/notif_${cleanKey}`),
            fields: encodeFirestoreFields({
              recipientId,
              type,
              createdAt: new Date(),
              expireAt: new Date(Date.now() + 24 * 3600000),
            }),
          },
          currentDocument: { exists: false },
        },
      ]);
    } catch (err) {
      if (isFirestoreConflictError(err)) return;
      throw err;
    }
  }

  const recipientDoc = await firestoreGetDoc(`users/${recipientId}`, { useAdmin: true }).catch(() => null);
  const settings = (recipientDoc?.settings && typeof recipientDoc.settings === 'object')
    ? (recipientDoc.settings as Record<string, unknown>)
    : {};
  const vibePrefs = (settings.vibes && typeof settings.vibes === 'object')
    ? (settings.vibes as Record<string, unknown>)
    : {};
  if (type === 'gift_received' && vibePrefs.giftNotifications === false) return;
  if (type !== 'gift_received' && vibePrefs.vibeNotifications === false) return;

  const isRestrictedAudience =
    storyVisibility === 'close_circle' || storyVisibility === 'selected' || storyVisibility === 'private';
  const safeBody = isRestrictedAudience && privateMessage ? privateMessage : message;

  await dispatchAuthoritativeNotification(supabase, {
    recipientId,
    type,
    title,
    message: safeBody,
    senderId,
    senderName,
    actionUrl,
    metadata,
    idempotencyKey: dedupKey ? `vibe_${dedupKey}` : undefined,
  }).catch(() => null);
}

// ---------------------------------------------------------------------------
// 1. reactToVibe
// ---------------------------------------------------------------------------
export async function handleReactToVibe(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `reactToVibe:${caller.uid}`, 40, 60);

  const vibeId = String(body.vibeId || body.storyId || '').trim();
  const rawReaction = body.reaction ?? body.emoji;
  const isRemoval = rawReaction === null || rawReaction === '' || rawReaction === 'remove';
  const reactionKey = isRemoval ? null : normalizeVibeReactionKey(rawReaction);

  if (!vibeId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'vibeId is required.');
  }
  if (!isRemoval && !reactionKey) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unsupported Vibe reaction.');
  }

  const access = await resolveVibeForViewer(vibeId, caller.uid);
  if (!access.ok) {
    throw new GatewayHttpError(
      access.reason === 'not_found' ? 404 : 403,
      access.reason === 'not_found' ? 'functions/not-found' : 'functions/permission-denied',
      'This Vibe is no longer available.',
    );
  }

  const storyOwnerId = String(access.story.userId);
  const reactPolicy = access.story.whoCanReact || (access.story.allowReactions === false ? 'nobody' : 'everyone');
  if (storyOwnerId !== caller.uid && !(await satisfiesVibeScope(storyOwnerId, caller.uid, reactPolicy, access.story))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Reactions are restricted on this Vibe.');
  }

  const reactorName = String(callerDoc?.displayName || callerDoc?.username || `user ${caller.uid.slice(0, 6)}`).slice(0, 80);
  const reactorAvatar = typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null;

  let finalResult: {
    userReaction: string | null;
    reactionBreakdown: Record<string, number>;
    totalReactions: number;
    isNewOrUpdated: boolean;
    creatorId: string;
    visibility: string;
  } | null = null;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const docs = await firestoreBatchGetDocs(
      [`stories/${vibeId}`, `stories/${vibeId}/reactions/${caller.uid}`],
      { useAdmin: true },
    );
    const s = docs[`stories/${vibeId}`];
    if (!s) throw new GatewayHttpError(404, 'functions/not-found', 'Vibe not found.');
    if (s.isDeleted === true || s.status === 'removed' || s.moderationStatus === 'rejected') {
      throw new GatewayHttpError(412, 'functions/failed-precondition', 'This Vibe is no longer active.');
    }
    const existingReaction = docs[`stories/${vibeId}/reactions/${caller.uid}`];
    const prevKey = existingReaction
      ? normalizeVibeReactionKey(existingReaction.reaction ?? existingReaction.reactionType ?? existingReaction.emoji)
      : null;

    const currentBreakdown: Record<string, number> = {};
    const stats = (s.stats && typeof s.stats === 'object') ? (s.stats as Record<string, unknown>) : {};
    const rawMap = (stats.reactionBreakdown && typeof stats.reactionBreakdown === 'object'
      ? stats.reactionBreakdown
      : (stats.reactions && typeof stats.reactions === 'object' ? stats.reactions : {})) as Record<string, unknown>;
    for (const [k, count] of Object.entries(rawMap)) {
      const normalized = normalizeVibeReactionKey(k);
      if (normalized) {
        currentBreakdown[normalized] = (currentBreakdown[normalized] || 0) + Math.max(0, Number(count) || 0);
      }
    }

    let nextKey: string | null = reactionKey;
    if (isRemoval || (prevKey && prevKey === reactionKey)) {
      nextKey = null;
    }

    if (prevKey && prevKey !== nextKey) {
      currentBreakdown[prevKey] = Math.max(0, (currentBreakdown[prevKey] || 0) - 1);
      if (currentBreakdown[prevKey] === 0) delete currentBreakdown[prevKey];
    }
    if (nextKey && nextKey !== prevKey) {
      currentBreakdown[nextKey] = (currentBreakdown[nextKey] || 0) + 1;
    }

    const totalReactions = Object.values(currentBreakdown).reduce((sum, n) => sum + (Number(n) || 0), 0);
    const now = new Date();
    const writes: Array<Record<string, unknown>> = [];

    if (nextKey === null) {
      if (existingReaction) {
        writes.push({
          delete: fullFirestoreDocResourceName(`stories/${vibeId}/reactions/${caller.uid}`),
          currentDocument: existingReaction.__updateTime ? { updateTime: String(existingReaction.__updateTime) } : { exists: true },
        });
      }
    } else {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`stories/${vibeId}/reactions/${caller.uid}`),
          fields: encodeFirestoreFields({
            userId: caller.uid,
            storyId: vibeId,
            targetType: 'vibe',
            reaction: nextKey,
            reactionType: nextKey,
            reactorName,
            reactorAvatar,
            createdAt: existingReaction?.createdAt ?? now,
            updatedAt: now,
          }),
        },
        currentDocument: existingReaction?.__updateTime
          ? { updateTime: String(existingReaction.__updateTime) }
          : { exists: false },
      });
    }

    const hasStatsObject = Boolean(s.stats && typeof s.stats === 'object');
    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`stories/${vibeId}`),
        fields: encodeFirestoreFields(
          hasStatsObject
            ? {
                stats: {
                  reactionBreakdown: currentBreakdown,
                  reactions: currentBreakdown,
                  totalReactions,
                },
                updatedAt: now,
              }
            : {
                stats: {
                  views: Number(s.viewsCount || s.viewCount || 0),
                  uniqueViewers: Number(s.viewsCount || s.viewCount || 0),
                  completions: 0,
                  replays: 0,
                  comments: 0,
                  shares: Number(s.sharesCount || s.shareCount || 0),
                  replies: Number(s.repliesCount || s.replyCount || 0),
                  gifts: 0,
                  giftCoins: 0,
                  totalReactions,
                  reactionBreakdown: currentBreakdown,
                  reactions: currentBreakdown,
                },
                updatedAt: now,
              },
        ),
      },
      updateMask: {
        fieldPaths: hasStatsObject
          ? ['stats.reactionBreakdown', 'stats.reactions', 'stats.totalReactions', 'updatedAt']
          : ['stats', 'updatedAt'],
      },
      currentDocument: s.__updateTime ? { updateTime: String(s.__updateTime) } : { exists: true },
    });

    try {
      await firestoreCommitWrites(writes);
      finalResult = {
        userReaction: nextKey,
        reactionBreakdown: currentBreakdown,
        totalReactions,
        isNewOrUpdated: Boolean(nextKey && nextKey !== prevKey),
        creatorId: String(s.userId || storyOwnerId),
        visibility: String(s.visibility || s.privacy || 'public'),
      };
      break;
    } catch (err) {
      if (isFirestoreConflictError(err) && attempt < 3) continue;
      if (isFirestoreConflictError(err)) {
        throw new GatewayHttpError(409, 'functions/aborted', 'Reaction state changed; please retry.');
      }
      throw err;
    }
  }

  if (!finalResult) {
    throw new GatewayHttpError(409, 'functions/aborted', 'Could not persist Vibe reaction.');
  }

  if (finalResult.isNewOrUpdated && finalResult.creatorId && finalResult.creatorId !== caller.uid && finalResult.userReaction) {
    const label = VIBE_REACTION_LABELS[finalResult.userReaction] || finalResult.userReaction;
    await notifyVibeEventSafely(supabase, {
      recipientId: finalResult.creatorId,
      senderId: caller.uid,
      senderName: reactorName,
      type: 'vibe_reaction',
      title: 'New Vibe reaction',
      message: `${reactorName} reacted (${label}) to your Vibe.`,
      privateMessage: 'Someone reacted to your Vibe.',
      metadata: {
        vibeId,
        storyId: vibeId,
        reaction: finalResult.userReaction,
        actionUrl: `/stories?vibeId=${encodeURIComponent(vibeId)}`,
      },
      actionUrl: `/stories?vibeId=${encodeURIComponent(vibeId)}`,
      dedupKey: `react_${vibeId}_${caller.uid}_${finalResult.userReaction}`,
      storyVisibility: finalResult.visibility,
    });
  }

  return {
    success: true,
    vibeId,
    storyId: vibeId,
    userReaction: finalResult.userReaction,
    reactionBreakdown: finalResult.reactionBreakdown,
    totalReactions: finalResult.totalReactions,
  };
}

// ---------------------------------------------------------------------------
// 2. replyToVibe
// ---------------------------------------------------------------------------
export async function handleReplyToVibe(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `replyToVibe:${caller.uid}`, 20, 60);

  const vibeId = String(body.vibeId || body.storyId || '').trim();
  const cleanText = stripVibeText(body.text ?? body.message ?? body.reply ?? '', 500);
  if (!vibeId || !cleanText) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'vibeId and non-empty reply text are required.');
  }

  const access = await resolveVibeForViewer(vibeId, caller.uid);
  if (!access.ok) {
    throw new GatewayHttpError(
      access.reason === 'not_found' ? 404 : 403,
      access.reason === 'not_found' ? 'functions/not-found' : 'functions/permission-denied',
      'This Vibe is no longer available.',
    );
  }

  const story = access.story;
  const ownerId = String(story.userId);
  if (ownerId === caller.uid) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'You cannot reply to your own Vibe.');
  }

  const replyPolicy = story.whoCanReply || (story.allowReplies === false ? 'nobody' : 'everyone');
  if (!(await satisfiesVibeScope(ownerId, caller.uid, replyPolicy, story))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Replies are restricted on this Vibe.');
  }
  if (!(await canSendDirectMessage(caller.uid, ownerId))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'This creator does not accept direct messages.');
  }

  const senderName = String(callerDoc?.displayName || callerDoc?.username || `user ${caller.uid.slice(0, 6)}`).slice(0, 80);
  const senderPhoto = typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null;

  const participants = [caller.uid, ownerId].sort();
  const conversationId = `direct_${participants.join('_')}`;
  const messageId = crypto.randomUUID();
  const attachment = buildVibePreviewPayload(story);
  const ttlExpiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

  let replyCount = 1;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const docs = await firestoreBatchGetDocs(
      [`conversations/${conversationId}`, `stories/${vibeId}`],
      { useAdmin: true },
    );
    const conv = docs[`conversations/${conversationId}`];
    const freshStory = docs[`stories/${vibeId}`];
    if (!freshStory) throw new GatewayHttpError(404, 'functions/not-found', 'Vibe not found.');
    if (
      freshStory.isDeleted === true ||
      freshStory.status === 'removed' ||
      freshStory.allowReplies === false ||
      freshStory.whoCanReply === 'nobody'
    ) {
      throw new GatewayHttpError(412, 'functions/failed-precondition', 'Replies are unavailable for this Vibe.');
    }

    const now = new Date();
    const existingStats = (freshStory.stats && typeof freshStory.stats === 'object')
      ? (freshStory.stats as Record<string, unknown>)
      : null;
    replyCount = (Number(existingStats?.replies) || 0) + 1;

    const writes: Array<Record<string, unknown>> = [];
    if (!conv) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`conversations/${conversationId}`),
          fields: encodeFirestoreFields({
            id: conversationId,
            type: 'direct',
            participants,
            participantCount: 2,
            createdBy: caller.uid,
            createdAt: now,
            updatedAt: now,
            lastActivity: now,
            isActive: true,
            isDeleted: false,
            lastRead: { [participants[0]]: null, [participants[1]]: null },
            mutedBy: [],
            silencedBy: [],
            pinnedBy: [],
            archivedBy: [],
            hiddenFor: [],
          }),
        },
        currentDocument: { exists: false },
      });
    } else {
      const hiddenFor = Array.isArray(conv.hiddenFor)
        ? conv.hiddenFor.map(String).filter((id) => id !== caller.uid && id !== ownerId)
        : [];
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`conversations/${conversationId}`),
          fields: encodeFirestoreFields({
            lastActivity: now,
            updatedAt: now,
            isActive: true,
            isDeleted: false,
            hiddenFor,
          }),
        },
        updateMask: { fieldPaths: ['lastActivity', 'updatedAt', 'isActive', 'isDeleted', 'hiddenFor'] },
        currentDocument: conv.__updateTime ? { updateTime: String(conv.__updateTime) } : { exists: true },
      });
    }

    writes.push(
      {
        update: {
          name: fullFirestoreDocResourceName(`conversations/${conversationId}/messages/${messageId}`),
          fields: encodeFirestoreFields({
            id: messageId,
            conversationId,
            senderId: caller.uid,
            senderName,
            senderPhoto,
            type: 'text',
            content: cleanText,
            encrypted: false,
            encryptedData: null,
            media: null,
            attachment,
            metadata: {
              type: 'vibe_reply',
              storyId: vibeId,
              vibeId,
              creatorId: ownerId,
              previewText: stripVibeText(story.content || story.caption || '', 120),
            },
            mentions: [],
            threadId: null,
            threadDepth: 0,
            reactions: {},
            isEdited: false,
            isDeleted: false,
            deletedFor: [],
            readBy: [caller.uid],
            deliveredTo: [],
            createdAt: now,
            updatedAt: now,
            ttlExpiresAt,
          }),
        },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`last_messages/${conversationId}`),
          fields: encodeFirestoreFields({
            messageId,
            text: cleanText.slice(0, 60),
            senderId: caller.uid,
            type: 'text',
            timestamp: now,
            updatedAt: now,
          }),
        },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`story_replies/${messageId}`),
          fields: encodeFirestoreFields({
            id: messageId,
            storyId: vibeId,
            vibeId,
            userId: caller.uid,
            authorId: caller.uid,
            toUserId: ownerId,
            conversationId,
            text: cleanText,
            createdAt: now,
          }),
        },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`stories/${vibeId}`),
          fields: encodeFirestoreFields({
            stats: existingStats ? { replies: replyCount } : { replies: replyCount },
            updatedAt: now,
          }),
        },
        updateMask: { fieldPaths: [existingStats ? 'stats.replies' : 'stats', 'updatedAt'] },
        currentDocument: freshStory.__updateTime ? { updateTime: String(freshStory.__updateTime) } : { exists: true },
      },
    );

    try {
      await firestoreCommitWrites(writes);
      break;
    } catch (err) {
      if (isFirestoreConflictError(err) && attempt < 3) continue;
      if (isFirestoreConflictError(err)) {
        throw new GatewayHttpError(409, 'functions/aborted', 'Conversation changed while replying; please retry.');
      }
      throw err;
    }
  }

  await notifyVibeEventSafely(supabase, {
    recipientId: ownerId,
    senderId: caller.uid,
    senderName,
    type: 'vibe_reply',
    title: 'New Vibe reply',
    message: `${senderName}: "${cleanText.slice(0, 80)}"`,
    privateMessage: `${senderName} replied to your Vibe.`,
    metadata: {
      vibeId,
      storyId: vibeId,
      conversationId,
      messageId,
      actionUrl: `/chat/${conversationId}`,
    },
    actionUrl: `/chat/${conversationId}`,
    dedupKey: `reply_${vibeId}_${messageId}`,
    storyVisibility: String(story.visibility || story.privacy || 'public'),
  });

  return {
    success: true,
    vibeId,
    storyId: vibeId,
    messageId,
    replyId: messageId,
    conversationId,
    replyCount,
  };
}

// ---------------------------------------------------------------------------
// 3. shareVibe
// ---------------------------------------------------------------------------
export async function handleShareVibe(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `shareVibe:${caller.uid}`, 25, 60);

  const vibeId = String(body.vibeId || body.storyId || '').trim();
  const mode = String(body.mode || 'link').toLowerCase();
  const caption = stripVibeText(body.caption || '', 300);
  const targetConversationIds = Array.isArray(body.conversationIds)
    ? Array.from(new Set(body.conversationIds.map((id) => String(id || '').trim()).filter(Boolean))).slice(0, 10)
    : (typeof body.conversationId === 'string' && body.conversationId.trim() ? [body.conversationId.trim()] : []);
  const recipientIds = Array.isArray(body.recipientIds)
    ? Array.from(new Set(body.recipientIds.map((id) => String(id || '').trim()).filter((id) => id && id !== caller.uid))).slice(0, 10)
    : [];

  if (!vibeId || !['direct', 'group', 'link'].includes(mode)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid vibeId and share mode are required.');
  }

  const access = await resolveVibeForViewer(vibeId, caller.uid);
  if (!access.ok) {
    throw new GatewayHttpError(
      access.reason === 'not_found' ? 404 : 403,
      access.reason === 'not_found' ? 'functions/not-found' : 'functions/permission-denied',
      'This Vibe cannot be shared.',
    );
  }
  const story = access.story;
  const ownerId = String(story.userId);
  const sharePolicy = story.whoCanShare || (story.allowSharing === false ? 'nobody' : 'followers');
  if (ownerId !== caller.uid && !(await satisfiesVibeScope(ownerId, caller.uid, sharePolicy, story))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Sharing is restricted on this Vibe.');
  }

  const visibility = String(story.visibility || story.privacy || 'public').toLowerCase();
  if (visibility === 'private') {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Private Vibes cannot be shared.');
  }
  if (mode === 'link' && visibility === 'selected') {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Selected-audience Vibes cannot be shared via link.');
  }

  const senderName = String(callerDoc?.displayName || callerDoc?.username || `user ${caller.uid.slice(0, 6)}`).slice(0, 80);
  const senderPhoto = typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null;
  const attachment = buildVibePreviewPayload(story);
  const deepLink = `/stories?vibeId=${encodeURIComponent(vibeId)}`;
  const shareDateKey = new Date().toISOString().slice(0, 10);
  const shareEventPath = (suffix: string) =>
    `vibe_share_events/${vibeId}_${caller.uid}_${String(suffix).replace(/[^A-Za-z0-9_-]/g, '_')}_${shareDateKey}`;

  const deliveredConversations: string[] = [];
  let linkShareIsNew = false;

  if (mode === 'direct' || mode === 'group') {
    interface ShareTarget {
      conversationId: string;
      participants: string[];
      conv?: Record<string, unknown> | null;
      createIfMissing: boolean;
    }
    const candidates: ShareTarget[] = [];

    for (const recipientId of recipientIds) {
      if (await isMutualBlockedOrRestricted(caller.uid, recipientId)) continue;
      if (ownerId !== recipientId && await isMutualBlockedOrRestricted(ownerId, recipientId)) continue;
      if (!(await canSendDirectMessage(caller.uid, recipientId))) continue;
      const recipientAllowed = visibility === 'public'
        ? true
        : await satisfiesVibeScope(ownerId, recipientId, visibility, story);
      if (!recipientAllowed) continue;
      const sorted = [caller.uid, recipientId].sort();
      candidates.push({ conversationId: `direct_${sorted.join('_')}`, participants: sorted, createIfMissing: true });
    }

    const convById = targetConversationIds.length
      ? await firestoreBatchGetDocs(
        targetConversationIds.map((cid) => `conversations/${cid}`),
        { useAdmin: true },
      ).catch(() => ({} as Record<string, Record<string, unknown> | null>))
      : {};

    for (const cid of targetConversationIds) {
      const conv = convById[`conversations/${cid}`];
      if (!conv) continue;
      const parts = Array.isArray(conv.participants) ? conv.participants.map(String) : [];
      if (!parts.includes(caller.uid) || conv.isDeleted === true) continue;

      if (conv.type === 'direct') {
        const otherId = parts.find((p) => p !== caller.uid);
        if (!otherId) continue;
        if (await isMutualBlockedOrRestricted(caller.uid, otherId)) continue;
        if (ownerId !== otherId && await isMutualBlockedOrRestricted(ownerId, otherId)) continue;
        if (!(await canSendDirectMessage(caller.uid, otherId))) continue;
        const allowed = visibility === 'public'
          ? true
          : await satisfiesVibeScope(ownerId, otherId, visibility, story);
        if (!allowed) continue;
        candidates.push({ conversationId: cid, conv, participants: parts, createIfMissing: false });
      } else {
        if (visibility !== 'public') continue;
        candidates.push({ conversationId: cid, conv, participants: parts, createIfMissing: false });
      }
    }

    if (candidates.length === 0) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'No eligible recipients can view this Vibe.');
    }

    const dedupTargets = new Map<string, ShareTarget>();
    for (const target of candidates) dedupTargets.set(target.conversationId, target);
    const allTargets = Array.from(dedupTargets.values());

    const eventDocs = await firestoreBatchGetDocs(
      allTargets.map((t) => shareEventPath(t.conversationId)),
      { useAdmin: true },
    ).catch(() => ({} as Record<string, Record<string, unknown> | null>));

    const freshTargets = allTargets.filter((t) => !eventDocs[shareEventPath(t.conversationId)]);
    if (freshTargets.length === 0) {
      return { success: true, alreadyShared: true, vibeId, storyId: vibeId, mode, sharedCount: 0, conversationIds: [], deepLink };
    }

    const missingConvReads = freshTargets.filter((t) => t.createIfMissing).map((t) => `conversations/${t.conversationId}`);
    const existingMissingConvs = missingConvReads.length
      ? await firestoreBatchGetDocs(missingConvReads, { useAdmin: true }).catch(() => ({} as Record<string, Record<string, unknown> | null>))
      : {};

    const now = new Date();
    const ttlExpiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
    const writes: Array<Record<string, unknown>> = [];

    for (const target of freshTargets) {
      const msgId = crypto.randomUUID();
      const convRecord = target.conv ?? existingMissingConvs[`conversations/${target.conversationId}`] ?? null;
      if (!convRecord) {
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(`conversations/${target.conversationId}`),
            fields: encodeFirestoreFields({
              id: target.conversationId,
              type: 'direct',
              participants: target.participants,
              participantCount: 2,
              createdBy: caller.uid,
              createdAt: now,
              updatedAt: now,
              lastActivity: now,
              isActive: true,
              isDeleted: false,
              lastRead: { [target.participants[0]]: null, [target.participants[1]]: null },
              mutedBy: [],
              silencedBy: [],
              pinnedBy: [],
              archivedBy: [],
              hiddenFor: [],
            }),
          },
        });
      } else {
        const unhideSet = new Set(
          convRecord.type === 'direct'
            ? [caller.uid, ...(target.participants || [])].filter(Boolean)
            : [caller.uid],
        );
        const hiddenFor = Array.isArray(convRecord.hiddenFor)
          ? convRecord.hiddenFor.map(String).filter((id) => !unhideSet.has(id))
          : [];
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(`conversations/${target.conversationId}`),
            fields: encodeFirestoreFields({
              lastActivity: now,
              updatedAt: now,
              isActive: true,
              isDeleted: false,
              hiddenFor,
            }),
          },
          updateMask: { fieldPaths: ['lastActivity', 'updatedAt', 'isActive', 'isDeleted', 'hiddenFor'] },
        });
      }

      writes.push(
        {
          update: {
            name: fullFirestoreDocResourceName(`conversations/${target.conversationId}/messages/${msgId}`),
            fields: encodeFirestoreFields({
              id: msgId,
              conversationId: target.conversationId,
              senderId: caller.uid,
              senderName,
              senderPhoto,
              type: 'text',
              content: caption || 'Shared a Vibe',
              encrypted: false,
              encryptedData: null,
              media: null,
              attachment,
              metadata: {
                type: 'vibe_share',
                storyId: vibeId,
                vibeId,
                creatorId: ownerId,
              },
              mentions: [],
              threadId: null,
              threadDepth: 0,
              reactions: {},
              isEdited: false,
              isDeleted: false,
              deletedFor: [],
              readBy: [caller.uid],
              deliveredTo: [],
              createdAt: now,
              updatedAt: now,
              ttlExpiresAt,
            }),
          },
        },
        {
          update: {
            name: fullFirestoreDocResourceName(`last_messages/${target.conversationId}`),
            fields: encodeFirestoreFields({
              messageId: msgId,
              text: caption ? caption.slice(0, 60) : 'Shared a Vibe',
              senderId: caller.uid,
              type: 'text',
              timestamp: now,
              updatedAt: now,
            }),
          },
        },
        {
          update: {
            name: fullFirestoreDocResourceName(shareEventPath(target.conversationId)),
            fields: encodeFirestoreFields({
              vibeId,
              userId: caller.uid,
              conversationId: target.conversationId,
              dateKey: shareDateKey,
              createdAt: now,
              expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            }),
          },
        },
      );
      deliveredConversations.push(target.conversationId);
    }

    writes.push({
      transform: {
        document: fullFirestoreDocResourceName(`stories/${vibeId}`),
        fieldTransforms: [
          { fieldPath: 'stats.shares', increment: { integerValue: String(deliveredConversations.length) } },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
    });

    await firestoreCommitWrites(writes);
  } else {
    const linkPath = shareEventPath('link');
    const existingLink = await firestoreGetDoc(linkPath, { useAdmin: true }).catch(() => null);
    if (!existingLink) {
      const now = new Date();
      await firestoreCommitWrites([
        {
          transform: {
            document: fullFirestoreDocResourceName(`stories/${vibeId}`),
            fieldTransforms: [
              { fieldPath: 'stats.shares', increment: { integerValue: '1' } },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
          },
        },
        {
          update: {
            name: fullFirestoreDocResourceName(linkPath),
            fields: encodeFirestoreFields({
              vibeId,
              userId: caller.uid,
              conversationId: null,
              dateKey: shareDateKey,
              createdAt: now,
              expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            }),
          },
          currentDocument: { exists: false },
        },
      ]).catch((err) => {
        if (!isFirestoreConflictError(err)) throw err;
      });
      linkShareIsNew = true;
    }
  }

  const shareDelta = mode === 'link' ? (linkShareIsNew ? 1 : 0) : deliveredConversations.length;
  if (shareDelta === 0) {
    return { success: true, alreadyShared: true, vibeId, storyId: vibeId, mode, sharedCount: 0, conversationIds: [], deepLink };
  }

  if (ownerId !== caller.uid) {
    await notifyVibeEventSafely(supabase, {
      recipientId: ownerId,
      senderId: caller.uid,
      senderName,
      type: 'vibe_share',
      title: 'Vibe shared',
      message: `${senderName} shared your Vibe.`,
      privateMessage: 'Someone shared your Vibe.',
      metadata: {
        vibeId,
        storyId: vibeId,
        actionUrl: deepLink,
      },
      actionUrl: deepLink,
      dedupKey: `share_${vibeId}_${caller.uid}`,
      storyVisibility: visibility,
    });
  }

  return {
    success: true,
    vibeId,
    storyId: vibeId,
    mode,
    sharedCount: shareDelta,
    conversationIds: deliveredConversations,
    deepLink,
  };
}

// ---------------------------------------------------------------------------
// 4. recordVibeEngagement
// ---------------------------------------------------------------------------
export async function handleRecordVibeEngagement(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `recordVibeEngagement:${caller.uid}`, 120, 60);

  const vibeId = String(body.vibeId || body.storyId || '').trim();
  const eventType = String(body.eventType || 'view').toLowerCase();
  if (!vibeId || !['view', 'completion', 'replay'].includes(eventType)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'vibeId and valid eventType are required.');
  }

  const access = await resolveVibeForViewer(vibeId, caller.uid);
  if (!access.ok) {
    throw new GatewayHttpError(
      access.reason === 'not_found' ? 404 : 403,
      access.reason === 'not_found' ? 'functions/not-found' : 'functions/permission-denied',
      'This Vibe is no longer available.',
    );
  }
  const ownerId = String(access.story.userId);
  if (ownerId === caller.uid) {
    return {
      success: true,
      vibeId,
      storyId: vibeId,
      ignoredOwner: true,
      stats: access.story.stats || {},
    };
  }

  const callerSettings = (callerDoc?.settings && typeof callerDoc.settings === 'object')
    ? (callerDoc.settings as Record<string, unknown>)
    : {};
  const callerVibePrefs = (callerSettings.vibes && typeof callerSettings.vibes === 'object')
    ? (callerSettings.vibes as Record<string, unknown>)
    : {};
  const showViewingActivity = callerVibePrefs.showViewingActivity !== false;
  const viewerName = showViewingActivity ? String(callerDoc?.displayName || callerDoc?.username || '') || null : null;
  const viewerAvatar = showViewingActivity && typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null;

  let txOut: {
    isNewView: boolean;
    creatorId: string;
    visibility: string;
    triggeredMilestones: number[];
    stats: Record<string, unknown>;
  } | null = null;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const docs = await firestoreBatchGetDocs(
      [`stories/${vibeId}`, `stories/${vibeId}/views/${caller.uid}`],
      { useAdmin: true },
    );
    const s = docs[`stories/${vibeId}`];
    if (!s) throw new GatewayHttpError(404, 'functions/not-found', 'Vibe not found.');
    const viewDoc = docs[`stories/${vibeId}/views/${caller.uid}`];
    const hasStatsObject = Boolean(s.stats && typeof s.stats === 'object');
    const stats = hasStatsObject ? { ...(s.stats as Record<string, unknown>) } : {};

    let nextViews = Number(stats.views ?? s.viewsCount ?? s.viewCount ?? 0) || 0;
    let nextUnique = Number(stats.uniqueViewers ?? nextViews) || 0;
    let nextCompletions = Number(stats.completions) || 0;
    let nextReplays = Number(stats.replays) || 0;
    let isNewView = false;

    const now = new Date();
    const writes: Array<Record<string, unknown>> = [];

    if (!viewDoc) {
      isNewView = true;
      nextViews += 1;
      nextUnique += 1;
      if (eventType === 'completion') nextCompletions += 1;
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`stories/${vibeId}/views/${caller.uid}`),
          fields: encodeFirestoreFields({
            viewerId: caller.uid,
            hiddenFromCreator: !showViewingActivity,
            viewerName,
            viewerAvatar,
            viewCount: 1,
            completed: eventType === 'completion',
            replayCount: 0,
            viewedAt: now,
            lastViewedAt: now,
          }),
        },
        currentDocument: { exists: false },
      });
    } else {
      const viewUpdate: Record<string, unknown> = {
        hiddenFromCreator: !showViewingActivity,
        viewerName,
        viewerAvatar,
        lastViewedAt: now,
      };
      if (eventType === 'completion' && !viewDoc.completed) {
        viewUpdate.completed = true;
        viewUpdate.completedAt = now;
        nextCompletions += 1;
      } else if (eventType === 'replay' && (Number(viewDoc.replayCount) || 0) < 5) {
        viewUpdate.replayCount = (Number(viewDoc.replayCount) || 0) + 1;
        nextReplays += 1;
      }
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(`stories/${vibeId}/views/${caller.uid}`),
          fields: encodeFirestoreFields(viewUpdate),
        },
        updateMask: { fieldPaths: Object.keys(viewUpdate) },
        currentDocument: viewDoc.__updateTime ? { updateTime: String(viewDoc.__updateTime) } : { exists: true },
      });
    }

    const milestonesAwarded = Array.isArray(s.milestonesAwarded) ? s.milestonesAwarded.map(Number) : [];
    const triggeredMilestones: number[] = [];
    for (const threshold of VIBE_MILESTONES) {
      if (nextViews >= threshold && !milestonesAwarded.includes(threshold)) {
        milestonesAwarded.push(threshold);
        triggeredMilestones.push(threshold);
      }
    }

    const updatedStats: Record<string, unknown> = {
      ...stats,
      views: nextViews,
      uniqueViewers: nextUnique,
      completions: nextCompletions,
      replays: nextReplays,
    };

    const storyFields: Record<string, unknown> = hasStatsObject
      ? {
          stats: {
            views: nextViews,
            uniqueViewers: nextUnique,
            completions: nextCompletions,
            replays: nextReplays,
          },
          updatedAt: now,
        }
      : {
          stats: {
            views: nextViews,
            uniqueViewers: nextUnique,
            completions: nextCompletions,
            replays: nextReplays,
            comments: 0,
            shares: Number(s.sharesCount || s.shareCount || 0),
            replies: Number(s.repliesCount || s.replyCount || 0),
            gifts: 0,
            giftCoins: 0,
            totalReactions: Number(s.reactionsCount || s.reactionCount || 0),
            reactionBreakdown: {},
            reactions: {},
          },
          updatedAt: now,
        };
    const fieldPaths = hasStatsObject
      ? ['stats.views', 'stats.uniqueViewers', 'stats.completions', 'stats.replays', 'updatedAt']
      : ['stats', 'updatedAt'];
    if (triggeredMilestones.length > 0) {
      storyFields.milestonesAwarded = milestonesAwarded;
      fieldPaths.push('milestonesAwarded');
    }

    writes.push({
      update: {
        name: fullFirestoreDocResourceName(`stories/${vibeId}`),
        fields: encodeFirestoreFields(storyFields),
      },
      updateMask: { fieldPaths },
      currentDocument: s.__updateTime ? { updateTime: String(s.__updateTime) } : { exists: true },
    });

    try {
      await firestoreCommitWrites(writes);
      txOut = {
        isNewView,
        creatorId: String(s.userId || ownerId),
        visibility: String(s.visibility || s.privacy || 'public'),
        triggeredMilestones,
        stats: updatedStats,
      };
      break;
    } catch (err) {
      if (isFirestoreConflictError(err) && attempt < 3) continue;
      if (isFirestoreConflictError(err)) {
        // Non-fatal conflict on high-volume views: return graceful success without failing viewer playback
        return { success: true, vibeId, storyId: vibeId, isNewView: false, stats };
      }
      throw err;
    }
  }

  if (!txOut) {
    return { success: true, vibeId, storyId: vibeId, isNewView: false, stats: access.story.stats || {} };
  }

  for (const milestone of txOut.triggeredMilestones) {
    await notifyVibeEventSafely(supabase, {
      recipientId: txOut.creatorId,
      senderId: null,
      type: 'vibe_milestone',
      title: `Vibe milestone: ${milestone} views`,
      message: `Your Vibe reached ${milestone} genuine views.`,
      metadata: {
        vibeId,
        storyId: vibeId,
        milestone,
        actionUrl: `/stories?vibeId=${encodeURIComponent(vibeId)}`,
      },
      actionUrl: `/stories?vibeId=${encodeURIComponent(vibeId)}`,
      dedupKey: `milestone_${vibeId}_${milestone}`,
      storyVisibility: txOut.visibility,
    });
  }

  return {
    success: true,
    vibeId,
    storyId: vibeId,
    isNewView: txOut.isNewView,
    stats: txOut.stats,
  };
}

// ---------------------------------------------------------------------------
// 5. getVibeInsights
// ---------------------------------------------------------------------------
export async function handleGetVibeInsights(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  await enforceRateLimit(supabase, `getVibeInsights:${caller.uid}`, 30, 60);

  const vibeId = String(body.vibeId || body.storyId || '').trim();
  if (!vibeId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'vibeId is required.');
  }

  const story =
    (await firestoreGetDoc(`stories/${vibeId}`, { useAdmin: true })) ||
    (await firestoreGetDoc(`archived_stories/${vibeId}`, { useAdmin: true }));
  if (!story) {
    throw new GatewayHttpError(404, 'functions/not-found', 'Vibe not found.');
  }
  const ownerId = String(story.userId || story.ownerId || story.authorId || '');
  if (ownerId !== caller.uid && !(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the creator can inspect Vibe insights.');
  }

  const creatorDoc = await firestoreGetDoc(`users/${ownerId}`, { useAdmin: true }).catch(() => null);
  const creatorSettings = (creatorDoc?.settings && typeof creatorDoc.settings === 'object')
    ? (creatorDoc.settings as Record<string, unknown>)
    : {};
  const vibePrefs = (creatorSettings.vibes && typeof creatorSettings.vibes === 'object')
    ? (creatorSettings.vibes as Record<string, unknown>)
    : {};
  const showReactionDetails = vibePrefs.showReactionDetails !== false;

  const [viewRows, reactionRows, giftRows, replyRows, outBlocks, inBlocks] = await Promise.all([
    firestoreRunQuery(`stories/${vibeId}`, {
      from: [{ collectionId: 'views' }],
      orderBy: [{ field: { fieldPath: 'lastViewedAt' }, direction: 'DESCENDING' }],
      limit: 100,
    }, { useAdmin: true }).catch(() => []),
    showReactionDetails
      ? firestoreRunQuery(`stories/${vibeId}`, {
        from: [{ collectionId: 'reactions' }],
        orderBy: [{ field: { fieldPath: 'updatedAt' }, direction: 'DESCENDING' }],
        limit: 100,
      }, { useAdmin: true }).catch(() => [])
      : Promise.resolve([]),
    firestoreRunQuery(`stories/${vibeId}`, {
      from: [{ collectionId: 'gifts' }],
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 100,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'story_replies' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'storyId' }, op: 'EQUAL', value: { stringValue: vibeId } } },
            { fieldFilter: { field: { fieldPath: 'toUserId' }, op: 'EQUAL', value: { stringValue: ownerId } } },
          ],
        },
      },
      limit: 100,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'EQUAL', value: { stringValue: ownerId } } },
      limit: 500,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'EQUAL', value: { stringValue: ownerId } } },
      limit: 500,
    }, { useAdmin: true }).catch(() => []),
  ]);

  const blockedSet = new Set<string>();
  for (const row of outBlocks) {
    if (row.blockedId) blockedSet.add(String(row.blockedId));
  }
  for (const row of inBlocks) {
    if (row.blockerId) blockedSet.add(String(row.blockerId));
  }

  const rawViewers = viewRows.filter((v) => !v.hiddenFromCreator && v.viewerId && String(v.viewerId) !== ownerId);
  const rawReactors = reactionRows.filter((r) => (r.userId || r.__id) && String(r.userId || r.__id) !== ownerId);
  const rawGifts = giftRows;
  const rawReplies = replyRows.filter((r) => {
    const uid = String(r.userId || r.authorId || '');
    return uid && uid !== ownerId;
  });

  const candidateIds = Array.from(new Set([
    ...rawViewers.map((v) => String(v.viewerId)),
    ...rawReactors.map((r) => String(r.userId || r.__id)),
    ...rawGifts.map((g) => String(g.senderId || '')).filter(Boolean),
    ...rawReplies.map((r) => String(r.userId || r.authorId || '')).filter(Boolean),
  ])).filter((id) => !blockedSet.has(id));

  const hydratedProfiles = candidateIds.length
    ? await firestoreBatchGetDocs(candidateIds.map((id) => `users/${id}`), { useAdmin: true }).catch(() => ({} as Record<string, Record<string, unknown> | null>))
    : {};

  const statsObj = (story.stats && typeof story.stats === 'object') ? (story.stats as Record<string, unknown>) : {};
  const reactionBreakdown: Record<string, number> = {};
  const rawBd = (statsObj.reactionBreakdown && typeof statsObj.reactionBreakdown === 'object'
    ? statsObj.reactionBreakdown
    : (statsObj.reactions && typeof statsObj.reactions === 'object' ? statsObj.reactions : {})) as Record<string, unknown>;
  for (const [k, count] of Object.entries(rawBd)) {
    const norm = normalizeVibeReactionKey(k);
    if (norm) reactionBreakdown[norm] = (reactionBreakdown[norm] || 0) + Math.max(0, Number(count) || 0);
  }
  const computedReactionsTotal = Object.values(reactionBreakdown).reduce((a, b) => a + b, 0);
  const totalReactions = Number(statsObj.totalReactions ?? story.reactionsCount ?? story.reactionCount ?? computedReactionsTotal) || 0;

  let repliesTotal = Number(statsObj.replies);
  if (!Number.isFinite(repliesTotal)) {
    try {
      const agg = await firestoreRunAggregationQuery('', {
        structuredQuery: {
          from: [{ collectionId: 'story_replies' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'storyId' }, op: 'EQUAL', value: { stringValue: vibeId } } },
                { fieldFilter: { field: { fieldPath: 'toUserId' }, op: 'EQUAL', value: { stringValue: ownerId } } },
              ],
            },
          },
        },
        aggregations: [{ alias: 'total', count: {} }],
      }, { useAdmin: true });
      repliesTotal = Number(agg.total) || rawReplies.length;
    } catch {
      repliesTotal = Number(story.repliesCount || story.replyCount || rawReplies.length) || 0;
    }
  }

  const normalizedStats = {
    views: Number(statsObj.views ?? story.viewsCount ?? story.viewCount ?? 0) || 0,
    uniqueViewers: Number(statsObj.uniqueViewers ?? statsObj.views ?? story.viewsCount ?? story.viewCount ?? 0) || 0,
    completions: Number(statsObj.completions) || 0,
    replays: Number(statsObj.replays) || 0,
    totalReactions,
    reactionBreakdown,
    replies: repliesTotal,
    viewerListTruncated: rawViewers.length >= 100,
    reactorListTruncated: rawReactors.length >= 100,
    giftListTruncated: rawGifts.length >= 100,
    replyListTruncated: rawReplies.length >= 100,
    shares: Number(statsObj.shares ?? story.sharesCount ?? story.shareCount ?? 0) || 0,
    gifts: Number(statsObj.gifts) || 0,
    giftCoins: Number(statsObj.giftCoins) || 0,
  };

  return {
    success: true,
    vibeId,
    storyId: vibeId,
    showReactionDetails,
    stats: normalizedStats,
    insights: normalizedStats,
    viewers: rawViewers
      .filter((v) => !blockedSet.has(String(v.viewerId)))
      .map((v) => {
        const uid = String(v.viewerId);
        const p = hydratedProfiles[`users/${uid}`] || {};
        const viewedAtMs = parseTimestampMs(v.lastViewedAt) || parseTimestampMs(v.viewedAt);
        return {
          userId: uid,
          displayName: p.displayName || p.username || v.viewerName || null,
          username: p.username || null,
          photoURL: p.photoURL || v.viewerAvatar || null,
          completed: Boolean(v.completed),
          viewedAtMs: Number.isFinite(viewedAtMs) && viewedAtMs > 0 ? viewedAtMs : null,
        };
      }),
    reactors: showReactionDetails
      ? rawReactors
          .filter((r) => !blockedSet.has(String(r.userId || r.__id)))
          .map((r) => {
            const uid = String(r.userId || r.__id);
            const p = hydratedProfiles[`users/${uid}`] || {};
            const updatedAtMs = parseTimestampMs(r.updatedAt) || parseTimestampMs(r.createdAt);
            return {
              userId: uid,
              displayName: p.displayName || p.username || r.reactorName || null,
              username: p.username || null,
              photoURL: p.photoURL || r.reactorAvatar || null,
              reaction: normalizeVibeReactionKey(r.reaction ?? r.reactionType ?? r.emoji),
              updatedAtMs: Number.isFinite(updatedAtMs) && updatedAtMs > 0 ? updatedAtMs : null,
            };
          })
      : [],
    gifts: rawGifts
      .filter((g) => !blockedSet.has(String(g.senderId || '')))
      .map((g) => {
        const uid = String(g.senderId || '');
        const p = hydratedProfiles[`users/${uid}`] || {};
        const createdAtMs = parseTimestampMs(g.createdAt);
        return {
          id: String(g.id || g.__id || ''),
          senderId: uid,
          displayName: p.displayName || p.username || g.senderName || null,
          photoURL: p.photoURL || g.senderAvatar || null,
          giftType: g.giftType,
          coins: Number(g.coins) || 0,
          createdAtMs: Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : null,
        };
      }),
    replies: rawReplies
      .filter((r) => !blockedSet.has(String(r.userId || r.authorId || '')))
      .sort((a, b) => {
        const bMs = parseTimestampMs(b.createdAt ?? b.timestamp) || 0;
        const aMs = parseTimestampMs(a.createdAt ?? a.timestamp) || 0;
        return bMs - aMs;
      })
      .map((r) => {
        const uid = String(r.userId || r.authorId || '');
        const p = hydratedProfiles[`users/${uid}`] || {};
        const createdAtMs = parseTimestampMs(r.createdAt ?? r.timestamp);
        return {
          id: String(r.id || r.__id || ''),
          userId: uid,
          displayName: p.displayName || p.username || null,
          username: p.username || null,
          photoURL: p.photoURL || null,
          text: String(r.text || ''),
          conversationId: r.conversationId || null,
          createdAtMs: Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : null,
        };
      }),
  };
}
