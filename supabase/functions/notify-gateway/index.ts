// supabase/functions/notify-gateway/index.ts
//
// Authoritative notification & FCM device-token gateway replacing Firebase Cloud
// Functions (`notifications.js`, `sendMentionNotifications`, `notifyEventAttendees`).
//
// Security contract:
//   - Every endpoint verifies a Firebase RS256 ID token.
//   - Never trusts browser-supplied sender identity, privileged notification types,
//     or arbitrary unverified recipient content.
//   - Validates source social events against Firestore before creating notifications
//     where applicable, and records idempotent push tasks in Supabase PostgreSQL.
//   - In-app Firestore notifications remain independent of FCM push delivery.
//
// Deploy with `--no-verify-jwt`.

import { buildCorsHeaders, jsonResponse ,
  verifyRequestAppCheck
} from '../_shared/firebaseAuth.ts';
import {
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreDeleteDoc,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  isFirestoreConflictError,
} from '../_shared/firebaseAdminRest.ts';
import {
  CLIENT_ALLOWED_SOCIAL_TYPES,
  NOTIFICATION_SHARDS,
  dispatchAuthoritativeNotification,
  sendTestPushToUser,
} from '../_shared/notificationPipeline.ts';
import {
  GatewayHttpError,
  assertActiveFirestoreAccount,
  authenticateFirebaseRequest,
  checkIsAdminCaller,
  createServiceSupabaseClient,
  enforceRateLimit,
  extractFunctionSubpath,
  handleGatewayError,
  logStructured,
  normalizeSafeActionUrl,
} from '../_shared/supabaseClient.ts';

