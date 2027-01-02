// supabase/functions/_shared/notificationPipeline.ts
//
// Single authoritative notification + FCM HTTP v1 dispatch pipeline for
// Arvdoul's Supabase backend (mirrors `functions/notificationWriter.js` and
// `functions/pushQueue.js` contracts so Firestore remains the sole
// authoritative notification history and Supabase PostgreSQL handles durable
// push dispatch, retries, dead-lettering, and device token hygiene).

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  isFirestoreConflictError,
  sendFcmV1Message,
} from './firebaseAdminRest.ts';
import {
  checkBlockedPairServer,
  logStructured,
  normalizeSafeActionUrl,
} from './supabaseClient.ts';

export const NOTIFICATION_SHARDS = 10;

export const AGGREGATABLE_TYPES = new Set([
  'like', 'post_like', 'story_like', 'vibe_like', 'reaction',
  'comment', 'post_comment', 'mention', 'tag', 'follow',
]);

export const CLIENT_ALLOWED_SOCIAL_TYPES = new Set([
  'like', 'post_like', 'comment', 'reply', 'mention', 'share', 'repost', 'quote',
  'follow', 'follow_request', 'follow_accepted', 'friend_request', 'friend_accepted',
  'message', 'group_message', 'message_request',
  'vibe_reaction', 'vibe_reply', 'vibe_share',
  'channel_mention', 'event_invite', 'event_rsvp',
  'incoming_call', 'missed_call', 'voice_call', 'video_call',
]);

export const CATEGORY_PREF_MAP: Record<string, string> = {
  message: 'directMessages',
  message_request: 'directMessages',
  story_reply: 'directMessages',
  vibe_reply: 'directMessages',
  group_message: 'groupMessages',
  group_join_request: 'groupMessages',
  group_join_decision: 'groupMessages',
  mention: 'mentions',
  channel_mention: 'mentions',
  comment: 'mentions',
  post_comment: 'mentions',
  reply: 'mentions',
  answer: 'mentions',
  answer_accepted: 'mentions',
  likes: 'likes',
  like: 'likes',
  post_like: 'likes',
  story_like: 'likes',
  vibe_like: 'likes',
  vibe_reaction: 'likes',
  reaction: 'likes',
  follow: 'followers',
  follow_request: 'followers',
  follow_accepted: 'followers',
  friend_request: 'followers',
  friend_accepted: 'followers',
  community_announcement: 'communityAnnouncements',
  community_activity: 'communityActivity',
  incoming_call: 'callNotifications',
  missed_call: 'callNotifications',
  voice_call: 'callNotifications',
  video_call: 'callNotifications',
  gift_received: 'giftNotifications',
  gift: 'giftNotifications',
  tip: 'giftNotifications',
  tip_received: 'giftNotifications',
  creator_request: 'creatorRequests',
  royal_announcement: 'royalAnnouncements',
  event_update: 'eventNotifications',
  event_invite: 'eventNotifications',
  event_rsvp: 'eventNotifications',
};

export const DND_EXEMPT_TYPES = new Set([
  'security_alert',
  'payment_received',
  'withdrawal_approved',
  'withdrawal_rejected',
  'payout_approved',
  'payout_rejected',
  'verification',
  'verification_approved',
  'verification_rejected',
  'purchase',
  'tip',
  'tip_received',
  'content_removed',
  'account_warning',
  'account_restored',
  'support_reply',
]);

