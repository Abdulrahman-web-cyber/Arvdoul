// supabase/functions/social-gateway/index.ts
//
// Server-side Supabase Edge Function handling migrated Firebase Cloud Functions
// workloads for:
//   - Admin status check (`getAdminStatus`)
//   - Calls (`initiateCall`, `respondToCall`, `updateCallSessionState`, `getCallHistory`)
//   - Vibes / Stories (`reactToVibe`, `replyToVibe`, `shareVibe`, `recordVibeEngagement`,
//     `getVibeInsights`, `reorderHighlights`, `personalizeFeed`)
//   - Messaging (`createGroupConversation`, `manageGroupMember`, `updateGroupSettings`,
//     `createGroupInvite`, `revokeGroupInvite`, `joinGroupViaInvite`, `searchMessages`)
//   - Safe Link Preview (`scrapeLink` with full SSRF defense)
//
// Deploy with `--no-verify-jwt` (verifies Firebase RS256 ID tokens internally).

import { buildCorsHeaders, jsonResponse } from '../_shared/firebaseAuth.ts';
import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestorePatchDoc,
  firestoreRunQuery,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
} from '../_shared/firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from '../_shared/notificationPipeline.ts';
import {
  handleAcceptAnswer,
  handleAddAnswer,
  handleCastAnswerVote,
  handleDeleteAnswer,
  handleEditAnswer,
  handleGetMyPollVotes,
  handleRecordPostView,
  handleReportContent,
  handleVotePoll,
  handleVotePostPoll,
} from '../_shared/interactiveHandlers.ts';
import {
  handleApplyForCreator,
  handleAwardExperience,
  handleClaimTitle,
  handleEvaluateAchievements,
  handleRecordActiveDay,
  handleSetActiveTitle,
  handleTrackProfileView,
} from '../_shared/progressionHandlers.ts';
import {
  handleExportUserData,
  handleListDeviceSessions,
  handleRegisterDeviceSession,
  handleRevokeAllSessions,
  handleRevokeDeviceSession,
} from '../_shared/sessionAndPrivacyHandlers.ts';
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
  safeFetchPublicUrl,
} from '../_shared/supabaseClient.ts';

const SERVICE_NAME = 'social-gateway';
const RING_TIMEOUT_MS = 45_000;
const MAX_GROUP_CALL_PARTICIPANTS = 6;

const VALID_CALL_TRANSITIONS: Record<string, Set<string>> = {
  initiated: new Set(['initiated', 'ringing', 'cancelled', 'failed']),
  ringing: new Set(['ringing', 'accepted', 'connected', 'active', 'rejected', 'missed', 'cancelled', 'timed_out', 'failed', 'ended']),
  accepted: new Set(['accepted', 'connecting', 'connected', 'active', 'ended', 'failed', 'cancelled']),
  connecting: new Set(['connecting', 'connected', 'active', 'reconnecting', 'ended', 'failed']),
  connected: new Set(['connected', 'active', 'reconnecting', 'ended', 'failed']),
  active: new Set(['active', 'accepted', 'connecting', 'connected', 'reconnecting', 'ended', 'failed']),
  reconnecting: new Set(['reconnecting', 'connected', 'ended', 'failed']),
  ended: new Set(['ended']),
  rejected: new Set(['rejected']),
  missed: new Set(['missed']),
  cancelled: new Set(['cancelled']),
  failed: new Set(['failed']),
  timed_out: new Set(['timed_out']),
};

function extractMetaTag(html: string, prop: string): string | null {
  const a = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']`, 'i'));
  const b = html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, 'i'));
  return (a && a[1]) || (b && b[1]) || null;
}

