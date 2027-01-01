// supabase/functions/_shared/productAnalyticsHandlers.ts
//
// Server-authoritative product analytics endpoints. A client may ask for an
// event to be recorded, but the handler proves the underlying Firestore
// document before writing the service-role-only ledger row.
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  firestoreGetDoc,
  firestoreRunAggregationQuery,
  firestoreRunQuery,
  getFirebaseAdminAvailability,
} from './firebaseAdminRest.ts';
import {
  GatewayHttpError,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';
import {
  SERVER_ONLY_PRODUCT_EVENT_TYPES,
  isProductEventType,
  recordProductEvent,
  type ProductEventType,
} from './productAnalytics.ts';

function requireAdminCreds(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function cleanId(raw: unknown, max = 200): string {
  return String(raw ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, max);
}

function isNonEmptyText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

async function hasFollowEdge(followerId: string, followingId: string): Promise<boolean> {
  if (!followerId || !followingId || followerId === followingId) return false;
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
  }, { useAdmin: true }).catch(() => []);
  return rows.length > 0;
}

interface VerifiedProductEvent {
  ok: boolean;
  reason?: string;
  targetType: string;
  targetId: string;
  properties: Record<string, unknown>;
}

async function verifyProductEvent(
  caller: VerifiedCaller,
  eventType: ProductEventType,
  body: Record<string, unknown>,
): Promise<VerifiedProductEvent> {
  const targetId = cleanId(body.targetId);
  const parentId = cleanId(body.parentId);
  const fail = (reason: string): VerifiedProductEvent => ({
    ok: false,
    reason,
    targetType: '',
    targetId: '',
    properties: {},
  });

  if (eventType === 'registration_completed' || eventType === 'profile_completed') {
    const user = await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true });
    if (!user || user.isProfileComplete !== true) return fail('profile_incomplete');
    return { ok: true, targetType: 'user', targetId: caller.uid, properties: {} };
  }

  if (!targetId) return fail('target_required');

  if (eventType === 'post_created') {
    const post = await firestoreGetDoc(`posts/${targetId}`, { useAdmin: true });
    if (!post || post.authorId !== caller.uid || post.isDeleted === true) return fail('post_not_owned');
    if (post.status !== 'published') return fail('post_not_published');
    return {
      ok: true,
      targetType: 'post',
      targetId,
      properties: {
        hasMedia: Array.isArray(post.media) ? post.media.length > 0 : Boolean(post.mediaUrl || post.videoUrl),
        type: typeof post.type === 'string' ? post.type.slice(0, 24) : 'post',
      },
    };
  }

  if (eventType === 'comment_created') {
    const comment = await firestoreGetDoc(`comments/${targetId}`, { useAdmin: true });
    if (!comment || comment.userId !== caller.uid || comment.isDeleted === true || comment.isHidden === true) {
      return fail('comment_not_owned');
    }
    return {
      ok: true,
      targetType: 'comment',
      targetId,
      properties: { postId: typeof comment.postId === 'string' ? comment.postId.slice(0, 200) : null },
    };
  }

  if (eventType === 'conversation_started') {
    const conversation = await firestoreGetDoc(`conversations/${targetId}`, { useAdmin: true });
    const participants = Array.isArray(conversation?.participants) ? conversation.participants : [];
    if (!conversation || conversation.createdBy !== caller.uid || !participants.includes(caller.uid)) {
      return fail('conversation_not_owned');
    }
    return {
      ok: true,
      targetType: 'conversation',
      targetId,
      properties: { type: typeof conversation.type === 'string' ? conversation.type.slice(0, 24) : 'direct' },
    };
  }

  if (eventType === 'meaningful_message_sent') {
    if (!parentId) return fail('conversation_required');
    const message = await firestoreGetDoc(`conversations/${parentId}/messages/${targetId}`, { useAdmin: true });
    if (!message || message.senderId !== caller.uid || message.isDeleted === true) {
      return fail('message_not_owned');
    }
    const content = isNonEmptyText(message.content) ? String(message.content).trim() : '';
    const hasMedia = isNonEmptyText(message.mediaUrl) || isNonEmptyText(message.fileUrl) || isNonEmptyText(message.audioUrl);
    // A one-character acknowledgement is activity, but not a meaningful
    // conversation contribution. Media-only messages qualify.
    if (content.length < 2 && !hasMedia) return fail('message_not_meaningful');
    return {
      ok: true,
      targetType: 'message',
      targetId,
      properties: { conversationId: parentId },
    };
  }

  if (eventType === 'creator_followed') {
    if (!(await hasFollowEdge(caller.uid, targetId))) return fail('follow_edge_missing');
    return { ok: true, targetType: 'user', targetId, properties: {} };
  }

  if (eventType === 'content_saved') {
    const [savedPost, savedVideo] = await Promise.all([
      firestoreGetDoc(`users/${caller.uid}/saved_posts/${targetId}`, { useAdmin: true }).catch(() => null),
      firestoreGetDoc(`users/${caller.uid}/saved_videos/${targetId}`, { useAdmin: true }).catch(() => null),
    ]);
    if (!savedPost && !savedVideo) return fail('save_missing');
    return { ok: true, targetType: savedVideo ? 'video' : 'post', targetId, properties: {} };
  }

  if (eventType === 'creator_interaction') {
    const like = await firestoreGetDoc(`posts/${targetId}/likes/${caller.uid}`, { useAdmin: true });
    if (!like) return fail('interaction_missing');
    return { ok: true, targetType: 'post', targetId, properties: { kind: 'like' } };
  }

  return fail('unsupported_client_event');
}

