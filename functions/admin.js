// functions/admin.js — server-authoritative administrative actions.
//
// Administrative mutations (ban/suspend/verify, queue reads) must never be
// performed from the client: a client write is indistinguishable from a
// forged one. Every action here re-checks `admins/{uid}` membership on the
// server, writes an immutable audit entry, and only then touches user data.
//
// Required composite index:
//   user_reports: status ASC, createdAt DESC  (see firestore.indexes.json)

const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { log } = require('./logger');
const { checkRateLimit } = require('./rateLimit');
const { releaseReport } = require('./moderation');
const { writeNotification } = require('./notificationWriter');
const { assertAdmin, assertAdminRole, resolveAdminRoles, isAdmin, getUserIdFromContext } = require('./auth');
const { settleWithdrawal } = require('./withdrawalSettlement');
const { COINS_PER_DOLLAR } = require('./levelConfig.cjs');
const { callableOptions } = require('./callableOptions');

const db = admin.firestore();

// Fields an admin may legitimately change on another account, and the only
// values they may take. Anything not listed here is rejected outright.
const ADMIN_USER_ACTIONS = {
  ban: { accountStatus: 'banned' },
  suspend: { accountStatus: 'suspended' },
  unban: { accountStatus: 'active' },
  restore: { accountStatus: 'active' },
  verify: { isVerified: true },
  unverify: { isVerified: false },
};

// A moderation decision that changes what a member can do must reach that
// member somewhere other than an admin queue they cannot read. Best effort:
// the audit entry is written first at the call site, and a notification
// failure must not roll back a takedown.
async function notifyContentRemoval(recipientId, details = {}) {
  if (!recipientId) return;
  try {
    await writeNotification(recipientId, {
      type: 'content_removed',
      title: 'Content removed',
      message: 'A moderator removed content associated with your account. Contact support if you believe this was a mistake.',
      actionUrl: '/help',
      metadata: {
        reportId: details.reportId || null,
        targetId: details.targetId || details.contentId || null,
        contentType: details.contentType || null,
      },
    });
  } catch (error) {
    log('WARN', 'content removal notification failed', {
      recipientId,
      contentType: details.contentType || null,
      contentId: details.contentId || null,
      error: error.message,
    });
  }
}

async function notifyAccountAction(userId, action) {
  const notice = action === 'suspend' || action === 'ban'
    ? {
      type: 'account_warning',
      title: action === 'suspend' ? 'Account suspended' : 'Account banned',
      message: action === 'suspend'
        ? 'An administrator suspended your account. Contact support if you believe this is a mistake.'
        : 'An administrator banned your account. Contact support if you believe this is a mistake.',
      actionUrl: '/help',
    }
    : action === 'verify' || action === 'unverify'
      ? {
        type: 'verification',
        title: action === 'verify' ? 'Verified badge granted' : 'Verified badge removed',
        message: action === 'verify'
          ? 'An administrator granted your account the verified badge.'
          : 'An administrator removed the verified badge from your account.',
        actionUrl: '/profile/me',
      }
      : action === 'restore' || action === 'unban'
        ? {
          type: 'account_restored',
          title: 'Account restored',
          message: 'An administrator restored your account. You can sign in and use Arvdoul again.',
          actionUrl: '/profile/me',
        }
        : null;
  if (!notice) return;
  try {
    await writeNotification(userId, { ...notice, metadata: { action } });
  } catch (error) {
    log('WARN', 'account action notification failed', { userId, action, error: error.message });
  }
}

async function notifyModerationOutcome(reportId, reportData, action) {
  const recipientId = reportData?.reportedUserId;
  if (!recipientId || !['removed', 'warned'].includes(action)) return;
  if (action === 'removed') {
    await notifyContentRemoval(recipientId, {
      reportId,
      targetId: reportData?.targetId || null,
      contentType: reportData?.type || null,
    });
    return;
  }
  try {
    await writeNotification(recipientId, {
      type: 'account_warning',
      title: 'Account warning',
      message: 'A moderator reviewed content associated with your account and issued a warning. Review the community guidelines to avoid further action.',
      actionUrl: '/help',
      metadata: { reportId, targetId: reportData?.targetId || null },
    });
  } catch (error) {
    log('WARN', 'moderation outcome notification failed', {
      reportId,
      recipientId,
      action,
      error: error.message,
    });
  }
}