export function isDndActive(dnd: Record<string, unknown> | null | undefined, now = new Date()): boolean {
  if (!dnd?.enabled) return false;
  if (typeof dnd.until === 'string') {
    const until = new Date(dnd.until);
    if (Number.isFinite(until.getTime()) && now < until) return true;
  }
  const timezone = typeof dnd.timezone === 'string' && dnd.timezone ? dnd.timezone : 'UTC';
  let hour: number;
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hourCycle: 'h23',
      timeZone: timezone,
    });
    hour = parseInt(formatter.format(now), 10) % 24;
  } catch {
    hour = now.getUTCHours();
  }
  const start = Number(dnd.start ?? 22);
  const end = Number(dnd.end ?? 7);
  if (start <= end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

export async function shouldDeliverNotification(
  recipientId: string,
  type: string,
  channel: 'inApp' | 'push' = 'inApp',
): Promise<{ deliver: boolean; reason?: string }> {
  const prefKey = CATEGORY_PREF_MAP[type];
  let prefs: Record<string, unknown> | null = null;
  try {
    const snap = await firestoreGetDoc(`user_settings/${recipientId}`, { useAdmin: true });
    prefs = (snap?.notificationPreferences as Record<string, unknown>) || null;
  } catch (err) {
    logStructured('WARN', 'notification-pipeline', 'pref_read_failed_delivering', {
      recipientId,
      type,
      error: err instanceof Error ? err.message : String(err),
    });
    return { deliver: true };
  }
  if (!prefs) return { deliver: true };
  if (channel === 'push' && prefs.push === false) return { deliver: false, reason: 'push_disabled' };
  if (channel === 'inApp' && prefs.inApp === false) return { deliver: false, reason: 'in_app_disabled' };
  const typeMap = prefs.types && typeof prefs.types === 'object' ? (prefs.types as Record<string, unknown>) : null;
  if (typeMap && typeMap[type] === false) return { deliver: false, reason: `type_${type}_disabled` };
  if (prefKey && prefs[prefKey] === false) return { deliver: false, reason: `category_${prefKey}_disabled` };
  const dnd = prefs.doNotDisturb as Record<string, unknown> | undefined;
  const bypassDnd = DND_EXEMPT_TYPES.has(type);
  if (!bypassDnd && dnd?.enabled && isDndActive(dnd)) return { deliver: false, reason: 'dnd_active' };
  return { deliver: true };
}

async function shouldIncludeMessagePreview(recipientId: string): Promise<boolean> {
  try {
    const snap = await firestoreGetDoc(`user_settings/${recipientId}`, { useAdmin: true });
    const prefs = (snap?.notificationPreferences as Record<string, unknown>) || null;
    return prefs?.messagePreview !== false && prefs?.hidePreview !== true;
  } catch (err) {
    logStructured('WARN', 'notification-pipeline', 'pref_read_failed_preview_allowed', {
      recipientId,
      error: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

export function deriveCollapseKey(payload: {
  type?: string;
  targetId?: string;
  conversationId?: string;
  postId?: string;
  storyId?: string;
}): string {
  const type = String(payload.type || 'general');
  const target = payload.targetId || payload.conversationId || payload.postId || payload.storyId || '';
  const base = target ? `${type}_${target}` : type;
  return base.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

export interface NotificationInput {
  recipientId: string;
  type: string;
  title: string;
  message: string;
  senderId?: string | null;
  senderName?: string | null;
  senderUsername?: string | null;
  senderAvatar?: string | null;
  senderVerified?: boolean;
  actionUrl?: string | null;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
  priority?: 'high' | 'normal';
  enqueuePush?: boolean;
  immediateDrain?: boolean;
}

export interface NotificationWriteResult {
  delivered: boolean;
  skippedReason?: string;
  notificationId?: string;
  inAppPersisted: boolean;
  pushQueued: boolean;
  pushDispatchedNow?: boolean;
  pushQueueReason?: string;
}

export async function dispatchAuthoritativeNotification(
  supabase: SupabaseClient,
  input: NotificationInput,
): Promise<NotificationWriteResult> {
  const { recipientId, type } = input;
  if (!recipientId || !type) {
    return { delivered: false, skippedReason: 'missing_recipient_or_type', inAppPersisted: false, pushQueued: false };
  }
  if (input.senderId && input.senderId === recipientId && type !== 'security_alert' && type !== 'system_alert') {
    return { delivered: false, skippedReason: 'self_notification', inAppPersisted: false, pushQueued: false };
  }

  // Mutual block check (fail-closed)
  if (input.senderId) {
    const blocked = await checkBlockedPairServer(input.senderId, recipientId);
    if (blocked) {
      return { delivered: false, skippedReason: 'blocked', inAppPersisted: false, pushQueued: false };
    }
  }

  const inAppGate = await shouldDeliverNotification(recipientId, type, 'inApp');
  const pushGate = input.enqueuePush === false
    ? { deliver: false, reason: 'push_not_requested' }
    : await shouldDeliverNotification(recipientId, type, 'push');

  const isMessageType = type === 'message' || type === 'group_message' || type === 'message_request';
  const messagePreviewAllowed = !isMessageType || await shouldIncludeMessagePreview(recipientId);
  const messageBody = isMessageType && !messagePreviewAllowed
    ? 'Sent you a new message'
    : String(input.message || '');

  const meta = input.metadata || {};
  const target = String(
    meta.postId || meta.videoId || meta.storyId || meta.vibeId ||
      meta.commentId || meta.conversationId || meta.callId || meta.communityId ||
      meta.targetId || '',
  ).trim();
  const safeIdemKey = input.idempotencyKey
    ? input.idempotencyKey.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(0, 180)
    : (AGGREGATABLE_TYPES.has(type) && target
      ? `agg_${type}_${recipientId}_${target}`.slice(0, 180)
      : `notif_${type}_${recipientId}_${crypto.randomUUID()}`.slice(0, 180));

  const notificationId = input.idempotencyKey
    ? input.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)
    : (AGGREGATABLE_TYPES.has(type) && target
      ? `agg_${type}_${target}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)
      : crypto.randomUUID());

  let inAppPersisted = false;
  if (inAppGate.deliver && getFirebaseAdminAvailability().configured) {
    const nowIso = new Date().toISOString();
    const safeActionUrl = normalizeSafeActionUrl(input.actionUrl) || normalizeSafeActionUrl(meta.actionUrl);
    const notifResource = fullFirestoreDocResourceName(`users/${recipientId}/notifications/${notificationId}`);
    const shardIndex = Math.floor(Math.random() * NOTIFICATION_SHARDS);
    const counterResource = fullFirestoreDocResourceName(`notification_counters/${recipientId}_shard_${shardIndex}`);

    const actor = input.senderId
      ? {
          id: input.senderId,
          name: input.senderName || null,
          avatar: input.senderAvatar || null,
        }
      : null;

    const docFields = encodeFirestoreFields({
      id: notificationId,
      recipientId,
      userId: recipientId,
      type,
      title: String(input.title || 'Notification').slice(0, 140),
      message: messageBody.slice(0, 500),
      read: false,
      clicked: false,
      senderId: input.senderId || null,
      senderName: input.senderName || null,
      senderUsername: input.senderUsername || null,
      senderAvatar: input.senderAvatar || null,
      senderVerified: Boolean(input.senderVerified),
      metadata: meta,
      actionUrl: safeActionUrl || null,
      createdAt: new Date(),
      createdAtMs: Date.now(),
      updatedAt: nowIso,
      actorCount: 1,
      actors: actor ? [actor] : [],
      lastActorId: actor?.id || null,
      lastActorName: actor?.name || null,
      lastActorAvatar: actor?.avatar || null,
    });

    for (let attempt = 0; attempt < 4 && !inAppPersisted; attempt += 1) {
      const existing = await firestoreGetDoc(`users/${recipientId}/notifications/${notificationId}`, { useAdmin: true }).catch(() => null);
      try {
        if (!existing) {
          await firestoreCommitWrites([
            {
              update: {
                name: notifResource,
                fields: docFields,
              },
              currentDocument: { exists: false },
            },
            {
              transform: {
                document: counterResource,
                fieldTransforms: [
                  { fieldPath: 'count', increment: { integerValue: '1' } },
                ],
              },
            },
          ]);
          inAppPersisted = true;
        } else if (AGGREGATABLE_TYPES.has(type) && actor) {
          const prevActors = Array.isArray(existing.actors) ? (existing.actors as Array<{ id?: string }>) : [];
          const alreadyCounted = prevActors.some((a) => a?.id === actor.id);
          const nextActors = alreadyCounted ? prevActors : [...prevActors, actor].slice(-3);
          const prevCount = Number(existing.actorCount || 1);
          const wasRead = existing.read === true;
          const writes: Array<Record<string, unknown>> = [
            {
              update: {
                name: notifResource,
                fields: encodeFirestoreFields({
                  actors: nextActors,
                  actorCount: alreadyCounted ? prevCount : Math.min(999, prevCount + 1),
                  lastActorId: actor.id,
                  lastActorName: actor.name,
                  lastActorAvatar: actor.avatar,
                  title: String(input.title || existing.title || 'Notification').slice(0, 140),
                  message: String(messageBody || existing.message || '').slice(0, 500),
                  updatedAt: nowIso,
                  ...(wasRead ? { read: false, clicked: false } : {}),
                }),
              },
              updateMask: {
                fieldPaths: [
                  'actors', 'actorCount', 'lastActorId', 'lastActorName', 'lastActorAvatar',
                  'title', 'message', 'updatedAt', ...(wasRead ? ['read', 'clicked'] : []),
                ],
              },
              ...(typeof existing.__updateTime === 'string'
                ? { currentDocument: { updateTime: existing.__updateTime } }
                : {}),
            },
          ];
          if (wasRead) {
            writes.push({
              transform: {
                document: counterResource,
                fieldTransforms: [{ fieldPath: 'count', increment: { integerValue: '1' } }],
              },
            });
          }
          await firestoreCommitWrites(writes);
          inAppPersisted = true;
        } else {
          // Idempotent duplicate — already stored.
          inAppPersisted = true;
        }
      } catch (err) {
        if (!isFirestoreConflictError(err)) throw err;
      }
    }
    if (!inAppPersisted) {
      logStructured('WARN', 'notification-pipeline', 'notification_write_conflict', {
        recipientId,
        type,
        notificationId,
      });
    }
  }

  let pushQueued = false;
  let pushDispatchedNow = false;
  let pushQueueReason = pushGate.reason;
  if (pushGate.deliver) {
    const collapseKey = deriveCollapseKey({
      type,
      targetId: target || undefined,
      conversationId: typeof meta.conversationId === 'string' ? meta.conversationId : undefined,
      postId: typeof meta.postId === 'string' ? meta.postId : undefined,
      storyId: typeof meta.storyId === 'string' ? meta.storyId : undefined,
    });
    const safeLink = normalizeSafeActionUrl(input.actionUrl) || normalizeSafeActionUrl(meta.actionUrl) || '/notifications';
    const { data: queuedRow, error: qErr } = await supabase
      .from('notification_dispatch_queue')
      .upsert(
        {
          idempotency_key: `fcm:${safeIdemKey}`,
          recipient_uid: recipientId,
          notification_id: notificationId,
          event_type: type,
          channel: 'fcm',
          payload: {
            title: String(input.title || 'Notification').slice(0, 120),
            body: messageBody.slice(0, 300),
            type,
            priority: input.priority || 'normal',
            collapseKey,
            link: safeLink,
            senderId: input.senderId || null,
            data: {
              type,
              notificationId,
              clickAction: safeLink,
              click_action: safeLink,
              url: safeLink,
              ...(meta.conversationId ? { conversationId: String(meta.conversationId) } : {}),
              ...(meta.callId ? { callId: String(meta.callId) } : {}),
              ...(meta.postId ? { postId: String(meta.postId) } : {}),
              ...(meta.storyId ? { storyId: String(meta.storyId) } : {}),
            },
          },
          status: 'queued',
          next_retry_at: new Date().toISOString(),
        },
        { onConflict: 'idempotency_key', ignoreDuplicates: true },
      )
      .select('id, recipient_uid, event_type, payload, attempts, max_attempts, status')
      .maybeSingle();
    if (qErr) {
      pushQueueReason = qErr.message;
      logStructured('WARN', 'notification-pipeline', 'push_queue_insert_failed', {
        recipientId,
        type,
        error: qErr.message,
      });
    } else {
      pushQueued = true;
      if (
        input.immediateDrain !== false &&
        queuedRow?.id &&
        queuedRow.status === 'queued' &&
        getFirebaseAdminAvailability().configured
      ) {
        const deliverImmediate = async () => {
          try {
            const { data: claimed } = await supabase
              .from('notification_dispatch_queue')
              .update({ status: 'processing', locked_at: new Date().toISOString() })
              .eq('id', queuedRow.id)
              .eq('status', 'queued')
              .select('id, recipient_uid, event_type, payload, attempts, max_attempts')
              .maybeSingle();
            if (!claimed) return false;
            const delivery = await deliverClaimedPushRow(supabase, claimed);
            if (delivery.outcome === 'sent') {
              pushDispatchedNow = true;
              return true;
            }
            pushQueueReason = delivery.outcome;
            return false;
          } catch (immErr) {
            logStructured('WARN', 'notification-pipeline', 'immediate_push_dispatch_deferred', {
              queueId: queuedRow.id,
              error: immErr instanceof Error ? immErr.message : String(immErr),
            });
            return false;
          }
        };
        const immediateAttempt = deliverImmediate();
        const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
        if (typeof edgeRuntime?.waitUntil === 'function') {
          edgeRuntime.waitUntil(immediateAttempt);
        }
        await Promise.race([
          immediateAttempt,
          new Promise((resolve) => setTimeout(resolve, 3500)),
        ]);
      }
    }
  }

  return {
    delivered: inAppPersisted || pushQueued,
    skippedReason: !inAppPersisted && !pushQueued ? (inAppGate.reason || pushQueueReason || 'admin_unconfigured') : undefined,
    notificationId,
    inAppPersisted,
    pushQueued,
    pushDispatchedNow,
    pushQueueReason,
  };
}

interface ClaimedPushRow {
  id: string;
  recipient_uid: string;
  event_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

async function deliverClaimedPushRow(
  supabase: SupabaseClient,
  row: ClaimedPushRow,
): Promise<{ outcome: 'sent' | 'skipped' | 'retried' | 'dead_letter'; invalidTokensDeactivated: number }> {
  const payload = row.payload || {};
  const senderId = typeof payload.senderId === 'string' ? payload.senderId : null;

  // Re-check mutual blocks & prefs at delivery time so changes since enqueue are honored.
  if (senderId && await checkBlockedPairServer(senderId, row.recipient_uid)) {
    await supabase
      .from('notification_dispatch_queue')
      .update({ status: 'skipped', last_error: 'blocked_at_delivery' })
      .eq('id', row.id);
    return { outcome: 'skipped', invalidTokensDeactivated: 0 };
  }

  const { data: tokens, error: tokErr } = await supabase
    .from('push_device_tokens')
    .select('id, token_value')
    .eq('firebase_uid', row.recipient_uid)
    .eq('is_active', true)
    .limit(10);

  if (tokErr) {
    const nextAttempts = Number(row.attempts || 0) + 1;
    const isDead = nextAttempts >= Number(row.max_attempts || 5);
    await supabase
      .from('notification_dispatch_queue')
      .update({
        status: isDead ? 'dead_letter' : 'failed',
        attempts: nextAttempts,
        next_retry_at: new Date(Date.now() + Math.min(3600, Math.pow(2, nextAttempts) * 15) * 1000).toISOString(),
        last_error: tokErr.message.slice(0, 300),
      })
      .eq('id', row.id);
    return { outcome: isDead ? 'dead_letter' : 'retried', invalidTokensDeactivated: 0 };
  }

  const activeTokens: Array<{ id?: string; token_value: string; source: 'supabase' | 'firestore' }> = (tokens || [])
    .filter((t) => typeof t?.token_value === 'string' && t.token_value.trim().length > 20)
    .map((t) => ({ id: String(t.id), token_value: String(t.token_value).trim(), source: 'supabase' }));

  // Fallback: if Supabase token table has no rows yet (e.g., native client or
  // pre-sync session), read `push_tokens/{uid}/devices` from Firestore so users
  // still receive background notifications.
  if (activeTokens.length === 0 && getFirebaseAdminAvailability().configured) {
    const fsDevices = await firestoreRunQuery(
      `push_tokens/${row.recipient_uid}`,
      {
        from: [{ collectionId: 'devices' }],
        limit: 10,
      },
      { useAdmin: true },
    ).catch(() => []);
    const seenTokenValues = new Set<string>();
    for (const d of fsDevices) {
      const tok = typeof d?.token === 'string' ? d.token.trim() : '';
      if (tok.length > 20 && !seenTokenValues.has(tok)) {
        seenTokenValues.add(tok);
        activeTokens.push({ token_value: tok, source: 'firestore' });
      }
    }
  }

  if (activeTokens.length === 0) {
    await supabase
      .from('notification_dispatch_queue')
      .update({ status: 'skipped', last_error: 'no_active_device_tokens' })
      .eq('id', row.id);
    return { outcome: 'skipped', invalidTokensDeactivated: 0 };
  }

  let anySent = false;
  let transientError: string | null = null;
  let invalidTokensDeactivated = 0;

  for (const dev of activeTokens) {
    const res = await sendFcmV1Message({
      token: String(dev.token_value),
      title: String(payload.title || 'Arvdoul'),
      body: String(payload.body || ''),
      data: (payload.data as Record<string, string>) || {},
      collapseKey: typeof payload.collapseKey === 'string' ? payload.collapseKey : undefined,
      link: typeof payload.link === 'string' ? payload.link : undefined,
      priority: payload.priority === 'high' ? 'high' : 'normal',
    });
    if (res.ok) {
      anySent = true;
    } else if (res.invalidToken) {
      if (dev.source === 'supabase' && dev.id) {
        await supabase
          .from('push_device_tokens')
          .update({ is_active: false, invalidated_at: new Date().toISOString() })
          .eq('id', dev.id);
      }
      invalidTokensDeactivated += 1;
    } else if (res.errorCode !== 'FCM_UNCONFIGURED') {
      transientError = `${res.errorCode || res.status}: ${res.errorMessage || 'FCM failure'}`;
    }
  }

  if (anySent) {
    await supabase
      .from('notification_dispatch_queue')
      .update({ status: 'sent', sent_at: new Date().toISOString(), last_error: null })
      .eq('id', row.id);
    return { outcome: 'sent', invalidTokensDeactivated };
  }

  if (transientError) {
    const nextAttempts = Number(row.attempts || 0) + 1;
    const isDead = nextAttempts >= Number(row.max_attempts || 5);
    await supabase
      .from('notification_dispatch_queue')
      .update({
        status: isDead ? 'dead_letter' : 'failed',
        attempts: nextAttempts,
        next_retry_at: new Date(Date.now() + Math.min(3600, Math.pow(2, nextAttempts) * 15) * 1000).toISOString(),
        last_error: transientError.slice(0, 300),
      })
      .eq('id', row.id);
    return { outcome: isDead ? 'dead_letter' : 'retried', invalidTokensDeactivated };
  }

  await supabase
    .from('notification_dispatch_queue')
    .update({ status: 'skipped', last_error: 'all_tokens_invalidated' })
    .eq('id', row.id);
  return { outcome: 'skipped', invalidTokensDeactivated };
}

export async function drainNotificationPushQueue(
  supabase: SupabaseClient,
  batchSize = 25,
): Promise<{
  claimed: number;
  sent: number;
  skipped: number;
  retried: number;
  deadLettered: number;
  invalidTokensDeactivated: number;
}> {
  const stats = {
    claimed: 0,
    sent: 0,
    skipped: 0,
    retried: 0,
    deadLettered: 0,
    invalidTokensDeactivated: 0,
  };

  if (!getFirebaseAdminAvailability().configured) {
    return stats;
  }

  const { data: claimedRows, error: claimErr } = await supabase.rpc('arvdoul_claim_notification_batch', {
    p_batch_size: Math.max(1, Math.min(100, batchSize)),
  });

  if (claimErr || !Array.isArray(claimedRows) || claimedRows.length === 0) {
    if (claimErr) {
      logStructured('WARN', 'push-drain', 'claim_rpc_failed', { error: claimErr.message });
    }
    return stats;
  }

  stats.claimed = claimedRows.length;

  for (const row of claimedRows as ClaimedPushRow[]) {
    const result = await deliverClaimedPushRow(supabase, row);
    stats.invalidTokensDeactivated += result.invalidTokensDeactivated;
    if (result.outcome === 'sent') stats.sent += 1;
    else if (result.outcome === 'skipped') stats.skipped += 1;
    else if (result.outcome === 'dead_letter') stats.deadLettered += 1;
    else stats.retried += 1;
  }

  return stats;
}
 
export async function sendTestPushToUser(
  supabase: SupabaseClient,
  recipientId: string,
): Promise<NotificationWriteResult & { activeDeviceCount: number; fcmConfigured: boolean }> {
  if (!recipientId) {
    return {
      delivered: false,
      skippedReason: 'missing_recipient',
      inAppPersisted: false,
      pushQueued: false,
      activeDeviceCount: 0,
      fcmConfigured: getFirebaseAdminAvailability().configured,
    };
  }
  const { count: sbTokenCount } = await supabase
    .from('push_device_tokens')
    .select('id', { count: 'exact', head: true })
    .eq('firebase_uid', recipientId)
    .eq('is_active', true);

  let activeDeviceCount = Number(sbTokenCount || 0);
  if (activeDeviceCount === 0 && getFirebaseAdminAvailability().configured) {
    const fsDevices = await firestoreRunQuery(
      `push_tokens/${recipientId}`,
      { from: [{ collectionId: 'devices' }], limit: 10 },
      { useAdmin: true },
    ).catch(() => []);
    activeDeviceCount = fsDevices.filter((d) => typeof d?.token === 'string' && d.token.trim().length > 20).length;
  }

  const writeResult = await dispatchAuthoritativeNotification(supabase, {
    recipientId,
    type: 'system_alert',
    title: 'Arvdoul notification test',
    message: 'Your Arvdoul push notification connection is working.',
    priority: 'normal',
    idempotencyKey: `push_test_${recipientId}_${crypto.randomUUID()}`,
    metadata: { category: 'system', test: true },
  });

  return {
    ...writeResult,
    activeDeviceCount,
    fcmConfigured: getFirebaseAdminAvailability().configured,
  };
}