export async function handleRecordProductEvent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  const eventType = cleanId(body.eventType, 64);
  if (!isProductEventType(eventType)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unsupported product event.');
  }
  if (SERVER_ONLY_PRODUCT_EVENT_TYPES.has(eventType)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'This event is server-owned.');
  }
  await enforceRateLimit(supabase, `product_event:${caller.uid}`, 120, 60);

  const verified = await verifyProductEvent(caller, eventType, body);
  if (!verified.ok) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'The underlying action could not be verified.');
  }

  const result = await recordProductEvent(supabase, {
    userId: caller.uid,
    eventType,
    targetType: verified.targetType,
    targetId: verified.targetId,
    properties: verified.properties,
  });

  return {
    success: true,
    recorded: result?.recorded === true,
    duplicate: result?.duplicate === true,
    analyticsUnavailable: result === null,
  };
}

export async function handleGetGrowthReport(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  if (!(await checkIsAdminCaller(caller))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Admin access required.');
  }
  await enforceRateLimit(supabase, `growth_report:${caller.uid}`, 30, 60);
  const days = Math.max(1, Math.min(90, Number(body.days) || 30));
  const { data, error } = await supabase.rpc('arvdoul_get_growth_report', { p_days: days });
  if (error) {
    throw new GatewayHttpError(503, 'functions/unavailable', `Growth report unavailable: ${error.message.slice(0, 160)}`);
  }
  if (!data || typeof data !== 'object') {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Growth report returned no data.');
  }
  return { ...(data as Record<string, unknown>), success: true, requestedAt: new Date().toISOString() };
}

export async function handleGetReferralCode(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
): Promise<Record<string, unknown>> {
  await enforceRateLimit(supabase, `referral_code:${caller.uid}`, 10, 60);
  const { data, error } = await supabase.rpc('arvdoul_ensure_referral_code', { p_user_id: caller.uid });
  if (error || typeof data !== 'string' || !data) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Referral code unavailable.');
  }
  return { success: true, code: data };
}

export async function handleGetReferralSummary(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
): Promise<Record<string, unknown>> {
  await enforceRateLimit(supabase, `referral_summary:${caller.uid}`, 20, 60);
  const [summaryResult, firestoreAttributed] = await Promise.all([
    supabase.rpc('arvdoul_get_referral_summary', { p_user_id: caller.uid }),
    firestoreRunAggregationQuery('', {
      structuredQuery: {
        from: [{ collectionId: 'referrals' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'referrerId' },
            op: 'EQUAL',
            value: { stringValue: caller.uid },
          },
        },
      },
      aggregations: [{ count: {}, alias: 'count' }],
    }, { useAdmin: true }).then((rows) => Number(rows.count || 0)).catch(() => null),
  ]);
  const { data, error } = summaryResult;
  if (error) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'Referral summary unavailable.');
  }
  const summary = data && typeof data === 'object' ? data as Record<string, unknown> : {};
  // Legacy referrals predate the analytics ledger; the Firestore referral
  // collection remains the authoritative all-time count for this owner.
  const attributed = Math.max(
    Number(summary.attributed || 0),
    Number.isFinite(firestoreAttributed) ? Number(firestoreAttributed) : 0,
  );
  return { success: true, ...summary, attributed };
}