async function writeAudit(actorUid, action, targetId, details = {}, targetType = 'user') {
  await db.collection('moderation_logs').add({
    actorId: actorUid,
    actorUid,
    action,
    targetId,
    targetType,
    details,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

// Shared with the flag-governance module so every admin intervention lands in
// one audit collection with one schema.
module.exports.writeAudit = writeAudit;

// ----------------------------------------------------------------------
//  applyUserAdminAction — ban / suspend / restore / verify (admin only)
// ----------------------------------------------------------------------
exports.applyUserAdminAction = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'applyUserAdminAction', 60, 60000);

  const { userId, action } = data || {};
  if (!userId || typeof userId !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'A userId is required.');
  }
  const patch = ADMIN_USER_ACTIONS[action];
  if (!patch) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      `action must be one of: ${Object.keys(ADMIN_USER_ACTIONS).join(', ')}.`
    );
  }

  const userRef = db.doc(`users/${userId}`);
  const snap = await userRef.get();
  if (!snap.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found.');
  }

  await userRef.update({
    ...patch,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  if (action === 'ban' || action === 'suspend') {
    try {
      await admin.auth().updateUser(userId, { disabled: true });
      await admin.auth().revokeRefreshTokens(userId);
    } catch (authErr) {
      if (authErr?.code !== 'auth/user-not-found') {
        log('warn', 'Failed to sync Firebase Auth disabled state on moderation action', {
          userId,
          action,
          error: authErr?.message,
        });
      }
    }
  } else if (action === 'unban' || action === 'restore') {
    try {
      await admin.auth().updateUser(userId, { disabled: false });
    } catch (authErr) {
      if (authErr?.code !== 'auth/user-not-found') {
        log('warn', 'Failed to re-enable Firebase Auth user on restore', {
          userId,
          action,
          error: authErr?.message,
        });
      }
    }
  }

  await writeAudit(actorUid, action, userId, patch);
  await notifyAccountAction(userId, action);

  return { success: true, userId, action, applied: patch };
});

// ----------------------------------------------------------------------
//  applyVerificationDecision — approve/reject/revoke a verification application
// ----------------------------------------------------------------------
function resolveVerificationType(category = '', profileType = '') {
  const cat = String(category || '').toLowerCase();
  const pType = String(profileType || '').toUpperCase();
  if (cat.includes('business') || cat.includes('entrepreneur') || cat.includes('brand') || pType === 'BUSINESS') {
    return 'business';
  }
  if (cat.includes('organization') || cat.includes('civic') || cat.includes('community') || pType === 'ORGANIZATION' || pType === 'COMMUNITY') {
    return 'organization';
  }
  if (cat.includes('public figure') || cat.includes('journalist') || cat.includes('notable')) {
    return 'public_figure';
  }
  return 'creator';
}