const SERVICE_NAME = 'notify-gateway';

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function verifySocialSourceEvent(
  type: string,
  callerUid: string,
  recipientId: string,
  metadata: Record<string, unknown>,
  callerToken: string,
): Promise<boolean> {
  // Never allow unverified social events claiming financial/system/admin types.
  if (!CLIENT_ALLOWED_SOCIAL_TYPES.has(type)) return false;
  const adminAvailable = getFirebaseAdminAvailability().configured;
  if (!adminAvailable && !callerToken) return false;
  // When Admin credentials are absent, verify every source document with the
  // caller's Firebase ID token and Firestore Security Rules. Never accept a
  // notification merely because a recipient ID was supplied.
  const readSourceDoc = (path: string) => firestoreGetDoc(
    path,
    adminAvailable ? { useAdmin: true } : { callerToken, useAdmin: false },
  ).catch(() => null);

  const postId = typeof metadata.postId === 'string' ? metadata.postId : '';
  const storyId = typeof metadata.storyId === 'string' ? metadata.storyId : '';
  const convId = typeof metadata.conversationId === 'string' ? metadata.conversationId : '';
  const callId = typeof metadata.callId === 'string' ? metadata.callId : '';

  if (type === 'follow' || type === 'follow_request') {
    const edgePath = type === 'follow'
      ? `follows/${callerUid}_${recipientId}`
      : `follow_requests/${callerUid}_${recipientId}`;
    const doc = await readSourceDoc(edgePath);
    return Boolean(doc);
  }
  if (type === 'friend_request') {
    const reqId = typeof metadata.requestId === 'string' && metadata.requestId
      ? metadata.requestId
      : `${callerUid}_${recipientId}`;
    const reqDoc = await readSourceDoc(`friend_requests/${reqId}`);
    return Boolean(
      reqDoc &&
      reqDoc.fromUserId === callerUid &&
      reqDoc.toUserId === recipientId &&
      reqDoc.status === 'pending',
    );
  }
  if (type === 'like' || type === 'post_like') {
    if (!postId) return false;
    const targetType = String(metadata.targetType || '').toLowerCase();
    if (targetType === 'video' || targetType === 'legacy_video') {
      const vLike = await readSourceDoc(`videos/${postId}/likes/${callerUid}`);
      if (vLike) return true;
    }
    const like = await readSourceDoc(`posts/${postId}/likes/${callerUid}`);
    return Boolean(like);
  }
  if (type === 'message' || type === 'group_message' || type === 'message_request') {
    if (!convId) return false;
    const conv = await readSourceDoc(`conversations/${convId}`);
    const participants = Array.isArray(conv?.participants) ? conv.participants : [];
    return participants.includes(callerUid) && participants.includes(recipientId);
  }
  if (type === 'incoming_call' || type === 'missed_call' || type === 'voice_call' || type === 'video_call') {
    if (!callId) return false;
    const call = await readSourceDoc(`calls/${callId}`);
    const participants = Array.isArray(call?.participants) ? call.participants : [];
    return participants.includes(callerUid) && participants.includes(recipientId);
  }
  if (type === 'vibe_reaction' || type === 'vibe_reply' || type === 'vibe_share') {
    if (!storyId) return false;
    const story = await readSourceDoc(`stories/${storyId}`);
    if (!story || story.isDeleted === true || story.status === 'expired' || story.status === 'removed') {
      return false;
    }
    const rawExp = story.expiresAt as { seconds?: unknown; _seconds?: unknown } | number | string | undefined;
    const expMs = typeof rawExp === 'number'
      ? rawExp
      : (rawExp && typeof rawExp === 'object'
        ? Number(rawExp.seconds ?? rawExp._seconds ?? NaN) * 1000
        : (rawExp ? Date.parse(String(rawExp)) : NaN));
    if (Number.isFinite(expMs) && expMs <= Date.now()) return false;
    return true;
  }
  if (type === 'follow_accepted') {
    const edge = await readSourceDoc(`follows/${recipientId}_${callerUid}`);
    return Boolean(edge);
  }
  if (type === 'friend_accepted') {
    const pairId = callerUid < recipientId ? `${callerUid}_${recipientId}` : `${recipientId}_${callerUid}`;
    const [pairDoc, edgeA, edgeB] = await Promise.all([
      readSourceDoc(`friend_pairs/${pairId}`),
      readSourceDoc(`follows/${callerUid}_${recipientId}`),
      readSourceDoc(`follows/${recipientId}_${callerUid}`),
    ]);
    return Boolean(pairDoc || (edgeA && edgeB));
  }
  if (type === 'event_invite' || type === 'event_rsvp') {
    const eventId = typeof metadata.eventId === 'string' ? metadata.eventId : '';
    if (!eventId) return false;
    const eventDoc = await readSourceDoc(`events/${eventId}`);
    return Boolean(eventDoc && eventDoc.isDeleted !== true);
  }
  // Comments/mentions/replies/shares require an existing referenced post, video, story, or conversation.
  if (postId) {
    const targetType = String(metadata.targetType || '').toLowerCase();
    if (targetType === 'video' || targetType === 'legacy_video') {
      const video = await readSourceDoc(`videos/${postId}`);
      if (video && video.isDeleted !== true) return true;
    }
    if (targetType === 'story') {
      const story = await readSourceDoc(`stories/${postId}`);
      if (story && story.isDeleted !== true) return true;
    }
    const post = await readSourceDoc(`posts/${postId}`);
    return Boolean(post && post.isDeleted !== true);
  }
  if (convId) {
    const conv = await readSourceDoc(`conversations/${convId}`);
    const participants = Array.isArray(conv?.participants) ? conv.participants : [];
    return participants.includes(callerUid) && participants.includes(recipientId);
  }
  return Boolean(metadata.targetId);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }

  const route = extractFunctionSubpath(req.url, SERVICE_NAME);

  try {
    if (route === '/health' && req.method === 'GET') {
      const admin = getFirebaseAdminAvailability();
      let hasCron = false;
      try {
        const { supabase } = createServiceSupabaseClient();
        const { data, error } = await supabase.rpc('arvdoul_outbox_cron_secret_configured');
        hasCron = !error && data === true;
      } catch {
        hasCron = false;
      }
      const vapidPublicKey = String(
        Deno.env.get('FIREBASE_VAPID_PUBLIC_KEY') ||
          Deno.env.get('VITE_FIREBASE_VAPID_KEY') ||
          '',
      ).trim() || null;
      return jsonResponse({
        success: true,
        service: SERVICE_NAME,
        status: 'ok',
        firebaseAdmin: admin.configured ? 'configured' : 'unconfigured',
        fcmV1: admin.configured ? 'configured' : 'unconfigured',
        outboxCronSecret: hasCron ? 'configured' : 'unconfigured',
        vapidPublicKey,
        timestamp: new Date().toISOString(),
      }, 200, req);
    }

    if (!(await verifyRequestAppCheck(req))) {
      return jsonResponse({ success: false, error: { code: 'functions/unauthenticated', message: 'Valid Firebase App Check attestation required.' } }, 401, req);
    }
    const caller = await authenticateFirebaseRequest(req, { requireVerified: true });
    if (!caller) throw new GatewayHttpError(401, 'functions/unauthenticated', 'Authentication required.');
    const callerDoc = await assertActiveFirestoreAccount(caller.uid, caller.token);
    const { supabase } = createServiceSupabaseClient();

    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const rpcAction = route.startsWith('/rpc/') ? route.slice(5) : route.replace(/^\/+/, '');

    // ------------------------------------------------------------------
    // Device push token lifecycle (FCM HTTP v1 multi-device hygiene)
    // ------------------------------------------------------------------
    if (rpcAction === 'devices/register' && req.method === 'POST') {
      await enforceRateLimit(supabase, `push_reg:${caller.uid}`, 30, 60);
      const deviceId = String(body.deviceId || '').trim().slice(0, 128);
      const tokenValue = String(body.token || '').trim();
      const rawPlatform = String(body.platform || 'web').toLowerCase();
      const platform = rawPlatform === 'ios' || rawPlatform === 'android' ? rawPlatform : 'web';
      if (!deviceId || tokenValue.length < 20 || tokenValue.length > 4096) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid deviceId and FCM token are required.');
      }
      const tokenHash = await sha256Hex(tokenValue);
      const { error } = await supabase.from('push_device_tokens').upsert(
        {
          firebase_uid: caller.uid,
          device_id: deviceId,
          platform,
          token_hash: tokenHash,
          token_value: tokenValue,
          is_active: true,
          last_seen_at: new Date().toISOString(),
          invalidated_at: null,
        },
        { onConflict: 'firebase_uid,device_id' },
      );
      if (error) {
        throw new GatewayHttpError(500, 'functions/internal', `Device registration failed: ${error.message}`);
      }
      return jsonResponse({ success: true, deviceId, platform, active: true }, 200, req);
    }

    if (rpcAction === 'devices/unregister' && req.method === 'POST') {
      const deviceId = String(body.deviceId || '').trim().slice(0, 128);
      if (!deviceId) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'deviceId is required.');
      }
      const { error } = await supabase
        .from('push_device_tokens')
        .update({ is_active: false, invalidated_at: new Date().toISOString() })
        .eq('firebase_uid', caller.uid)
        .eq('device_id', deviceId);
      if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
      return jsonResponse({ success: true, deviceId, active: false }, 200, req);
    }

    if (rpcAction === 'devices/list' && req.method === 'POST') {
      const { data, error } = await supabase
        .from('push_device_tokens')
        .select('device_id, platform, is_active, last_seen_at, invalidated_at')
        .eq('firebase_uid', caller.uid)
        .order('last_seen_at', { ascending: false })
        .limit(25);
      if (error) throw new GatewayHttpError(500, 'functions/internal', error.message);
      return jsonResponse({ success: true, devices: data || [] }, 200, req);
    }

    if (rpcAction === 'push/test' && req.method === 'POST') {
      await enforceRateLimit(supabase, `push_test:${caller.uid}`, 6, 60);
      const diag = await sendTestPushToUser(supabase, caller.uid);
      return jsonResponse(diag, 200, req);
    }

    if (rpcAction === 'createBulkNotificationJob' && req.method === 'POST') {
      const isAdmin = await checkIsAdminCaller(caller);
      if (!isAdmin) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin access required.');
      }
      await enforceRateLimit(supabase, `bulk_notif:${caller.uid}`, 10, 60);
      const audience = typeof body.audience === 'string' ? body.audience.trim().slice(0, 80) : 'all_users';
      const template = body.template ?? null;
      const filters = body.filters ?? null;
      const jobId = crypto.randomUUID();
      await firestorePatchDoc(
        `bulk_notification_jobs/${jobId}`,
        {
          status: 'pending',
          audience,
          template,
          filters,
          createdBy: caller.uid,
          createdAt: new Date(),
          totalTargets: 0,
          processed: 0,
        },
        { useAdmin: true },
      );
      await firestorePatchDoc(
        `moderation_logs/${crypto.randomUUID()}`,
        {
          adminId: caller.uid,
          action: 'create_bulk_notification_job',
          targetId: jobId,
          targetType: 'notification',
          details: {
            audience,
            template: typeof template === 'string' ? template.slice(0, 120) : null,
          },
          createdAt: new Date(),
        },
        { useAdmin: true },
      ).catch(() => null);
      return jsonResponse({ success: true, jobId }, 200, req);
    }

    // ------------------------------------------------------------------
    // sendNotification / relay (verified social events only)
    // ------------------------------------------------------------------
    if ((rpcAction === 'sendNotification' || rpcAction === 'send' || rpcAction === 'relay') && req.method === 'POST') {
      await enforceRateLimit(supabase, `notif_send:${caller.uid}`, 60, 60);
      const rawData = (body.notificationData && typeof body.notificationData === 'object'
        ? body.notificationData
        : body) as Record<string, unknown>;
      const recipientId = String(rawData.recipientId || '').trim();
      const type = String(rawData.type || '').trim().toLowerCase();
      if (!recipientId || !type) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'recipientId and type are required.');
      }
      const isAdmin = await checkIsAdminCaller(caller);
      if (!isAdmin && !CLIENT_ALLOWED_SOCIAL_TYPES.has(type)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Notification type requires server authority.');
      }
      const metadata = rawData.metadata && typeof rawData.metadata === 'object'
        ? (rawData.metadata as Record<string, unknown>)
        : {};
      if (!isAdmin) {
        const verifiedEvent = await verifySocialSourceEvent(type, caller.uid, recipientId, metadata, caller.token);
        if (!verifiedEvent) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Underlying social event could not be verified.');
        }
      }
      const senderName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);
      const senderAvatar = typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null;
      const result = await dispatchAuthoritativeNotification(supabase, {
        recipientId,
        type,
        title: String(rawData.title || senderName).slice(0, 120),
        message: String(rawData.message || rawData.body || 'New activity on Arvdoul').slice(0, 300),
        senderId: caller.uid,
        senderName,
        senderUsername: typeof callerDoc?.username === 'string' ? callerDoc.username : null,
        senderAvatar,
        senderVerified: Boolean(callerDoc?.verified || callerDoc?.isVerified),
        actionUrl: normalizeSafeActionUrl(rawData.actionUrl || metadata.actionUrl),
        metadata,
        idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
        priority: rawData.priority === 'high' ? 'high' : 'normal',
      });
      return jsonResponse({ success: true, ...result }, 200, req);
    }

    // ------------------------------------------------------------------
    // sendMentionNotifications
    // ------------------------------------------------------------------
    if (rpcAction === 'sendMentionNotifications' && req.method === 'POST') {
      await enforceRateLimit(supabase, `mentions:${caller.uid}`, 20, 60);
      const rawIds: unknown[] = Array.isArray(body.mentionedUserIds) ? body.mentionedUserIds : [];
      const recipientIds: string[] = Array.from(new Set<string>(
        rawIds.map((id: unknown) => String(id || '').trim()).filter((id: string) => Boolean(id) && id !== caller.uid),
      )).slice(0, 20);
      const conversationId = String(body.conversationId || '').trim();
      const postId = String(body.postId || '').trim();
      if (recipientIds.length === 0) return jsonResponse({ success: true, sent: 0 }, 200, req);
      const senderName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);
      let sent = 0;
      for (const uid of recipientIds) {
        const res = await dispatchAuthoritativeNotification(supabase, {
          recipientId: String(uid),
          type: conversationId ? 'channel_mention' : 'mention',
          title: `${senderName} mentioned you`,
          message: String(body.preview || 'You were mentioned').slice(0, 180),
          senderId: caller.uid,
          senderName,
          senderAvatar: typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null,
          actionUrl: conversationId ? `/messages/${conversationId}` : (postId ? `/post/${postId}` : '/notifications'),
          metadata: { ...(conversationId ? { conversationId } : {}), ...(postId ? { postId } : {}) },
          idempotencyKey: typeof body.messageId === 'string' ? `mention_${body.messageId}_${uid}` : undefined,
        });
        if (res.delivered) sent += 1;
      }
      return jsonResponse({ success: true, sent }, 200, req);
    }

    // ------------------------------------------------------------------
    // Read / paginate / stats / delete (authoritative Firestore owner store)
    // ------------------------------------------------------------------
    const decrementPositiveUnreadShards = async (uid: string, countToRemove: number): Promise<void> => {
      if (!getFirebaseAdminAvailability().configured || countToRemove <= 0) return;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const reads = await Promise.allSettled(
          Array.from({ length: NOTIFICATION_SHARDS }, (_, i) =>
            firestoreGetDoc(`notification_counters/${uid}_shard_${i}`, { useAdmin: true }),
          ),
        );
        let remaining = countToRemove;
        const writes: Array<Record<string, unknown>> = [];
        for (let i = 0; i < NOTIFICATION_SHARDS && remaining > 0; i += 1) {
          const resItem = reads[i];
          if (resItem.status !== 'fulfilled' || !resItem.value) continue;
          const current = Math.max(0, Math.floor(Number(resItem.value.count || 0)));
          if (current <= 0) continue;
          const take = Math.min(current, remaining);
          remaining -= take;
          const updateTime = typeof resItem.value.__updateTime === 'string' ? resItem.value.__updateTime : null;
          writes.push({
            update: {
              name: fullFirestoreDocResourceName(`notification_counters/${uid}_shard_${i}`),
              fields: encodeFirestoreFields({ updatedAt: new Date() }),
            },
            updateMask: { fieldPaths: ['updatedAt'] },
            updateTransforms: [
              { fieldPath: 'count', increment: { integerValue: String(-take) } },
            ],
            ...(updateTime ? { currentDocument: { updateTime } } : {}),
          });
        }
        if (writes.length === 0) return;
        try {
          await firestoreCommitWrites(writes);
          return;
        } catch (err) {
          if (!isFirestoreConflictError(err)) throw err;
        }
      }
      logStructured('WARN', 'notify-gateway', 'unread_decrement_conflict', { uid, countToRemove });
    };

    if (rpcAction === 'getUserNotifications' && req.method === 'POST') {
      const targetUid = String(body.userId || caller.uid).trim();
      if (targetUid !== caller.uid && !(await checkIsAdminCaller(caller))) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot read another user notifications.');
      }
      const limitNum = Math.min(Math.max(1, Number(body.options?.limit || body.limit || 20)), 50);
      const cursor = typeof (body.options?.cursor || body.cursor || body.startAfter) === 'string'
        ? String(body.options?.cursor || body.cursor || body.startAfter).trim()
        : '';

      let startAtClause: Record<string, unknown> | undefined;
      if (cursor) {
        const cursorDoc = await firestoreGetDoc(
          `users/${targetUid}/notifications/${cursor}`,
          { callerToken: caller.token, useAdmin: false },
        );
        if (!cursorDoc) {
          return jsonResponse({
            success: true,
            notifications: [],
            nextCursor: null,
            hasMore: false,
            cursorExpired: true,
          }, 200, req);
        }
        const rawTs = cursorDoc.createdAt;
        const parsedTs = (typeof rawTs === 'string' && rawTs) || typeof rawTs === 'number' ? new Date(rawTs) : null;
        startAtClause = {
          values: [
            !parsedTs || Number.isNaN(parsedTs.getTime()) ? { nullValue: null } : { timestampValue: parsedTs.toISOString() },
            { referenceValue: fullFirestoreDocResourceName(`users/${targetUid}/notifications/${cursor}`) },
          ],
          before: false,
        };
      }

      const docs = await firestoreRunQuery(
        `users/${targetUid}`,
        {
          from: [{ collectionId: 'notifications' }],
          orderBy: [
            { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
            { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
          ],
          // Firestore REST StructuredQuery uses startAt + a Cursor{values, before};
          // before:false means "START AFTER" (exclusive), so the boundary row is not re-emitted.
          ...(startAtClause ? { startAt: startAtClause } : {}),
          limit: limitNum,
        },
        { callerToken: caller.token, useAdmin: false },
      );
      const notifications = docs.map((d) => ({ id: d.__id, ...d }));
      return jsonResponse({
        success: true,
        notifications,
        nextCursor: notifications.length === limitNum ? notifications[notifications.length - 1]?.id || null : null,
        hasMore: notifications.length === limitNum,
      }, 200, req);
    }

    if (rpcAction === 'getNotificationStats' && req.method === 'POST') {
      const targetUid = String(body.userId || caller.uid).trim();
      if (targetUid !== caller.uid && !(await checkIsAdminCaller(caller))) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot read another user notification stats.');
      }
      // One Firestore :batchGet round trip instead of NOTIFICATION_SHARDS
      // independent REST reads. The counters are server-owned accounting, so the
      // admin credential is appropriate here; the route already proves the
      // caller is the owner (or an admin).
      const shardPaths = Array.from(
        { length: NOTIFICATION_SHARDS },
        (_, i) => `notification_counters/${targetUid}_shard_${i}`,
      );
      const shardDocs = await firestoreBatchGetDocs(shardPaths, { callerToken: caller.token, useAdmin: false });
      let unread = 0;
      for (const path of shardPaths) {
        const row = shardDocs[path];
        if (row) unread += Math.max(0, Number(row.count || 0));
      }
      return jsonResponse({
        success: true,
        stats: { total: null, read: null, unread, openRate: null },
        fromShards: true,
      }, 200, req);
    }

    if (rpcAction === 'markNotificationRead' && req.method === 'POST') {
      const notificationId = String(body.notificationId || '').trim();
      if (!notificationId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'notificationId is required.');
      const path = `users/${caller.uid}/notifications/${notificationId}`;
      const existing = await firestoreGetDoc(path, { callerToken: caller.token, useAdmin: false });
      if (!existing) return jsonResponse({ success: true, alreadyRead: true, notFound: true }, 200, req);
      const wasUnread = existing.read !== true;
      await firestorePatchDoc(
        path,
        { read: true, readAt: new Date() },
        { callerToken: caller.token, useAdmin: false, fieldPaths: ['read', 'readAt'] },
      );
      if (wasUnread) {
        await decrementPositiveUnreadShards(caller.uid, 1);
      }
      return jsonResponse({ success: true, alreadyRead: !wasUnread }, 200, req);
    }

    if (rpcAction === 'markAllNotificationsRead' && req.method === 'POST') {
      let updated = 0;
      let hasMore = false;
      for (let page = 0; page < 20; page += 1) {
        const unreadDocs = await firestoreRunQuery(
          `users/${caller.uid}`,
          {
            from: [{ collectionId: 'notifications' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'read' },
                op: 'EQUAL',
                value: { booleanValue: false },
              },
            },
            limit: 200,
          },
          { callerToken: caller.token, useAdmin: false },
        );
        if (unreadDocs.length === 0) break;
        let pageUpdated = 0;
        if (getFirebaseAdminAvailability().configured) {
          const writes = unreadDocs.map((d) => ({
            update: {
              name: fullFirestoreDocResourceName(`users/${caller.uid}/notifications/${String(d.__id)}`),
              fields: encodeFirestoreFields({ read: true, readAt: new Date() }),
            },
            updateMask: { fieldPaths: ['read', 'readAt'] },
          }));
          await firestoreCommitWrites(writes);
          pageUpdated = unreadDocs.length;
        } else {
          const results = await Promise.all(
            unreadDocs.map((d) =>
              firestorePatchDoc(
                `users/${caller.uid}/notifications/${String(d.__id)}`,
                { read: true, readAt: new Date() },
                { callerToken: caller.token, useAdmin: false, fieldPaths: ['read', 'readAt'] },
              ).then(() => true).catch(() => false),
            ),
          );
          pageUpdated = results.filter(Boolean).length;
        }
        updated += pageUpdated;
        if (pageUpdated === 0 || unreadDocs.length < 200) break;
        if (page === 19) hasMore = true;
      }
      if (updated > 0) {
        await decrementPositiveUnreadShards(caller.uid, updated);
      }
      return jsonResponse({ success: true, updated, hasMore }, 200, req);
    }

    if (rpcAction === 'deleteNotification' && req.method === 'POST') {
      const notificationId = String(body.notificationId || '').trim();
      if (!notificationId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'notificationId is required.');
      const path = `users/${caller.uid}/notifications/${notificationId}`;
      const existing = await firestoreGetDoc(path, { callerToken: caller.token, useAdmin: false }).catch(() => null);
      await firestoreDeleteDoc(path, caller.token);
      if (existing && existing.read !== true) {
        await decrementPositiveUnreadShards(caller.uid, 1);
      }
      return jsonResponse({ success: true, deleted: true }, 200, req);
    }

    return jsonResponse({ success: false, error: { code: 'functions/not-found', message: `Unknown route: ${route}` } }, 404, req);
  } catch (err) {
    return handleGatewayError(err, req, SERVICE_NAME);
  }
});
