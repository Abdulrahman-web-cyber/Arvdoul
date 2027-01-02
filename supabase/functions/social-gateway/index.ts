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

import { buildCorsHeaders, jsonResponse, verifyRequestAppCheck } from '../_shared/firebaseAuth.ts';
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
  parseTimestampMs,
} from '../_shared/firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from '../_shared/notificationPipeline.ts';
import { buildTurnCredentials } from '../_shared/turnCredentials.ts';
import { recordProductEvent, lagosDateKey } from '../_shared/productAnalytics.ts';
import {
  handleGetGrowthReport,
  handleGetReferralCode,
  handleGetReferralSummary,
  handleRecordProductEvent,
} from '../_shared/productAnalyticsHandlers.ts';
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
  handleDeleteUserData,
  handleGenerateAIContent,
  handleGenerateCaptionForImage,
  handleGenerateFriendRecommendations,
  handleGetPersonalizedFeedML,
  handlePersonalizeFeed,
  handleRecordReferral,
  handlePublishVibe,
  handleSearchGlobalUsers,
  handleSearchMessages,
  handleGetConversationUnreadCounts,
} from '../_shared/socialDiscoveryHandlers.ts';
import {
  handleAnswerQuiz,
  handleGetQuiz,
} from '../_shared/quizHandlers.ts';
import { handleGetRelationshipList } from '../_shared/relationshipHandlers.ts';
import { handleResolveProfileIdentity } from '../_shared/profileIdentityHandlers.ts';
import {
  handleGetVibeInsights,
  handleReactToVibe,
  handleRecordVibeEngagement,
  handleReplyToVibe,
  handleShareVibe,
} from '../_shared/vibeEngagementHandlers.ts';
import {
  handleAcceptCollaborationInvite,
  handleAddCollaborationTeamMember,
  handleCreateBrandPartnership,
  handleCreateCollaborationContent,
  handleCreateCollaborationInvite,
  handleCreateCollaborationMilestone,
  handleCreateCollaborationProject,
  handleDeclineCollaborationInvite,
  handleDeleteCollaborationProject,
  handleFundCollaborationMilestone,
  handleGetPartnershipAnalytics,
  handleGrantAdAuthorization,
  handleListAdAuthorizations,
  handleListBrandPartnerships,
  handlePublishCollaborationContent,
  handleReleaseCollaborationMilestone,
  handleRemoveCollaborationTeamMember,
  handleRespondBrandPartnership,
  handleReviewCollaborationContent,
  handleRevokeAdAuthorization,
  handleSubmitCollaborationContentForReview,
  handleUpdateCollaborationMemberRole,
  handleUpdateCollaborationProject,
  handleUpdatePartnershipDeliverable,
} from '../_shared/collaborationHandlers.ts';
import {
  handleCreateDuet,
  handleCreateMuxUpload,
  handleCreateStitch,
  handleDeleteVideo,
  handleGetMuxPlaybackUrl,
  handleGetVideoRecommendations,
  handleLikeVideo,
  handleModerateVideo,
  handleProcessVideoEvent,
  handleRecordVideoView,
  handleSetVideoChapters,
  handleShareVideo,
  handleToggleVideoSave,
  handleWatermarkVideo,
} from '../_shared/videoAndMediaHandlers.ts';
import {
  handleAdminIssueCommunityStrike,
  handleAdminListCommunities,
  handleAdminListModerationReports,
  handleAdminListSupportTickets,
  handleAdminModerateContent,
  handleAdminReportSummary,
  handleAdminResolveSupportTicket,
  handleAdminSetCommunityVerified,
  handleApplyUserAdminAction,
  handleApplyVerificationDecision,
  handleBackfillPostPrivacy,
  handleBootstrapOwner,
  handleGetFeatureFlagOverrides,
  handleGetPostSeparatedAnalytics,
  handleGrantAdmin,
  handleListAdmins,
  handleListUsers,
  handleMigrateLegacyVideosToPosts,
  handleMigrateMessageShards,
  handleModeratePost,
  handlePredictPostPerformance,
  handleResolveUserReport,
  handleRevokeAdmin,
  handleRollbackLegacyVideoMigration,
  handleSetFeatureFlagOverride,
} from '../_shared/adminGovernanceHandlers.ts';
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

const GROUP_MAX_PARTICIPANTS = 250;
const GROUP_INVITE_BATCH_MAX = 50;
const MAX_PENDING_JOIN_REQUESTS = 200;

// Compatibility aliases for older client bundles / gateways during rollout.
// They resolve to the same handlers below; they are not a second authority.
const RPC_ALIASES: Record<string, string> = {
  getPersonalizedVibes: 'personalizeFeed',
  personalizedFeed: 'personalizeFeed',
  getPersonalizedFeed: 'getPersonalizedFeedML',
};

function pendingJoinRequestCount(conv: Record<string, unknown>): number {
  const map = conv.joinRequests && typeof conv.joinRequests === 'object'
    ? conv.joinRequests as Record<string, unknown>
    : {};
  return Object.values(map).filter((entry) => {
    const status = (entry as { status?: unknown } | null)?.status;
    return status === 'pending';
  }).length;
}

function readConversationSettings(conv: Record<string, unknown>): Record<string, unknown> {
  return conv.settings && typeof conv.settings === 'object'
    ? conv.settings as Record<string, unknown>
    : {};
}

function readJoinRequests(conv: Record<string, unknown>): Record<string, unknown> {
  return conv.joinRequests && typeof conv.joinRequests === 'object'
    ? conv.joinRequests as Record<string, unknown>
    : {};
}

function normalizeGroupPolicy(value: unknown, allowed: string[], fallback: string): string {
  const mapped = value === 'all' ? 'everyone' : String(value || '').toLowerCase();
  return allowed.includes(mapped) ? mapped : fallback;
}

const GROUP_ROLE_RANK_EDGE: Record<string, number> = {
  owner: 4,
  admin: 3,
  moderator: 2,
  member: 1,
};

function resolveGroupRoleEdge(conv: Record<string, unknown>, uid: string): string | null {
  if (!conv || !uid) return null;
  const roles = (conv.roles && typeof conv.roles === 'object') ? conv.roles as Record<string, unknown> : {};
  const explicitRole = typeof roles[uid] === 'string' ? String(roles[uid]).toLowerCase() : null;
  const admins = Array.isArray(conv.admins) ? conv.admins.map(String) : [];
  const moderators = Array.isArray(conv.moderators) ? conv.moderators.map(String) : [];
  const participants = Array.isArray(conv.participants) ? conv.participants.map(String) : [];
  if (conv.ownerId === uid || conv.createdBy === uid || conv.owner === uid || explicitRole === 'owner') {
    return 'owner';
  }
  if (admins.includes(uid) || explicitRole === 'admin') {
    return 'admin';
  }
  if (moderators.includes(uid) || explicitRole === 'moderator') {
    return 'moderator';
  }
  if (participants.includes(uid) || explicitRole === 'member') {
    return 'member';
  }
  return null;
}

function sanitizeGroupPhotoUrl(raw: unknown): string | null {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 2048);
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed) || /^supabase:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

async function followEdgeExists(fromUid: string, toUid: string): Promise<boolean> {
  const rows = await firestoreRunQuery(
    '',
    {
      from: [{ collectionId: 'follows' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: fromUid } } },
            { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: toUid } } },
          ],
        },
      },
      limit: 1,
    },
    { useAdmin: true },
  ).catch(() => []);
  return rows.length > 0;
}

async function notifyGroupReviewers(
  supabase: any,
  conv: Record<string, unknown>,
  convId: string,
  requesterUid: string,
): Promise<void> {
  const roleReviewers = Object.entries((conv.roles as Record<string, unknown> | undefined) || {})
    .filter(([, role]) => role === 'admin' || role === 'moderator')
    .map(([id]) => id);
  const reviewers = Array.from(new Set([
    ...(conv.ownerId ? [String(conv.ownerId)] : []),
    ...(conv.createdBy ? [String(conv.createdBy)] : []),
    ...(Array.isArray(conv.admins) ? conv.admins.map(String) : []),
    ...(Array.isArray(conv.moderators) ? conv.moderators.map(String) : []),
    ...roleReviewers,
  ].filter((id) => id && id !== requesterUid)));
  if (!reviewers.length) return;
  const requester = await firestoreGetDoc(`users/${requesterUid}`, { useAdmin: true }).catch(() => null);
  const senderName = String(requester?.displayName || requester?.username || `user ${requesterUid.slice(0, 6)}`);
  await Promise.all(reviewers.map((reviewerId) =>
    dispatchAuthoritativeNotification(supabase, {
      recipientId: reviewerId,
      type: 'group_join_request',
      title: 'New request to join a group',
      message: `${senderName} wants to join the group`,
      senderId: requesterUid,
      senderName,
      actionUrl: `/messages/${convId}/info`,
      metadata: { conversationId: convId, event: 'join_request' },
      idempotencyKey: `group_join_${convId}_${requesterUid}_${reviewerId}`,
    }).catch((err) => console.warn('group_join_request notification failed', {
      convId,
      reviewerId,
      error: err instanceof Error ? err.message : String(err),
    }))
  ));
}

function formatCallDurationLabel(seconds: number): string {
  const secs = Math.max(0, Math.round(Number(seconds) || 0));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}