exports.applyVerificationDecision = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'applyVerificationDecision', 60, 60000);

  const { applicationId, decision, reason = '' } = data || {};
  if (!applicationId || !['approved', 'rejected', 'revoked'].includes(decision)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'applicationId and decision (approved|rejected|revoked) are required.'
    );
  }

  const appRef = db.doc(`creator_verifications/${applicationId}`);
  const appSnap = await appRef.get();
  if (!appSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'Verification application not found.');
  }

  const appData = appSnap.data() || {};
  const applicantUserId = appData.userId;
  const userRef = applicantUserId ? db.doc(`users/${applicantUserId}`) : null;
  let resolvedType = resolveVerificationType(appData.category || '', '');

  await db.runTransaction(async (tx) => {
    const userSnap = userRef ? await tx.get(userRef) : null;
    if (userSnap?.exists) {
      resolvedType = resolveVerificationType(appData.category || '', userSnap.data()?.profileType || '');
    }

    const patch = {
      status: decision,
      reviewedBy: actorUid,
      reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (decision === 'rejected') {
      patch.rejectionReason = String(reason).slice(0, 500);
    } else if (decision === 'revoked') {
      patch.revocationReason = String(reason).slice(0, 500);
      patch.revokedBy = actorUid;
      patch.revokedAt = admin.firestore.FieldValue.serverTimestamp();
    } else if (decision === 'approved') {
      patch.verifiedType = resolvedType;
    }
    tx.update(appRef, patch);

    // Granting or revoking the badge is a server-authoritative change to the user doc.
    if (userRef) {
      if (decision === 'approved') {
        tx.update(userRef, {
          isVerified: true,
          isCreator: true,
          verifiedType: resolvedType,
          verifiedCategory: String(appData.category || '').slice(0, 80),
          verifiedAt: admin.firestore.FieldValue.serverTimestamp(),
          verifiedBy: actorUid,
          verificationRevokedAt: null,
          verificationRevokedBy: null,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } else if (decision === 'revoked') {
        tx.update(userRef, {
          isVerified: false,
          verifiedType: null,
          verificationRevokedAt: admin.firestore.FieldValue.serverTimestamp(),
          verificationRevokedBy: actorUid,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    }
  });

  const auditAction =
    decision === 'approved'
      ? 'CREATOR_VERIFICATION_APPROVED'
      : decision === 'revoked'
        ? 'CREATOR_VERIFICATION_REVOKED'
        : 'CREATOR_VERIFICATION_REJECTED';

  await writeAudit(
    actorUid,
    auditAction,
    applicationId,
    {
      applicantUserId,
      verifiedType: decision === 'approved' ? resolvedType : undefined,
      category: appData.category || undefined,
      reason: decision === 'rejected' || decision === 'revoked' ? String(reason).slice(0, 500) : undefined,
    }
  );

  if (applicantUserId) {
    const trimmedReason = String(reason || '').trim().slice(0, 300);
    const notice = decision === 'approved'
      ? {
        title: 'Verification approved',
        message: 'Your creator verification application was approved. Your profile now carries the verified badge.',
      }
      : decision === 'revoked'
        ? {
          title: 'Verification revoked',
          message: `Your creator verification was revoked${trimmedReason ? `: ${trimmedReason}` : '.'}`,
        }
        : {
          title: 'Verification not approved',
          message: `Your creator verification application was not approved${trimmedReason ? `: ${trimmedReason}` : '.'}`,
        };
    try {
      await writeNotification(applicantUserId, {
        type: 'verification',
        title: notice.title,
        message: notice.message,
        actionUrl: '/profile/me',
        metadata: { applicationId, decision },
      });
    } catch (error) {
      log('warn', 'verification outcome notification failed', {
        applicantUserId,
        applicationId,
        decision,
        error: error.message,
      });
    }
  }

  return { success: true, applicationId, decision, verifiedType: decision === 'approved' ? resolvedType : null };
});

// ----------------------------------------------------------------------
//  listUsers — paginated user directory (admin only)
// ----------------------------------------------------------------------
exports.listUsers = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'listUsers', 30, 60000);

  const { limit: rawLimit = 50, cursor = null } = data || {};
  const limitCount = Math.min(Math.max(Number(rawLimit) || 50, 1), 200);

  let usersQuery = db.collection('users')
    .orderBy('createdAt', 'desc')
    .limit(limitCount + 1);
  // A timestamp-only cursor skips every user that shares the boundary
  // millisecond. Prefer the document id (startAfter(snapshot) carries both the
  // createdAt value and the id tie-breaker); keep the legacy ms cursor working.
  if (typeof cursor === 'string' && cursor && !Number.isFinite(Number(cursor))) {
    const cursorSnap = await db.collection('users').doc(cursor).get();
    if (!cursorSnap.exists) {
      return { success: true, users: [], hasMore: false, nextCursor: null, cursorExpired: true };
    }
    usersQuery = usersQuery.startAfter(cursorSnap);
  } else {
    const cursorMs = Number(cursor);
    if (Number.isFinite(cursorMs) && cursorMs > 0) {
      usersQuery = usersQuery.startAfter(admin.firestore.Timestamp.fromMillis(cursorMs));
    }
  }
  const snap = await usersQuery.get();
  const hasMore = snap.docs.length > limitCount;
  const pageDocs = snap.docs.slice(0, limitCount);

  // Contact email lives on users_private; admins need it for the directory
  // search, so merge it here (the callable already asserted admin).
  // One batched `getAll` for the page's private docs instead of one `get` per
  // user: a 200-row page cost 200 sequential round trips inside a callable that
  // already has a timeout budget.
  let privateDocs = [];
  try {
    const refs = pageDocs.map((d) => db.collection('users_private').doc(d.id));
    privateDocs = refs.length ? await db.getAll(...refs) : [];
  } catch (err) {
    log.warn('listUsers private batch read failed', { error: err.message });
  }
  const privateById = new Map(privateDocs.filter(Boolean).map((d) => [d.id, d.data()]));

  const last = pageDocs[pageDocs.length - 1];
  return {
    success: true,
    users: pageDocs.map((d) => ({
      id: d.id,
      ...d.data(),
      email: privateById.get(d.id)?.email || d.data().email || '',
    })),
    hasMore,
    nextCursor: hasMore ? (last?.id || null) : null,
  };
});

// ----------------------------------------------------------------------
//  adminReportSummary — one server-side pending count across every queue
//
//  The dashboard used to sum only three collections, so nine report queues
//  were invisible in the KPI. Counting server-side keeps the number aligned
//  with `adminListModerationReports` without a 12-query client fan-out.
// ----------------------------------------------------------------------
exports.adminReportSummary = functions.https.onCall(callableOptions(), async (_data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'adminReportSummary', 30, 60000);

  const entries = Object.entries(REPORT_COLLECTIONS);
  const results = await Promise.all(entries.map(async ([type, collection]) => {
    try {
      const snap = await db.collection(collection).where('status', '==', 'pending').count().get();
      return [type, snap.data().count];
    } catch (err) {
      log.warn('adminReportSummary count failed', { type, collection, error: err.message });
      return [type, null];
    }
  }));
  const pending = Object.fromEntries(results);
  const values = Object.values(pending);
  const total = values.some((value) => value === null)
    ? null
    : values.reduce((sum, value) => sum + value, 0);
  return { success: true, pending, total, partial: values.some((value) => value === null) };
});

// ----------------------------------------------------------------------
//  resolveUserReport — moderation queue resolution (admin only)
// ----------------------------------------------------------------------
const REPORT_COLLECTIONS = {
  user: 'user_reports',
  comment: 'comment_reports',
  video: 'video_reports',
  post: 'post_reports',
  story: 'story_reports',
  vibe_reply: 'vibe_reply_reports',
  ad: 'ad_reports',
  message: 'message_reports',
  group: 'group_reports',
  community: 'community_reports',
  channel: 'channel_reports',
  call: 'call_reports',
};

