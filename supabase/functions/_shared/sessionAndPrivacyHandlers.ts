// supabase/functions/_shared/sessionAndPrivacyHandlers.ts
//
// Multi-device security session management (`registerDeviceSession`,
// `listDeviceSessions`, `revokeDeviceSession`, `revokeAllSessions`) and GDPR
// Article 20 portable account export (`exportUserData`).

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  revokeFirebaseRefreshTokens,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import {
  GatewayHttpError,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

const MAX_EXPORT_DOCS_PER_COLLECTION = 500;
const ALLOWED_PLATFORMS = new Set(['web', 'ios', 'android', 'desktop']);

function cleanDeviceId(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().slice(0, 128) : '';
}

function cleanDeviceLabel(raw: unknown): string {
  const cleaned = typeof raw === 'string' ? raw.trim().slice(0, 120) : '';
  return cleaned || 'Web Browser';
}

const MAX_DEVICE_SESSIONS = 20;

export async function handleRegisterDeviceSession(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `dev_reg:${caller.uid}`, 20, 60);
  const deviceId = cleanDeviceId(body.deviceId);
  if (!deviceId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'deviceId is required.');
  }
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/failed-precondition',
      'Device session registry requires Firebase Admin credentials configured in Supabase Edge Secrets.',
    );
  }

  const label = cleanDeviceLabel(body.label);
  const platform = ALLOWED_PLATFORMS.has(String(body.platform || '')) ? String(body.platform) : 'web';
  const sessionPath = `user_devices/${caller.uid}/sessions/${deviceId}`;
  const existing = await firestoreGetDoc(sessionPath, { useAdmin: true }).catch(() => null);
  const isNew = !existing;
  const now = new Date();

  await firestorePatchDoc(
    sessionPath,
    {
      deviceId,
      userId: caller.uid,
      label,
      platform,
      revoked: false,
      lastSeenAt: now,
      createdAt: isNew ? now : (existing?.createdAt || now),
    },
    { useAdmin: true },
  );

  if (isNew) {
    // Match the Firebase path: keep the newest 20 sessions and drop the rest.
    const sessions = await firestoreRunQuery(
      `user_devices/${caller.uid}`,
      { from: [{ collectionId: 'sessions' }], limit: 100 },
      { useAdmin: true },
    ).catch(() => []);
    if (sessions.length > MAX_DEVICE_SESSIONS) {
      const sorted = sessions
        .filter((row) => row.__id && row.__id !== deviceId)
        .sort((a, b) => {
          const aTime = Date.parse(String(a.lastSeenAt || a.createdAt || '')) || 0;
          const bTime = Date.parse(String(b.lastSeenAt || b.createdAt || '')) || 0;
          return bTime - aTime;
        });
      const excess = sorted.slice(MAX_DEVICE_SESSIONS - 1);
      if (excess.length > 0) {
        await firestoreCommitWrites(
          excess.map((row) => ({ delete: fullFirestoreDocResourceName(`user_devices/${caller.uid}/sessions/${String(row.__id)}`) })),
        ).catch(() => null);
      }
    }

    await dispatchAuthoritativeNotification(supabase, {
      recipientId: caller.uid,
      type: 'security_alert',
      title: 'New device signed in',
      message: `${label} signed in to your account. If this was not you, sign out of all devices and change your password.`,
      actionUrl: '/settings',
      metadata: { deviceId, platform },
      idempotencyKey: `new_device_${caller.uid}_${deviceId}`,
    }).catch(() => null);
  }

  return { success: true, deviceId, isNew };
}