async function writeEdgeCallLog(
  callId: string,
  callDoc: Record<string, unknown>,
  finalStatus: string,
  durationSeconds = 0,
): Promise<void> {
  if (!['ended', 'rejected', 'cancelled', 'missed', 'timed_out'].includes(finalStatus)) return;
  const convId = String(callDoc.conversationId || '').trim();
  if (!convId) return;
  const callType = callDoc.callType === 'video' ? 'video' : 'audio';
  const typeLabel = callType === 'video' ? 'video call' : 'voice call';
  const secs = Math.max(0, Math.round(Number(durationSeconds || callDoc.durationSeconds || 0)));
  const summary = finalStatus === 'ended'
    ? (secs > 0 ? `${callType === 'video' ? 'Video' : 'Voice'} call · ${formatCallDurationLabel(secs)}` : `${callType === 'video' ? 'Video' : 'Voice'} call ended`)
    : finalStatus === 'rejected'
      ? `Declined ${typeLabel}`
      : finalStatus === 'cancelled'
        ? `Cancelled ${typeLabel}`
        : `Missed ${typeLabel}`;
  const msgId = `call_${callId}`;
  const callData = {
    callId,
    callType,
    status: finalStatus,
    durationSeconds: secs,
    callerId: callDoc.callerId || null,
    calleeIds: Array.isArray(callDoc.calleeIds) ? callDoc.calleeIds : [],
  };
  const messagePath = `conversations/${convId}/messages/${msgId}`;
  const existing = await firestoreGetDoc(messagePath, { useAdmin: true }).catch(() => null);
  if (existing) {
    await firestorePatchDoc(messagePath, {
      content: summary,
      callData,
      updatedAt: new Date(),
    }, { useAdmin: true, fieldPaths: ['content', 'callData', 'updatedAt'] });
  } else {
    const message = {
      id: msgId,
      conversationId: convId,
      senderId: callDoc.callerId || 'system',
      senderName: callDoc.callerName || (callDoc.callerId ? `user ${String(callDoc.callerId).slice(0, 6)}` : null),
      type: 'call',
      content: summary,
      callData,
      readBy: callDoc.callerId ? [callDoc.callerId] : [],
      deliveredTo: [],
      isDeleted: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await firestorePatchDoc(messagePath, message, { useAdmin: true, fieldPaths: Object.keys(message) });
  }
  const lastMessage = {
    messageId: msgId,
    text: summary,
    senderId: callDoc.callerId || 'system',
    type: 'call',
    callData,
    timestamp: new Date(),
  };
  await firestorePatchDoc(`last_messages/${convId}`, {
    ...lastMessage,
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: Object.keys(lastMessage).concat('updatedAt') }).catch(() => null);
  await firestorePatchDoc(`conversations/${convId}`, {
    lastMessage,
    lastActivity: new Date(),
    updatedAt: new Date(),
  }, { useAdmin: true, fieldPaths: ['lastMessage', 'lastActivity', 'updatedAt'] }).catch(() => null);
}

async function canAddTargetToGroupEdge(callerUid: string, targetUid: string, token: string): Promise<boolean> {
  if (!targetUid || callerUid === targetUid) return true;
  if (await checkBlockedPairServer(callerUid, targetUid, token)) return false;
  const target = await firestoreGetDoc(`users/${targetUid}`, { useAdmin: true }).catch(() => null);
  if (!target) return false;
  const legacyPrivacy = (target?.privacy as Record<string, unknown> | undefined) || {};
  const currentPrivacy = ((target?.settings as Record<string, unknown> | undefined)?.privacy as Record<string, unknown> | undefined) || {};
  const mergedPrivacy = { ...legacyPrivacy, ...currentPrivacy };
  const scope = String(mergedPrivacy.whoCanAddToGroups || 'everyone').toLowerCase();
  if (scope === 'none' || scope === 'nobody') return false;
  if (scope === 'everyone' || scope === 'all') return true;
  if (scope === 'friends') {
    return (await followEdgeExists(callerUid, targetUid)) && (await followEdgeExists(targetUid, callerUid));
  }
  if (scope === 'followers') return followEdgeExists(callerUid, targetUid);
  return true;
}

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


const LIVE_VIEWER_LIMIT_TIERS: Array<[number, number]> = [
  [5, 50],
  [10, 100],
  [20, 200],
  [30, 500],
  [50, 1000],
];

function getLiveViewerLimit(level: number): number {
  let limit = LIVE_VIEWER_LIMIT_TIERS[0][1];
  for (const [threshold, value] of LIVE_VIEWER_LIMIT_TIERS) {
    if (Number(level) >= threshold) limit = value;
  }
  return limit;
}

async function liveFollowExists(viewerId: string, hostId: string): Promise<boolean> {
  const rows = await firestoreRunQuery('', {
    from: [{ collectionId: 'follows' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'followerId' }, op: 'EQUAL', value: { stringValue: viewerId } } },
          { fieldFilter: { field: { fieldPath: 'followingId' }, op: 'EQUAL', value: { stringValue: hostId } } },
        ],
      },
    },
    limit: 1,
  }, { useAdmin: true }).catch(() => []);
  return rows.length > 0;
}

async function liveBlockExists(a: string, b: string): Promise<boolean> {
  const [forward, reverse] = await Promise.all([
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'EQUAL', value: { stringValue: a } } },
            { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'EQUAL', value: { stringValue: b } } },
          ],
        },
      },
      limit: 1,
    }, { useAdmin: true }).catch(() => []),
    firestoreRunQuery('', {
      from: [{ collectionId: 'blocks' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'blockerId' }, op: 'EQUAL', value: { stringValue: b } } },
            { fieldFilter: { field: { fieldPath: 'blockedId' }, op: 'EQUAL', value: { stringValue: a } } },
          ],
        },
      },
      limit: 1,
    }, { useAdmin: true }).catch(() => []),
  ]);
  return forward.length > 0 || reverse.length > 0;
}

async function assertLiveViewerAccess(streamId: string, viewerUid: string) {
  const stream = await firestoreGetDoc(`live_streams/${streamId}`, { useAdmin: true });
  if (!stream) throw new GatewayHttpError(404, 'functions/not-found', 'Live stream not found.');
  const hostId = String(stream.userId || '');
  if (!hostId) throw new GatewayHttpError(409, 'functions/failed-precondition', 'Stream has no broadcaster.');
  if (stream.isDeleted === true || stream.status !== 'live') {
    throw new GatewayHttpError(409, 'functions/failed-precondition', 'This live stream has ended.');
  }
  if (hostId === viewerUid) return stream;
  if (await liveBlockExists(viewerUid, hostId)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'You cannot watch this live stream.');
  }
  const host = await firestoreGetDoc(`users/${hostId}`, { useAdmin: true });
  const needsFollow = stream.visibility === 'followers' || host?.isPrivate === true;
  if (stream.visibility === 'private' || (needsFollow && !(await liveFollowExists(viewerUid, hostId)))) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'You cannot watch this live stream.');
  }
  return stream;
}