// Report type -> the content document a "removed" decision must actually take
// down. A type absent here is a safety/account report, not moderatable content.
const CONTENT_TARGETS = {
  post: { collection: 'posts', field: 'postId' },
  comment: { collection: 'comments', field: 'commentId' },
  video: { collection: 'videos', field: 'videoId' },
  story: { collection: 'stories', field: 'storyId' },
  vibe_reply: { collection: 'story_replies', field: 'replyId' },
  ad: { collection: 'ads', field: 'adId' },
};

exports.resolveUserReport = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'resolveUserReport', 60, 60000);

  const { reportId, action, reportType = 'user', reason = '' } = data || {};
  const collectionName = REPORT_COLLECTIONS[reportType];
  const MODERATION_ACTIONS = ['resolved', 'dismissed', 'escalated', 'warned', 'removed'];
  if (!reportId || !collectionName || !MODERATION_ACTIONS.includes(action)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      `reportId, a known reportType and action (${MODERATION_ACTIONS.join('|')}) are required.`
    );
  }

  const reportRef = db.doc(`${collectionName}/${reportId}`);
  const snap = await reportRef.get();
  if (!snap.exists) {
    throw new functions.https.HttpsError('not-found', 'Report not found.');
  }

  // "Remove" is a content decision, not a report label. The queue previously
  // marked the report `removed` while the reported post/video/comment/story
  // stayed live and the audit trail claimed a takedown. Remove the content
  // first, then resolve the report, and refuse the action when the report type
  // has no moderatable target.
  if (action === 'removed') {
    const target = CONTENT_TARGETS[reportType];
    const reportData = snap.data() || {};
    const targetId = target
      ? (reportData[target.field] || reportData.targetId || reportData.contentId)
      : null;
    if (!target || !targetId) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `A ${reportType} report has no moderatable content target. Dismiss, warn or escalate it instead.`
      );
    }
    await db.doc(`${target.collection}/${targetId}`).update({
      isDeleted: true,
      moderationStatus: 'removed',
      moderatedBy: actorUid,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await writeAudit(actorUid, 'content_removed', targetId, {
      contentType: reportType, reportId, action, reportType,
    });
  }

  // Dismissing a report withdraws its weight against the content: the target's
  // report counter is decremented and content that only the auto-hide threshold
  // had hidden is restored. Without this a run of dismissed reports still hid
  // the post, and `reportCount` only ever grew.
  let released = null;
  if (action === 'dismissed') {
    const target = CONTENT_TARGETS[reportType];
    const reportData = snap.data() || {};
    const targetId = target
      ? (reportData[target.field] || reportData.targetId || reportData.contentId)
      : null;
    if (target && targetId) {
      try {
        released = await releaseReport(reportType, targetId);
      } catch (error) {
        log('WARN', 'report release failed', { reportId, reportType, targetId, error: error.message });
      }
    }
  }

  await reportRef.update({
    status: action,
    resolutionReason: String(reason).slice(0, 500),
    resolvedBy: actorUid,
    resolvedAt: admin.firestore.FieldValue.serverTimestamp(),
    ...(released ? { targetReportCount: released.reportCount, contentRestored: released.restored } : {}),
  });
  await writeAudit(actorUid, 'resolve_report', reportId, {
    action,
    reportType,
    ...(released?.restored ? { contentRestored: true } : {}),
  });
  await notifyModerationOutcome(reportId, snap.data() || {}, action);

  return { success: true, reportId, status: action, reportType };
});

// ----------------------------------------------------------------------
//  adminModerateContent — remove/restore reported content (admin only)
//
//  The console previously wrote `posts/{id}` directly. That only works while
//  the rules happen to grant admins update, and it skipped the audit trail.
//  Routing it here keeps the decision and its audit entry on the server.
// ----------------------------------------------------------------------
const MODERATABLE_CONTENT = {
  post: 'posts',
  video: 'videos',
  comment: 'comments',
  story: 'stories',
};

exports.adminModerateContent = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'adminModerateContent', 60, 60000);

  const { contentType = 'post', contentId, action } = data || {};
  const collectionName = MODERATABLE_CONTENT[contentType];
  if (!contentId || !collectionName || !['remove', 'restore'].includes(action)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'contentId, a known contentType and action (remove|restore) are required.'
    );
  }

  const removed = action === 'remove';
  const contentRef = db.doc(`${collectionName}/${contentId}`);
  const contentSnap = await contentRef.get();
  if (!contentSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'Content not found.');
  }
  const content = contentSnap.data() || {};
  const ownerId = content.authorId || content.userId || content.creatorId || content.senderId || content.ownerId || null;

  await contentRef.update({
    isDeleted: removed,
    moderationStatus: removed ? 'removed' : 'approved',
    moderatedBy: actorUid,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await writeAudit(actorUid, `content_${action}`, contentId, { contentType }, contentType);
  if (removed && ownerId) {
    await notifyContentRemoval(ownerId, { contentId, contentType });
  }

  return { success: true, contentId, action, contentType };
});