export async function handleListDeviceSessions(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `dev_list:${caller.uid}`, 30, 60);
  const useAdmin = getFirebaseAdminAvailability().configured;
  const queryBase = {
    from: [{ collectionId: 'sessions' }],
    limit: 25,
  };

  let docs = await firestoreRunQuery(
    `user_devices/${caller.uid}`,
    {
      ...queryBase,
      orderBy: [{ field: { fieldPath: 'lastSeenAt' }, direction: 'DESCENDING' }],
    },
    { callerToken: caller.token, useAdmin },
  ).catch(() => null);

  if (!docs) {
    docs = await firestoreRunQuery(
      `user_devices/${caller.uid}`,
      queryBase,
      { callerToken: caller.token, useAdmin },
    );
  }

  const sessions = (docs || []).map((d) => ({
    id: String(d.__id || d.deviceId || ''),
    ...d,
    lastSeenAt: typeof d.lastSeenAt === 'string' ? d.lastSeenAt : null,
    createdAt: typeof d.createdAt === 'string' ? d.createdAt : null,
  }));

  return { success: true, sessions };
}

export async function handleRevokeDeviceSession(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
) {
  await enforceRateLimit(supabase, `dev_rev:${caller.uid}`, 20, 60);
  const deviceId = cleanDeviceId(body.deviceId);
  if (!deviceId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'deviceId is required.');
  }
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/failed-precondition',
      'Device session removal requires Firebase Admin credentials configured in Supabase Edge Secrets.',
    );
  }

  const sessionPath = `user_devices/${caller.uid}/sessions/${deviceId}`;
  const existing = await firestoreGetDoc(sessionPath, { useAdmin: true });
  if (!existing) {
    throw new GatewayHttpError(404, 'functions/not-found', 'No such device session.');
  }

  await firestorePatchDoc(
    sessionPath,
    { revoked: true, revokedAt: new Date() },
    { useAdmin: true, fieldPaths: ['revoked', 'revokedAt'] },
  );

  return {
    success: true,
    deviceId,
    revoked: true,
    note: 'Removed from the list; use revokeAllSessions to invalidate tokens.',
  };
}

export async function handleRevokeAllSessions(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `dev_rev_all:${caller.uid}`, 10, 60);
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/failed-precondition',
      'Global session revocation requires Firebase Admin credentials configured in Supabase Edge Secrets.',
    );
  }

  const { validSinceSec } = await revokeFirebaseRefreshTokens(caller.uid);

  const sessions = await firestoreRunQuery(
    `user_devices/${caller.uid}`,
    { from: [{ collectionId: 'sessions' }], limit: 100 },
    { useAdmin: true },
  ).catch(() => []);

  const now = new Date();
  if (sessions.length > 0) {
    const writes = sessions
      .filter((s) => s.__id)
      .map((s) => ({
        update: {
          name: fullFirestoreDocResourceName(`user_devices/${caller.uid}/sessions/${String(s.__id)}`),
          fields: encodeFirestoreFields({ revoked: true, revokedAt: now }),
        },
        updateMask: { fieldPaths: ['revoked', 'revokedAt'] },
      }));
    if (writes.length > 0) {
      await firestoreCommitWrites(writes).catch(() => null);
    }
  }

  await firestorePatchDoc(
    `moderation_logs/audit_${crypto.randomUUID()}`,
    {
      adminId: caller.uid,
      action: 'sessions_revoked_all',
      targetId: caller.uid,
      targetType: 'user',
      details: { count: sessions.length, validSinceSec },
      createdAt: now,
    },
    { useAdmin: true },
  ).catch(() => null);

  return { success: true, revokedCount: sessions.length, validSinceSec };
}

async function collectWhere(
  collectionId: string,
  fieldPath: string,
  value: string,
  callerToken: string,
  useAdmin: boolean,
): Promise<Array<Record<string, unknown>>> {
  const docs = await firestoreRunQuery(
    '',
    {
      from: [{ collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath },
          op: 'EQUAL',
          value: { stringValue: value },
        },
      },
      limit: MAX_EXPORT_DOCS_PER_COLLECTION,
    },
    { callerToken, useAdmin },
  );
  return docs.map((d) => ({ id: d.__id, ...d }));
}

