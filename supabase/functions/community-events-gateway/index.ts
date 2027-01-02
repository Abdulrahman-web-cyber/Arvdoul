// supabase/functions/community-events-gateway/index.ts
//
// Server-side Supabase Edge Function handling migrated Firebase Cloud Functions
// workloads for Communities and Events (Firebase Spark compatible):
//
// Events:
//   - registerForEvent, cancelEventRegistration, getUserEventRegistrations
//   - checkInEventAttendee, promoteEventWaitlist
//   - submitEventFeedback, getEventAttendees, notifyEventAttendees
//
// Communities:
//   - createCommunity, updateCommunitySettings, deleteCommunity
//   - joinCommunity, leaveCommunity, requestToJoin
//   - approveJoinRequest, rejectJoinRequest, assignCommunityRole
//   - updateMemberPermissions, addCommunitySpace, removeCommunitySpace
//   - communityModerate, getMyCommunities
//
// Deploy with `--no-verify-jwt` (verifies Firebase RS256 ID tokens internally).

import { buildCorsHeaders, jsonResponse ,
  verifyRequestAppCheck
} from '../_shared/firebaseAuth.ts';
import {
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  isFirestoreConflictError,
} from '../_shared/firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification, drainNotificationPushQueue } from '../_shared/notificationPipeline.ts';
import { recordProductEvent } from '../_shared/productAnalytics.ts';
import {
  executeTicketRefund,
  handleAddCommunitySpace,
  handleCancelEventAndRefundTickets,
  handleCreateCommunityChannel,
  handleCreateCommunityPost,
  handleDeleteCommunityChannel,
  handleGetChannelMessages,
  handleGetCommunityChannels,
  handleGetPendingCommunityPosts,
  handleModerateChannelMessage,
  handleModerateCommunityPost,
  handleRefundEventTicket,
  handleRemoveCommunitySpace,
  handleSendChannelMessage,
  handleUpdateCommunityChannel,
  handleUpdateMemberPermissions,
} from '../_shared/communityChannelHandlers.ts';
import {
  GatewayHttpError,
  assertActiveFirestoreAccount,
  authenticateFirebaseRequest,
  checkBlockedPairServer,
  checkIsAdminCaller,
  createServiceSupabaseClient,
  enforceRateLimit,
  extractFunctionSubpath,
  getSupabaseEnv,
  handleGatewayError,
} from '../_shared/supabaseClient.ts';

const SERVICE_NAME = 'community-events-gateway';
const COMMUNITY_ROLES = new Set(['owner', 'admin', 'moderator', 'contributor', 'member', 'restricted']);
const MODERATION_ACTIONS: Record<string, Set<string>> = {
  ban: new Set(['owner', 'admin', 'moderator']),
  unban: new Set(['owner', 'admin', 'moderator']),
  slow_mode: new Set(['owner', 'admin', 'moderator']),
  slow_mode_off: new Set(['owner', 'admin', 'moderator']),
  content_approval_on: new Set(['owner', 'admin']),
  content_approval_off: new Set(['owner', 'admin']),
};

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

function cleanHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href.slice(0, 2048) : '';
  } catch {
    return '';
  }
}

function extractCommunityObjectKey(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  if (rawUrl.startsWith('supabase://communities/')) {
    return rawUrl.slice('supabase://communities/'.length).replace(/^\/+/, '') || null;
  }
  const match = rawUrl.match(/\/storage\/v1\/object\/(?:sign|public)\/communities\/([^?]+)/i);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]).replace(/^\/+/, '') || null;
  } catch {
    return match[1].replace(/^\/+/, '') || null;
  }
}

async function attachCommunityMediaAssets(
  supabase: ReturnType<typeof createServiceSupabaseClient>['supabase'],
  ownerUid: string,
  communityId: string,
  urls: Array<string | undefined>,
): Promise<void> {
  const keys = Array.from(
    new Set(urls.map((u) => (u ? extractCommunityObjectKey(u) : null)).filter((k): k is string => Boolean(k))),
  );
  if (keys.length === 0) return;
  await Promise.all(
    keys.map((objectKey) =>
      supabase
        .from('media_assets')
        .update({ entity_id: communityId, entity_type: 'community' })
        .eq('bucket_id', 'communities')
        .eq('object_key', objectKey)
        .eq('firebase_uid', ownerUid)
        .then(() => null, () => null)
    ),
  );
}

function toMillis(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val === 'object' && val !== null) {
    const rec = val as { toMillis?: () => number; seconds?: unknown; _seconds?: unknown };
    if (typeof rec.toMillis === 'function') {
      const ms = rec.toMillis();
      return Number.isFinite(ms) ? ms : 0;
    }
    const rawSec = rec.seconds ?? rec._seconds;
    if (rawSec != null) {
      const s = Number(rawSec);
      return Number.isFinite(s) ? s * 1000 : 0;
    }
  }
  return 0;
}

function roleOf(community: Record<string, unknown>, uid: string): string | null {
  const members = (community.members && typeof community.members === 'object')
    ? (community.members as Record<string, Record<string, unknown>>)
    : {};
  const role = members[uid]?.role;
  return typeof role === 'string' ? role : null;
}

function assertCommunityRole(community: Record<string, unknown>, uid: string, allowed: string[]): string {
  const role = roleOf(community, uid);
  if (!role || !allowed.includes(role)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Insufficient community permissions.');
  }
  return role;
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < 3; i += 1) {
    try {
      return await fn();
    } catch (err) {
      if (isFirestoreConflictError(err) && i < 2) {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new GatewayHttpError(409, 'functions/aborted', 'Concurrent update conflict.');
}

function isPlaceholderIdentity(raw: unknown): boolean {
  if (typeof raw !== 'string') return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return /^user_[A-Za-z0-9]{4,}$/i.test(trimmed) || /^creator$/i.test(trimmed) || trimmed.toLowerCase() === 'unknown';
}

async function getHiddenUserIdsServer(uid: string): Promise<Set<string>> {
  const hidden = new Set<string>();
  if (!uid) return hidden;
  const [blockedOut, blockedIn, mutedOut] = await Promise.all([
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
  for (const d of blockedOut) if (typeof d.blockedId === 'string') hidden.add(d.blockedId);
  for (const d of blockedIn) if (typeof d.blockerId === 'string') hidden.add(d.blockerId);
  for (const d of mutedOut) if (typeof d.mutedId === 'string') hidden.add(d.mutedId);
  return hidden;
}

async function isHiddenPairServer(uid: string, otherUid: string, callerToken?: string): Promise<boolean> {
  if (!uid || !otherUid || uid === otherUid) return false;
  if (await checkBlockedPairServer(uid, otherUid, callerToken)) return true;
  const muted = await firestoreRunQuery('', {
    from: [{ collectionId: 'mutes' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'muterId' }, op: 'EQUAL', value: { stringValue: uid } } },
          { fieldFilter: { field: { fieldPath: 'mutedId' }, op: 'EQUAL', value: { stringValue: otherUid } } },
        ],
      },
    },
    limit: 1,
  }, { useAdmin: true }).catch(() => []);
  return muted.length > 0;
}