function liveViewerWrite(
  path: string,
  data: Record<string, unknown>,
  updateTime?: string,
  exists?: boolean,
): Record<string, unknown> {
  return {
    update: { name: fullFirestoreDocResourceName(path), fields: encodeFirestoreFields(data) },
    updateMask: { fieldPaths: Object.keys(data) },
    currentDocument: updateTime ? { updateTime } : { exists: exists === true },
  };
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
      const hasTurn = Boolean(
        String(Deno.env.get('TURN_URLS') || '').trim() &&
        String(Deno.env.get('TURN_STATIC_AUTH_SECRET') || '').trim(),
      );
      return jsonResponse({
        success: true,
        service: SERVICE_NAME,
        status: env.url && env.serviceKey ? 'ok' : 'degraded',
        components: {
          supabase: env.url && env.serviceKey ? 'configured' : 'unconfigured',
          firebaseAdmin: admin.configured ? 'configured' : 'unconfigured',
          fcmV1: admin.configured ? 'configured' : 'unconfigured',
          turnRelay: hasTurn ? 'configured' : 'unconfigured',
        },
        timestamp: new Date().toISOString(),
      }, env.url && env.serviceKey ? 200 : 503, req);
    }

    if (!(await verifyRequestAppCheck(req))) {
      return jsonResponse({ success: false, error: { code: 'functions/unauthenticated', message: 'Valid Firebase App Check attestation required.' } }, 401, req);
    }
    const rawRpc = route.startsWith('/rpc/') ? route.slice(5) : route.replace(/^\/+/, '');
    const rpc = RPC_ALIASES[rawRpc] || rawRpc;
    const caller = await authenticateFirebaseRequest(req, { requireVerified: rpc !== 'deleteUserData' });
    if (!caller) throw new GatewayHttpError(401, 'functions/unauthenticated', 'Authentication required.');
    const callerDoc = await assertActiveFirestoreAccount(caller.uid, caller.token);
    const { supabase } = createServiceSupabaseClient();
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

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
      const turnUrlsRaw = String(Deno.env.get('TURN_URLS') || '').trim();
      const turnSecret = String(Deno.env.get('TURN_STATIC_AUTH_SECRET') || '').trim();
      const sfuEndpoint = String(Deno.env.get('SFU_ENDPOINT') || '').trim();
      const iceServers: Array<{ urls: string[]; username?: string; credential?: string }> = [
        { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
      ];
      const turn = buildTurnCredentials({ urls: turnUrlsRaw, secret: turnSecret, uid: caller.uid });
      if (turn) {
        iceServers.push({ urls: turn.urls, username: turn.username, credential: turn.credential });
      }
      return {
        iceServers,
        turnConfigured: Boolean(turn),
        turnExpiresAt: turn ? turn.expiresAt : null,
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
        const rawCallees: unknown[] = Array.isArray(body.recipientIds)
          ? body.recipientIds
          : (Array.isArray(body.calleeIds)
            ? body.calleeIds
            : (body.calleeId ? [body.calleeId] : []));
        const cleanedCallees = rawCallees
          .map((id: unknown) => String(id || '').trim())
          .filter((id): id is string => Boolean(id) && id !== caller.uid);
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
        // `users/{uid}.settings` is what the current settings screen writes;
        // `user_settings.privacy` is the legacy copy. Merge with the current
        // copy last so a stale legacy default cannot re-open calls the user
        // switched off.
        const mergedPrivacy = { ...(settingsPrivacy || {}), ...(userPrivacy || {}) };
        const whoCanCall = String(mergedPrivacy.whoCanCall || 'everyone').toLowerCase();
        if (whoCanCall === 'none' || whoCanCall === 'nobody') {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Recipient has disabled incoming calls.');
        }
        if (whoCanCall === 'friends') {
          const [forward, reverse] = await Promise.all([
            followEdgeExists(caller.uid, calleeId),
            followEdgeExists(calleeId, caller.uid),
          ]);
          if (!forward || !reverse) {
            throw new GatewayHttpError(403, 'functions/permission-denied', 'Recipient only accepts calls from friends.');
          }
        } else if (whoCanCall === 'followers') {
          if (!(await followEdgeExists(caller.uid, calleeId))) {
            throw new GatewayHttpError(403, 'functions/permission-denied', 'Recipient only accepts calls from followers.');
          }
        }
      }

      const isGroup = Boolean(convDoc?.type === 'group' || participants.length > 2);
      const conversationId = requestedConvId || (participants.length === 2 ? `direct_${[...participants].sort().join('_')}` : `group_call_${crypto.randomUUID()}`);
      const iceConfig = getCallIceConfig();
      const TERMINAL = new Set(['ended', 'rejected', 'missed', 'cancelled', 'timed_out', 'failed']);
      const matchesAttempt = (existing: Record<string, unknown> | null): boolean => {
        if (!existing || TERMINAL.has(String(existing.status || ''))) return false;
        const expMs = parseTimestampMs(existing.expiresAt);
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
      const callerName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);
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

      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(
          503,
          'functions/unavailable',
          'Call initiation is temporarily unavailable because the authoritative Firestore service is not configured.',
        );
      }
      await firestorePatchDoc(`calls/${callId}`, callFields, { useAdmin: true });

      // Do not activate a second timeout owner until the legacy Firebase
      // scheduler is confirmed inactive and the explicit cutover flag is set.
      if (Deno.env.get('SUPABASE_CALL_EXPIRY_ENABLED') === 'true') {
        const { error: expiryEnqueueError } = await supabase.from('cross_backend_outbox').upsert(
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
        if (expiryEnqueueError) {
          console.warn(JSON.stringify({ level: 'WARN', event: 'call_expiry_enqueue_failed',
            callId,
            message: String(expiryEnqueueError.message || 'outbox enqueue failed').slice(0, 300),
          }));
        }
      } else {
        console.info(JSON.stringify({ level: 'INFO', event: 'call_expiry_cutover_pending', callId }));
      }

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
      if (rpc === 'updateCallSessionState' && !['connected', 'ended'].includes(targetState)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only connected/ended can be written through this callable.');
      }
      if (rpc === 'updateCallSessionState' && targetState === 'ended'
        && !['accepted', 'connecting', 'connected', 'active', 'reconnecting'].includes(current)) {
        throw new GatewayHttpError(409, 'functions/failed-precondition', 'Use cancel/reject to end a call that never connected.');
      }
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

      const calleeIds = Array.isArray(callDoc.calleeIds)
        ? callDoc.calleeIds.map(String)
        : participants.filter((id) => id !== String(callDoc.callerId || ''));
      const isCallee = calleeIds.includes(caller.uid);
      if (['accepted', 'rejected', 'missed'].includes(mapped) && !isCallee) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only a callee can accept, reject, or miss this call.');
      }
      if (mapped === 'cancelled' && callDoc.callerId !== caller.uid) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the caller can cancel a ringing call.');
      }
      const expMs = parseTimestampMs(callDoc.expiresAt);
      if (mapped === 'timed_out') {
        if (callDoc.callerId !== caller.uid) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the caller can time out this call.');
        }
        if (!Number.isFinite(expMs) || expMs > Date.now() + 5000) {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'This call has not reached its ring deadline yet.');
        }
      }
      const allowed = VALID_CALL_TRANSITIONS[current];
      if (!allowed || !allowed.has(mapped)) {
        throw new GatewayHttpError(409, 'functions/failed-precondition', `Invalid call transition from ${current} to ${mapped}.`);
      }

      const iceConfig = getCallIceConfig();
      if (mapped === 'accepted' && Number.isFinite(expMs) && expMs < Date.now()) {
        const timeoutPatch = {
          status: 'timed_out',
          endedAt: new Date(),
          endedBy: 'system',
          endReason: 'ring_timeout',
          updatedAt: new Date(),
        };
        await firestorePatchDoc(`calls/${callId}`, timeoutPatch, { useAdmin: true, fieldPaths: Object.keys(timeoutPatch) });
        await writeEdgeCallLog(callId, callDoc, 'timed_out', 0)
          .catch((err) => console.warn('call log write failed', { callId, error: err instanceof Error ? err.message : String(err) }));
        for (const calleeId of calleeIds) {
          await dispatchAuthoritativeNotification(supabase, {
            recipientId: calleeId,
            type: 'missed_call',
            title: 'Missed call',
            message: `You missed a ${callDoc.callType === 'video' ? 'video' : 'voice'} call from ${String(callDoc.callerName || 'A member')}`,
            senderId: typeof callDoc.callerId === 'string' ? callDoc.callerId : null,
            senderName: String(callDoc.callerName || 'A member'),
            actionUrl: `/messages/${String(callDoc.conversationId || callId)}`,
            metadata: { callId, conversationId: String(callDoc.conversationId || callId), callType: String(callDoc.callType || 'audio') },
            priority: 'high',
            idempotencyKey: `missed_call_${callId}_${calleeId}`,
          }).catch((err) => console.warn('missed_call notification failed', { callId, calleeId, error: err instanceof Error ? err.message : String(err) }));
        }
        return jsonResponse({ success: false, expired: true, callId, status: 'timed_out', ...iceConfig }, 200, req);
      }

      const now = new Date();
      let resolvedDurationSeconds = Math.max(0, Math.round(Number(body.durationSeconds || callDoc.durationSeconds || 0)));
      if (mapped === 'ended' && resolvedDurationSeconds === 0 && callDoc.connectedAt) {
        const connectedMs = parseTimestampMs(callDoc.connectedAt);
        if (Number.isFinite(connectedMs) && connectedMs <= now.getTime()) {
          resolvedDurationSeconds = Math.max(1, Math.round((now.getTime() - connectedMs) / 1000));
        }
      }

      const patch: Record<string, unknown> = { status: mapped, updatedAt: now };
      if (mapped === 'accepted') {
        const prevAccepted = Array.isArray(callDoc.acceptedBy) ? callDoc.acceptedBy.map(String) : [];
        patch.acceptedAt = now;
        patch.acceptedBy = Array.from(new Set([...prevAccepted, caller.uid]));
      }
      if (mapped === 'connected' && !callDoc.connectedAt) patch.connectedAt = now;
      if (['ended', 'rejected', 'missed', 'cancelled', 'timed_out', 'failed'].includes(mapped)) {
        patch.endedAt = now;
        patch.endedBy = caller.uid;
        if (mapped === 'ended') patch.durationSeconds = resolvedDurationSeconds;
      }
      // The rules reserve `missed`/`timed_out` for server writers; the Edge
      // function has proved the caller's role above, so it uses the admin path
      // for those two transitions and the caller token for the rest.
      const patchOptions = ['missed', 'timed_out'].includes(mapped)
        ? { useAdmin: true, fieldPaths: Object.keys(patch) }
        : { callerToken: caller.token, fieldPaths: Object.keys(patch) };
      await firestorePatchDoc(`calls/${callId}`, patch, patchOptions);
      await writeEdgeCallLog(callId, callDoc, mapped, resolvedDurationSeconds)
        .catch((err) => console.warn('call log write failed', { callId, error: err instanceof Error ? err.message : String(err) }));
      if (['missed', 'timed_out'].includes(mapped)) {
        // The outbox only retries a notification for a call that is still
        // `ringing` at its deadline, so a callee who explicitly marks the call
        // missed would otherwise never notify the other callees.
        for (const calleeId of calleeIds) {
          if (calleeId === caller.uid) continue;
          await dispatchAuthoritativeNotification(supabase, {
            recipientId: calleeId,
            type: 'missed_call',
            title: 'Missed call',
            message: `You missed a ${callDoc.callType === 'video' ? 'video' : 'voice'} call from ${String(callDoc.callerName || 'A member')}`,
            senderId: typeof callDoc.callerId === 'string' ? callDoc.callerId : null,
            senderName: String(callDoc.callerName || 'A member'),
            actionUrl: `/messages/${String(callDoc.conversationId || callId)}`,
            metadata: { callId, conversationId: String(callDoc.conversationId || callId), callType: String(callDoc.callType || 'audio') },
            priority: 'high',
            idempotencyKey: `missed_call_${callId}_${calleeId}`,
          }).catch((err) => console.warn('missed_call notification failed', { callId, calleeId, error: err instanceof Error ? err.message : String(err) }));
        }
      }
      return jsonResponse({ success: true, callId, status: mapped, durationSeconds: resolvedDurationSeconds, ...iceConfig }, 200, req);
    }

    if (rpc === 'getRoomIceConfiguration') {
      await enforceRateLimit(supabase, `room_ice:${caller.uid}`, 30, 60);
      return jsonResponse({ success: true, ...getCallIceConfig() }, 200, req);
    }

    if (rpc === 'startLiveStream') {
      await enforceRateLimit(supabase, `live_start:${caller.uid}`, 5, 60);
      const user = await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true });
      const level = Number(user?.level);
      if (!Number.isFinite(level) || level < 1) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'You are not eligible to start a live stream yet.');
      }
      const active = await firestoreRunQuery('', {
        from: [{ collectionId: 'live_streams' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: 'userId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
              { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
              { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'live' } } },
            ],
          },
        },
        limit: 1,
      }, { useAdmin: true }).catch(() => []);
      if (active.length > 0) {
        throw new GatewayHttpError(409, 'functions/failed-precondition', 'You already have an active live stream.');
      }
      const ended = await firestoreRunQuery('', {
        from: [{ collectionId: 'live_streams' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              { fieldFilter: { field: { fieldPath: 'userId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
              { fieldFilter: { field: { fieldPath: 'isDeleted' }, op: 'EQUAL', value: { booleanValue: false } } },
              { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'ended' } } },
            ],
          },
        },
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 1,
      }, { useAdmin: true }).catch(() => []);
      const endedAt = parseTimestampMs(ended?.[0]?.endTime);
      if (endedAt && Date.now() - endedAt < 5 * 60 * 1000) {
        const remaining = Math.ceil((5 * 60 * 1000 - (Date.now() - endedAt)) / 60000);
        throw new GatewayHttpError(409, 'functions/failed-precondition', `Please wait ${remaining} more minute(s) before starting another stream.`);
      }
      const title = String(body.title || '').trim().slice(0, 120);
      if (!title) throw new GatewayHttpError(400, 'functions/invalid-argument', 'A live stream needs a title.');
      const category = new Set(['General', 'Music', 'Gaming', 'Talk & Q&A', 'Education', 'Creator', 'Lifestyle']).has(String(body.category))
        ? String(body.category) : 'General';
      const visibility = ['public', 'followers', 'private'].includes(String(body.visibility)) ? String(body.visibility) : 'public';
      const streamId = `live_${crypto.randomUUID()}`;
      const stream = {
        id: streamId,
        userId: caller.uid,
        streamerName: user?.displayName || user?.username || null,
        streamerUsername: user?.username || null,
        streamerAvatar: user?.photoURL || null,
        streamerVerified: Boolean(user?.isVerified || user?.verified),
        title,
        description: String(body.description || '').trim().slice(0, 500),
        category,
        pinnedComment: null,
        status: 'live',
        startTime: new Date(),
        endTime: null,
        duration: 0,
        viewerCount: 0,
        maxViewers: 0,
        viewerLimit: getLiveViewerLimit(level),
        stats: { totalViewers: 0, totalTips: 0, totalGifts: 0, coinsEarned: 0 },
        monetization: {
          tipsEnabled: body.tipsEnabled !== false,
          giftsEnabled: body.giftsEnabled !== false,
          coinGoal: Number.isFinite(Number(body.coinGoal)) && Number(body.coinGoal) > 0
            ? Math.min(100000, Math.round(Number(body.coinGoal))) : 0,
          payPerView: false,
          price: 0,
        },
        visibility,
        isDeleted: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      await firestorePatchDoc(`live_streams/${streamId}`, stream, { useAdmin: true, exists: false });
      return jsonResponse({ success: true, stream }, 200, req);
    }

    if (rpc === 'endLiveStream') {
      await enforceRateLimit(supabase, `live_end:${caller.uid}`, 20, 60);
      const streamId = String(body.streamId || '').trim();
      if (!streamId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'streamId is required.');
      const stream = await firestoreGetDoc(`live_streams/${streamId}`, { useAdmin: true });
      if (!stream) throw new GatewayHttpError(404, 'functions/not-found', 'Live stream not found.');
      if (stream.userId !== caller.uid) throw new GatewayHttpError(403, 'functions/permission-denied', 'You can only end your own live stream.');
      if (stream.status !== 'live') throw new GatewayHttpError(409, 'functions/failed-precondition', 'Stream is not currently live.');
      const startMs = parseTimestampMs(stream.startTime) || Date.now();
      const duration = Math.max(0, Math.floor((Date.now() - startMs) / 60000));
      await firestorePatchDoc(`live_streams/${streamId}`, {
        status: 'ended', endTime: new Date(), duration, updatedAt: new Date(),
      }, { useAdmin: true, fieldPaths: ['status', 'endTime', 'duration', 'updatedAt'] });
      const stats = (stream.stats || {}) as Record<string, unknown>;
      return jsonResponse({
        success: true,
        stream: {
          id: streamId,
          status: 'ended',
          duration,
          totalViewers: Number(stats.totalViewers || 0),
          coinsEarned: Number(stats.coinsEarned || 0),
          viewerCount: Number(stream.viewerCount || 0),
        },
      }, 200, req);
    }

    if (rpc === 'joinLiveStream') {
      await enforceRateLimit(supabase, `live_join:${caller.uid}`, 60, 60);
      const streamId = String(body.streamId || '').trim();
      if (!streamId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'streamId is required.');
      const stream = await assertLiveViewerAccess(streamId, caller.uid);
      const host = await firestoreGetDoc(`users/${String(stream.userId)}`, { useAdmin: true });
      const level = Number(host?.level);
      const viewerLimit = getLiveViewerLimit(Number.isFinite(level) && level > 0 ? level : 1);
      const streamPath = `live_streams/${streamId}`;
      const viewerPath = `live_viewers/${streamId}_${caller.uid}`;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const [currentStream, viewer] = await Promise.all([
          firestoreGetDoc(streamPath, { useAdmin: true }),
          firestoreGetDoc(viewerPath, { useAdmin: true }),
        ]);
        if (!currentStream) throw new GatewayHttpError(404, 'functions/not-found', 'Live stream not found.');
        if (currentStream.status !== 'live' || currentStream.isDeleted === true) {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'This live stream has ended.');
        }
        if (viewer && !viewer.leftAt) {
          return jsonResponse({ success: true, alreadyWatching: true, viewerCount: Number(currentStream.viewerCount) || 0, viewerLimit }, 200, req);
        }
        const activeViewers = Number(currentStream.viewerCount) || 0;
        if (activeViewers >= viewerLimit) {
          throw new GatewayHttpError(429, 'functions/resource-exhausted', 'This live stream has reached its viewer limit.');
        }
        const now = new Date();
        const viewerData: Record<string, unknown> = viewer
          ? { leftAt: null, joinedAt: now, updatedAt: now }
          : {
            userId: caller.uid,
            streamId,
            joinedAt: now,
            leftAt: null,
            watchDuration: 0,
            interactions: { comments: 0, gifts: 0, tips: 0 },
            createdAt: now,
            updatedAt: now,
          };
        try {
          await firestoreCommitWrites([
            liveViewerWrite(streamPath, { viewerCount: activeViewers + 1, updatedAt: now }, String(currentStream.__updateTime || ''), true),
            liveViewerWrite(viewerPath, viewerData, String(viewer?.__updateTime || ''), false),
          ]);
          await recordProductEvent(supabase, {
            userId: caller.uid,
            eventType: 'live_session_attended',
            targetType: 'live_stream',
            targetId: streamId,
            scope: lagosDateKey(now),
            properties: { hostId: String(currentStream.userId || '') || null },
          });
          return jsonResponse({ success: true, alreadyWatching: false, viewerCount: activeViewers + 1, viewerLimit }, 200, req);
        } catch (err) {
          if (!isFirestoreConflictError(err) || attempt === 2) throw err;
        }
      }
      throw new GatewayHttpError(409, 'functions/aborted', 'Could not join the live stream. Please retry.');
    }

    if (rpc === 'leaveLiveStream') {
      await enforceRateLimit(supabase, `live_leave:${caller.uid}`, 60, 60);
      const streamId = String(body.streamId || '').trim();
      if (!streamId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'streamId is required.');
      const streamPath = `live_streams/${streamId}`;
      const viewerPath = `live_viewers/${streamId}_${caller.uid}`;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const [viewer, stream] = await Promise.all([
          firestoreGetDoc(viewerPath, { useAdmin: true }),
          firestoreGetDoc(streamPath, { useAdmin: true }),
        ]);
        if (!viewer) return jsonResponse({ success: true, alreadyLeft: true, watchedMinutes: 0 }, 200, req);
        if (viewer.leftAt) {
          return jsonResponse({ success: true, alreadyLeft: true, watchedMinutes: Number(viewer.watchDuration) || 0 }, 200, req);
        }
        const joinedMs = parseTimestampMs(viewer.joinedAt) || Date.now();
        const watchedMinutes = Math.max(0, Math.floor((Date.now() - joinedMs) / 60000));
        const now = new Date();
        const activeViewers = Math.max(0, (Number(stream?.viewerCount) || 0) - 1);
        const writes: Array<Record<string, unknown>> = [
          liveViewerWrite(viewerPath, { leftAt: now, watchDuration: (Number(viewer.watchDuration) || 0) + watchedMinutes, updatedAt: now }, String(viewer.__updateTime || ''), true),
        ];
        if (stream) {
          writes.push(liveViewerWrite(streamPath, { viewerCount: activeViewers, updatedAt: now }, String(stream.__updateTime || ''), true));
        }
        try {
          await firestoreCommitWrites(writes);
          if (watchedMinutes > 0) {
            await handleAwardExperience(supabase, caller, {
              action: 'live_minute',
              count: Math.min(watchedMinutes, 240),
              source: `live:${streamId}:${caller.uid}`,
            }).catch((err) => {
              console.warn('live_minute XP award failed', { streamId, error: err instanceof Error ? err.message : String(err) });
            });
          }
          return jsonResponse({ success: true, alreadyLeft: false, watchedMinutes }, 200, req);
        } catch (err) {
          if (!isFirestoreConflictError(err) || attempt === 2) throw err;
        }
      }
      throw new GatewayHttpError(409, 'functions/aborted', 'Could not leave the live stream. Please retry.');
    }

    if (rpc === 'sendLiveComment') {
      await enforceRateLimit(supabase, `live_comment:${caller.uid}`, 60, 60);
      const streamId = String(body.streamId || '').trim();
      const content = String(body.comment || '').trim().slice(0, 500);
      if (!streamId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'streamId is required.');
      if (!content) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Comment cannot be empty.');
      await assertLiveViewerAccess(streamId, caller.uid);
      const user = await firestoreGetDoc(`users/${caller.uid}`, { useAdmin: true });
      const displayName = user?.displayName || user?.username || null;
      const avatar = typeof user?.photoURL === 'string' ? user.photoURL : null;
      const commentId = crypto.randomUUID();
      const now = new Date();
      await firestorePatchDoc(`live_comments/${commentId}`, {
        streamId,
        userId: caller.uid,
        username: typeof user?.username === 'string' ? user.username : null,
        displayName: displayName === null ? null : String(displayName),
        avatar,
        userAvatar: avatar,
        content,
        isPinned: false,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
      }, { useAdmin: true, exists: false });
      return jsonResponse({
        success: true,
        id: commentId,
        streamId,
        userId: caller.uid,
        displayName: displayName === null ? null : String(displayName),
        avatar,
        content,
        createdAt: now.toISOString(),
      }, 200, req);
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
    // Vibes / Stories reactions, replies, shares, engagement & insights
    // ------------------------------------------------------------------
    if (rpc === 'reactToVibe') {
      return jsonResponse(await handleReactToVibe(supabase, caller, callerDoc, body), 200, req);
    }
    if (rpc === 'replyToVibe') {
      return jsonResponse(await handleReplyToVibe(supabase, caller, callerDoc, body), 200, req);
    }
    if (rpc === 'shareVibe') {
      return jsonResponse(await handleShareVibe(supabase, caller, callerDoc, body), 200, req);
    }
    if (rpc === 'recordVibeEngagement') {
      return jsonResponse(await handleRecordVibeEngagement(supabase, caller, callerDoc, body), 200, req);
    }
    if (rpc === 'getVibeInsights') {
      return jsonResponse(await handleGetVibeInsights(supabase, caller, body), 200, req);
    }

    // ------------------------------------------------------------------
    // Messaging group membership & invite code enforcement
    // ------------------------------------------------------------------
    if (rpc === 'createGroupConversation') {
      await enforceRateLimit(supabase, `group_create:${caller.uid}`, 10, 60);
      const name = String(body.name || '').trim().slice(0, 80);
      const rawMembersInput = body.participantIds ?? body.members ?? body.memberIds;
      const rawMembers: unknown[] = Array.isArray(rawMembersInput) ? rawMembersInput : [];
      const candidates: string[] = Array.from(new Set<string>(
        rawMembers.map((id: unknown) => String(id || '').trim()).filter((id: string) => Boolean(id) && id !== caller.uid),
      )).slice(0, GROUP_INVITE_BATCH_MAX);
      if (!name) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Group name is required.');
      const allowedMembers = [caller.uid];
      const skippedInvitees: string[] = [];
      for (const targetUid of candidates) {
        if (await canAddTargetToGroupEdge(caller.uid, targetUid, caller.token)) allowedMembers.push(targetUid);
        else skippedInvitees.push(targetUid);
      }
      const participants = allowedMembers.slice(0, GROUP_MAX_PARTICIPANTS);
      const convId = `group_${crypto.randomUUID()}`;
      const typingBytes = crypto.getRandomValues(new Uint8Array(16));
      const typingChannelId = `tc_${Array.from(typingBytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
      const rawSettings = (body.settings && typeof body.settings === 'object') ? body.settings as Record<string, unknown> : {};
      const settings = {
        whoCanSend: normalizeGroupPolicy(rawSettings.whoCanSend, ['everyone', 'moderators', 'admins'], 'everyone'),
        whoCanInvite: normalizeGroupPolicy(rawSettings.whoCanInvite, ['everyone', 'moderators', 'admins'], 'moderators'),
        whoCanEditInfo: normalizeGroupPolicy(rawSettings.whoCanEditInfo, ['everyone', 'moderators', 'admins'], 'admins'),
        whoCanModerate: normalizeGroupPolicy(rawSettings.whoCanModerate, ['moderators', 'admins'], 'moderators'),
        whoCanPin: normalizeGroupPolicy(rawSettings.whoCanPin, ['everyone', 'moderators', 'admins'], 'moderators'),
        approvalRequired: rawSettings.approvalRequired === true,
      };
      const photoURL = sanitizeGroupPhotoUrl(body.photoURL ?? body.avatar ?? null);
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(
          503,
          'functions/unavailable',
          'Group creation requires Firebase Admin credentials.',
        );
      }
      const now = new Date();
      const sysMsgId = `sys_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      await firestoreCommitWrites([
        {
          update: {
            name: fullFirestoreDocResourceName(`conversations/${convId}`),
            fields: encodeFirestoreFields({
              id: convId,
              type: 'group',
              name,
              description: String(body.description || '').trim().slice(0, 500),
              photoURL,
              ownerId: caller.uid,
              createdBy: caller.uid,
              admins: [caller.uid],
              moderators: [],
              mutedMembers: [],
              silencedBy: [],
              mutedBy: [],
              pinnedBy: [],
              archivedBy: [],
              pinnedMessages: [],
              isActive: true,
              participants,
              participantCount: participants.length,
              roles: Object.fromEntries(participants.map((id: string) => [id, id === caller.uid ? 'owner' : 'member'])),
              settings,
              joinRequests: {},
              typingChannelId,
              lastRead: { [caller.uid]: now },
              lastMessage: {
                id: sysMsgId,
                messageId: sysMsgId,
                senderId: 'system',
                type: 'system',
                text: `Group "${name}" created`,
                content: `Group "${name}" created`,
                timestamp: now,
              },
              createdAt: now,
              updatedAt: now,
              lastActivity: now,
            }),
          },
        },
        {
          update: {
            name: fullFirestoreDocResourceName(`conversations/${convId}/messages/${sysMsgId}`),
            fields: encodeFirestoreFields({
              id: sysMsgId,
              conversationId: convId,
              type: 'system',
              senderId: 'system',
              senderName: 'System',
              content: `Group "${name}" created`,
              eventType: 'group_created',
              isSystem: true,
              isDeleted: false,
              deletedFor: [],
              readBy: [],
              deliveredTo: [],
              createdAt: now,
            }),
          },
        },
        {
          update: {
            name: fullFirestoreDocResourceName(`last_messages/${convId}`),
            fields: encodeFirestoreFields({
              messageId: sysMsgId,
              senderId: 'system',
              type: 'system',
              text: `Group "${name}" created`,
              timestamp: now,
              updatedAt: now,
            }),
          },
        },
      ]);
      return jsonResponse({
        success: true,
        conversationId: convId,
        typingChannelId,
        participants,
        addedCount: participants.length,
        skippedInvitees,
      }, 200, req);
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
      const rawExp = invite.expiresAt as { seconds?: unknown; _seconds?: unknown } | number | string | undefined;
      const expiresAtMs = typeof rawExp === 'number'
        ? rawExp
        : (rawExp && typeof rawExp === 'object'
          ? Number(rawExp.seconds ?? rawExp._seconds ?? NaN) * 1000
          : (rawExp ? Date.parse(String(rawExp)) : NaN));
      if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
        throw new GatewayHttpError(410, 'functions/failed-precondition', 'This invite has expired.');
      }
      if (invite.maxUses != null && Number(invite.uses || 0) >= Number(invite.maxUses)) {
        throw new GatewayHttpError(410, 'functions/resource-exhausted', 'This invite has reached its use limit.');
      }
      const participants = Array.isArray(conv.participants) ? [...conv.participants] : [];
      if (participants.includes(caller.uid)) {
        return jsonResponse({ success: true, conversationId: convId, joined: true, alreadyMember: true }, 200, req);
      }
      const inviteOwnerUid = String(conv.ownerId || conv.createdBy || '');
      if (inviteOwnerUid && inviteOwnerUid !== caller.uid && await checkBlockedPairServer(caller.uid, inviteOwnerUid, caller.token)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot join a group hosted by a blocked account.');
      }
      if (readConversationSettings(conv).approvalRequired === true) {
        if (pendingJoinRequestCount(conv) >= MAX_PENDING_JOIN_REQUESTS) {
          throw new GatewayHttpError(409, 'functions/resource-exhausted', 'The join-request queue for this group is full.');
        }
        await firestorePatchDoc(
          `conversations/${convId}`,
          { joinRequests: { [caller.uid]: { userId: caller.uid, status: 'pending', requestedAt: new Date() } }, updatedAt: new Date() },
          { useAdmin: true, fieldPaths: [`joinRequests.${caller.uid}`, 'updatedAt'] },
        );
        await notifyGroupReviewers(supabase, conv, convId, caller.uid);
        return jsonResponse({ success: true, conversationId: convId, joined: false, pendingApproval: true }, 200, req);
      }
      if (participants.length >= GROUP_MAX_PARTICIPANTS) {
        throw new GatewayHttpError(409, 'functions/resource-exhausted', 'This group is full.');
      }
      participants.push(caller.uid);
      const invitePrecondition = invite.__updateTime
        ? { updateTime: String(invite.__updateTime) }
        : { exists: true };
      const convPrecondition = conv.__updateTime
        ? { updateTime: String(conv.__updateTime) }
        : { exists: true };
      try {
        // The participant append and the use counter must move together, or
        // concurrent joins can exceed maxUses and a retry can add twice.
        await firestoreCommitWrites([
          {
            update: {
              name: fullFirestoreDocResourceName(`conversations/${convId}`),
              fields: encodeFirestoreFields({
                participants,
                participantCount: participants.length,
                updatedAt: new Date(),
              }),
            },
            updateMask: { fieldPaths: ['participants', 'participantCount', 'updatedAt'] },
            currentDocument: convPrecondition,
          },
          {
            update: {
              name: fullFirestoreDocResourceName(`group_invites/${inviteCode}`),
              fields: encodeFirestoreFields({ uses: Number(invite.uses || 0) + 1 }),
            },
            updateMask: { fieldPaths: ['uses'] },
            currentDocument: invitePrecondition,
          },
        ]);
      } catch (err) {
        if (isFirestoreConflictError(err)) {
          throw new GatewayHttpError(409, 'functions/aborted', 'The group or invite changed while joining. Try again.');
        }
        throw err;
      }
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
      const rawAction = String(body.action || '').trim();
      const normalizedAction = rawAction === 'leave'
        ? 'leave'
        : rawAction === 'assignRole' || rawAction === 'assignrole'
          ? 'assignRole'
          : rawAction === 'toggleMuteMember' || rawAction === 'togglemutemember' || rawAction === 'mute' || rawAction === 'unmute'
            ? 'toggleMuteMember'
            : rawAction.toLowerCase();
      const validActions = ['add', 'remove', 'leave', 'assignRole', 'promote', 'demote', 'toggleMuteMember'];
      if (!convId || !validActions.includes(normalizedAction)) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid conversationId and action required.');
      }
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv || (conv.type !== 'group' && conv.type !== 'channel')) {
        throw new GatewayHttpError(404, 'functions/not-found', 'Group not found.');
      }

      const effectiveAction = (normalizedAction === 'remove' && String(body.targetUserId || body.userId || '').trim() === caller.uid)
        ? 'leave'
        : normalizedAction;
      const targetUid = effectiveAction === 'leave'
        ? caller.uid
        : String(body.targetUserId || body.userId || '').trim();
      if (!targetUid) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'targetUserId is required.');
      }

      const actorRole = resolveGroupRoleEdge(conv, caller.uid);
      if (!actorRole) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'You are not a member of this group.');
      }
      const actorRank = GROUP_ROLE_RANK_EDGE[actorRole] || 0;
      const targetRole = resolveGroupRoleEdge(conv, targetUid);
      const targetRank = GROUP_ROLE_RANK_EDGE[targetRole || ''] || 0;
      const convSettings = readConversationSettings(conv);

      const participants = new Set<string>(Array.isArray(conv.participants) ? conv.participants.map(String) : []);
      const admins = new Set<string>(Array.isArray(conv.admins) ? conv.admins.map(String) : []);
      const moderators = new Set<string>(Array.isArray(conv.moderators) ? conv.moderators.map(String) : []);
      const mutedMembers = new Set<string>(Array.isArray(conv.mutedMembers) ? conv.mutedMembers.map(String) : []);
      const silencedBy = new Set<string>(Array.isArray(conv.silencedBy) ? conv.silencedBy.map(String) : []);
      const hiddenFor = new Set<string>(Array.isArray(conv.hiddenFor) ? conv.hiddenFor.map(String) : []);
      const roles: Record<string, string> = {};
      if (conv.roles && typeof conv.roles === 'object') {
        for (const [k, v] of Object.entries(conv.roles as Record<string, unknown>)) {
          if (typeof v === 'string') roles[k] = v;
        }
      }
      const joinRequests: Record<string, unknown> = { ...readJoinRequests(conv) };

      const now = new Date();
      let nextOwnerId = conv.ownerId ? String(conv.ownerId) : (conv.createdBy ? String(conv.createdBy) : null);
      let nextIsActive = conv.isActive !== false;
      let systemEvent: { eventType: string; content: string; eventData: Record<string, unknown> } | null = null;
      let updateJoinRequests = false;

      if (effectiveAction === 'add') {
        if (participants.size >= GROUP_MAX_PARTICIPANTS && !participants.has(targetUid)) {
          throw new GatewayHttpError(409, 'functions/resource-exhausted', 'This group is full.');
        }
        const invitePolicy = normalizeGroupPolicy(convSettings.whoCanInvite, ['everyone', 'moderators', 'admins'], 'moderators');
        const minRank = invitePolicy === 'everyone' ? 1 : invitePolicy === 'admins' ? 3 : 2;
        if (actorRank < minRank) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'You do not have permission to invite members.');
        }
        if (!participants.has(targetUid)) {
          if (!(await canAddTargetToGroupEdge(caller.uid, targetUid, caller.token))) {
            throw new GatewayHttpError(403, 'functions/permission-denied', 'Recipient privacy settings or a block prevent adding them.');
          }
          participants.add(targetUid);
          hiddenFor.delete(targetUid);
          roles[targetUid] = 'member';
          if (joinRequests[targetUid]) {
            delete joinRequests[targetUid];
            updateJoinRequests = true;
          }
          systemEvent = {
            eventType: 'participants_added',
            content: 'Member added to group',
            eventData: { addedBy: caller.uid, addedUsers: [targetUid] },
          };
        }
      } else if (effectiveAction === 'leave') {
        const remaining = [...participants].filter((p) => p !== caller.uid);
        if (actorRole === 'owner' && remaining.length > 0) {
          throw new GatewayHttpError(409, 'functions/failed-precondition', 'Transfer ownership to another member before leaving.');
        }
        participants.delete(caller.uid);
        admins.delete(caller.uid);
        moderators.delete(caller.uid);
        mutedMembers.delete(caller.uid);
        silencedBy.delete(caller.uid);
        hiddenFor.add(caller.uid);
        delete roles[caller.uid];
        if (remaining.length === 0) nextIsActive = false;
        systemEvent = {
          eventType: 'user_left',
          content: 'A member left the group',
          eventData: { userId: caller.uid },
        };
      } else if (effectiveAction === 'remove') {
        const modPolicy = normalizeGroupPolicy(convSettings.whoCanModerate, ['moderators', 'admins'], 'moderators');
        const minRemoveRank = modPolicy === 'admins' ? 3 : 2;
        if (actorRank < minRemoveRank || targetUid === caller.uid || actorRank <= targetRank) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot remove a member of equal or higher rank.');
        }
        participants.delete(targetUid);
        admins.delete(targetUid);
        moderators.delete(targetUid);
        mutedMembers.delete(targetUid);
        silencedBy.delete(targetUid);
        hiddenFor.add(targetUid);
        delete roles[targetUid];
        systemEvent = {
          eventType: 'participants_removed',
          content: 'Member removed from group',
          eventData: { removedBy: caller.uid, removedUsers: [targetUid] },
        };
      } else if (effectiveAction === 'assignRole' || effectiveAction === 'promote' || effectiveAction === 'demote') {
        const nextRole = effectiveAction === 'promote'
          ? 'admin'
          : effectiveAction === 'demote'
            ? 'member'
            : String(body.role || '').trim().toLowerCase();
        if (!['owner', 'admin', 'moderator', 'member'].includes(nextRole)) {
          throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid role required.');
        }
        if (!targetRole || !participants.has(targetUid)) {
          throw new GatewayHttpError(404, 'functions/not-found', 'Target user is not in this group.');
        }
        if (actorRole !== 'owner' && (nextRole === 'owner' || nextRole === 'admin' || targetRank >= actorRank)) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the group owner can promote/demote admins or transfer ownership.');
        }
        roles[targetUid] = nextRole;
        if (nextRole === 'owner') {
          nextOwnerId = targetUid;
          roles[caller.uid] = 'admin';
          admins.add(targetUid);
          admins.add(caller.uid);
          moderators.delete(targetUid);
        } else if (nextRole === 'admin') {
          admins.add(targetUid);
          moderators.delete(targetUid);
        } else if (nextRole === 'moderator') {
          admins.delete(targetUid);
          moderators.add(targetUid);
        } else {
          admins.delete(targetUid);
          moderators.delete(targetUid);
        }
        systemEvent = {
          eventType: nextRole === 'owner' ? 'admin_transferred' : 'role_changed',
          content: nextRole === 'owner' ? 'Group ownership transferred' : `Member role updated to ${nextRole}`,
          eventData: nextRole === 'owner'
            ? { from: caller.uid, to: targetUid }
            : { changedBy: caller.uid, targetUser: targetUid, newRole: nextRole },
        };
      } else if (effectiveAction === 'toggleMuteMember') {
        const modPolicy = normalizeGroupPolicy(convSettings.whoCanModerate, ['moderators', 'admins'], 'moderators');
        const minModRank = modPolicy === 'admins' ? 3 : 2;
        if (actorRank < minModRank || actorRank <= targetRank) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Insufficient rank to mute/unmute this member.');
        }
        const currentlyMuted = mutedMembers.has(targetUid) || silencedBy.has(targetUid);
        const shouldMute = rawAction === 'mute'
          ? true
          : rawAction === 'unmute'
            ? false
            : (body.muted !== undefined && body.muted !== null ? Boolean(body.muted) : !currentlyMuted);
        if (shouldMute) {
          mutedMembers.add(targetUid);
          silencedBy.add(targetUid);
        } else {
          mutedMembers.delete(targetUid);
          silencedBy.delete(targetUid);
        }
      }

      const patch: Record<string, unknown> = {
        participants: [...participants],
        participantCount: participants.size,
        admins: [...admins],
        moderators: [...moderators],
        mutedMembers: [...mutedMembers],
        silencedBy: [...silencedBy],
        hiddenFor: [...hiddenFor],
        roles,
        isActive: nextIsActive,
        updatedAt: now,
      };
      if (nextOwnerId) patch.ownerId = nextOwnerId;
      if (updateJoinRequests) patch.joinRequests = joinRequests;

      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: fullFirestoreDocResourceName(`conversations/${convId}`),
            fields: encodeFirestoreFields(patch),
          },
          updateMask: { fieldPaths: Object.keys(patch) },
        },
      ];
      if (systemEvent) {
        const sysMsgId = `sys_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(`conversations/${convId}/messages/${sysMsgId}`),
            fields: encodeFirestoreFields({
              id: sysMsgId,
              conversationId: convId,
              type: 'system',
              senderId: 'system',
              senderName: 'System',
              content: systemEvent.content,
              eventType: systemEvent.eventType,
              eventData: systemEvent.eventData,
              isSystem: true,
              isDeleted: false,
              deletedFor: [],
              readBy: [],
              deliveredTo: [],
              createdAt: now,
            }),
          },
        });
      }
      await firestoreCommitWrites(writes);
      return jsonResponse({
        success: true,
        conversationId: convId,
        action: effectiveAction,
        targetUserId: targetUid,
        participants: [...participants],
        admins: [...admins],
        moderators: [...moderators],
      }, 200, req);
    }

    if (rpc === 'updateGroupSettings') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group settings require Firebase service account secret.');
      }
      const convId = String(body.conversationId || '').trim();
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv || (conv.type !== 'group' && conv.type !== 'channel')) {
        throw new GatewayHttpError(404, 'functions/not-found', 'Group not found.');
      }
      const actorRole = resolveGroupRoleEdge(conv, caller.uid);
      const actorRank = GROUP_ROLE_RANK_EDGE[actorRole || ''] || 0;
      const convSettings = readConversationSettings(conv);
      const editPolicy = normalizeGroupPolicy(convSettings.whoCanEditInfo, ['everyone', 'moderators', 'admins'], 'admins');
      const minEditRank = editPolicy === 'everyone' ? 1 : editPolicy === 'moderators' ? 2 : 3;

      const hasPhotoInput = body.photoURL !== undefined || body.avatar !== undefined;
      const hasInfoChange = typeof body.name === 'string' || typeof body.description === 'string' || hasPhotoInput;
      if (hasInfoChange && actorRank < minEditRank) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Insufficient permissions to edit group info.');
      }

      const now = new Date();
      const patch: Record<string, unknown> = { updatedAt: now };
      const changedFields: string[] = [];
      if (typeof body.name === 'string' && body.name.trim()) {
        patch.name = body.name.trim().slice(0, 80);
        changedFields.push('name');
      }
      if (typeof body.description === 'string') {
        patch.description = body.description.trim().slice(0, 500);
        changedFields.push('description');
      }
      if (hasPhotoInput) {
        const rawPhoto = body.photoURL !== undefined ? body.photoURL : body.avatar;
        if (rawPhoto === '' || rawPhoto === null) {
          patch.photoURL = null;
          changedFields.push('photoURL');
        } else {
          const safePhoto = sanitizeGroupPhotoUrl(rawPhoto);
          if (!safePhoto) {
            throw new GatewayHttpError(400, 'functions/invalid-argument', 'Invalid group photo URL.');
          }
          patch.photoURL = safePhoto;
          changedFields.push('photoURL');
        }
      }
      if (body.settings && typeof body.settings === 'object') {
        if (actorRank < 3) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'Only group owners or admins can change group permissions.');
        }
        const incoming = body.settings as Record<string, unknown>;
        patch.settings = {
          whoCanSend: normalizeGroupPolicy(incoming.whoCanSend, ['everyone', 'moderators', 'admins'], String(convSettings.whoCanSend || 'everyone')),
          whoCanInvite: normalizeGroupPolicy(incoming.whoCanInvite, ['everyone', 'moderators', 'admins'], String(convSettings.whoCanInvite || 'moderators')),
          whoCanEditInfo: normalizeGroupPolicy(incoming.whoCanEditInfo, ['everyone', 'moderators', 'admins'], String(convSettings.whoCanEditInfo || 'admins')),
          whoCanModerate: normalizeGroupPolicy(incoming.whoCanModerate, ['moderators', 'admins'], String(convSettings.whoCanModerate || 'moderators')),
          whoCanPin: normalizeGroupPolicy(incoming.whoCanPin, ['everyone', 'moderators', 'admins'], String(convSettings.whoCanPin || 'moderators')),
          approvalRequired: typeof incoming.approvalRequired === 'boolean' ? incoming.approvalRequired : Boolean(convSettings.approvalRequired),
        };
      }
      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: fullFirestoreDocResourceName(`conversations/${convId}`),
            fields: encodeFirestoreFields(patch),
          },
          updateMask: { fieldPaths: Object.keys(patch) },
        },
      ];
      if (changedFields.includes('name') || changedFields.includes('photoURL')) {
        const sysMsgId = `sys_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        writes.push({
          update: {
            name: fullFirestoreDocResourceName(`conversations/${convId}/messages/${sysMsgId}`),
            fields: encodeFirestoreFields({
              id: sysMsgId,
              conversationId: convId,
              type: 'system',
              senderId: 'system',
              senderName: 'System',
              content: 'Group info updated',
              eventType: 'group_info_updated',
              eventData: { updatedBy: caller.uid, changes: changedFields },
              isSystem: true,
              isDeleted: false,
              deletedFor: [],
              readBy: [],
              deliveredTo: [],
              createdAt: now,
            }),
          },
        });
      }
      await firestoreCommitWrites(writes);
      return jsonResponse({ success: true, conversationId: convId, photoURL: patch.photoURL }, 200, req);
    }

    if (rpc === 'createGroupInvite') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group invites require Firebase service account secret.');
      }
      const convId = String(body.conversationId || '').trim();
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv || (conv.type !== 'group' && conv.type !== 'channel')) {
        throw new GatewayHttpError(404, 'functions/not-found', 'Group not found.');
      }
      const actorRole = resolveGroupRoleEdge(conv, caller.uid);
      const actorRank = GROUP_ROLE_RANK_EDGE[actorRole || ''] || 0;
      const invitePolicy = normalizeGroupPolicy(readConversationSettings(conv).whoCanInvite, ['everyone', 'moderators', 'admins'], 'moderators');
      const minRank = invitePolicy === 'everyone' ? 1 : invitePolicy === 'admins' ? 3 : 2;
      if (actorRank < minRank) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'You do not have permission to generate group invite links.');
      }
      const clampedHours = Math.min(Math.max(1, Number(body.expiresInHours) || 168), 24 * 30);
      const clampedUses = body.maxUses === null ? null : Math.min(Math.max(1, Number(body.maxUses) || 50), 5000);
      const expiresAt = new Date(Date.now() + clampedHours * 3600 * 1000);
      const inviteId = `inv_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      await firestorePatchDoc(
        `group_invites/${inviteId}`,
        {
          id: inviteId,
          conversationId: convId,
          createdBy: caller.uid,
          revoked: false,
          uses: 0,
          maxUses: clampedUses,
          expiresAt,
          createdAt: new Date(),
        },
        { useAdmin: true },
      );
      return jsonResponse({
        success: true,
        inviteId,
        code: inviteId,
        conversationId: convId,
        maxUses: clampedUses,
        expiresAt: expiresAt.toISOString(),
      }, 200, req);
    }

    if (rpc === 'revokeGroupInvite') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group invites require Firebase service account secret.');
      }
      const inviteId = String(body.inviteId || '').trim();
      const invite = await firestoreGetDoc(`group_invites/${inviteId}`, { useAdmin: true });
      if (!invite) throw new GatewayHttpError(404, 'functions/not-found', 'Invite not found.');
      const conv = await firestoreGetDoc(`conversations/${String(invite.conversationId || '')}`, { useAdmin: true });
      const actorRank = conv ? (GROUP_ROLE_RANK_EDGE[resolveGroupRoleEdge(conv, caller.uid) || ''] || 0) : 0;
      if (invite.createdBy !== caller.uid && actorRank < 2) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the creator or a group moderator/admin can revoke this invite.');
      }
      await firestorePatchDoc(`group_invites/${inviteId}`, { revoked: true, revokedBy: caller.uid, revokedAt: new Date() }, { useAdmin: true, fieldPaths: ['revoked', 'revokedBy', 'revokedAt'] });
      return jsonResponse({ success: true, inviteId, revoked: true }, 200, req);
    }

    if (rpc === 'requestGroupJoin') {
      if (!getFirebaseAdminAvailability().configured) {
        throw new GatewayHttpError(503, 'functions/unavailable', 'Group join requests require Firebase service account secret.');
      }
      const convId = String(body.conversationId || '').trim();
      const conv = await firestoreGetDoc(`conversations/${convId}`, { useAdmin: true });
      if (!conv || conv.type !== 'group') throw new GatewayHttpError(404, 'functions/not-found', 'Group not found.');
      if (conv.isActive === false) {
        throw new GatewayHttpError(409, 'functions/failed-precondition', 'This group is no longer active.');
      }
      const participants = Array.isArray(conv.participants) ? conv.participants.map(String) : [];
      if (participants.includes(caller.uid)) {
        return jsonResponse({ success: true, conversationId: convId, joined: true, alreadyMember: true }, 200, req);
      }
      const ownerUid = String(conv.ownerId || conv.createdBy || '');
      if (ownerUid && ownerUid !== caller.uid && await checkBlockedPairServer(caller.uid, ownerUid, caller.token)) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Cannot join a group hosted by a blocked account.');
      }
      if ((readJoinRequests(conv)[caller.uid] as { status?: unknown } | undefined)?.status === 'pending') {
        return jsonResponse({ success: true, conversationId: convId, joined: false, pendingApproval: true, alreadyRequested: true }, 200, req);
      }
      if (readConversationSettings(conv).approvalRequired === true) {
        if (pendingJoinRequestCount(conv) >= MAX_PENDING_JOIN_REQUESTS) {
          throw new GatewayHttpError(409, 'functions/resource-exhausted', 'The join-request queue for this group is full.');
        }
        await firestorePatchDoc(
          `conversations/${convId}`,
          { joinRequests: { [caller.uid]: { userId: caller.uid, status: 'pending', requestedAt: new Date() } }, updatedAt: new Date() },
          { useAdmin: true, fieldPaths: [`joinRequests.${caller.uid}`, 'updatedAt'] },
        );
        await notifyGroupReviewers(supabase, conv, convId, caller.uid);
        return jsonResponse({ success: true, conversationId: convId, joined: false, pendingApproval: true }, 200, req);
      }
      if (participants.length >= GROUP_MAX_PARTICIPANTS) {
        throw new GatewayHttpError(409, 'functions/resource-exhausted', 'This group is full.');
      }
      participants.push(caller.uid);
      const hiddenFor = new Set<string>(Array.isArray(conv.hiddenFor) ? conv.hiddenFor.map(String) : []);
      hiddenFor.delete(caller.uid);
      const roles: Record<string, string> = {};
      if (conv.roles && typeof conv.roles === 'object') {
        for (const [k, v] of Object.entries(conv.roles as Record<string, unknown>)) {
          if (typeof v === 'string') roles[k] = v;
        }
      }
      roles[caller.uid] = 'member';
      await firestorePatchDoc(
        `conversations/${convId}`,
        { participants, participantCount: participants.length, hiddenFor: [...hiddenFor], roles, updatedAt: new Date() },
        { useAdmin: true, fieldPaths: ['participants', 'participantCount', 'hiddenFor', 'roles', 'updatedAt'] },
      );
      return jsonResponse({ success: true, conversationId: convId, joined: true, pendingApproval: false }, 200, req);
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
      if (!requesterId) throw new GatewayHttpError(400, 'functions/invalid-argument', 'requesterId is required.');
      const actorRank = GROUP_ROLE_RANK_EDGE[resolveGroupRoleEdge(conv, caller.uid) || ''] || 0;
      const modPolicy = normalizeGroupPolicy(readConversationSettings(conv).whoCanModerate, ['moderators', 'admins'], 'moderators');
      const minReviewRank = modPolicy === 'admins' ? 3 : 2;
      if (actorRank < minReviewRank) {
        throw new GatewayHttpError(403, 'functions/permission-denied', 'Moderator or admin permission required to review join requests.');
      }
      const pendingRequest = readJoinRequests(conv)[requesterId] as { status?: unknown } | undefined;
      if (!pendingRequest || pendingRequest.status !== 'pending') {
        throw new GatewayHttpError(409, 'functions/failed-precondition', 'No pending join request for this user.');
      }
      const participants = new Set<string>(Array.isArray(conv.participants) ? conv.participants.map(String) : []);
      const hiddenFor = new Set<string>(Array.isArray(conv.hiddenFor) ? conv.hiddenFor.map(String) : []);
      const roles: Record<string, string> = {};
      if (conv.roles && typeof conv.roles === 'object') {
        for (const [k, v] of Object.entries(conv.roles as Record<string, unknown>)) {
          if (typeof v === 'string') roles[k] = v;
        }
      }
      if (approve && !participants.has(requesterId)) {
        if (participants.size >= GROUP_MAX_PARTICIPANTS) {
          throw new GatewayHttpError(409, 'functions/resource-exhausted', 'This group is full.');
        }
        participants.add(requesterId);
        hiddenFor.delete(requesterId);
        roles[requesterId] = 'member';
      }
      await firestorePatchDoc(
        `conversations/${convId}`,
        {
          participants: [...participants],
          participantCount: participants.size,
          hiddenFor: [...hiddenFor],
          roles,
          joinRequests: {
            [requesterId]: {
              userId: requesterId,
              status: approve ? 'approved' : 'declined',
              resolvedAt: new Date(),
              resolvedBy: caller.uid,
            },
          },
          updatedAt: new Date(),
        },
        { useAdmin: true, fieldPaths: ['participants', 'participantCount', 'hiddenFor', 'roles', `joinRequests.${requesterId}`, 'updatedAt'] },
      );
      const reviewerName = String(callerDoc?.displayName || callerDoc?.username || '');
      await dispatchAuthoritativeNotification(supabase, {
        recipientId: requesterId,
        type: 'group_message',
        title: approve ? 'Join request approved' : 'Join request declined',
        message: approve
          ? 'Your request to join the group has been approved.'
          : 'Your request to join the group was declined.',
        senderId: caller.uid,
        senderName: reviewerName || null,
        actionUrl: `/messages/${convId}`,
        metadata: { conversationId: convId, event: approve ? 'join_approved' : 'join_declined' },
        idempotencyKey: `join_resp_${convId}_${requesterId}_${approve ? 'ok' : 'no'}`,
      }).catch(() => null);
      return jsonResponse({ success: true, conversationId: convId, requesterId, decision: approve ? 'approve' : 'reject', approved: approve }, 200, req);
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
      const orderedIds = Array.isArray(body.orderedIds)
        ? Array.from(new Set(body.orderedIds.map((x: unknown) => String(x || '').trim()).filter(Boolean))).slice(0, 50)
        : [];
      if (orderedIds.length === 0) {
        throw new GatewayHttpError(400, 'functions/invalid-argument', 'orderedIds array is required.');
      }
      const docs = await firestoreBatchGetDocs(orderedIds.map((hid) => `highlights/${hid}`), { useAdmin: true });
      const now = new Date();
      const writes = orderedIds.map((hid, idx) => {
        const doc = docs[`highlights/${hid}`];
        if (!doc) {
          throw new GatewayHttpError(404, 'functions/not-found', `Highlight ${hid} not found.`);
        }
        if (doc.userId !== caller.uid) {
          throw new GatewayHttpError(403, 'functions/permission-denied', 'You can only reorder your own Highlights.');
        }
        return {
          update: {
            name: fullFirestoreDocResourceName(`highlights/${hid}`),
            fields: encodeFirestoreFields({ sortOrder: idx, updatedAt: now }),
          },
          updateMask: { fieldPaths: ['sortOrder', 'updatedAt'] },
        };
      });
      await firestoreCommitWrites(writes);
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

      let updatedCount = 0;
      let cursorId: string | null = null;
      const PAGE_SIZE = 200;
      const MAX_PAGES = 25; // up to 5,000 posts per sync invocation

      for (let page = 0; page < MAX_PAGES; page += 1) {
        const sq: Record<string, unknown> = {
          from: [{ collectionId: 'posts' }],
          where: { fieldFilter: { field: { fieldPath: 'authorId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          limit: PAGE_SIZE,
        };
        if (cursorId) {
          sq.startAt = {
            values: [{ referenceValue: fullFirestoreDocResourceName(`posts/${cursorId}`) }],
            before: false,
          };
        }

        const posts = await firestoreRunQuery('', sq, { useAdmin: true });
        if (!Array.isArray(posts) || posts.length === 0) break;

        const now = new Date();
        const writes = posts
          .filter((p) => p.__id && p.authorIsPrivate !== isPrivate)
          .map((p) => ({
            update: {
              name: fullFirestoreDocResourceName(`posts/${String(p.__id)}`),
              fields: encodeFirestoreFields({ authorIsPrivate: isPrivate, updatedAt: now }),
            },
            updateMask: { fieldPaths: ['authorIsPrivate', 'updatedAt'] },
          }));

        for (let i = 0; i < writes.length; i += 200) {
          await firestoreCommitWrites(writes.slice(i, i + 200));
        }
        updatedCount += writes.length;

        if (posts.length < PAGE_SIZE) break;
        const lastId = String(posts[posts.length - 1]?.__id || '');
        if (!lastId || lastId === cursorId) break;
        cursorId = lastId;
      }

      // Sync authorIsPrivate on active stories authored by caller (best-effort paginated)
      let storyCursorId: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const storySq: Record<string, unknown> = {
          from: [{ collectionId: 'stories' }],
          where: { fieldFilter: { field: { fieldPath: 'ownerId' }, op: 'EQUAL', value: { stringValue: caller.uid } } },
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          limit: PAGE_SIZE,
        };
        if (storyCursorId) {
          storySq.startAt = {
            values: [{ referenceValue: fullFirestoreDocResourceName(`stories/${storyCursorId}`) }],
            before: false,
          };
        }
        const stories = await firestoreRunQuery('', storySq, { useAdmin: true }).catch(() => []);
        if (!Array.isArray(stories) || stories.length === 0) break;

        const now = new Date();
        const storyWrites = stories
          .filter((s) => s.__id && s.isDeleted !== true && s.authorIsPrivate !== isPrivate)
          .map((s) => ({
            update: {
              name: fullFirestoreDocResourceName(`stories/${String(s.__id)}`),
              fields: encodeFirestoreFields({ authorIsPrivate: isPrivate, updatedAt: now }),
            },
            updateMask: { fieldPaths: ['authorIsPrivate', 'updatedAt'] },
          }));

        for (let i = 0; i < storyWrites.length; i += 200) {
          await firestoreCommitWrites(storyWrites.slice(i, i + 200));
        }
        updatedCount += storyWrites.length;

        if (stories.length < PAGE_SIZE) break;
        const lastStoryId = String(stories[stories.length - 1]?.__id || '');
        if (!lastStoryId || lastStoryId === storyCursorId) break;
        storyCursorId = lastStoryId;
      }

      return jsonResponse({ success: true, updatedCount, authorIsPrivate: isPrivate }, 200, req);
    }

    // ------------------------------------------------------------------
    // Social, Discovery, Search, AI Studio & Account Deletion
    // ------------------------------------------------------------------
    if (rpc === 'recordProductEvent') return jsonResponse(await handleRecordProductEvent(supabase, caller, body), 200, req);
    if (rpc === 'getGrowthReport') return jsonResponse(await handleGetGrowthReport(supabase, caller, body), 200, req);
    if (rpc === 'getReferralCode') return jsonResponse(await handleGetReferralCode(supabase, caller), 200, req);
    if (rpc === 'getReferralSummary') return jsonResponse(await handleGetReferralSummary(supabase, caller), 200, req);
    if (rpc === 'publishVibe') return jsonResponse(await handlePublishVibe(supabase, caller, body), 200, req);
    if (rpc === 'getQuiz') return jsonResponse(await handleGetQuiz(supabase, caller, body), 200, req);
    if (rpc === 'answerQuiz') return jsonResponse(await handleAnswerQuiz(supabase, caller, body), 200, req);
    if (rpc === 'personalizeFeed') return jsonResponse(await handlePersonalizeFeed(supabase, caller, body), 200, req);
    if (rpc === 'recordReferral') return jsonResponse(await handleRecordReferral(supabase, caller, body), 200, req);
    if (rpc === 'getConversationUnreadCounts') return jsonResponse(await handleGetConversationUnreadCounts(supabase, caller, body), 200, req);
    if (rpc === 'getPersonalizedFeedML') return jsonResponse(await handleGetPersonalizedFeedML(supabase, caller, body), 200, req);
    if (rpc === 'generateFriendRecommendations') return jsonResponse(await handleGenerateFriendRecommendations(supabase, caller, body), 200, req);
    if (rpc === 'searchGlobalUsers') return jsonResponse(await handleSearchGlobalUsers(supabase, caller, body), 200, req);
    if (rpc === 'searchMessages') return jsonResponse(await handleSearchMessages(supabase, caller, body), 200, req);
    if (rpc === 'getRelationshipList') return jsonResponse(await handleGetRelationshipList(supabase, caller, body), 200, req);
    if (rpc === 'resolveProfileIdentity') return jsonResponse(await handleResolveProfileIdentity(supabase, caller, body), 200, req);
    if (rpc === 'deleteUserData') return jsonResponse(await handleDeleteUserData(supabase, caller, body), 200, req);
    if (rpc === 'generateCaptionForImage') return jsonResponse(await handleGenerateCaptionForImage(supabase, caller, body), 200, req);
    if (rpc === 'generateAIContent') return jsonResponse(await handleGenerateAIContent(supabase, caller, body), 200, req);

    // ------------------------------------------------------------------
    // Collaborations, Brand Partnerships, Ad Authorizations & Milestones
    // ------------------------------------------------------------------
    if (rpc === 'createCollaborationProject') return jsonResponse(await handleCreateCollaborationProject(supabase, caller, body), 200, req);
    if (rpc === 'updateCollaborationProject') return jsonResponse(await handleUpdateCollaborationProject(supabase, caller, body), 200, req);
    if (rpc === 'deleteCollaborationProject') return jsonResponse(await handleDeleteCollaborationProject(supabase, caller, body), 200, req);
    if (rpc === 'addCollaborationTeamMember') return jsonResponse(await handleAddCollaborationTeamMember(supabase, caller, body), 200, req);
    if (rpc === 'updateCollaborationMemberRole') return jsonResponse(await handleUpdateCollaborationMemberRole(supabase, caller, body), 200, req);
    if (rpc === 'removeCollaborationTeamMember') return jsonResponse(await handleRemoveCollaborationTeamMember(supabase, caller, body), 200, req);
    if (rpc === 'createCollaborationInvite') return jsonResponse(await handleCreateCollaborationInvite(supabase, caller, body), 200, req);
    if (rpc === 'acceptCollaborationInvite') return jsonResponse(await handleAcceptCollaborationInvite(supabase, caller, body), 200, req);
    if (rpc === 'declineCollaborationInvite') return jsonResponse(await handleDeclineCollaborationInvite(supabase, caller, body), 200, req);
    if (rpc === 'createCollaborationContent') return jsonResponse(await handleCreateCollaborationContent(supabase, caller, body), 200, req);
    if (rpc === 'submitCollaborationContentForReview') return jsonResponse(await handleSubmitCollaborationContentForReview(supabase, caller, body), 200, req);
    if (rpc === 'reviewCollaborationContent') return jsonResponse(await handleReviewCollaborationContent(supabase, caller, body), 200, req);
    if (rpc === 'publishCollaborationContent') return jsonResponse(await handlePublishCollaborationContent(supabase, caller, body), 200, req);
    if (rpc === 'createBrandPartnership') return jsonResponse(await handleCreateBrandPartnership(supabase, caller, body), 200, req);
    if (rpc === 'respondBrandPartnership') return jsonResponse(await handleRespondBrandPartnership(supabase, caller, body), 200, req);
    if (rpc === 'updatePartnershipDeliverable') return jsonResponse(await handleUpdatePartnershipDeliverable(supabase, caller, body), 200, req);
    if (rpc === 'listBrandPartnerships') return jsonResponse(await handleListBrandPartnerships(supabase, caller, body), 200, req);
    if (rpc === 'grantAdAuthorization') return jsonResponse(await handleGrantAdAuthorization(supabase, caller, body), 200, req);
    if (rpc === 'revokeAdAuthorization') return jsonResponse(await handleRevokeAdAuthorization(supabase, caller, body), 200, req);
    if (rpc === 'listAdAuthorizations') return jsonResponse(await handleListAdAuthorizations(supabase, caller, body), 200, req);
    if (rpc === 'getPartnershipAnalytics') return jsonResponse(await handleGetPartnershipAnalytics(supabase, caller, body), 200, req);
    if (rpc === 'createCollaborationMilestone') return jsonResponse(await handleCreateCollaborationMilestone(supabase, caller, body), 200, req);
    if (rpc === 'fundCollaborationMilestone') return jsonResponse(await handleFundCollaborationMilestone(supabase, caller, body), 200, req);
    if (rpc === 'releaseCollaborationMilestone') return jsonResponse(await handleReleaseCollaborationMilestone(supabase, caller, body), 200, req);

    // ------------------------------------------------------------------
    // Sparks & Video Media Lifecycle
    // ------------------------------------------------------------------
    if (rpc === 'createMuxUpload') return jsonResponse(await handleCreateMuxUpload(supabase, caller, body), 200, req);
    if (rpc === 'getMuxPlaybackUrl') return jsonResponse(await handleGetMuxPlaybackUrl(supabase, caller, body), 200, req);
    if (rpc === 'likeVideo') return jsonResponse(await handleLikeVideo(supabase, caller, body), 200, req);
    if (rpc === 'shareVideo') return jsonResponse(await handleShareVideo(supabase, caller, body), 200, req);
    if (rpc === 'toggleVideoSave') return jsonResponse(await handleToggleVideoSave(supabase, caller, body), 200, req);
    if (rpc === 'recordVideoView') return jsonResponse(await handleRecordVideoView(supabase, caller, body), 200, req);
    if (rpc === 'setVideoChapters') return jsonResponse(await handleSetVideoChapters(supabase, caller, body), 200, req);
    if (rpc === 'createDuet') return jsonResponse(await handleCreateDuet(supabase, caller, body), 200, req);
    if (rpc === 'createStitch') return jsonResponse(await handleCreateStitch(supabase, caller, body), 200, req);
    if (rpc === 'getVideoRecommendations') return jsonResponse(await handleGetVideoRecommendations(supabase, caller, body), 200, req);
    if (rpc === 'processVideoEvent') return jsonResponse(await handleProcessVideoEvent(supabase, caller, body), 200, req);
    if (rpc === 'watermarkVideo') return jsonResponse(await handleWatermarkVideo(supabase, caller, body), 200, req);
    if (rpc === 'moderateVideo') return jsonResponse(await handleModerateVideo(supabase, caller, body), 200, req);
    if (rpc === 'deleteVideo') return jsonResponse(await handleDeleteVideo(supabase, caller, body), 200, req);

    // ------------------------------------------------------------------
    // Admin Governance, Moderation, Flags, Migrations & Separated Analytics
    // ------------------------------------------------------------------
    if (rpc === 'bootstrapOwner') return jsonResponse(await handleBootstrapOwner(supabase, caller), 200, req);
    if (rpc === 'grantAdmin') return jsonResponse(await handleGrantAdmin(supabase, caller, body), 200, req);
    if (rpc === 'revokeAdmin') return jsonResponse(await handleRevokeAdmin(supabase, caller, body), 200, req);
    if (rpc === 'listAdmins') return jsonResponse(await handleListAdmins(supabase, caller), 200, req);
    if (rpc === 'listUsers') return jsonResponse(await handleListUsers(supabase, caller, body), 200, req);
    if (rpc === 'applyUserAdminAction') return jsonResponse(await handleApplyUserAdminAction(supabase, caller, body), 200, req);
    if (rpc === 'resolveUserReport') return jsonResponse(await handleResolveUserReport(supabase, caller, body), 200, req);
    if (rpc === 'applyVerificationDecision') return jsonResponse(await handleApplyVerificationDecision(supabase, caller, body), 200, req);
    if (rpc === 'adminListCommunities') return jsonResponse(await handleAdminListCommunities(supabase, caller, body), 200, req);
    if (rpc === 'adminSetCommunityVerified') return jsonResponse(await handleAdminSetCommunityVerified(supabase, caller, body), 200, req);
    if (rpc === 'adminIssueCommunityStrike') return jsonResponse(await handleAdminIssueCommunityStrike(supabase, caller, body), 200, req);
    if (rpc === 'adminModerateContent') return jsonResponse(await handleAdminModerateContent(supabase, caller, body), 200, req);
    if (rpc === 'adminListModerationReports') return jsonResponse(await handleAdminListModerationReports(supabase, caller, body), 200, req);
    if (rpc === 'adminReportSummary') return jsonResponse(await handleAdminReportSummary(supabase, caller), 200, req);
    if (rpc === 'adminListSupportTickets') return jsonResponse(await handleAdminListSupportTickets(supabase, caller, body), 200, req);
    if (rpc === 'adminResolveSupportTicket') return jsonResponse(await handleAdminResolveSupportTicket(supabase, caller, body), 200, req);
    if (rpc === 'getFeatureFlagOverrides') return jsonResponse(await handleGetFeatureFlagOverrides(supabase, caller), 200, req);
    if (rpc === 'setFeatureFlagOverride') return jsonResponse(await handleSetFeatureFlagOverride(supabase, caller, body), 200, req);
    if (rpc === 'moderatePost') return jsonResponse(await handleModeratePost(supabase, caller, body), 200, req);
    if (rpc === 'predictPostPerformance') return jsonResponse(await handlePredictPostPerformance(supabase, caller, body), 200, req);
    if (rpc === 'backfillPostPrivacy') return jsonResponse(await handleBackfillPostPrivacy(supabase, caller, body), 200, req);
    if (rpc === 'migrateLegacyVideosToPosts') return jsonResponse(await handleMigrateLegacyVideosToPosts(supabase, caller, body), 200, req);
    if (rpc === 'rollbackLegacyVideoMigration') return jsonResponse(await handleRollbackLegacyVideoMigration(supabase, caller, body), 200, req);
    if (rpc === 'migrateMessageShards') return jsonResponse(await handleMigrateMessageShards(supabase, caller, body), 200, req);
    if (rpc === 'getPostSeparatedAnalytics') return jsonResponse(await handleGetPostSeparatedAnalytics(supabase, caller, body), 200, req);

    return jsonResponse({ success: false, error: { code: 'functions/not-found', message: `Unsupported social-gateway route: ${route}` } }, 404, req);
  } catch (err) {
    return handleGatewayError(err, req, SERVICE_NAME);
  }
});