async function collectSubcollection(
  parentPath: string,
  collectionId: string,
  callerToken: string,
  useAdmin: boolean,
): Promise<Array<Record<string, unknown>>> {
  const docs = await firestoreRunQuery(
    parentPath,
    {
      from: [{ collectionId }],
      limit: MAX_EXPORT_DOCS_PER_COLLECTION,
    },
    { callerToken, useAdmin },
  );
  return docs.map((d) => ({ id: d.__id, ...d }));
}

async function collectArrayContains(
  collectionId: string,
  fieldPath: string,
  value: string,
  callerToken: string,
  useAdmin: boolean,
): Promise<Array<Record<string, unknown>>> {
  const docs = await firestoreRunQuery(
    '',
    {
      from: [{ collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath },
          op: 'ARRAY_CONTAINS',
          value: { stringValue: value },
        },
      },
      limit: MAX_EXPORT_DOCS_PER_COLLECTION,
    },
    { callerToken, useAdmin },
  );
  return docs.map((d) => ({ id: d.__id, ...d }));
}

async function safeCollect(
  label: string,
  fn: () => Promise<Array<Record<string, unknown>>>,
  warnings: string[],
): Promise<Array<Record<string, unknown>>> {
  try {
    return await fn();
  } catch (err) {
    warnings.push(`${label}: ${err instanceof Error ? err.message : 'read failed'}`);
    return [];
  }
}