// ----------------------------------------------------------------------
//  adminListModerationReports — one server-side read for the whole queue
//
//  The report collections are admin-readable, but a client-side fan-out means
//  the queue silently misses any collection it forgot to query (it previously
//  omitted post and story reports entirely). Reading them here keeps the queue
//  and REPORT_TARGETS in step.
// ----------------------------------------------------------------------
exports.adminListModerationReports = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'adminListModerationReports', 60, 60000);

  const limitCount = Math.min(Math.max(Number(data?.limit) || 100, 1), 200);
  const entries = Object.entries(REPORT_COLLECTIONS);

  const snapshots = await Promise.all(entries.map(([, collection]) => (
    db.collection(collection).orderBy('createdAt', 'desc').limit(limitCount).get().catch(() => null)
  )));

  const reports = [];
  const failedTypes = [];
  snapshots.forEach((snap, i) => {
    if (!snap) {
      failedTypes.push(entries[i][0]);
      return;
    }
    const [type] = entries[i];
    snap.docs.forEach((d) => {
      const doc = d.data();
      reports.push({
        ...doc,
        id: d.id,
        type,
        status: doc.status || 'pending',
        createdAt: doc.createdAt?.toDate?.()?.toISOString?.() || null,
      });
    });
  });

  // Pending first, then priority, then the target's report count, then recency.
  // Sorting on `createdAt` alone buried a post with 20 reports behind the
  // newest single report, and `priority` was written but never read.
  const STATUS_RANK = { pending: 0, escalated: 0, in_progress: 1 };
  const PRIORITY_RANK = { critical: 0, high: 1, normal: 2, low: 3 };
  reports.sort((a, b) => {
    const status = (STATUS_RANK[a.status] ?? 2) - (STATUS_RANK[b.status] ?? 2);
    if (status !== 0) return status;
    const priority = (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2);
    if (priority !== 0) return priority;
    const count = (b.reportCount || 0) - (a.reportCount || 0);
    if (count !== 0) return count;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
  // A failed collection read must not look like "no reports of that type".
  return {
    success: true,
    reports,
    partial: failedTypes.length > 0,
    failedTypes,
  };
});

// ----------------------------------------------------------------------
//  Support desk — the queue and the reply are server-authoritative
//
//  A support ticket is user-owned, but an *agent reply* and the resulting
//  status change are administrative acts. They run here so the actor is
//  re-verified and the change is audited, rather than trusting a client write
//  to `support_tickets` that could just as easily be forged.
// ----------------------------------------------------------------------
exports.adminListSupportTickets = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'adminListSupportTickets', 60, 60000);

  const limitCount = Math.min(Math.max(Number(data?.limit) || 50, 1), 100);
  const snap = await db.collection('support_tickets')
    .orderBy('createdAt', 'desc')
    .limit(limitCount)
    .get();

  return {
    success: true,
    tickets: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
  };
});

exports.adminResolveSupportTicket = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'adminResolveSupportTicket', 60, 60000);

  const { ticketId, reply, status = 'resolved' } = data || {};
  if (!ticketId) {
    throw new functions.https.HttpsError('invalid-argument', 'ticketId is required.');
  }
  if (!['open', 'in_progress', 'resolved'].includes(status)) {
    throw new functions.https.HttpsError('invalid-argument', 'Unknown ticket status.');
  }
  const replyText = String(reply || '').slice(0, 4000).trim();

  const ref = db.doc(`support_tickets/${ticketId}`);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new functions.https.HttpsError('not-found', 'Ticket not found.');
  }

  const messages = Array.isArray(snap.data().messages) ? snap.data().messages : [];
  if (replyText) {
    messages.push({ sender: 'agent', text: replyText, timestamp: new Date().toISOString() });
  }

  await ref.update({
    status,
    messages,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    resolvedBy: status === 'resolved' ? actorUid : null,
  });
  await writeAudit(actorUid, 'support_ticket_updated', ticketId, { status, replied: Boolean(replyText) });

  const ticketUserId = snap.data().userId;
  if (replyText && ticketUserId) {
    try {
      await writeNotification(ticketUserId, {
        type: 'support_reply',
        title: 'Support replied',
        message: replyText.slice(0, 500),
        actionUrl: '/help',
        metadata: { ticketId },
      });
    } catch (error) {
      log('WARN', 'support reply notification failed', { ticketId, error: error.message });
    }
  }

  return { success: true, ticketId, status };
});

// ----------------------------------------------------------------------
//  Admin roster management
//
//  `admins/{uid}` is written by the server only (see firestore.rules), which
//  is correct but left no way to create the *first* admin. bootstrapOwner
//  closes that gap: the platform owner, identified by the OWNER_EMAILS
//  function environment variable set at deploy time, can claim admin after
//  signing in with a verified email. Every grant/revoke is audited, and
//  revoking the final admin is refused so the platform cannot lock itself out
//  of its own moderation tools.
// ----------------------------------------------------------------------