async function promoteNextWaitlistedEdge(
  supabase: ReturnType<typeof createServiceSupabaseClient>['supabase'],
  eventId: string,
  senderId: string,
  senderName: string,
): Promise<string | null> {
  const promotedUid = await withRetry(async () => {
    const event = await firestoreGetDoc(`events/${eventId}`, { useAdmin: true });
    if (!event) return null;
    const attendees = (event.attendees && typeof event.attendees === 'object')
      ? { ...(event.attendees as Record<string, Record<string, unknown>>) }
      : {};
    const candidates = Object.entries(attendees)
      .filter(([, a]) => a?.status === 'waitlisted')
      .sort((a, b) => toMillis(a[1]?.registeredAt) - toMillis(b[1]?.registeredAt));
    if (candidates.length === 0) return null;
    const [targetUid, info] = candidates[0];
    attendees[targetUid] = { ...info, status: 'registered', promotedAt: new Date().toISOString() };
    const stats = (event.stats && typeof event.stats === 'object') ? { ...(event.stats as Record<string, number>) } : {};
    stats.waitlistCount = Math.max(0, (Number(stats.waitlistCount) || 0) - 1);
    stats.attendeeCount = Math.max(0, Number(stats.attendeeCount) || 0) + 1;
    const now = new Date();
    const updateTime = typeof event.__updateTime === 'string' ? event.__updateTime : undefined;
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(`events/${eventId}`),
          fields: encodeFirestoreFields({ attendees, stats, updatedAt: now }),
        },
        updateMask: { fieldPaths: ['attendees', 'stats', 'updatedAt'] },
        ...(updateTime ? { currentDocument: { updateTime } } : {}),
      },
      {
        update: {
          name: fullFirestoreDocResourceName(`users/${targetUid}`),
          fields: encodeFirestoreFields({ updatedAt: now }),
        },
        updateMask: { fieldPaths: ['updatedAt'] },
        updateTransforms: [
          { fieldPath: 'attendingEvents', appendMissingElements: { values: [{ stringValue: eventId }] } },
        ],
      },
    ]);
    return targetUid;
  });

  if (promotedUid) {
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: promotedUid,
      type: 'event_waitlist_promoted',
      title: 'You are in!',
      message: 'A spot opened up and your waitlist registration is now confirmed.',
      senderId,
      senderName,
      actionUrl: `/event/${encodeURIComponent(eventId)}`,
      metadata: { eventId },
      idempotencyKey: `evt_promote_${eventId}_${promotedUid}`,
    }).catch(() => null);
  }
  return promotedUid;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }

  const route = extractFunctionSubpath(req.url, SERVICE_NAME);

  try {
    if (route === '/health' && req.method === 'GET') {
      const env = getSupabaseEnv();
      const admin = getFirebaseAdminAvailability();
      return jsonResponse({
        success: true,
        service: SERVICE_NAME,
        status: env.url && env.serviceKey ? 'ok' : 'degraded',
        components: {
          supabase: env.url && env.serviceKey ? 'configured' : 'unconfigured',
          firebaseAdmin: admin.configured ? 'configured' : 'unconfigured',
        },
        timestamp: new Date().toISOString(),
      }, env.url && env.serviceKey ? 200 : 503, req);
    }

    if (!(await verifyRequestAppCheck(req))) {
      return jsonResponse({ success: false, error: { code: 'functions/unauthenticated', message: 'Valid Firebase App Check attestation required.' } }, 401, req);
    }
    const caller = await authenticateFirebaseRequest(req, { requireVerified: true });
    if (!caller) throw new GatewayHttpError(401, 'functions/unauthenticated', 'Authentication required.');
    const callerDoc = await assertActiveFirestoreAccount(caller.uid, caller.token);
    const { supabase } = createServiceSupabaseClient();
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const rpc = route.startsWith('/rpc/') ? route.slice(5) : route.replace(/^\/+/, '');
    const senderName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);

    // ==================================================================
    // EVENTS
    // ==================================================================
    if (rpc === 'getUserEventRegistrations') {
      requireAdminCreds();
      await enforceRateLimit(supabase, `evt_regs:${caller.uid}`, 30, 60);
      const docs = await firestoreRunQuery(
        '',
        {
          from: [{ collectionId: 'events' }],
          where: {
            fieldFilter: {
              field: { fieldPath: `attendees.${caller.uid}.status` },
              op: 'IN',
              value: {
                arrayValue: {
                  values: [
                    { stringValue: 'registered' },
                    { stringValue: 'waitlisted' },
                    { stringValue: 'checked_in' },
                  ],
                },
              },
            },
          },
          limit: 100,
        },
        { useAdmin: true },
      );
      const events = docs
        .map((data) => {
          const attendees = (data.attendees && typeof data.attendees === 'object')
            ? (data.attendees as Record<string, Record<string, unknown>>)
            : {};
          return {
            id: data.__id,
            title: data.title || null,
            status: data.status || null,
            startDate: data.startDate || null,
            endDate: data.endDate || null,
            timezone: data.timezone || null,
            location: data.location || null,
            communityId: data.communityId || null,
            coverImage: data.coverImage || null,
            organizerId: data.organizerId || null,
            attendeeStatus: attendees[caller.uid]?.status || null,
          };
        })
        .sort((a, b) => toMillis(a.startDate) - toMillis(b.startDate));
      return jsonResponse({ success: true, events }, 200, req);
    }

    if (rpc === 'registerForEvent') {
      requireAdminCreds();
      await enforceRateLimit(supabase, `evt_reg:${caller.uid}`, 30, 60);
      const eventId = cleanText(body.eventId, 120);
      const isInterestedRequest = body.status === 'interested';
      const ticketTier = cleanText(body.ticketTier || 'General', 80) || 'General';
      if (!eventId || eventId.includes('/')) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid eventId is required.');
      }

      const outcome = await withRetry(async () => {
        const event = await firestoreGetDoc(`events/${eventId}`, { useAdmin: true });
        if (!event) throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');
        const organizerId = String(event.organizerId || '');
        if (organizerId && organizerId !== caller.uid && await isHiddenPairServer(caller.uid, organizerId, caller.token)) {
          throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');
        }
        const status = String(event.status || 'published');
        if (['draft', 'cancelled', 'archived', 'ended'].includes(status)) {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'This event is not open for registration.');
        }
        const endMs = toMillis(event.endDate);
        if (endMs > 0 && endMs < Date.now()) {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'This event has ended.');
        }

        const attendees = (event.attendees && typeof event.attendees === 'object')
          ? { ...(event.attendees as Record<string, Record<string, unknown>>) }
          : {};
        const existing = attendees[caller.uid];
        const existingStatus = String(existing?.status || '');
        const holdsSeat = ['registered', 'waitlisted', 'checked_in'].includes(existingStatus);

        if (isInterestedRequest && holdsSeat) {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'Cancel your registration before changing it to interested.');
        }
        if (isInterestedRequest && existingStatus === 'interested') {
          return { status: 'interested', alreadyRegistered: true, duplicate: true, organizerId, eventTitle: String(event.title || 'Event') };
        }
        if (!isInterestedRequest && holdsSeat) {
          return { status: existingStatus, alreadyRegistered: true, duplicate: true, organizerId, eventTitle: String(event.title || 'Event') };
        }

        const stats = (event.stats && typeof event.stats === 'object') ? { ...(event.stats as Record<string, number>) } : {};
        const currentRegistered = Object.values(attendees)
          .filter((a) => ['registered', 'checked_in'].includes(String(a?.status || ''))).length;
        const currentWaitlist = Object.values(attendees)
          .filter((a) => String(a?.status || '') === 'waitlisted').length;
        const currentInterested = Object.values(attendees)
          .filter((a) => String(a?.status || '') === 'interested').length;

        let nextStatus: string;
        if (isInterestedRequest) {
          nextStatus = 'interested';
        } else {
          // Validate tier & refuse paid tiers cleanly here so paid tickets cannot be bypassed for free.
          const tickets = (event.tickets && typeof event.tickets === 'object') ? (event.tickets as Record<string, unknown>) : {};
          const tiers = Array.isArray(tickets.tiers) ? (tickets.tiers as Array<Record<string, unknown>>) : [];
          const matched = tiers.find((t) => String(t?.name || '').trim().toLowerCase() === ticketTier.toLowerCase());
          if (tickets.isFree !== true && tiers.length > 0 && !matched) {
            throw new GatewayHttpError(400, 'functions/invalid-argument', 'Select a valid ticket tier for this event.');
          }
          const capacity = Number(event.capacity) || 0;
          nextStatus = capacity > 0 && currentRegistered >= capacity ? 'waitlisted' : 'registered';
          if (
            nextStatus === 'registered' &&
            matched &&
            Number(matched.quantity) > 0 &&
            Number(matched.soldCount || 0) >= Number(matched.quantity)
          ) {
            throw new GatewayHttpError(409, 'functions/failed-precondition', `The "${String(matched.name || ticketTier)}" ticket tier is sold out.`);
          }
          const requiresPayment = tickets.isFree !== true && matched && (Number(matched.priceCoins || 0) > 0 || Number(matched.price || 0) > 0);
          if (nextStatus === 'registered' && requiresPayment && organizerId !== caller.uid) {
            throw new GatewayHttpError(409, 'functions/failed-precondition', 'Paid ticket checkout requires payment gateway activation.');
          }
        }

        const wasInterested = existingStatus === 'interested';
        const now = new Date();
        attendees[caller.uid] = {
          status: nextStatus,
          ticketTier: isInterestedRequest ? 'General' : ticketTier,
          registeredAt: now.toISOString(),
          displayName: senderName,
          photoURL: typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : '',
        };
        stats.attendeeCount = nextStatus === 'registered' ? currentRegistered + 1 : currentRegistered;
        stats.waitlistCount = nextStatus === 'waitlisted' ? currentWaitlist + 1 : currentWaitlist;
        stats.interestedCount = isInterestedRequest
          ? currentInterested + (wasInterested ? 0 : 1)
          : Math.max(0, currentInterested - (wasInterested ? 1 : 0));

        const updateTime = typeof event.__updateTime === 'string' ? event.__updateTime : undefined;
        const writes: Array<Record<string, unknown>> = [
          {
            update: {
              name: fullFirestoreDocResourceName(`events/${eventId}`),
              fields: encodeFirestoreFields({ attendees, stats, updatedAt: now }),
            },
            updateMask: { fieldPaths: ['attendees', 'stats', 'updatedAt'] },
            ...(updateTime ? { currentDocument: { updateTime } } : {}),
          },
        ];
        if (!isInterestedRequest) {
          writes.push({
            update: {
              name: fullFirestoreDocResourceName(`users/${caller.uid}`),
              fields: encodeFirestoreFields({ updatedAt: now }),
            },
            updateMask: { fieldPaths: ['updatedAt'] },
            updateTransforms: [
              { fieldPath: 'attendingEvents', appendMissingElements: { values: [{ stringValue: eventId }] } },
            ],
          });
        }
        await firestoreCommitWrites(writes);
        return { status: nextStatus, alreadyRegistered: false, duplicate: false, organizerId, eventTitle: String(event.title || 'Event') };
      });

      if (!outcome.alreadyRegistered && !isInterestedRequest && outcome.organizerId && outcome.organizerId !== caller.uid) {
        await dispatchAuthoritativeNotification(supabase, {
          recipientId: outcome.organizerId,
          type: 'event_rsvp',
          title: 'New event registration',
          message: `${senderName} ${outcome.status === 'waitlisted' ? 'joined the waitlist for' : 'registered for'} ${outcome.eventTitle}`,
          senderId: caller.uid,
          senderName,
          actionUrl: `/event/${encodeURIComponent(eventId)}`,
          metadata: { eventId, status: outcome.status },
          idempotencyKey: `evt_rsvp_${eventId}_${caller.uid}`,
        }).catch(() => null);
      }
      return jsonResponse({
        success: true,
        eventId,
        status: outcome.status,
        alreadyRegistered: outcome.alreadyRegistered,
        duplicate: outcome.duplicate,
      }, 200, req);
    }

    if (rpc === 'cancelEventRegistration') {
      requireAdminCreds();
      await enforceRateLimit(supabase, `evt_cancel:${caller.uid}`, 30, 60);
      const eventId = cleanText(body.eventId, 120);
      if (!eventId || eventId.includes('/')) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid eventId is required.');
      }

      const activeTicket = await firestoreGetDoc(`event_tickets/${eventId}_${caller.uid}`, { useAdmin: true }).catch(() => null);
      if (activeTicket && activeTicket.status === 'active') {
        const refundRes = await executeTicketRefund(supabase, {
          ticketId: `${eventId}_${caller.uid}`,
          callerUid: caller.uid,
          callerIsAdmin: false,
          reason: 'registration_cancelled',
        });
        if (!refundRes.alreadyRefunded && refundRes.wasSeat) {
          await promoteNextWaitlistedEdge(supabase, eventId, caller.uid, senderName).catch(() => null);
        }
        return jsonResponse({ success: true, eventId, cancelled: true, refunded: true }, 200, req);
      }

      const wasSeat = await withRetry(async () => {
        const event = await firestoreGetDoc(`events/${eventId}`, { useAdmin: true });
        if (!event) throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');
        const attendees = (event.attendees && typeof event.attendees === 'object')
          ? { ...(event.attendees as Record<string, Record<string, unknown>>) }
          : {};
        const existing = attendees[caller.uid];
        if (!existing) return false;
        const prevStatus = String(existing.status || '');
        const heldSeat = prevStatus === 'registered' || prevStatus === 'checked_in';
        delete attendees[caller.uid];
        const stats = (event.stats && typeof event.stats === 'object') ? { ...(event.stats as Record<string, number>) } : {};
        if (heldSeat) {
          stats.attendeeCount = Math.max(0, (Number(stats.attendeeCount) || 0) - 1);
        } else if (prevStatus === 'waitlisted') {
          stats.waitlistCount = Math.max(0, (Number(stats.waitlistCount) || 0) - 1);
        } else if (prevStatus === 'interested') {
          stats.interestedCount = Math.max(0, (Number(stats.interestedCount) || 0) - 1);
        }
        const now = new Date();
        const updateTime = typeof event.__updateTime === 'string' ? event.__updateTime : undefined;
        await firestoreCommitWrites([
          {
            update: {
              name: fullFirestoreDocResourceName(`events/${eventId}`),
              fields: encodeFirestoreFields({ attendees, stats, updatedAt: now }),
            },
            updateMask: { fieldPaths: ['attendees', 'stats', 'updatedAt'] },
            ...(updateTime ? { currentDocument: { updateTime } } : {}),
          },
          {
            update: {
              name: fullFirestoreDocResourceName(`users/${caller.uid}`),
              fields: encodeFirestoreFields({ updatedAt: now }),
            },
            updateMask: { fieldPaths: ['updatedAt'] },
            updateTransforms: [
              { fieldPath: 'attendingEvents', removeAllFromArray: { values: [{ stringValue: eventId }] } },
            ],
          },
        ]);
        return heldSeat;
      });
      if (wasSeat) {
        await promoteNextWaitlistedEdge(supabase, eventId, caller.uid, senderName).catch(() => null);
      }
      return jsonResponse({ success: true, eventId, cancelled: true }, 200, req);
    }

    if (rpc === 'submitEventFeedback') {
      requireAdminCreds();
      await enforceRateLimit(supabase, `evt_fb:${caller.uid}`, 15, 60);
      const eventId = cleanText(body.eventId, 120);
      const numericRating = Number(body.rating);
      const comment = cleanText(body.comment, 1000);
      if (!eventId || eventId.includes('/') || !Number.isFinite(numericRating) || numericRating < 1 || numericRating > 5) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'eventId and rating (1-5) are required.');
      }
      const feedbackId = `event_${eventId}_${caller.uid}`;
      const feedbackScore = await withRetry(async () => {
        const [event, existingFeedback] = await Promise.all([
          firestoreGetDoc(`events/${eventId}`, { useAdmin: true }),
          firestoreGetDoc(`event_feedback/${feedbackId}`, { useAdmin: true }),
        ]);
        if (!event) throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');
        const attendees = (event.attendees && typeof event.attendees === 'object')
          ? (event.attendees as Record<string, Record<string, unknown>>)
          : {};
        const attendeeStatus = String(attendees[caller.uid]?.status || '');
        if (attendeeStatus !== 'registered' && attendeeStatus !== 'checked_in') {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'You must be registered to submit feedback.');
        }

        const previous = existingFeedback ? Number(existingFeedback.rating) || 0 : 0;
        const stats = (event.stats && typeof event.stats === 'object') ? { ...(event.stats as Record<string, number>) } : {};
        const previousCount = Number(stats.feedbackCount) || 0;
        const previousSum = Number(stats.feedbackSum) || 0;
        const nextCount = previousCount + (existingFeedback ? 0 : 1);
        const nextSum = previousSum - previous + numericRating;
        const nextScore = nextCount > 0 ? nextSum / nextCount : 0;
        stats.feedbackCount = nextCount;
        stats.feedbackSum = nextSum;
        stats.feedbackScore = nextScore;

        const now = new Date();
        const createdAtVal = existingFeedback?.createdAt ? new Date(toMillis(existingFeedback.createdAt) || Date.now()) : now;
        const updateTime = typeof event.__updateTime === 'string' ? event.__updateTime : undefined;
        await firestoreCommitWrites([
          {
            update: {
              name: fullFirestoreDocResourceName(`event_feedback/${feedbackId}`),
              fields: encodeFirestoreFields({
                id: feedbackId,
                eventId,
                userId: caller.uid,
                rating: numericRating,
                comment,
                createdAt: createdAtVal,
                updatedAt: now,
              }),
            },
            updateMask: { fieldPaths: ['id', 'eventId', 'userId', 'rating', 'comment', 'createdAt', 'updatedAt'] },
          },
          {
            update: {
              name: fullFirestoreDocResourceName(`events/${eventId}`),
              fields: encodeFirestoreFields({ stats, updatedAt: now }),
            },
            updateMask: { fieldPaths: ['stats', 'updatedAt'] },
            ...(updateTime ? { currentDocument: { updateTime } } : {}),
          },
        ]);
        return nextScore;
      });
      return jsonResponse({ success: true, feedbackId, rating: numericRating, feedbackScore }, 200, req);
    }

    if (rpc === 'getEventAttendees') {
      requireAdminCreds();
      await enforceRateLimit(supabase, `evt_roster:${caller.uid}`, 60, 60);
      const eventId = cleanText(body.eventId, 120);
      const includeWaitlist = body.includeWaitlist === true;
      if (!eventId || eventId.includes('/')) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid eventId is required.');
      }
      const event = await firestoreGetDoc(`events/${eventId}`, { useAdmin: true });
      if (!event) throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');
      const attendeesMap = (event.attendees && typeof event.attendees === 'object')
        ? (event.attendees as Record<string, Record<string, unknown>>)
        : {};
      const isOrg = event.organizerId === caller.uid;
      const isAttendee = Boolean(attendeesMap[caller.uid]);
      const isAdm = (isOrg || isAttendee) ? false : await checkIsAdminCaller(caller);
      if (!isOrg && !isAttendee && !isAdm) {
        return jsonResponse({ success: true, attendees: [], totalCount: 0, truncated: false }, 200, req);
      }

      const hiddenIds = await getHiddenUserIdsServer(caller.uid);
      if (event.organizerId && event.organizerId !== caller.uid && !isAdm && hiddenIds.has(String(event.organizerId))) {
        return jsonResponse({ success: true, attendees: [], totalCount: 0, truncated: false, hidden: true }, 200, req);
      }

      const eligibleEntries = Object.entries(attendeesMap)
        .filter(([uid, info]) =>
          uid !== caller.uid &&
          !hiddenIds.has(uid) &&
          info &&
          info.status !== 'interested' &&
          (includeWaitlist || info.status !== 'waitlisted')
        );
      const totalCount = eligibleEntries.length;
      const entries = eligibleEntries.slice(0, 200);
      const profiles: Record<string, Record<string, unknown> | null> = await firestoreBatchGetDocs(
        entries.map(([uid]) => `users/${uid}`),
        { useAdmin: true },
      ).catch(() => ({} as Record<string, Record<string, unknown> | null>));
      const attendees = entries.map(([uid, info]) => {
        const profile = (profiles[`users/${uid}`] || {}) as Record<string, unknown>;
        const rawDisplay = typeof profile.displayName === 'string' && profile.displayName.trim()
          ? profile.displayName.trim()
          : (typeof profile.name === 'string' ? profile.name.trim() : '');
        const rawUsername = typeof profile.username === 'string' ? profile.username.trim() : '';
        return {
          id: uid,
          userId: uid,
          status: info?.status || null,
          ticketTier: info?.ticketTier || null,
          checkedInAt: info?.checkedInAt || null,
          displayName: isPlaceholderIdentity(rawDisplay) ? null : rawDisplay,
          username: isPlaceholderIdentity(rawUsername) ? null : rawUsername,
          photoURL: typeof profile.photoURL === 'string' ? profile.photoURL.trim() : '',
          isVerified: profile.isVerified === true,
        };
      });
      return jsonResponse({ success: true, attendees, totalCount, truncated: totalCount > entries.length }, 200, req);
    }

    if (rpc === 'checkInEventAttendee') {
      requireAdminCreds();
      await enforceRateLimit(supabase, `evt_checkin:${caller.uid}`, 120, 60);
      const eventId = cleanText(body.eventId, 120);
      let targetAttendeeId = cleanText(body.attendeeId || body.userId, 120);
      const ticketCode = cleanText(body.ticketCode, 64).toUpperCase();
      if (!eventId || eventId.includes('/')) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid eventId is required.');
      }

      const preEvent = await firestoreGetDoc(`events/${eventId}`, { useAdmin: true });
      if (!preEvent) throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');
      if (preEvent.organizerId !== caller.uid && !(await checkIsAdminCaller(caller))) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the organizer can check in attendees.');
      }

      let matchedTicketId: string | null = null;
      if (!targetAttendeeId && ticketCode) {
        const ticketDocs = await firestoreRunQuery('', {
          from: [{ collectionId: 'event_tickets' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'eventId' }, op: 'EQUAL', value: { stringValue: eventId } } },
                { fieldFilter: { field: { fieldPath: 'ticketCode' }, op: 'EQUAL', value: { stringValue: ticketCode } } },
              ],
            },
          },
          limit: 1,
        }, { useAdmin: true });
        if (ticketDocs.length === 0) {
          throw new GatewayHttpError(404, 'functions/not-found', 'No ticket matching that ticket code was found for this event.');
        }
        const tDoc = ticketDocs[0];
        if (tDoc.status !== 'active') {
          throw new GatewayHttpError(409, 'functions/failed-precondition', `Ticket status is "${String(tDoc.status || 'unknown')}" and cannot be checked in.`);
        }
        targetAttendeeId = String(tDoc.userId || '').trim();
        matchedTicketId = tDoc.__id ? String(tDoc.__id) : null;
      }

      if (!targetAttendeeId) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'attendeeId or ticketCode is required.');
      }

      const ticketDocId = matchedTicketId || `${eventId}_${targetAttendeeId}`;
      const outcome = await withRetry(async () => {
        const [event, ticket] = await Promise.all([
          firestoreGetDoc(`events/${eventId}`, { useAdmin: true }),
          firestoreGetDoc(`event_tickets/${ticketDocId}`, { useAdmin: true }),
        ]);
        if (!event) throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');
        const attendees = (event.attendees && typeof event.attendees === 'object')
          ? { ...(event.attendees as Record<string, Record<string, unknown>>) }
          : {};
        const attendee = attendees[targetAttendeeId];
        if (!attendee) throw new GatewayHttpError(404, 'functions/not-found', 'That user is not registered for this event.');
        if (attendee.status === 'checked_in') {
          return { alreadyCheckedIn: true };
        }
        if (attendee.status !== 'registered') {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'Only a registered attendee can be checked in.');
        }
        if (ticket && ticket.status !== 'active') {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'This ticket is no longer active.');
        }
        const now = new Date();
        attendees[targetAttendeeId] = { ...attendee, status: 'checked_in', checkedInAt: now.toISOString() };
        const updateTime = typeof event.__updateTime === 'string' ? event.__updateTime : undefined;
        const writes: Array<Record<string, unknown>> = [
          {
            update: {
              name: fullFirestoreDocResourceName(`events/${eventId}`),
              fields: encodeFirestoreFields({ attendees, updatedAt: now }),
            },
            updateMask: { fieldPaths: ['attendees', 'updatedAt'] },
            ...(updateTime ? { currentDocument: { updateTime } } : {}),
          },
        ];
        if (ticket) {
          writes.push({
            update: {
              name: fullFirestoreDocResourceName(`event_tickets/${ticketDocId}`),
              fields: encodeFirestoreFields({ checkedInAt: now, checkedInBy: caller.uid, updatedAt: now }),
            },
            updateMask: { fieldPaths: ['checkedInAt', 'checkedInBy', 'updatedAt'] },
          });
        }
        await firestoreCommitWrites(writes);
        return { alreadyCheckedIn: false };
      });
      return jsonResponse({
        success: true,
        eventId,
        userId: targetAttendeeId,
        attendeeId: targetAttendeeId,
        alreadyCheckedIn: outcome.alreadyCheckedIn,
        status: 'checked_in',
      }, 200, req);
    }

    if (rpc === 'promoteEventWaitlist') {
      requireAdminCreds();
      const eventId = cleanText(body.eventId, 120);
      if (!eventId || eventId.includes('/')) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid eventId is required.');
      }
      const event = await firestoreGetDoc(`events/${eventId}`, { useAdmin: true });
      if (!event) throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');
      if (event.organizerId !== caller.uid && !(await checkIsAdminCaller(caller))) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the organizer can promote waitlisted attendees.');
      }
      const promotedUid = await promoteNextWaitlistedEdge(supabase, eventId, caller.uid, senderName);
      return jsonResponse({ success: true, promotedUserId: promotedUid }, 200, req);
    }

    if (rpc === 'notifyEventAttendees') {
      requireAdminCreds();
      await enforceRateLimit(supabase, `evt_notify:${caller.uid}`, 5, 60);
      const eventId = cleanText(body.eventId, 120);
      const title = cleanText(body.title, 120) || 'Event update';
      const message = cleanText(body.message, 400);
      if (!eventId || !message) throw new GatewayHttpError(400, 'functions/invalid-argument', 'eventId and message are required.');
      const event = await firestoreGetDoc(`events/${eventId}`, { useAdmin: true });
      if (!event) throw new GatewayHttpError(404, 'functions/not-found', 'Event not found.');
      if (event.organizerId !== caller.uid && !(await checkIsAdminCaller(caller))) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the organizer can notify attendees.');
      }
      const attendeesMap = (event.attendees && typeof event.attendees === 'object')
        ? (event.attendees as Record<string, Record<string, unknown>>)
        : {};
      const eligibleRecipients = Object.entries(attendeesMap)
        .filter(([uid, info]) => uid !== caller.uid && ['registered', 'checked_in'].includes(String(info?.status || '')))
        .map(([uid]) => uid);
      const capped = eligibleRecipients.length > 200;
      const recipients = eligibleRecipients.slice(0, 200);
      const batchTs = Date.now();
      const CONCURRENCY = 10;
      let sent = 0;
      for (let i = 0; i < recipients.length; i += CONCURRENCY) {
        const chunk = recipients.slice(i, i + CONCURRENCY);
        const results = await Promise.all(
          chunk.map((recipientId) =>
            dispatchAuthoritativeNotification(supabase, {
              recipientId,
              type: 'event_update',
              title,
              message,
              senderId: caller.uid,
              senderName,
              actionUrl: `/event/${encodeURIComponent(eventId)}`,
              metadata: { eventId },
              idempotencyKey: `evt_update_${eventId}_${batchTs}_${recipientId}`,
              immediateDrain: false,
            }).catch(() => null),
          ),
        );
        sent += results.filter((r) => r && r.delivered).length;
      }
      if (sent > 0 && getFirebaseAdminAvailability().configured) {
        for (let d = 0; d < recipients.length; d += 100) {
          await drainNotificationPushQueue(supabase, Math.min(100, recipients.length - d)).catch(() => null);
        }
      }
      return jsonResponse({ success: true, notified: sent, notifiedCount: sent, capped }, 200, req);
    }

    // ==================================================================
    // COMMUNITIES
    // ==================================================================
    if (rpc === 'createCommunity') {
      requireAdminCreds();
      await enforceRateLimit(supabase, `comm_create:${caller.uid}`, 5, 60);
      const name = cleanText(body.name, 80);
      if (!name) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A community name is required.');
      const privacy = ['public', 'private', 'secret'].includes(String(body.privacy)) ? String(body.privacy) : 'public';
      const settings = {
        defaultRole: 'member',
        joinApproval: body.joinApproval === true,
        inviteOnly: body.inviteOnly === true,
        discoveryEnabled: body.discoveryEnabled !== false,
      };
      const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
      const hasValidDraftId = /^comm_[A-Za-z0-9_-]{8,40}$/.test(requestedId);
      let communityId = `comm_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
      if (hasValidDraftId) {
        const existing = await firestoreGetDoc(`communities/${requestedId}`, { useAdmin: true }).catch(() => null);
        if (!existing) communityId = requestedId;
      }
      const nowIso = new Date().toISOString();
      const avatarUrl = cleanHttpUrl(body.avatar);
      const coverUrl = cleanHttpUrl(body.cover);
      const doc = {
        id: communityId,
        name,
        description: cleanText(body.description, 1000),
        rules: cleanText(body.rules, 4000),
        avatar: avatarUrl,
        cover: coverUrl,
        privacy,
        members: { [caller.uid]: { role: 'owner', joinedAt: nowIso, permissions: ['all'] } },
        spaces: [
          { id: 'general', name: 'General', type: 'discussion', description: 'General discussion', isDefault: true },
          { id: 'announcements', name: 'Announcements', type: 'announcements', description: 'Official announcements', isDefault: true },
        ],
        channels: [{ id: 'general', name: 'general', description: 'General chat', isDefault: true }],
        stats: { memberCount: 1, postCount: 0, eventCount: 0, activityScore: 100 },
        moderation: { slowMode: false, slowModeDelay: 0, contentApproval: false, bannedUsers: [] },
        settings,
        discoveryEnabled: settings.discoveryEnabled,
        createdAt: new Date(nowIso),
        updatedAt: new Date(nowIso),
        createdBy: caller.uid,
        isDeleted: false,
      };
      await firestorePatchDoc(`communities/${communityId}`, doc, { useAdmin: true });
      await attachCommunityMediaAssets(supabase, caller.uid, communityId, [avatarUrl, coverUrl]).catch(() => null);
      return jsonResponse({ ...doc, createdAt: nowIso, updatedAt: nowIso }, 200, req);
    }

    if (rpc === 'updateCommunitySettings') {
      requireAdminCreds();
      const communityId = cleanText(body.communityId, 120);
      const community = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
      if (!community || community.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');
      assertCommunityRole(community, caller.uid, ['owner', 'admin']);
      const u = (body.updates && typeof body.updates === 'object') ? (body.updates as Record<string, unknown>) : {};
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      if (typeof u.name === 'string') patch.name = cleanText(u.name, 80);
      if (typeof u.description === 'string') patch.description = cleanText(u.description, 1000);
      if (typeof u.rules === 'string') patch.rules = cleanText(u.rules, 4000);
      if (typeof u.avatar === 'string') patch.avatar = cleanHttpUrl(u.avatar);
      if (typeof u.cover === 'string') patch.cover = cleanHttpUrl(u.cover);
      if (['public', 'private', 'secret'].includes(String(u.privacy))) patch.privacy = String(u.privacy);
      if (u.settings && typeof u.settings === 'object') {
        const existingSettings = (community.settings && typeof community.settings === 'object') ? (community.settings as Record<string, unknown>) : {};
        const us = u.settings as Record<string, unknown>;
        const nextSettings = { ...existingSettings };
        if (typeof us.joinApproval === 'boolean') nextSettings.joinApproval = us.joinApproval;
        if (typeof us.inviteOnly === 'boolean') nextSettings.inviteOnly = us.inviteOnly;
        if (typeof us.discoveryEnabled === 'boolean') {
          nextSettings.discoveryEnabled = us.discoveryEnabled;
          patch.discoveryEnabled = us.discoveryEnabled;
        }
        patch.settings = nextSettings;
      }
      await firestorePatchDoc(`communities/${communityId}`, patch, { useAdmin: true, fieldPaths: Object.keys(patch) });
      await attachCommunityMediaAssets(supabase, caller.uid, communityId, [
        typeof patch.avatar === 'string' ? patch.avatar : undefined,
        typeof patch.cover === 'string' ? patch.cover : undefined,
      ]).catch(() => null);
      return jsonResponse({ success: true }, 200, req);
    }

    if (rpc === 'deleteCommunity') {
      requireAdminCreds();
      const communityId = cleanText(body.communityId, 120);
      const community = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
      if (!community || community.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');
      if (community.createdBy !== caller.uid && roleOf(community, caller.uid) !== 'owner') {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the owner can delete this community.');
      }
      await firestorePatchDoc(`communities/${communityId}`, { isDeleted: true, deletedAt: new Date(), updatedAt: new Date() }, { useAdmin: true, fieldPaths: ['isDeleted', 'deletedAt', 'updatedAt'] });
      return jsonResponse({ success: true }, 200, req);
    }

    if (rpc === 'joinCommunity' || rpc === 'requestToJoin') {
      requireAdminCreds();
      await enforceRateLimit(supabase, `comm_join:${caller.uid}`, 30, 60);
      const communityId = cleanText(body.communityId, 120);
      const outcome = await withRetry(async () => {
        const community = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
        if (!community || community.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');
        const members = (community.members && typeof community.members === 'object')
          ? { ...(community.members as Record<string, Record<string, unknown>>) }
          : {};
        if (members[caller.uid]) return { alreadyMember: true, requiresApproval: false, ownerId: String(community.createdBy || '') };
        if (community.privacy === 'secret') throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot join a secret community.');
        const mod = (community.moderation && typeof community.moderation === 'object') ? (community.moderation as Record<string, unknown>) : {};
        const banned = Array.isArray(mod.bannedUsers) ? mod.bannedUsers : [];
        if (banned.includes(caller.uid)) throw new GatewayHttpError(403, 'functions/permission-denied', 'You are banned from this community.');
        const settings = (community.settings && typeof community.settings === 'object') ? (community.settings as Record<string, unknown>) : {};
        const requiresApproval = rpc === 'requestToJoin' || settings.joinApproval === true || community.privacy === 'private' || settings.inviteOnly === true;
        const pending = (community.pendingRequests && typeof community.pendingRequests === 'object')
          ? { ...(community.pendingRequests as Record<string, Record<string, unknown>>) }
          : {};
        const updateTime = typeof community.__updateTime === 'string' ? community.__updateTime : undefined;
        if (requiresApproval) {
          if (pending[caller.uid]) return { alreadyMember: false, requiresApproval: true, alreadyPending: true, ownerId: String(community.createdBy || '') };
          pending[caller.uid] = { requestedAt: new Date().toISOString(), status: 'pending', displayName: senderName };
          await firestoreCommitWrites([{
            update: {
              name: fullFirestoreDocResourceName(`communities/${communityId}`),
              fields: encodeFirestoreFields({ pendingRequests: pending, updatedAt: new Date() }),
            },
            updateMask: { fieldPaths: ['pendingRequests', 'updatedAt'] },
            ...(updateTime ? { currentDocument: { updateTime } } : {}),
          }]);
          return { alreadyMember: false, requiresApproval: true, ownerId: String(community.createdBy || '') };
        }
        members[caller.uid] = { role: String(settings.defaultRole || 'member'), joinedAt: new Date().toISOString(), permissions: [] };
        delete pending[caller.uid];
        const stats = (community.stats && typeof community.stats === 'object') ? { ...(community.stats as Record<string, number>) } : {};
        stats.memberCount = Math.max(1, (Number(stats.memberCount) || 0) + 1);
        await firestoreCommitWrites([{
          update: {
            name: fullFirestoreDocResourceName(`communities/${communityId}`),
            fields: encodeFirestoreFields({ members, pendingRequests: pending, stats, updatedAt: new Date() }),
          },
          updateMask: { fieldPaths: ['members', 'pendingRequests', 'stats', 'updatedAt'] },
          ...(updateTime ? { currentDocument: { updateTime } } : {}),
        }]);
        return { alreadyMember: false, requiresApproval: false, ownerId: String(community.createdBy || '') };
      });
      if (!outcome.alreadyMember && !outcome.requiresApproval) {
        await recordProductEvent(supabase, {
          userId: caller.uid,
          eventType: 'community_joined',
          targetType: 'community',
          targetId: communityId,
          properties: { role: 'member' },
        });
      }
      if (outcome.requiresApproval && !outcome.alreadyPending && outcome.ownerId && outcome.ownerId !== caller.uid) {
        await dispatchAuthoritativeNotification(supabase, {
          recipientId: outcome.ownerId,
          type: 'community_join_request',
          title: 'Community join request',
          message: `${senderName} requested to join your community`,
          senderId: caller.uid,
          senderName,
          actionUrl: `/community/${encodeURIComponent(communityId)}`,
          metadata: { communityId },
          idempotencyKey: `comm_req_${communityId}_${caller.uid}`,
        }).catch(() => null);
      }
      return jsonResponse({ success: true, ...outcome }, 200, req);
    }

    if (rpc === 'leaveCommunity') {
      requireAdminCreds();
      const communityId = cleanText(body.communityId, 120);
      const targetUserId = cleanText(body.targetUserId || caller.uid, 120);
      await withRetry(async () => {
        const community = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
        if (!community || community.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');
        if (targetUserId !== caller.uid) {
          assertCommunityRole(community, caller.uid, ['owner', 'admin']);
        }
        const members = (community.members && typeof community.members === 'object')
          ? { ...(community.members as Record<string, Record<string, unknown>>) }
          : {};
        if (!members[targetUserId]) return;
        if (members[targetUserId]?.role === 'owner') {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'The owner cannot be removed. Transfer ownership or delete the community.');
        }
        delete members[targetUserId];
        const stats = (community.stats && typeof community.stats === 'object') ? { ...(community.stats as Record<string, number>) } : {};
        stats.memberCount = Math.max(0, (Number(stats.memberCount) || 1) - 1);
        const updateTime = typeof community.__updateTime === 'string' ? community.__updateTime : undefined;
        await firestoreCommitWrites([{
          update: {
            name: fullFirestoreDocResourceName(`communities/${communityId}`),
            fields: encodeFirestoreFields({ members, stats, updatedAt: new Date() }),
          },
          updateMask: { fieldPaths: ['members', 'stats', 'updatedAt'] },
          ...(updateTime ? { currentDocument: { updateTime } } : {}),
        }]);
      });
      return jsonResponse({ success: true }, 200, req);
    }

    if (rpc === 'approveJoinRequest' || rpc === 'rejectJoinRequest') {
      requireAdminCreds();
      const communityId = cleanText(body.communityId, 120);
      const requesterId = cleanText(body.requesterId, 120);
      if (!communityId || !requesterId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'communityId and requesterId are required.');
      await withRetry(async () => {
        const community = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
        if (!community || community.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');
        assertCommunityRole(community, caller.uid, ['owner', 'admin', 'moderator']);
        const pending = (community.pendingRequests && typeof community.pendingRequests === 'object')
          ? { ...(community.pendingRequests as Record<string, Record<string, unknown>>) }
          : {};
        if (rpc === 'approveJoinRequest' && !pending[requesterId]) {
          throw new GatewayHttpError(404, 'functions/not-found', 'No pending request from that user.');
        }
        delete pending[requesterId];
        const members = (community.members && typeof community.members === 'object')
          ? { ...(community.members as Record<string, Record<string, unknown>>) }
          : {};
        const stats = (community.stats && typeof community.stats === 'object') ? { ...(community.stats as Record<string, number>) } : {};
        if (rpc === 'approveJoinRequest' && !members[requesterId]) {
          members[requesterId] = { role: 'member', joinedAt: new Date().toISOString(), permissions: [] };
          stats.memberCount = Math.max(1, (Number(stats.memberCount) || 0) + 1);
        }
        const updateTime = typeof community.__updateTime === 'string' ? community.__updateTime : undefined;
        await firestoreCommitWrites([{
          update: {
            name: fullFirestoreDocResourceName(`communities/${communityId}`),
            fields: encodeFirestoreFields({ members, pendingRequests: pending, stats, updatedAt: new Date() }),
          },
          updateMask: { fieldPaths: ['members', 'pendingRequests', 'stats', 'updatedAt'] },
          ...(updateTime ? { currentDocument: { updateTime } } : {}),
        }]);
      });
      if (rpc === 'approveJoinRequest') {
        await recordProductEvent(supabase, {
          userId: requesterId,
          eventType: 'community_joined',
          targetType: 'community',
          targetId: communityId,
          properties: { role: 'member', approvedBy: caller.uid },
        });
        await dispatchAuthoritativeNotification(supabase, {
          recipientId: requesterId,
          type: 'community_join_approved',
          title: 'Request approved',
          message: 'Your request to join the community was approved.',
          senderId: caller.uid,
          senderName,
          actionUrl: `/community/${encodeURIComponent(communityId)}`,
          metadata: { communityId },
          idempotencyKey: `comm_ok_${communityId}_${requesterId}`,
        }).catch(() => null);
      }
      return jsonResponse({ success: true }, 200, req);
    }

    if (rpc === 'assignCommunityRole') {
      requireAdminCreds();
      const communityId = cleanText(body.communityId, 120);
      const targetUserId = cleanText(body.targetUserId, 120);
      const role = cleanText(body.role, 32);
      if (!COMMUNITY_ROLES.has(role) || role === 'owner') {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid target role.');
      }
      await withRetry(async () => {
        const community = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
        if (!community || community.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');
        assertCommunityRole(community, caller.uid, ['owner', 'admin']);
        const members = (community.members && typeof community.members === 'object')
          ? { ...(community.members as Record<string, Record<string, unknown>>) }
          : {};
        if (!members[targetUserId]) throw new GatewayHttpError(404, 'functions/not-found', 'Member not found.');
        members[targetUserId] = { ...members[targetUserId], role };
        const updateTime = typeof community.__updateTime === 'string' ? community.__updateTime : undefined;
        await firestoreCommitWrites([{
          update: {
            name: fullFirestoreDocResourceName(`communities/${communityId}`),
            fields: encodeFirestoreFields({ members, updatedAt: new Date() }),
          },
          updateMask: { fieldPaths: ['members', 'updatedAt'] },
          ...(updateTime ? { currentDocument: { updateTime } } : {}),
        }]);
      });
      return jsonResponse({ success: true }, 200, req);
    }

    if (rpc === 'communityModerate') {
      requireAdminCreds();
      const communityId = cleanText(body.communityId, 120);
      const action = cleanText(body.action, 40);
      const allowedRoles = MODERATION_ACTIONS[action];
      if (!allowedRoles) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Unsupported moderation action.');
      await withRetry(async () => {
        const community = await firestoreGetDoc(`communities/${communityId}`, { useAdmin: true });
        if (!community || community.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Community not found.');
        const callerRole = assertCommunityRole(community, caller.uid, [...allowedRoles]);
        const mod = (community.moderation && typeof community.moderation === 'object')
          ? { ...(community.moderation as Record<string, unknown>) }
          : {};
        const banned = new Set<string>(Array.isArray(mod.bannedUsers) ? mod.bannedUsers.map(String) : []);
        const members = (community.members && typeof community.members === 'object')
          ? { ...(community.members as Record<string, Record<string, unknown>>) }
          : {};
        const pending = (community.pendingRequests && typeof community.pendingRequests === 'object')
          ? { ...(community.pendingRequests as Record<string, Record<string, unknown>>) }
          : {};
        const stats = (community.stats && typeof community.stats === 'object')
          ? { ...(community.stats as Record<string, number>) }
          : {};
        const targetUid = cleanText(body.targetUserId, 120);
        if (action === 'ban' && targetUid) {
          const targetRole = String(members[targetUid]?.role || '');
          if (targetUid === community.createdBy || targetRole === 'owner') {
            throw new GatewayHttpError(403, 'functions/permission-denied', 'The community owner cannot be banned.');
          }
          if (callerRole === 'moderator' && targetRole === 'admin') {
            throw new GatewayHttpError(403, 'functions/permission-denied', 'Moderators cannot ban administrators.');
          }
          banned.add(targetUid);
          if (members[targetUid]) {
            delete members[targetUid];
            stats.memberCount = Math.max(0, (Number(stats.memberCount) || 1) - 1);
          }
          delete pending[targetUid];
        } else if (action === 'unban' && targetUid) {
          banned.delete(targetUid);
        } else if (action === 'slow_mode') {
          mod.slowMode = true;
          mod.slowModeDelay = Math.max(1, Math.min(300, Number(body.delay || 10)));
        } else if (action === 'slow_mode_off') {
          mod.slowMode = false;
          mod.slowModeDelay = 0;
        } else if (action === 'content_approval_on') {
          mod.contentApproval = true;
        } else if (action === 'content_approval_off') {
          mod.contentApproval = false;
        }
        mod.bannedUsers = [...banned];
        const updateTime = typeof community.__updateTime === 'string' ? community.__updateTime : undefined;
        await firestoreCommitWrites([{
          update: {
            name: fullFirestoreDocResourceName(`communities/${communityId}`),
            fields: encodeFirestoreFields({ moderation: mod, members, pendingRequests: pending, stats, updatedAt: new Date() }),
          },
          updateMask: { fieldPaths: ['moderation', 'members', 'pendingRequests', 'stats', 'updatedAt'] },
          ...(updateTime ? { currentDocument: { updateTime } } : {}),
        }]);
      });
      return jsonResponse({ success: true }, 200, req);
    }

    if (rpc === 'getMyCommunities') {
      requireAdminCreds();
      const docs = await firestoreRunQuery(
        '',
        {
          from: [{ collectionId: 'communities' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
                { fieldFilter: { field: { fieldPath: `members.${caller.uid}.role` }, op: 'IN', value: { arrayValue: { values: [...COMMUNITY_ROLES].map((r) => ({ stringValue: r })) } } } },
              ],
            },
          },
          limit: 100,
        },
        { useAdmin: true },
      ).catch(() => []);
      return jsonResponse({
        success: true,
        communities: docs.map((d) => ({ id: d.__id, ...d })),
      }, 200, req);
    }

    if (rpc === 'addCommunitySpace') return jsonResponse(await handleAddCommunitySpace(supabase, caller, body), 200, req);
    if (rpc === 'removeCommunitySpace') return jsonResponse(await handleRemoveCommunitySpace(supabase, caller, body), 200, req);
    if (rpc === 'updateMemberPermissions') return jsonResponse(await handleUpdateMemberPermissions(supabase, caller, body), 200, req);
    if (rpc === 'createCommunityPost') return jsonResponse(await handleCreateCommunityPost(supabase, caller, body), 200, req);
    if (rpc === 'getPendingCommunityPosts') return jsonResponse(await handleGetPendingCommunityPosts(supabase, caller, body), 200, req);
    if (rpc === 'moderateCommunityPost') return jsonResponse(await handleModerateCommunityPost(supabase, caller, body), 200, req);
    if (rpc === 'getCommunityChannels') return jsonResponse(await handleGetCommunityChannels(supabase, caller, body), 200, req);
    if (rpc === 'createCommunityChannel') return jsonResponse(await handleCreateCommunityChannel(supabase, caller, body), 200, req);
    if (rpc === 'updateCommunityChannel') return jsonResponse(await handleUpdateCommunityChannel(supabase, caller, body), 200, req);
    if (rpc === 'deleteCommunityChannel') return jsonResponse(await handleDeleteCommunityChannel(supabase, caller, body), 200, req);
    if (rpc === 'getChannelMessages') return jsonResponse(await handleGetChannelMessages(supabase, caller, body), 200, req);
    if (rpc === 'sendChannelMessage') return jsonResponse(await handleSendChannelMessage(supabase, caller, body), 200, req);
    if (rpc === 'moderateChannelMessage') return jsonResponse(await handleModerateChannelMessage(supabase, caller, body), 200, req);
    if (rpc === 'refundEventTicket') return jsonResponse(await handleRefundEventTicket(supabase, caller, body), 200, req);
    if (rpc === 'cancelEventAndRefundTickets') return jsonResponse(await handleCancelEventAndRefundTickets(supabase, caller, body), 200, req);

    return jsonResponse({ success: false, error: { code: 'functions/not-found', message: `Unsupported community-events-gateway route: ${route}` } }, 404, req);
  } catch (err) {
    return handleGatewayError(err, req, SERVICE_NAME);
  }
});