export async function handleExportUserData(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `export_data:${caller.uid}`, 1, 300);
  const useAdmin = getFirebaseAdminAvailability().configured;
  const uid = caller.uid;

  const warnings: string[] = [];
  const safeCollectDoc = async (
    label: string,
    fn: () => Promise<Record<string, unknown> | null>,
  ): Promise<Record<string, unknown> | null> => {
    try {
      return await fn();
    } catch (err) {
      warnings.push(`${label}: ${err instanceof Error ? err.message : 'read failed'}`);
      return null;
    }
  };

  const [
    profile,
    privateProfile,
    settings,
    posts,
    videos,
    commentsByUser,
    commentsByAuthor,
    storiesByUser,
    storiesByOwner,
    highlights,
    reels,
    following,
    followers,
    blocks,
    savedPosts,
    likedPosts,
  ] = await Promise.all([
    safeCollectDoc('profile', () => firestoreGetDoc(`users/${uid}`, { callerToken: caller.token, useAdmin })),
    safeCollectDoc('privateProfile', () => firestoreGetDoc(`users_private/${uid}`, { callerToken: caller.token, useAdmin })),
    safeCollectDoc('settings', () => firestoreGetDoc(`user_settings/${uid}`, { callerToken: caller.token, useAdmin })),
    safeCollect('posts', () => collectWhere('posts', 'authorId', uid, caller.token, useAdmin), warnings),
    safeCollect('videos', () => collectWhere('videos', 'userId', uid, caller.token, useAdmin), warnings),
    safeCollect('comments/userId', () => collectWhere('comments', 'userId', uid, caller.token, useAdmin), warnings),
    safeCollect('comments/authorId', () => collectWhere('comments', 'authorId', uid, caller.token, useAdmin), warnings),
    safeCollect('stories/userId', () => collectWhere('stories', 'userId', uid, caller.token, useAdmin), warnings),
    safeCollect('stories/ownerId', () => collectWhere('stories', 'ownerId', uid, caller.token, useAdmin), warnings),
    safeCollect('highlights', () => collectWhere('highlights', 'userId', uid, caller.token, useAdmin), warnings),
    safeCollect('reels', () => collectWhere('reels', 'userId', uid, caller.token, useAdmin), warnings),
    safeCollect('follows/following', () => collectWhere('follows', 'followerId', uid, caller.token, useAdmin), warnings),
    safeCollect('follows/followers', () => collectWhere('follows', 'followingId', uid, caller.token, useAdmin), warnings),
    safeCollect('blocks', () => collectWhere('blocks', 'blockerId', uid, caller.token, useAdmin), warnings),
    safeCollect('saved_posts', () => collectSubcollection(`users/${uid}`, 'saved_posts', caller.token, useAdmin), warnings),
    safeCollect('liked_posts', () => collectSubcollection(`users/${uid}`, 'liked_posts', caller.token, useAdmin), warnings),
  ]);

  const [
    savedVideos,
    notifications,
    profileDetails,
    profileCreator,
    deviceDoc,
    deviceSessions,
    followRequestsOut,
    followRequestsIn,
    mutes,
    restricts,
    supportTickets,
    coinTransactions,
    giftTransactionsSent,
    giftTransactionsReceived,
    videoPurchases,
    eventTickets,
    orders,
    creatorEarnings,
    reportDocs,
  ] = await Promise.all([
    safeCollect('saved_videos', () => collectSubcollection(`users/${uid}`, 'saved_videos', caller.token, useAdmin), warnings),
    safeCollect('notifications', () => collectSubcollection(`users/${uid}`, 'notifications', caller.token, useAdmin), warnings),
    safeCollect('profile_info/details', () => firestoreGetDoc(`users/${uid}/profile_info/details`, { callerToken: caller.token, useAdmin }).then((d) => (d ? [d] : [])), warnings),
    safeCollect('profile_info/creator', () => firestoreGetDoc(`users/${uid}/profile_info/creator`, { callerToken: caller.token, useAdmin }).then((d) => (d ? [d] : [])), warnings),
    safeCollect('user_devices', () => firestoreGetDoc(`user_devices/${uid}`, { callerToken: caller.token, useAdmin }).then((d) => (d ? [d] : [])), warnings),
    safeCollect('user_devices/sessions', () => collectSubcollection(`user_devices/${uid}`, 'sessions', caller.token, useAdmin), warnings),
    safeCollect('follow_requests/out', () => collectWhere('follow_requests', 'fromUserId', uid, caller.token, useAdmin), warnings),
    safeCollect('follow_requests/in', () => collectWhere('follow_requests', 'toUserId', uid, caller.token, useAdmin), warnings),
    safeCollect('mutes', () => collectWhere('mutes', 'muterId', uid, caller.token, useAdmin), warnings),
    safeCollect('restricts', () => collectWhere('restricts', 'restricterId', uid, caller.token, useAdmin), warnings),
    safeCollect('support_tickets', () => collectWhere('support_tickets', 'userId', uid, caller.token, useAdmin), warnings),
    safeCollect('coin_transactions', () => collectWhere('coin_transactions', 'userId', uid, caller.token, useAdmin), warnings),
    safeCollect('gift_transactions/sent', () => collectWhere('gift_transactions', 'senderId', uid, caller.token, useAdmin), warnings),
    safeCollect('gift_transactions/received', () => collectWhere('gift_transactions', 'receiverId', uid, caller.token, useAdmin), warnings),
    safeCollect('video_purchases', () => collectWhere('video_purchases', 'userId', uid, caller.token, useAdmin), warnings),
    safeCollect('event_tickets', () => collectWhere('event_tickets', 'userId', uid, caller.token, useAdmin), warnings),
    safeCollect('orders', () => collectWhere('orders', 'buyerId', uid, caller.token, useAdmin), warnings),
    safeCollect('creator_earnings', () => collectWhere('creator_earnings_ledger', 'creatorUid', uid, caller.token, useAdmin), warnings),
    safeCollect('reports', async () => {
      const reportCollections = [
        'post_reports', 'comment_reports', 'user_reports', 'video_reports', 'story_reports',
        'vibe_reply_reports', 'message_reports', 'group_reports', 'community_reports',
        'channel_reports', 'call_reports',
      ];
      const pages = await Promise.all(reportCollections.map((name) => safeCollect(name, () => collectWhere(name, 'reporterId', uid, caller.token, useAdmin), warnings)));
      return pages.flat();
    }, warnings),
  ]);

  const conversations = await safeCollect(
    'conversations',
    () => collectArrayContains('conversations', 'participants', uid, caller.token, useAdmin),
    warnings,
  );
  const conversationMessages: Array<Record<string, unknown>> = [];
  // Every conversation, not the first 20: a user in more than 20 threads
  // received an export that silently omitted the rest of their messages.
  for (const conversation of conversations) {
    const conversationId = String(conversation.id || '');
    if (!conversationId) continue;
    const page = await safeCollect(
      `conversations/${conversationId}/messages`,
      () => collectSubcollection(`conversations/${conversationId}`, 'messages', caller.token, useAdmin),
      warnings,
    );
    conversationMessages.push(...page);
  }

  const { data: adAccounts } = await supabase
    .from('ad_accounts')
    .select('*')
    .eq('owner_uid', uid)
    .limit(20);
  const adAccountIds = (adAccounts || []).map((row) => String(row.id));
  const adCampaigns = adAccountIds.length
    ? (await supabase.from('ad_campaigns').select('*').in('ad_account_id', adAccountIds).limit(MAX_EXPORT_DOCS_PER_COLLECTION)).data || []
    : [];
  const adLedger = adAccountIds.length
    ? (await supabase.from('ad_billing_ledger').select('*').in('ad_account_id', adAccountIds).limit(MAX_EXPORT_DOCS_PER_COLLECTION)).data || []
    : [];

  const storiesMap = new Map<string, Record<string, unknown>>();
  for (const s of [...storiesByUser, ...storiesByOwner]) {
    const id = String(s.id || s.__id || '');
    if (id) storiesMap.set(id, s);
  }
  const stories = Array.from(storiesMap.values()).slice(0, MAX_EXPORT_DOCS_PER_COLLECTION);

  const commentsMap = new Map<string, Record<string, unknown>>();
  for (const c of [...commentsByUser, ...commentsByAuthor]) {
    const id = String(c.id || c.__id || '');
    if (id) commentsMap.set(id, c);
  }
  const comments = Array.from(commentsMap.values()).slice(0, MAX_EXPORT_DOCS_PER_COLLECTION);

  // A collection that reached the page cap may be truncated; say so instead of
  // returning `export_complete` over a partial record.
  const cappedCollections: Record<string, Array<Record<string, unknown>>> = {
    posts, videos, comments, stories, highlights, reels, following, followers,
    savedPosts, likedPosts, savedVideos, notifications, coinTransactions,
    giftTransactionsSent, giftTransactionsReceived, videoPurchases, eventTickets,
    orders, creatorEarnings, reportDocs, conversations,
  };
  for (const [name, rows] of Object.entries(cappedCollections)) {
    if (Array.isArray(rows) && rows.length >= MAX_EXPORT_DOCS_PER_COLLECTION) {
      warnings.push(`${name}: truncated at ${MAX_EXPORT_DOCS_PER_COLLECTION} documents`);
    }
  }

  return {
    status: warnings.length > 0 ? 'export_partial' : 'export_complete',
    userId: uid,
    exportedAt: new Date().toISOString(),
    data: {
      profile: profile ? { id: uid, ...profile } : null,
      privateProfile: privateProfile || null,
      settings: settings || null,
      posts,
      videos,
      comments,
      stories,
      highlights,
      reels,
      following,
      followers,
      blockedUsers: blocks.map((b) => b.blockedId).filter(Boolean),
      savedPosts,
      likedPosts,
      savedVideos,
      notifications,
      profileDetails: profileDetails[0] || null,
      profileCreator: profileCreator[0] || null,
      devices: { summary: deviceDoc[0] || null, sessions: deviceSessions },
      followRequests: { outgoing: followRequestsOut, incoming: followRequestsIn },
      mutes,
      restricts,
      supportTickets,
      coinTransactions,
      giftTransactions: { sent: giftTransactionsSent, received: giftTransactionsReceived },
      videoPurchases,
      eventTickets,
      orders,
      creatorEarnings,
      reports: reportDocs,
      conversations,
      conversationMessages,
      advertising: { accounts: adAccounts || [], campaigns: adCampaigns, ledger: adLedger },
      warnings,
    },
  };
}