const configuredOwnerEmails = () =>
  (process.env.OWNER_EMAILS || process.env.OWNER_EMAIL || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

/** Idempotent grant. Returns { created: false } when the grant already existed. */
async function grantAdmin(actorUid, targetUid, reason) {
  const ref = db.doc(`admins/${targetUid}`);
  const existing = await ref.get();
  if (existing.exists) return { created: false };
  await ref.set({
    grantedBy: actorUid,
    grantedAt: admin.firestore.FieldValue.serverTimestamp(),
    reason: String(reason || '').slice(0, 500),
  });
  return { created: true };
}

// ----------------------------------------------------------------------
//  bootstrapOwner — one-time path to the first admin account
// ----------------------------------------------------------------------
exports.bootstrapOwner = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'bootstrapOwner', 5, 60000);

  const owners = configuredOwnerEmails();
  if (owners.length === 0) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'No OWNER_EMAILS is configured for this functions deployment. Set it and redeploy before claiming ownership.'
    );
  }

  const email = String(context.auth.token.email || '').toLowerCase();
  if (!email || !owners.includes(email)) {
    throw new functions.https.HttpsError('permission-denied', 'This account is not a configured platform owner.');
  }
  // A verified email is what makes ownership of the address provable.
  if (context.auth.token.email_verified !== true) {
    throw new functions.https.HttpsError('failed-precondition', 'Verify your email address before claiming ownership.');
  }

  const { created } = await grantAdmin(uid, uid, 'owner bootstrap');
  await writeAudit(uid, created ? 'admin_bootstrap' : 'admin_bootstrap_noop', uid, { email });
  return { success: true, created, uid };
});

// ----------------------------------------------------------------------
//  grantAdmin / revokeAdmin / listAdmins (existing admins only)
// ----------------------------------------------------------------------
exports.grantAdmin = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'grantAdmin', 30, 60000);

  const { userId, reason = '' } = data || {};
  if (!userId || typeof userId !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'A userId is required.');
  }
  const target = await db.doc(`users/${userId}`).get();
  if (!target.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found.');
  }

  const { created } = await grantAdmin(actorUid, userId, reason);
  await writeAudit(actorUid, created ? 'admin_grant' : 'admin_grant_noop', userId, { reason });
  return { success: true, userId, created };
});

exports.revokeAdmin = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'revokeAdmin', 30, 60000);

  const { userId } = data || {};
  if (!userId || typeof userId !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'A userId is required.');
  }

  // The last-admin guard runs inside the transaction so two concurrent revokes
  // cannot both pass a check and strip the platform of its final admin.
  await db.runTransaction(async (tx) => {
    const roster = await tx.get(db.collection('admins').limit(2));
    if (roster.size <= 1) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Refusing to remove the last admin: the platform would lose all moderation access.'
      );
    }
    const target = await tx.get(db.doc(`admins/${userId}`));
    if (!target.exists) {
      throw new functions.https.HttpsError('not-found', 'That account is not an admin.');
    }
    tx.delete(db.doc(`admins/${userId}`));
  });
  await writeAudit(actorUid, 'admin_revoke', userId, {});
  return { success: true, userId };
});

exports.listAdmins = functions.https.onCall(callableOptions(), async (data, context) => {
  await assertAdmin(context);
  // Bounded: the admin roster is small, but an unbounded read is still a read
  // of every grant document on every call.
  const snap = await db.collection('admins').limit(500).get();
  return {
    success: true,
    admins: snap.docs.map((d) => ({ uid: d.id, ...d.data() })),
  };
});

// ----------------------------------------------------------------------
//  Economy oversight (admin only)
//
//  The console used to render seeded treasury numbers and "approve" a payout
//  by writing status: 'completed' straight to Firestore - a payout that was
//  never sent and coins that were never debited. Both now go through the
//  server: `getEconomySummary` reads real aggregates and
//  `adminDecideWithdrawal` runs the same settlement path as the Stripe worker.
// ----------------------------------------------------------------------

