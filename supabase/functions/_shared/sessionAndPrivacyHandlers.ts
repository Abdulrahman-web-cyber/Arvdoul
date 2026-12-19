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
    ).catch(() => []);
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
    revoked: false,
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
  ).catch(() => []);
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
  ).catch(() => []);
  return docs.map((d) => ({ id: d.__id, ...d }));
}

export async function handleExportUserData(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
) {
  await enforceRateLimit(supabase, `export_data:${caller.uid}`, 1, 300);
  const useAdmin = getFirebaseAdminAvailability().configured;
  const uid = caller.uid;

  const [
    profile,
    privateProfile,
    settings,
    posts,
    videos,
    commentsByUser,
    commentsByAuthor,
    stories,
    highlights,
    reels,
    following,
    followers,
    blocks,
    savedPosts,
    likedPosts,
  ] = await Promise.all([
    firestoreGetDoc(`users/${uid}`, { callerToken: caller.token, useAdmin }).catch(() => null),
    firestoreGetDoc(`users_private/${uid}`, { callerToken: caller.token, useAdmin }).catch(() => null),
    firestoreGetDoc(`user_settings/${uid}`, { callerToken: caller.token, useAdmin }).catch(() => null),
    collectWhere('posts', 'authorId', uid, caller.token, useAdmin),
    collectWhere('videos', 'userId', uid, caller.token, useAdmin),
    collectWhere('comments', 'userId', uid, caller.token, useAdmin),
    collectWhere('comments', 'authorId', uid, caller.token, useAdmin),
    collectWhere('stories', 'userId', uid, caller.token, useAdmin),
    collectWhere('highlights', 'userId', uid, caller.token, useAdmin),
    collectWhere('reels', 'userId', uid, caller.token, useAdmin),
    collectWhere('follows', 'followerId', uid, caller.token, useAdmin),
    collectWhere('follows', 'followingId', uid, caller.token, useAdmin),
    collectWhere('blocks', 'blockerId', uid, caller.token, useAdmin),
    collectSubcollection(`users/${uid}`, 'saved_posts', caller.token, useAdmin),
    collectSubcollection(`users/${uid}`, 'liked_posts', caller.token, useAdmin),
  ]);

  const commentsMap = new Map<string, Record<string, unknown>>();
  for (const c of [...commentsByUser, ...commentsByAuthor]) {
    const id = String(c.id || c.__id || '');
    if (id) commentsMap.set(id, c);
  }
  const comments = Array.from(commentsMap.values()).slice(0, MAX_EXPORT_DOCS_PER_COLLECTION);

  return {
    status: 'export_complete',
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
    },
  };
}