function safeHttpPreviewImage(raw: string | null): string {
  const val = String(raw || '').trim();
  if (!val) return '';
  try {
    const u = new URL(val);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    return u.href;
  } catch {
    return '';
  }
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
      const hasTurn = Boolean(String(Deno.env.get('TURN_URLS') || Deno.env.get('VITE_TURN_URLS') || '').trim());
      return jsonResponse({
        success: true,
        service: SERVICE_NAME,
        status: env.url && env.serviceKey ? 'ok' : 'degraded',
        components: {
          supabase: env.url && env.serviceKey ? 'configured' : 'unconfigured',
          firebaseAdmin: admin.configured ? 'configured' : 'unconfigured',
          fcmV1: admin.configured ? 'configured' : 'unconfigured',
          outboxCronSecret: env.cronSecret ? 'configured' : 'unconfigured',
          turnRelay: hasTurn ? 'configured' : 'unconfigured',
        },
        timestamp: new Date().toISOString(),
      }, env.url && env.serviceKey ? 200 : 503, req);
    }

    const caller = await authenticateFirebaseRequest(req, { requireVerified: true });
    if (!caller) throw new GatewayHttpError(401, 'functions/unauthenticated', 'Authentication required.');
    const callerDoc = await assertActiveFirestoreAccount(caller.uid, caller.token);
    const { supabase } = createServiceSupabaseClient();
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const rpc = route.startsWith('/rpc/') ? route.slice(5) : route.replace(/^\/+/, '');

    // ------------------------------------------------------------------
    // Admin status
    // ------------------------------------------------------------------
    if (rpc === 'getAdminStatus') {
      const isAdmin = await checkIsAdminCaller(caller);
      return jsonResponse({ success: true, isAdmin, uid: caller.uid }, 200, req);
    }

    // ------------------------------------------------------------------
    // SSRF-safe link preview (`scrapeLink`)
    // ------------------------------------------------------------------
    if (rpc === 'scrapeLink') {
      await enforceRateLimit(supabase, `scrape:${caller.uid}`, 30, 60);
      const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
      if (!rawUrl || rawUrl.length > 2048) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid URL is required.');
      }
      const { res, finalUrl } = await safeFetchPublicUrl(rawUrl);
      if (!res.ok) throw new GatewayHttpError(502, 'functions/unavailable', 'Could not fetch link preview.');
      const text = (await res.text()).slice(0, 512 * 1024);
      const titleTag = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      return jsonResponse({
        success: true,
        url: finalUrl.href,
        title: (extractMetaTag(text, 'og:title') || (titleTag && titleTag[1]) || '').trim().slice(0, 200),
        description: (extractMetaTag(text, 'og:description') || extractMetaTag(text, 'description') || '').trim().slice(0, 400),
        image: safeHttpPreviewImage(extractMetaTag(text, 'og:image')),
        siteName: (extractMetaTag(text, 'og:site_name') || finalUrl.hostname).trim().slice(0, 120),
      }, 200, req);
    }

    // ------------------------------------------------------------------
    // Calls lifecycle (contract-aligned with functions/calls.js & callService.js)
    // ------------------------------------------------------------------
    const getCallIceConfig = () => {
      const turnUrlsRaw = String(Deno.env.get('TURN_URLS') || Deno.env.get('VITE_TURN_URLS') || '').trim();
      const turnUsername = String(Deno.env.get('TURN_USERNAME') || '').trim();
      const turnCredential = String(Deno.env.get('TURN_CREDENTIAL') || '').trim();
      const sfuEndpoint = String(Deno.env.get('SFU_ENDPOINT') || '').trim();
      const iceServers: Array<{ urls: string[]; username?: string; credential?: string }> = [
        { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
      ];
      let turnConfigured = false;
      if (turnUrlsRaw && turnUsername && turnCredential) {
        const urls = turnUrlsRaw.split(',').map((u) => u.trim()).filter(Boolean);
        if (urls.length > 0) {
          iceServers.push({ urls, username: turnUsername, credential: turnCredential });
          turnConfigured = true;
        }
      }
      return {
        iceServers,
        turnConfigured,
        sfuConfigured: Boolean(sfuEndpoint),
        sfuEndpoint: sfuEndpoint || null,
      };
    };

    if (rpc === 'initiateCall') {
      await enforceRateLimit(supabase, `call_init:${caller.uid}`, 15, 60);
      const callType = body.callType === 'video' ? 'video' : 'audio';
      const requestedCallId = typeof body.callId === 'string' && body.callId.trim() ? body.callId.trim() : null;
      const requestedConvId = typeof body.conversationId === 'string' && body.conversationId.trim()
        ? body.conversationId.trim()
        : null;

      let convDoc: Record<string, unknown> | null = null;
      let participants: string[] = [];
      if (requestedConvId) {
        convDoc = await firestoreGetDoc(`conversations/${requestedConvId}`, { callerToken: caller.token });
        if (convDoc) {
          const convParts = Array.isArray(convDoc.participants) ? convDoc.participants.map(String) : [];
          if (!convParts.includes(caller.uid)) {
            throw new GatewayHttpError(403, 'functions/permission-denied', 'You are not a participant in this conversation.');
          }
          participants = Array.from(new Set([caller.uid, ...convParts.filter(Boolean)]));
        }
      }

      if (participants.length < 2) {
        const rawCallees = Array.isArray(body.recipientIds)
          ? body.recipientIds
          : (Array.isArray(body.calleeIds)
            ? body.calleeIds
            : (body.calleeId ? [body.calleeId] : []));
        const cleanedCallees = rawCallees.map((id) => String(id || '').trim()).filter((id) => id && id !== caller.uid);
        participants = Array.from(new Set([caller.uid, ...cleanedCallees]));
      }

      const calleeIds = participants.filter((id) => id !== caller.uid);
      if (calleeIds.length === 0) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'conversationId or recipientIds is required.');
      }
      if (participants.length > MAX_GROUP_CALL_PARTICIPANTS) {
        throw new GatewayHttpError(409, 'functions/failed-precondition', `Calls support up to ${MAX_GROUP_CALL_PARTICIPANTS} participants.`);
      }

      for (const calleeId of calleeIds) {
        if (await checkBlockedPairServer(caller.uid, calleeId, caller.token)) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Calls are unavailable between blocked accounts.');
        }
        const [calleeSettings, calleeUser] = await Promise.all([
          firestoreGetDoc(`user_settings/${calleeId}`, { useAdmin: true }).catch(() => null),
          firestoreGetDoc(`users/${calleeId}`, { useAdmin: true }).catch(() => null),
        ]);
        const settingsPrivacy = calleeSettings?.privacy as Record<string, unknown> | undefined;
        const userPrivacy = (calleeUser?.settings as Record<string, unknown> | undefined)?.privacy as Record<string, unknown> | undefined;
        const whoCanCall = String(settingsPrivacy?.whoCanCall || userPrivacy?.whoCanCall || 'everyone').toLowerCase();
        if (whoCanCall === 'none' || whoCanCall === 'nobody') {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Recipient has disabled incoming calls.');
        }
        if (whoCanCall === 'friends') {
          const [f1, f2] = await Promise.all([
            firestoreGetDoc(`follows/${caller.uid}_${calleeId}`, { useAdmin: true }).catch(() => null),
            firestoreGetDoc(`follows/${calleeId}_${caller.uid}`, { useAdmin: true }).catch(() => null),
          ]);
          if (!f1 || !f2) {
            throw new GatewayHttpError(403, 'functions/permission-denied', 'Recipient only accepts calls from friends.');
          }
        } else if (whoCanCall === 'followers') {
          const fBack = await firestoreGetDoc(`follows/${calleeId}_${caller.uid}`, { useAdmin: true }).catch(() => null);
          if (!fBack) {
            throw new GatewayHttpError(403, 'functions/permission-denied', 'Recipient only accepts calls from accounts they follow.');
          }
        }
      }

      const isGroup = Boolean(convDoc?.type === 'group' || participants.length > 2);
      const conversationId = requestedConvId || (participants.length === 2 ? `direct_${[...participants].sort().join('_')}` : `group_call_${crypto.randomUUID()}`);
      const iceConfig = getCallIceConfig();
      const TERMINAL = new Set(['ended', 'rejected', 'missed', 'cancelled', 'timed_out', 'failed']);
      const matchesAttempt = (existing: Record<string, unknown> | null): boolean => {
        if (!existing || TERMINAL.has(String(existing.status || ''))) return false;
        const expMs = Date.parse(String(existing.expiresAt || ''));
        if (!Number.isFinite(expMs) || expMs <= Date.now()) return false;
        const ep = Array.isArray(existing.participants) ? existing.participants.map(String) : [];
        if (ep.length !== participants.length || !participants.every((id) => ep.includes(id))) return false;
        return (existing.conversationId || null) === (conversationId || null);
      };

      if (requestedCallId) {
        const existingReq = await firestoreGetDoc(`calls/${requestedCallId}`, { callerToken: caller.token }).catch(() => null);
        if (matchesAttempt(existingReq) && existingReq) {
          return jsonResponse({
            success: true,
            reused: true,
            call: { id: requestedCallId, ...existingReq },
            callId: requestedCallId,
            conversationId,
            status: existingReq.status || 'ringing',
            ...iceConfig,
          }, 200, req);
        }
      }

      if (!isGroup && !requestedCallId) {
        const liveDocs = await firestoreRunQuery(
          '',
          {
            from: [{ collectionId: 'calls' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'participants' },
                op: 'ARRAY_CONTAINS',
                value: { stringValue: caller.uid },
              },
            },
            limit: 15,
          },
          { callerToken: caller.token },
        ).catch(() => []);
        const live = liveDocs.find((d) => d.status === 'ringing' && matchesAttempt(d));
        if (live) {
          const liveId = String(live.__id || live.id || '');
          return jsonResponse({
            success: true,
            reused: true,
            call: { id: liveId, ...live },
            callId: liveId,
            conversationId,
            status: 'ringing',
            ...iceConfig,
          }, 200, req);
        }
      }

      const callId = requestedCallId || `call_${crypto.randomUUID()}`;
      const nowMs = Date.now();
      const nowDate = new Date(nowMs);
      const nowIso = nowDate.toISOString();
      const expiresDate = new Date(nowMs + RING_TIMEOUT_MS);
      const expiresAtIso = expiresDate.toISOString();
      const callerName = String(callerDoc?.displayName || callerDoc?.username || 'Someone').slice(0, 80);
      const callerPhoto = typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null;

      const callFields = {
        id: callId,
        conversationId,
        callerId: caller.uid,
        callerName,
        callerPhoto,
        callerAvatar: callerPhoto,
        calleeIds,
        participants,
        acceptedBy: [caller.uid],
        callType,
        isGroup,
        status: 'ringing',
        ringTimeoutMs: RING_TIMEOUT_MS,
        initiatedAt: nowDate,
        expiresAt: expiresDate,
        createdAt: nowDate,
        updatedAt: nowDate,
        endedAt: null,
        durationSeconds: 0,
        turnConfigured: iceConfig.turnConfigured,
        sfuConfigured: iceConfig.sfuConfigured,
      };

      if (getFirebaseAdminAvailability().configured) {
        await firestorePatchDoc(`calls/${callId}`, callFields, { useAdmin: true });
      }

      // Enqueue stale-call expiration in Supabase outbox so rings expire cleanly.
      await supabase.from('cross_backend_outbox').upsert(
        {
          event_id: `call_expire:${callId}:${expiresAtIso}`,
          aggregate_type: 'call',
          aggregate_id: callId,
          event_type: 'call.expire',
          payload: { callId, conversationId, callerId: caller.uid, calleeIds, callType, callerName },
          status: 'pending',
          next_retry_at: expiresAtIso,
        },
        { onConflict: 'event_id', ignoreDuplicates: true },
      );

      for (const calleeId of calleeIds) {
        const callTargetUrl = `/call/${conversationId || callId}?incoming=1&callId=${encodeURIComponent(callId)}&type=${encodeURIComponent(callType)}`;
        await dispatchAuthoritativeNotification(supabase, {
          recipientId: calleeId,
          type: 'incoming_call',
          title: `Incoming ${callType} call`,
          message: `${callerName} is calling you`,
          senderId: caller.uid,
          senderName: callerName,
          actionUrl: callTargetUrl,
          metadata: { callId, conversationId: conversationId || callId, callType, clickAction: callTargetUrl },
          priority: 'high',
          idempotencyKey: `incoming_call_${callId}_${calleeId}_${nowMs}`,
        }).catch(() => null);
      }

      return jsonResponse({
        success: true,
        reused: false,
        call: {
          ...callFields,
          initiatedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
          expiresAt: expiresAtIso,
        },
        callId,
        conversationId,
        status: 'ringing',
        expiresAt: expiresAtIso,
        ringTimeoutMs: RING_TIMEOUT_MS,
        ...iceConfig,
      }, 200, req);
    }

    if (rpc === 'respondToCall' || rpc === 'updateCallSessionState') {
      const callId = String(body.callId || '').trim();
      const targetState = String(body.action || body.status || body.state || '').trim().toLowerCase();
      if (!callId || !targetState) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'callId and status/action are required.');
      }
      const callDoc = await firestoreGetDoc(`calls/${callId}`, { callerToken: caller.token });
      if (!callDoc) throw new GatewayHttpError(404, 'functions/not-found', 'Call session not found.');
      const participants = Array.isArray(callDoc.participants) ? callDoc.participants.map(String) : [];
      if (!participants.includes(caller.uid)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'You are not a participant in this call.');
      }
      const current = String(callDoc.status || 'initiated').toLowerCase();
      const mapped = targetState === 'accept'
        ? 'accepted'
        : targetState === 'reject' || targetState === 'decline'
          ? 'rejected'
          : targetState === 'cancel'
            ? 'cancelled'
            : targetState === 'miss'
              ? 'missed'
              : targetState === 'timeout'
                ? 'timed_out'
                : targetState === 'end'
                  ? 'ended'
                  : targetState;

      if (mapped === 'cancelled' && callDoc.callerId !== caller.uid && participants.length <= 2) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the caller can cancel a ringing call.');
      }
      const allowed = VALID_CALL_TRANSITIONS[current];
      if (!allowed || !allowed.has(mapped)) {
        throw new GatewayHttpError(409, 'functions/failed-precondition', `Invalid call transition from ${current} to ${mapped}.`);
      }

      const iceConfig = getCallIceConfig();
      const expMs = Date.parse(String(callDoc.expiresAt || ''));
      if (mapped === 'accepted' && Number.isFinite(expMs) && expMs < Date.now()) {
        const timeoutPatch = {
          status: 'timed_out',
          endedAt: new Date(),
          endedBy: 'system',
          endReason: 'ring_timeout',
          updatedAt: new Date(),
        };
        await firestorePatchDoc(`calls/${callId}`, timeoutPatch, { callerToken: caller.token, fieldPaths: Object.keys(timeoutPatch) });
        return jsonResponse({ success: false, expired: true, callId, status: 'timed_out', ...iceConfig }, 200, req);
      }

      const patch: Record<string, unknown> = { status: mapped, updatedAt: new Date() };
      if (mapped === 'accepted') {
        const prevAccepted = Array.isArray(callDoc.acceptedBy) ? callDoc.acceptedBy.map(String) : [];
        patch.acceptedAt = new Date();
        patch.acceptedBy = Array.from(new Set([...prevAccepted, caller.uid]));
      }
      if (mapped === 'connected' && !callDoc.connectedAt) patch.connectedAt = new Date();
      if (['ended', 'rejected', 'missed', 'cancelled', 'timed_out', 'failed'].includes(mapped)) {
        patch.endedAt = new Date();
        patch.endedBy = caller.uid;
      }
      await firestorePatchDoc(`calls/${callId}`, patch, { callerToken: caller.token, fieldPaths: Object.keys(patch) });
      return jsonResponse({ success: true, callId, status: mapped, ...iceConfig }, 200, req);
    }

    if (rpc === 'getCallHistory') {
      const limitNum = Math.min(Math.max(1, Number(body.limit || 30)), 50);
      const docs = await firestoreRunQuery(
        '',
        {
          from: [{ collectionId: 'calls' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'participants' },
              op: 'ARRAY_CONTAINS',
              value: { stringValue: caller.uid },
            },
          },
          orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
          limit: limitNum,
        },
        { callerToken: caller.token, useAdmin: false },
      );
      return jsonResponse({
        success: true,
        calls: docs.map((d) => ({ id: d.__id, ...d })),
      }, 200, req);
    }

    // ------------------------------------------------------------------
    // Vibes / Stories reactions, replies, shares, engagement
    // ------------------------------------------------------------------
    if (rpc === 'reactToVibe' || rpc === 'replyToVibe' || rpc === 'shareVibe' || rpc === 'recordVibeEngagement') {
      await enforceRateLimit(supabase, `vibe_eng:${caller.uid}`, 60, 60);
      const storyId = String(body.storyId || body.vibeId || '').trim();
      if (!storyId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'storyId is required.');
      const story = await firestoreGetDoc(`stories/${storyId}`, { callerToken: caller.token });
      if (!story || story.isDeleted === true || story.status === 'expired' || story.status === 'removed') {
        throw new GatewayHttpError(404, 'functions/not-found', 'Vibe is unavailable.');
      }
      const ownerId = String(story.userId || story.authorId || '');
      if (ownerId && ownerId !== caller.uid && await checkBlockedPairServer(caller.uid, ownerId, caller.token)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot interact with this Vibe.');
      }
      const senderName = String(callerDoc?.displayName || callerDoc?.username || 'Someone').slice(0, 80);

      if (rpc === 'replyToVibe') {
        const text = String(body.text || body.message || '').trim().slice(0, 500);
        if (!text) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Reply text is required.');
        const replyId = `vr_${crypto.randomUUID()}`;
        await firestorePatchDoc(
          `stories/${storyId}/replies/${replyId}`,
          {
            id: replyId,
            storyId,
            senderId: caller.uid,
            senderName,
            senderAvatar: typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : null,
            text,
            createdAt: new Date(),
          },
          { callerToken: caller.token },
        );
        if (ownerId && ownerId !== caller.uid) {
          await dispatchAuthoritativeNotification(supabase, {
            recipientId: ownerId,
            type: 'vibe_reply',
            title: `${senderName} replied to your Vibe`,
            message: text.slice(0, 140),
            senderId: caller.uid,
            senderName,
            actionUrl: `/vibes/${storyId}`,
            metadata: { storyId, replyId },
            idempotencyKey: `vibe_reply_${replyId}`,
          }).catch(() => null);
        }
        return jsonResponse({ success: true, replyId, storyId }, 200, req);
      }

      if (rpc === 'reactToVibe') {
        const emoji = String(body.emoji || body.reaction || '❤️').slice(0, 16);
        await firestorePatchDoc(
          `stories/${storyId}/reactions/${caller.uid}`,
          { userId: caller.uid, emoji, createdAt: new Date() },
          { callerToken: caller.token },
        );
        if (ownerId && ownerId !== caller.uid) {
          await dispatchAuthoritativeNotification(supabase, {
            recipientId: ownerId,
            type: 'vibe_reaction',
            title: `${senderName} reacted to your Vibe`,
            message: `Reacted ${emoji}`,
            senderId: caller.uid,
            senderName,
            actionUrl: `/vibes/${storyId}`,
            metadata: { storyId, emoji },
            idempotencyKey: `vibe_react_${storyId}_${caller.uid}`,
          }).catch(() => null);
        }
        return jsonResponse({ success: true, storyId, emoji }, 200, req);
      }

      if (rpc === 'shareVibe' || rpc === 'recordVibeEngagement') {
        if (getFirebaseAdminAvailability().configured) {
          const field = rpc === 'shareVibe' ? 'sharesCount' : 'viewsCount';
          await firestoreCommitWrites([{
            transform: {
              document: fullFirestoreDocResourceName(`stories/${storyId}`),
              fieldTransforms: [{ fieldPath: field, increment: { integerValue: '1' } }],
            },
          }]).catch(() => null);
        }
        return jsonResponse({ success: true, storyId, recorded: true }, 200, req);
      }
    }

    if (rpc === 'getVibeInsights') {
      const storyId = String(body.storyId || body.vibeId || '').trim();
      if (!storyId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'storyId is required.');
      const story = await firestoreGetDoc(`stories/${storyId}`, { callerToken: caller.token });
      if (!story) throw new GatewayHttpError(404, 'functions/not-found', 'Vibe not found.');
      if (story.userId !== caller.uid && !(await checkIsAdminCaller(caller))) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the Vibe owner can view insights.');
      }
      return jsonResponse({
        success: true,
        storyId,
        insights: {
          views: Number(story.viewsCount || story.viewCount || 0),
          reactions: Number(story.reactionsCount || story.reactionCount || 0),
          replies: Number(story.repliesCount || story.replyCount || 0),
          shares: Number(story.sharesCount || story.shareCount || 0),
        },
      }, 200, req);
    }

    // ------------------------------------------------------------------
    // Messaging group membership & invite code enforcement
    // ------------------------------------------------------------------
    if (rpc === 'createGroupConversation') {
      await enforceRateLimit(supabase, `group_create:${caller.uid}`, 10, 60);
      const name = String(body.name || '').trim().slice(0, 80);
      const rawMembers = Array.isArray(body.participantIds || body.members) ? (body.participantIds || body.members) : [];
      const participants = Array.from(new Set([caller.uid, ...rawMembers.map((id: unknown) => String(id || '').trim()).filter(Boolean)])).slice(0, 250);
      if (!name) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Group name is required.');
      const convId = `group_${crypto.randomUUID()}`;
      const typingBytes = crypto.getRandomValues(new Uint8Array(16));
      const typingChannelId = `tc_${Array.from(typingBytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
      if (getFirebaseAdminAvailability().configured) {
        await firestoreCommitWrites([{
          update: {
            name: fullFirestoreDocResourceName(`conversations/${convId}`),
            fields: encodeFirestoreFields({
              id: convId,
              type: 'group',
              name,
              description: String(body.description || '').slice(0, 300),
              ownerId: caller.uid,
              admins: [caller.uid],
              participants,
              typingChannelId,
              createdAt: new Date(),
              updatedAt: new Date(),
              lastActivity: new Date(),
            }),
          },
        }]);
      }
      return jsonResponse({ success: true, conversationId: convId, typingChannelId, participants }, 200, req);
    }

    if (rpc === 'joinGroupViaInvite') {
      await enforceRateLimit(supabase, `group_join:${caller.uid}`, 15, 60);
      const inviteCode = String(body.inviteCode || body.code || '').trim();
      if (!inviteCode) throw new GatewayHttpError(400, 'functions/invalid-argument', 'inviteCode is required.');
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group invite service awaits Firebase service account secret.');
      }
      const invite = await firestoreGetDoc(`group_invites/${inviteCode}`, { useAdmin: true });
      if (!invite || invite.revoked === true) {
        throw new GatewayHttpError(404, 'functions/not-found', 'Invite link is invalid or revoked.');
      }
      const convId = String(invite.conversationId || '');
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv) throw new GatewayHttpError(404, 'functions/not-found', 'Conversation not found.');
      const participants = Array.isArray(conv.participants) ? [...conv.participants] : [];
      if (!participants.includes(caller.uid)) participants.push(caller.uid);
      await firestorePatchDoc(`conversations/${convId}`, { participants, updatedAt: new Date() }, { useAdmin: true, fieldPaths: ['participants', 'updatedAt'] });
      return jsonResponse({ success: true, conversationId: convId, joined: true }, 200, req);
    }

    // ------------------------------------------------------------------
    // Polls (standalone + post-embedded)
    // ------------------------------------------------------------------
    if (rpc === 'votePoll') {
      return jsonResponse(await handleVotePoll(supabase, caller, callerDoc, body), 200, req);
    }
    if (rpc === 'votePostPoll') {
      return jsonResponse(await handleVotePostPoll(supabase, caller, callerDoc, body), 200, req);
    }
    if (rpc === 'getMyPollVotes') {
      return jsonResponse(await handleGetMyPollVotes(supabase, caller, body), 200, req);
    }

    // ------------------------------------------------------------------
    // Q&A (post-embedded questions)
    // ------------------------------------------------------------------
    if (rpc === 'addAnswer') {
      return jsonResponse(await handleAddAnswer(supabase, caller, callerDoc, body), 200, req);
    }
    if (rpc === 'editAnswer') {
      return jsonResponse(await handleEditAnswer(supabase, caller, body), 200, req);
    }
    if (rpc === 'deleteAnswer') {
      return jsonResponse(await handleDeleteAnswer(supabase, caller, body), 200, req);
    }
    if (rpc === 'castAnswerVote') {
      return jsonResponse(await handleCastAnswerVote(supabase, caller, body), 200, req);
    }
    if (rpc === 'acceptAnswer') {
      return jsonResponse(await handleAcceptAnswer(supabase, caller, callerDoc, body), 200, req);
    }

    // ------------------------------------------------------------------
    // Progression, XP, Levels, Active Days, Achievements, Titles, Creator & Profile Views
    // ------------------------------------------------------------------
    if (rpc === 'awardExperience') {
      return jsonResponse(await handleAwardExperience(supabase, caller, body), 200, req);
    }
    if (rpc === 'recordActiveDay') {
      return jsonResponse(await handleRecordActiveDay(supabase, caller), 200, req);
    }
    if (rpc === 'evaluateAchievements') {
      return jsonResponse(await handleEvaluateAchievements(supabase, caller), 200, req);
    }
    if (rpc === 'claimTitle') {
      return jsonResponse(await handleClaimTitle(supabase, caller, body), 200, req);
    }
    if (rpc === 'setActiveTitle') {
      return jsonResponse(await handleSetActiveTitle(supabase, caller, body), 200, req);
    }
    if (rpc === 'applyForCreator') {
      return jsonResponse(await handleApplyForCreator(supabase, caller, body), 200, req);
    }
    if (rpc === 'trackProfileView') {
      return jsonResponse(await handleTrackProfileView(supabase, caller, body), 200, req);
    }

    // ------------------------------------------------------------------
    // Multi-Device Security Sessions & GDPR Article 20 Export
    // ------------------------------------------------------------------
    if (rpc === 'registerDeviceSession') {
      return jsonResponse(await handleRegisterDeviceSession(supabase, caller, body), 200, req);
    }
    if (rpc === 'listDeviceSessions') {
      return jsonResponse(await handleListDeviceSessions(supabase, caller), 200, req);
    }
    if (rpc === 'revokeDeviceSession') {
      return jsonResponse(await handleRevokeDeviceSession(supabase, caller, body), 200, req);
    }
    if (rpc === 'revokeAllSessions') {
      return jsonResponse(await handleRevokeAllSessions(supabase, caller), 200, req);
    }
    if (rpc === 'exportUserData') {
      return jsonResponse(await handleExportUserData(supabase, caller), 200, req);
    }

    // ------------------------------------------------------------------
    // Post View Dedupe & Safety Reports
    // ------------------------------------------------------------------
    if (rpc === 'recordPostView') {
      return jsonResponse(await handleRecordPostView(supabase, caller, body), 200, req);
    }
    const REPORT_TYPES: Record<string, string> = {
      reportPost: 'post',
      reportComment: 'comment',
      reportUser: 'user',
      reportVideo: 'video',
      reportStory: 'story',
      reportVibeReply: 'vibe_reply',
      reportMessage: 'message',
      reportGroup: 'group',
      reportCommunity: 'community',
      reportChannel: 'channel',
      reportCall: 'call',
    };
    if (REPORT_TYPES[rpc]) {
      return jsonResponse(await handleReportContent(supabase, caller, REPORT_TYPES[rpc], body), 200, req);
    }

    // ------------------------------------------------------------------
    // Extended Group Messaging Management
    // ------------------------------------------------------------------
    if (rpc === 'manageGroupMember') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group management requires Firebase service account secret.');
      }
      const convId = String(body.conversationId || '').trim();
      const targetUserId = String(body.targetUserId || body.userId || '').trim();
      const action = String(body.action || '').trim().toLowerCase();
      if (!convId || !targetUserId || !['add', 'remove', 'promote', 'demote'].includes(action)) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid conversationId, targetUserId, and action required.');
      }
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv || conv.type !== 'group') throw new GatewayHttpError(404, 'functions/not-found', 'Group not found.');
      const admins = new Set<string>(Array.isArray(conv.admins) ? conv.admins.map(String) : []);
      const isOwner = conv.ownerId === caller.uid;
      const isAdmin = isOwner || admins.has(caller.uid);
      if (!isAdmin && !(action === 'remove' && targetUserId === caller.uid)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only group admins can manage members.');
      }
      const participants = new Set<string>(Array.isArray(conv.participants) ? conv.participants.map(String) : []);
      if (action === 'add') participants.add(targetUserId);
      if (action === 'remove') {
        if (targetUserId === conv.ownerId && !isOwner) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot remove the group owner.');
        }
        participants.delete(targetUserId);
        admins.delete(targetUserId);
      }
      if (action === 'promote' && participants.has(targetUserId)) admins.add(targetUserId);
      if (action === 'demote' && isOwner && targetUserId !== conv.ownerId) admins.delete(targetUserId);
      await firestorePatchDoc(
        `conversations/${convId}`,
        { participants: [...participants], admins: [...admins], updatedAt: new Date() },
        { useAdmin: true, fieldPaths: ['participants', 'admins', 'updatedAt'] },
      );
      return jsonResponse({ success: true, conversationId: convId, participants: [...participants], admins: [...admins] }, 200, req);
    }

    if (rpc === 'updateGroupSettings') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group settings require Firebase service account secret.');
      }
      const convId = String(body.conversationId || '').trim();
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv || conv.type !== 'group') throw new GatewayHttpError(404, 'functions/not-found', 'Group not found.');
      const admins = Array.isArray(conv.admins) ? conv.admins : [];
      if (conv.ownerId !== caller.uid && !admins.includes(caller.uid)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only group admins can update settings.');
      }
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim().slice(0, 80);
      if (typeof body.description === 'string') patch.description = body.description.trim().slice(0, 300);
      if (typeof body.avatar === 'string' && (/^https?:\/\//i.test(body.avatar) || body.avatar === '')) patch.avatar = body.avatar;
      if (body.settings && typeof body.settings === 'object') patch.settings = body.settings;
      await firestorePatchDoc(`conversations/${convId}`, patch, { useAdmin: true, fieldPaths: Object.keys(patch) });
      return jsonResponse({ success: true, conversationId: convId }, 200, req);
    }

    if (rpc === 'createGroupInvite') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group invites require Firebase service account secret.');
      }
      const convId = String(body.conversationId || '').trim();
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv || conv.type !== 'group') throw new GatewayHttpError(404, 'functions/not-found', 'Group not found.');
      const admins = Array.isArray(conv.admins) ? conv.admins : [];
      if (conv.ownerId !== caller.uid && !admins.includes(caller.uid)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only group admins can create invites.');
      }
      const inviteId = `inv_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      await firestorePatchDoc(
        `group_invites/${inviteId}`,
        {
          id: inviteId,
          conversationId: convId,
          createdBy: caller.uid,
          revoked: false,
          createdAt: new Date(),
        },
        { useAdmin: true },
      );
      return jsonResponse({ success: true, inviteId, code: inviteId, conversationId: convId }, 200, req);
    }

    if (rpc === 'revokeGroupInvite') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group invites require Firebase service account secret.');
      }
      const inviteId = String(body.inviteId || '').trim();
      const invite = await firestoreGetDoc(`group_invites/${inviteId}`, { useAdmin: true });
      if (!invite) throw new GatewayHttpError(404, 'functions/not-found', 'Invite not found.');
      const conv = await firestoreGetDoc(`conversations/${String(invite.conversationId || '')}`, { useAdmin: true });
      const admins = Array.isArray(conv?.admins) ? conv.admins : [];
      if (invite.createdBy !== caller.uid && conv?.ownerId !== caller.uid && !admins.includes(caller.uid)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot revoke this invite.');
      }
      await firestorePatchDoc(`group_invites/${inviteId}`, { revoked: true, revokedAt: new Date() }, { useAdmin: true, fieldPaths: ['revoked', 'revokedAt'] });
      return jsonResponse({ success: true, inviteId, revoked: true }, 200, req);
    }

    if (rpc === 'requestGroupJoin') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group join requests require Firebase service account secret.');
      }
      const convId = String(body.conversationId || '').trim();
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv || conv.type !== 'group') throw new GatewayHttpError(404, 'functions/not-found', 'Group not found.');
      const requestId = `${convId}_${caller.uid}`;
      await firestorePatchDoc(
        `group_join_requests/${requestId}`,
        { id: requestId, conversationId: convId, userId: caller.uid, status: 'pending', createdAt: new Date() },
        { useAdmin: true },
      );
      return jsonResponse({ success: true, requestId, status: 'pending' }, 200, req);
    }

    if (rpc === 'respondGroupJoinRequest') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group join requests require Firebase service account secret.');
      }
      const convId = String(body.conversationId || '').trim();
      const requesterId = String(body.requesterId || body.userId || '').trim();
      const approve = body.approve === true || body.decision === 'approve';
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv || conv.type !== 'group') throw new GatewayHttpError(404, 'functions/not-found', 'Group not found.');
      const admins = Array.isArray(conv.admins) ? conv.admins : [];
      if (conv.ownerId !== caller.uid && !admins.includes(caller.uid)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only group admins can respond to join requests.');
      }
      const requestId = `${convId}_${requesterId}`;
      if (approve) {
        const participants = new Set<string>(Array.isArray(conv.participants) ? conv.participants.map(String) : []);
        participants.add(requesterId);
        await firestorePatchDoc(`conversations/${convId}`, { participants: [...participants], updatedAt: new Date() }, { useAdmin: true, fieldPaths: ['participants', 'updatedAt'] });
      }
      await firestorePatchDoc(`group_join_requests/${requestId}`, { status: approve ? 'approved' : 'declined', resolvedAt: new Date(), resolvedBy: caller.uid }, { useAdmin: true, fieldPaths: ['status', 'resolvedAt', 'resolvedBy'] });
      return jsonResponse({ success: true, approved: approve }, 200, req);
    }

    // ------------------------------------------------------------------
    // Vibe Deletion, Highlights Reorder, Mutual Friends, Privacy Propagation
    // ------------------------------------------------------------------
    if (rpc === 'deleteVibe') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Vibe deletion requires Firebase service account secret.');
      }
      const storyId = String(body.storyId || '').trim();
      if (!storyId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'storyId is required.');
      const story = await firestoreGetDoc(`stories/${storyId}`, { useAdmin: true });
      if (!story) throw new GatewayHttpError(404, 'functions/not-found', 'Vibe not found.');
      if (story.ownerId !== caller.uid && story.userId !== caller.uid && story.authorId !== caller.uid && !(await checkIsAdminCaller(caller))) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'You can only delete your own Vibe.');
      }
      await firestorePatchDoc(`stories/${storyId}`, { isDeleted: true, status: 'deleted', deletedAt: new Date() }, { useAdmin: true, fieldPaths: ['isDeleted', 'status', 'deletedAt'] });
      return jsonResponse({ success: true, storyId }, 200, req);
    }

    if (rpc === 'reorderHighlights') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Highlights reorder requires Firebase service account secret.');
      }
      const orderedIds = Array.isArray(body.orderedIds) ? body.orderedIds.map((x: unknown) => String(x || '').trim()).filter(Boolean).slice(0, 50) : [];
      await Promise.all(
        orderedIds.map((hid: string, idx: number) =>
          firestorePatchDoc(`users/${caller.uid}/highlights/${hid}`, { order: idx, updatedAt: new Date() }, { useAdmin: true, fieldPaths: ['order', 'updatedAt'] }).catch(() => null),
        ),
      );
      return jsonResponse({ success: true, orderedIds }, 200, req);
    }

    if (rpc === 'getMutualFriends') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Mutual friends lookup requires Firebase service account secret.');
      }
      const otherUserId = String(body.otherUserId || '').trim();
      if (!otherUserId || otherUserId === caller.uid) return jsonResponse({ success: true, mutualFriends: [], count: 0 }, 200, req);
      if (await checkBlockedPairServer(caller.uid, otherUserId, caller.token)) {
        return jsonResponse({ success: true, mutualFriends: [], count: 0 }, 200, req);
      }
      const [mine, theirs] = await Promise.all([
        firestoreRunQuery('', { from: [{ collectionId: 'follows' }], where: { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: caller.uid } } }, limit: 200 }, { useAdmin: true }),
        firestoreRunQuery('', { from: [{ collectionId: 'follows' }], where: { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: otherUserId } } }, limit: 200 }, { useAdmin: true }),
      ]);
      const mySet = new Set(mine.map((d) => String(d.followingId || '')).filter(Boolean));
      const mutualIds = theirs.map((d) => String(d.followingId || '')).filter((id) => id && mySet.has(id)).slice(0, 50);
      return jsonResponse({ success: true, mutualIds, count: mutualIds.length }, 200, req);
    }

    if (rpc === 'propagatePostPrivacy') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Privacy sync requires Firebase service account secret.');
      }
      const userDoc = await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true });
      const isPrivate = userDoc?.isPrivate === true || (userDoc?.privacy as Record<string, unknown> | undefined)?.isPrivate === true;
      const posts = await firestoreRunQuery('', { from: [{ collectionId: 'posts' }], where: { fieldFilter: { field: { fieldPath: 'authorId' }, op: 'EQUAL', value: { stringValue: caller.uid } } }, limit: 200 }, { useAdmin: true });
      const writes = posts
        .filter((p) => p.__id && p.authorIsPrivate !== isPrivate)
        .map((p) => ({
          update: {
            name: fullFirestoreDocResourceName(`posts/${String(p.__id)}`),
            fields: encodeFirestoreFields({ authorIsPrivate: isPrivate, updatedAt: new Date() }),
          },
          updateMask: { fieldPaths: ['authorIsPrivate', 'updatedAt'] },
        }));
      if (writes.length > 0) await firestoreCommitWrites(writes);
      return jsonResponse({ success: true, updatedCount: writes.length, authorIsPrivate: isPrivate }, 200, req);
    }

    return jsonResponse({ success: false, error: { code: 'functions/not-found', message: `Unsupported social-gateway route: ${route}` } }, 404, req);
  } catch (err) {
    return handleGatewayError(err, req, SERVICE_NAME);
  }
});