exports.getEconomySummary = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: actorUid } = await assertAdminRole(context, [
    'finance_viewer',
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await checkRateLimit(actorUid, 'getEconomySummary', 30, 60000);

  // AggregateField is present in firebase-admin >= 11; guard so an older
  // deployment degrades to an explicit null instead of throwing.
  const canAggregate = typeof admin.firestore.AggregateField !== 'undefined'
    && typeof db.collection('users').count === 'function';

  const now = Date.now();
  const monthAgo = new Date(now - 30 * 24 * 60 * 60 * 1000);
  let pendingAmountCoins = null;
  let pendingPayoutCount = null;
  let pendingPayoutTruncated = false;
  if (canAggregate) {
    try {
      const agg = await db.collection('withdrawal_requests')
        .where('status', 'in', ['pending', 'pending_review', 'processing'])
        .aggregate({
          total: admin.firestore.AggregateField.sum('amount'),
          count: admin.firestore.AggregateField.count(),
        })
        .get();
      pendingAmountCoins = Number(agg.data().total) || 0;
      pendingPayoutCount = Number(agg.data().count) || 0;
    } catch {
      pendingAmountCoins = null;
    }
  }
  if (pendingAmountCoins === null) {
    const pendingWithdrawals = await db.collection('withdrawal_requests')
      .where('status', 'in', ['pending', 'pending_review', 'processing'])
      .limit(500)
      .get();
    pendingAmountCoins = pendingWithdrawals.docs
      .reduce((sum, d) => sum + Number(d.data().amount || 0), 0);
    pendingPayoutCount = pendingWithdrawals.size;
    pendingPayoutTruncated = pendingWithdrawals.size === 500;
  }

  let circulatingCoins = null;
  if (canAggregate) {
    try {
      const agg = await db.collection('users_private').aggregate({ total: admin.firestore.AggregateField.sum('coins') }).get();
      circulatingCoins = Number(agg.data().total) || 0;
    } catch {
      circulatingCoins = null;
    }
  }

  let unspentAllocationMinor = null;
  if (canAggregate) {
    try {
      const agg = await db.collection('coin_allocations')
        .aggregate({ total: admin.firestore.AggregateField.sum('remainingValueMinor') })
        .get();
      unspentAllocationMinor = Number(agg.data().total) || 0;
    } catch {
      unspentAllocationMinor = null;
    }
  }

  let monthlyVolumeCoins = null;
  if (canAggregate) {
    try {
      const agg = await db.collection('coin_transactions')
        .where('createdAt', '>=', monthAgo)
        .aggregate({ total: admin.firestore.AggregateField.sum('amount') }).get();
      monthlyVolumeCoins = Number(agg.data().total) || 0;
    } catch {
      monthlyVolumeCoins = null;
    }
  }

  let completedPayoutCoins = null;
  let completedPayoutCount = null;
  let completedPayoutTruncated = false;
  if (canAggregate) {
    try {
      const agg = await db.collection('withdrawal_requests')
        .where('status', '==', 'completed')
        .where('processedAt', '>=', monthAgo)
        .aggregate({
          total: admin.firestore.AggregateField.sum('amount'),
          count: admin.firestore.AggregateField.count(),
        })
        .get();
      completedPayoutCoins = Number(agg.data().total) || 0;
      completedPayoutCount = Number(agg.data().count) || 0;
    } catch {
      completedPayoutCoins = null;
    }
  }
  if (completedPayoutCoins === null) {
    const completedThisMonth = await db.collection('withdrawal_requests')
      .where('status', '==', 'completed')
      .where('processedAt', '>=', monthAgo)
      .limit(500)
      .get();
    completedPayoutCoins = completedThisMonth.docs
      .reduce((sum, d) => sum + Number(d.data().amount || 0), 0);
    completedPayoutCount = completedThisMonth.size;
    completedPayoutTruncated = completedThisMonth.size === 500;
  }

  let pendingCreatorPayoutMinor = null;
  let pendingCreatorPayoutCount = null;
  if (canAggregate) {
    try {
      const agg = await db.collection('creator_payouts')
        .where('status', 'in', ['pending', 'pending_review', 'processing'])
        .aggregate({
          total: admin.firestore.AggregateField.sum('amountMinor'),
          count: admin.firestore.AggregateField.count(),
        })
        .get();
      pendingCreatorPayoutMinor = Number(agg.data().total) || 0;
      pendingCreatorPayoutCount = Number(agg.data().count) || 0;
    } catch {
      pendingCreatorPayoutMinor = null;
      pendingCreatorPayoutCount = null;
    }
  }

  let paidCreatorPayoutMinor = null;
  if (canAggregate) {
    try {
      const agg = await db.collection('creator_payouts')
        .where('status', '==', 'paid')
        .where('paidAt', '>=', monthAgo)
        .aggregate({ total: admin.firestore.AggregateField.sum('amountMinor') })
        .get();
      paidCreatorPayoutMinor = Number(agg.data().total) || 0;
    } catch {
      paidCreatorPayoutMinor = null;
    }
  }

  return {
    success: true,
    coinsPerDollar: COINS_PER_DOLLAR,
    circulatingCoins,
    pendingPayoutCoins: pendingAmountCoins,
    pendingCreatorPayoutMinor,
    pendingCreatorPayoutCount,
    paidCreatorPayoutMinor,
    pendingPayoutCount,
    pendingPayoutTruncated,
    completedPayoutCoins,
    completedPayoutCount,
    completedPayoutTruncated,
    monthlyVolumeCoins,
    unspentAllocationMinor,
    // The real deferred-revenue liability is the unspent value of purchased
    // coin lots, not circulating coins converted at the legacy display rate.
    treasuryReserveUsd: unspentAllocationMinor === null ? null : unspentAllocationMinor / 100,
    generatedAt: new Date().toISOString(),
  };
});

exports.adminDecideWithdrawal = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: actorUid } = await assertAdminRole(context, ['payout_reviewer', 'financial_admin', 'super_admin']);
  await checkRateLimit(actorUid, 'adminDecideWithdrawal', 60, 60000);

  const { withdrawalId, action, reason = '' } = data || {};
  const monetization = require('./monetization');
  const result = await settleWithdrawal(
    { stripe: monetization.getMonetizationStripe(), createLedgerEntry: monetization.createLedgerEntry },
    withdrawalId,
    action
  );
  await writeAudit(actorUid, `withdrawal_${result.status}`, withdrawalId, {
    action,
    amount: result.amount,
    usdAmount: result.usdAmount || null,
    reason: String(reason || '').slice(0, 500),
  });
  return { success: true, ...result };
});

exports.adminClearPayoutHold = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: actorUid } = await assertAdminRole(context, [
    'payout_reviewer',
    'fraud_investigator',
    'financial_admin',
    'super_admin',
  ]);
  await checkRateLimit(actorUid, 'adminClearPayoutHold', 30, 60000);
  const userId = String(data?.userId || '').trim();
  const reason = String(data?.reason || '').trim().slice(0, 500);
  if (!userId) throw new functions.https.HttpsError('invalid-argument', 'userId is required.');
  if (!reason) throw new functions.https.HttpsError('invalid-argument', 'A reason is required to clear a payout hold.');

  const ref = db.collection('users_private').doc(userId);
  const snap = await ref.get();
  if (!snap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');
  if (snap.data()?.payoutHold !== true) {
    return { success: true, userId, alreadyClear: true };
  }
  await ref.set({
    payoutHold: false,
    payoutHoldSources: admin.firestore.FieldValue.delete(),
    payoutHoldClearedAt: admin.firestore.FieldValue.serverTimestamp(),
    payoutHoldClearedBy: actorUid,
    payoutHoldClearReason: reason,
    disputeHoldReason: admin.firestore.FieldValue.delete(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
  await writeAudit(actorUid, 'payout_hold_cleared', userId, { reason });
  return { success: true, userId, alreadyClear: false };
});

// ----------------------------------------------------------------------
//  Community governance (admin only)
//
//  Hub verification and policy strikes are server-authoritative: the client
//  admin console reads the directory but never writes governance fields.
// ----------------------------------------------------------------------

exports.adminListCommunities = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'adminListCommunities', 30, 60000);

  const { limit: rawLimit = 50 } = data || {};
  const pageSize = Math.min(Math.max(Number(rawLimit) || 50, 1), 100);

  const snap = await db
    .collection('communities')
    .orderBy('stats.memberCount', 'desc')
    .limit(pageSize)
    .get();

  const communities = snap.docs
    .filter((d) => d.data().isDeleted !== true)
    .map((d) => ({ id: d.id, ...d.data() }));

  return { success: true, communities };
});

exports.adminSetCommunityVerified = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'adminSetCommunityVerified', 60, 60000);

  const { communityId, verified } = data || {};
  if (!communityId || typeof verified !== 'boolean') {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'communityId and verified (boolean) are required.'
    );
  }

  const ref = db.doc(`communities/${communityId}`);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new functions.https.HttpsError('not-found', 'Community not found.');
  }

  await ref.update({
    isVerified: verified,
    verifiedBy: verified ? actorUid : null,
    verifiedAt: verified ? admin.firestore.FieldValue.serverTimestamp() : null,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await writeAudit(
    actorUid,
    verified ? 'community_verified' : 'community_unverified',
    communityId,
    { communityName: snap.data().name || null },
    'community'
  );

  return { success: true, communityId, isVerified: verified };
});

exports.adminIssueCommunityStrike = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  await checkRateLimit(actorUid, 'adminIssueCommunityStrike', 30, 60000);

  const { communityId, reason = '' } = data || {};
  const trimmedReason = String(reason || '').trim();
  if (!communityId || !trimmedReason) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'communityId and reason are required.'
    );
  }

  const ref = db.doc(`communities/${communityId}`);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new functions.https.HttpsError('not-found', 'Community not found.');
  }

  await ref.update({
    strikesCount: admin.firestore.FieldValue.increment(1),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await db.collection('communities').doc(communityId).collection('strikes').add({
    reason: trimmedReason.slice(0, 500),
    issuedBy: actorUid,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await writeAudit(
    actorUid,
    'community_strike_issued',
    communityId,
    { communityName: snap.data().name || null, reason: trimmedReason.slice(0, 500) },
    'community'
  );

  return { success: true, communityId, reason: trimmedReason };
});

// ----------------------------------------------------------------------
//  getAdminStatus — lets a signed-in client learn its *own* admin status
//  without read access to the whole admins collection.
// ----------------------------------------------------------------------
exports.getAdminStatus = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  const [adminFlag, roles] = await Promise.all([isAdmin(uid), resolveAdminRoles(uid)]);
  return { success: true, isAdmin: adminFlag, roles };
});