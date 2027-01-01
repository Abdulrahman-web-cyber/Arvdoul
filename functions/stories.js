// functions/stories.js — stories callables and triggers
//
// Hybrid fan-out, atomic moderation, and async video moderation driven by
// operation.promise() with a timeout (no busy polling). Includes recovery for
// stories stuck in 'processing', sharded counters, cleanup jobs, and retry
// handling. Cloud Tasks requests are secured with OIDC (the token the queue
// actually mints) and fanout tasks are deduplicated by task name.
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const { log } = require('./logger');
const admin = require('firebase-admin');
const { CloudTasksClient } = require('@google-cloud/tasks');
const { OAuth2Client } = require('google-auth-library');
const videoIntelligence = require('@google-cloud/video-intelligence').v1;
const fetch = require('node-fetch');
const { readAllEdgeIds, readMutualBlockIds } = require('./graphHelpers');
const { mapWithConcurrency } = require('./concurrency');
const { getUserIdFromContext } = require('./auth');
const { canSendDirectMessage } = require('./dmPolicy');
const { createStoryFanoutTaskEnsurer } = require('./storyFanout');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
// A sharded counter has a fixed, small shard count; bound the fan-in read so a
// corrupted document with thousands of shard ids cannot make one story read
// cost an unbounded number of document reads.
const SHARD_COUNT_MAX = 20;
const STORY_AGGREGATE_CONCURRENCY = 8;
const FieldValue = admin.firestore.FieldValue;
const Timestamp = admin.firestore.Timestamp;

const tasksClient = new CloudTasksClient();
const videoClient = new videoIntelligence.VideoIntelligenceServiceClient();
const bucket = admin.storage().bucket();

// Verifies the Google-signed OIDC token that Cloud Tasks attaches to a queued
// request (the `oidcToken` on the task, see enqueueModerationTask). An ID token
// cannot be used here: the queue mints an OIDC token, not a Firebase ID token.
const oauthClient = new OAuth2Client();
async function assertOidcTask(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    throw new Error('missing bearer token');
  }
  const ticket = await oauthClient.verifyIdToken({
    idToken: header.slice('Bearer '.length),
    audience: process.env.CLOUD_TASKS_OIDC_AUDIENCE || videoModerationUrl,
  });
  const payload = ticket.getPayload();
  const expectedSa = `${projectId}@appspot.gserviceaccount.com`;
  if (payload?.email !== expectedSa) {
    throw new Error(`unexpected task identity: ${payload?.email}`);
  }
}

// ----------------------------------------------------------------------
//  CONFIGURATION
// ----------------------------------------------------------------------
const FANOUT_THRESHOLD = 10000;
const MAX_BATCH_WRITE = 500;
const FOLLOWER_PAGE_SIZE = 1000;
const STORY_SCORE_UPDATE_LIMIT = 200;
const FAILED_TASK_RETRY_AGE_MS = 60 * 60_000;
const STUCK_TASK_TIMEOUT_MS = 10 * 60_000;
const MODERATION_VIDEO_TIMEOUT_MS = 8 * 60 * 1000;
const { checkRateLimit } = require('./rateLimit');
const { getRuntimeConfig } = require('./auth');
const { awardXpSafe } = require('./xpAward');
const { writeNotification } = require('./notificationWriter');
const { enqueuePush } = require('./pushQueue');
const { v4: uuidv4 } = require('uuid');

// ----------------------------------------------------------------------
//  CLOUD TASKS CONFIG (with deduplication)
// ----------------------------------------------------------------------
const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || getRuntimeConfig()?.projectId || '';
const location = 'us-central1';
const serviceAccountEmail = projectId ? `${projectId}@appspot.gserviceaccount.com` : '';
const videoModerationUrl = projectId ? `https://${location}-${projectId}.cloudfunctions.net/processVideoModeration` : '';

// ----------------------------------------------------------------------
//  STRUCTURED LOGGING
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
//  BATCH COMMIT WITH EXPONENTIAL BACKOFF
// ----------------------------------------------------------------------
async function commitBatchWithRetry(batch, maxRetries = 5) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await batch.commit();
      return;
    } catch (error) {
      if (attempt === maxRetries) throw error;
      const delay = Math.pow(2, attempt) * 500;
      log('warn', `Batch commit retry ${attempt}`, { error: error.message, delay });
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

// ----------------------------------------------------------------------
//  SHARDED RATE LIMITER — shared implementation in ./rateLimit.js.
//  This module previously used deterministic single-shard selection, which
//  diverged from every other endpoint's shard algorithm.
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
//  ENQUEUE VIDEO MODERATION TASK (with idempotent task name)
// ----------------------------------------------------------------------
async function enqueueModerationTask(storyId, gcsUri) {
  const parent = tasksClient.queuePath(projectId, location, 'story-moderation-queue');
  const taskName = `projects/${projectId}/locations/${location}/queues/story-moderation-queue/tasks/story-${storyId}`;
  const task = {
    name: taskName,
    httpRequest: {
      httpMethod: 'POST',
      url: videoModerationUrl,
      body: Buffer.from(JSON.stringify({ storyId, gcsUri })).toString('base64'),
      headers: { 'Content-Type': 'application/json' },
      oidcToken: {
        serviceAccountEmail,
      },
    },
  };
  try {
    await tasksClient.createTask({ parent, task });
    log('info', 'Video moderation task enqueued (OIDC)', { storyId });
  } catch (err) {
    if (err.code === 6) { // ALREADY_EXISTS
      log('info', 'Video moderation task already exists', { storyId });
    } else {
      throw err;
    }
  }
}

// ----------------------------------------------------------------------
//  CORE FAN‑OUT LOGIC (reused by trigger, recovery, retry)
// ----------------------------------------------------------------------
async function getCreatorSafetyExclusions(ownerId) {
  const excluded = new Set();
  try {
    const [blocked, restricted] = await Promise.all([
      readMutualBlockIds(ownerId),
      readAllEdgeIds('restricts', 'restricterId', 'restrictedId', ownerId),
    ]);
    blocked.forEach((id) => excluded.add(id));
    restricted.forEach((id) => excluded.add(id));
  } catch (err) {
    // Without the exclusion list the fan-out could deliver to a blocked or
    // restricted user. Fail the task so it retries instead of leaking.
    log('error', 'Failed reading creator safety exclusions during fanout', { ownerId, error: err.message });
    throw err;
  }
  excluded.delete(ownerId);
  return excluded;
}

async function processFanoutTaskInternal(taskRef, taskId, taskData) {
  const { storyId, ownerId, snapshot } = taskData;
  if (!storyId || !ownerId || !snapshot) {
    await taskRef.update({
      status: 'failed',
      error: 'Missing required fields',
      updatedAt: FieldValue.serverTimestamp(),
    });
    return;
  }

  let shouldProcess = false;
  try {
    await db.runTransaction(async (t) => {
      const doc = await t.get(taskRef);
      if (doc.data().status === 'pending') {
        t.update(taskRef, {
          status: 'processing',
          processingStartedAt: FieldValue.serverTimestamp(),
        });
        shouldProcess = true;
      }
    });
  } catch (err) {
    log('error', 'Fan‑out lock failed', { taskId, error: err.message });
    return;
  }

  if (!shouldProcess) {
    log('info', 'Fan‑out task already claimed', { taskId });
    return;
  }

  const visibility = snapshot.visibility || 'public';
  if (visibility === 'private') {
    await taskRef.update({
      status: 'completed',
      fanoutTo: 0,
      message: 'Private Vibe — owner only',
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return;
  }

  const excluded = await getCreatorSafetyExclusions(ownerId);
  const writeRecipientBatch = async (recipientIds) => {
    const cleanIds = recipientIds.filter((fid) => fid && fid !== ownerId && !excluded.has(fid));
    for (let i = 0; i < cleanIds.length; i += MAX_BATCH_WRITE) {
      const chunk = cleanIds.slice(i, i + MAX_BATCH_WRITE);
      const batch = db.batch();
      const now = FieldValue.serverTimestamp();
      chunk.forEach((fid) => {
        const feedRef = db.collection('users').doc(fid).collection('feeds').doc(storyId);
        batch.set(feedRef, {
          userId: fid,
          storyId,
          ownerId,
          storySnapshot: snapshot,
          createdAt: now,
        }, { merge: true });
      });
      await commitBatchWithRetry(batch);
    }
    return cleanIds.length;
  };

  // Targeted small-list audiences: selected & close_circle never traverse full follower graph
  if (visibility === 'selected') {
    try {
      const storySnap = await db.collection('stories').doc(storyId).get();
      const selectedIds = Array.isArray(storySnap.data()?.selectedUserIds) ? storySnap.data().selectedUserIds : [];
      const delivered = await writeRecipientBatch(selectedIds);
      await taskRef.update({
        status: 'completed',
        fanoutTo: delivered,
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return;
    } catch (error) {
      log('error', 'Selected-audience fanout failed', { taskId, storyId, error: error.message });
      await taskRef.update({
        status: 'failed',
        error: error.message.substring(0, 500),
        failedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return;
    }
  }

  if (visibility === 'close_circle') {
    try {
      const memberIds = [];
      let circleCursor = null;
      for (;;) {
        let circleQuery = db.collection('users').doc(ownerId).collection('close_circle').limit(500);
        if (circleCursor) circleQuery = circleQuery.startAfter(circleCursor);
        const circleSnap = await circleQuery.get();
        if (circleSnap.empty) break;
        circleSnap.docs.forEach((d) => memberIds.push(d.id));
        if (circleSnap.size < 500) break;
        circleCursor = circleSnap.docs[circleSnap.docs.length - 1];
      }
      const delivered = await writeRecipientBatch(memberIds);
      await taskRef.update({
        status: 'completed',
        fanoutTo: delivered,
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return;
    } catch (error) {
      log('error', 'Close-circle fanout failed', { taskId, storyId, error: error.message });
      await taskRef.update({
        status: 'failed',
        error: error.message.substring(0, 500),
        failedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return;
    }
  }

  let followerCount = 0;
  try {
    const { readUserCounter } = require('./userCounters');
    followerCount = await readUserCounter(ownerId, 'followerCount');
  } catch (err) {
    log('error', 'Failed to fetch follower count', { ownerId, error: err.message });
    await taskRef.update({
      status: 'failed',
      error: 'Could not determine follower count',
      updatedAt: FieldValue.serverTimestamp(),
    });
    return;
  }

  if (followerCount > FANOUT_THRESHOLD) {
    await taskRef.update({
      status: 'completed',
      fanoutTo: 0,
      message: 'Skipped – celebrity account (pull model)',
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    log('info', 'Fan‑out skipped (large account)', { storyId, followerCount });
    return;
  }

  let totalFollowers = 0;
  let lastDoc = null;
  const followsRef = db.collection('follows');

  if (visibility === 'connections') {
    const connectionIds = new Set();
    try {
      let pairCursor = null;
      for (;;) {
        let pairQuery = db.collection('friend_pairs')
          .where('participants', 'array-contains', ownerId)
          .limit(500);
        if (pairCursor) pairQuery = pairQuery.startAfter(pairCursor);
        const pairSnap = await pairQuery.get();
        if (pairSnap.empty) break;
        pairSnap.docs.forEach((d) => {
          const parts = d.data()?.participants;
          if (Array.isArray(parts)) {
            parts.forEach((p) => {
              if (p && p !== ownerId) connectionIds.add(p);
            });
          }
        });
        if (pairSnap.size < 500) break;
        pairCursor = pairSnap.docs[pairSnap.docs.length - 1];
      }
    } catch (err) {
      log('warn', 'friend_pairs lookup skipped in story fanout', { ownerId, error: err.message });
    }

    try {
      while (true) {
        let q = followsRef
          .where('followingId', '==', ownerId)
          .orderBy('followerId')
          .limit(FOLLOWER_PAGE_SIZE);
        if (lastDoc) q = q.startAfter(lastDoc);

        const followerSnap = await q.get();
        if (followerSnap.empty) break;

        const pageFollowers = followerSnap.docs.map((d) => d.data().followerId).filter(Boolean);
        lastDoc = followerSnap.docs[followerSnap.docs.length - 1];

        for (let i = 0; i < pageFollowers.length; i += 30) {
          const chunk = pageFollowers.slice(i, i + 30);
          // Actor-field query: legacy follow rows can have an arbitrary id (N842).
          const mutualSnap = await db.collection('follows')
            .where('followerId', '==', ownerId)
            .where('followingId', 'in', chunk)
            .get();
          mutualSnap.docs.forEach((d) => {
            const fid = d.data()?.followingId;
            if (fid) connectionIds.add(fid);
          });
        }
        if (followerSnap.size < FOLLOWER_PAGE_SIZE) break;
      }

      totalFollowers += await writeRecipientBatch([...connectionIds]);
    } catch (error) {
      log('error', 'Connections fan‑out failed', { taskId, storyId, error: error.message });
      await taskRef.update({
        status: 'failed',
        error: error.message.substring(0, 500),
        failedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return;
    }
  } else {
    try {
      while (true) {
        let q = followsRef
          .where('followingId', '==', ownerId)
          .orderBy('followerId')
          .limit(FOLLOWER_PAGE_SIZE);
        if (lastDoc) q = q.startAfter(lastDoc);

        const followerSnap = await q.get();
        if (followerSnap.empty) break;

        const candidateIds = followerSnap.docs.map((d) => d.data().followerId);
        lastDoc = followerSnap.docs[followerSnap.docs.length - 1];

        totalFollowers += await writeRecipientBatch(candidateIds);
        if (followerSnap.size < FOLLOWER_PAGE_SIZE) break;
      }
    } catch (error) {
      log('error', 'Fan‑out failed', { taskId, storyId, error: error.message });
      await taskRef.update({
        status: 'failed',
        error: error.message.substring(0, 500),
        failedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return;
    }
  }

  try {

    await taskRef.update({
      status: 'completed',
      fanoutTo: totalFollowers,
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    log('info', 'Fan‑out completed', { storyId, totalFollowers, visibility });
  } catch (error) {
    log('error', 'Fan‑out failed', { taskId, storyId, error: error.message });
    await taskRef.update({
      status: 'failed',
      error: error.message.substring(0, 500),
      failedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
}

// ----------------------------------------------------------------------
//  0. ensureStoryFanoutTask — every published story fans out once
// ----------------------------------------------------------------------
// `publishVibe` writes the fanout task in the same batch as the story. The
// client's direct-publish fallback (callable unavailable) cannot write
// `fanout_tasks` — the rules are server-only — so without this trigger that
// story is readable from the author's profile but absent from every follower
// feed. The transaction is a no-op when the callable already created the task.
exports.ensureStoryFanoutTask = functions.firestore
  .document('stories/{storyId}')
  .onCreate(async (snap) => {
    const result = await createStoryFanoutTaskEnsurer(db, { Timestamp })(snap);
    if (result.created) {
      log('info', 'Fanout task created for direct story publish', { storyId: snap.id });
    }
  });

// ----------------------------------------------------------------------
//  1. processFanoutTask (onCreate trigger)
// ----------------------------------------------------------------------
exports.processFanoutTask = functions.firestore
  .document('fanout_tasks/{taskId}')
  .onCreate(async (snap, context) => {
    const taskId = context.params.taskId;
    const taskData = snap.data();
    if (!taskData || taskData.status !== 'pending') return;
    // The SAME `fanout_tasks/{taskId}` collection is written by two producers:
    // posts (`feed.js` `fanoutPostOnCreate`, carrying `postId`) and stories
    // (`{ storyId }`). Both triggers fire for every created doc, and both used
    // to claim it unconditionally — so the loser's `processFanoutTaskInternal`
    // found status !== 'pending' and marked the task `failed` with "Missing
    // required fields", cancelling the winner's fan-out. Claim only story tasks.
    if (!taskData.storyId) return;
    await processFanoutTaskInternal(snap.ref, taskId, taskData);
  });

// ----------------------------------------------------------------------
//  2. moderateStory – onCreate story, transactional idempotency, SELF‑HEALING
// ----------------------------------------------------------------------
exports.moderateStory = functions.firestore
  .document('stories/{storyId}')
  .onCreate(async (snap, context) => {
    const storyId = context.params.storyId;
    const storyData = snap.data();
    const storyRef = snap.ref;

    // ---- Idempotency lock ----
    let alreadyModerated = false;
    try {
      await db.runTransaction(async (t) => {
        const freshSnap = await t.get(storyRef);
        const freshData = freshSnap.data();
        if (freshData.moderationStatus && freshData.moderationStatus !== 'pending') {
          alreadyModerated = true;
          return;
        }
        t.update(storyRef, {
          moderationStatus: 'processing',
          moderationStartedAt: FieldValue.serverTimestamp(),
        });
      });
    } catch (err) {
      log('error', 'Moderation lock failed', { storyId, error: err.message });
      return;
    }

    if (alreadyModerated) {
      log('info', 'Story already moderated', { storyId, status: storyData.moderationStatus });
      return;
    }

    // ---- Rate‑limit protection ----
    if (storyData.content) {
      try {
        await checkRateLimit(storyData.userId, 'moderate_text', 10, 60000);
      } catch (rateLimitError) {
        log('warn', 'Text moderation rate limit reached, routing to manual review', { storyId });
        await storyRef.update({
          moderationStatus: 'pending_manual_review',
          moderationNotes: `Rate limit exceeded: ${rateLimitError.message}`,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return;
      }
    }

    // ---- Perform moderation in a try/catch ----
    try {
      let shouldReject = false;
      let rejectionReason = '';

      // ---- 1. Text moderation (Perspective API) ----
      if (storyData.content) {
        const apiKey = getRuntimeConfig('PERSPECTIVE_API_KEY', 'perspective.api_key');
        if (apiKey) {
          const response = await fetch(
            `https://commentanalyzer.googleapis.com/v1alpha1/comments:analyze?key=${apiKey}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                comment: { text: storyData.content },
                languages: ['en'],
                requestedAttributes: { TOXICITY: {} },
              }),
            }
          );
          if (response.ok) {
            const result = await response.json();
            const score = result.attributeScores?.TOXICITY?.summaryScore?.value || 0;
            if (score > 0.7) {
              shouldReject = true;
              rejectionReason = 'Toxic text content';
            }
          } else {
            throw new Error(`Perspective API returned status ${response.status}`);
          }
        }
      }

      // ---- 2. Video moderation (enqueue async job) ----
      if (!shouldReject && storyData.type === 'video' && storyData.media?.path) {
        const filePath = storyData.media.path;
        const file = bucket.file(filePath);
        const [exists] = await file.exists();
        if (exists) {
          const gcsUri = `gs://${bucket.name}/${filePath}`;
          await enqueueModerationTask(storyId, gcsUri);
          await storyRef.update({
            moderationStatus: 'pending_media_review',
            moderationNotes: 'Video analysis enqueued',
            updatedAt: FieldValue.serverTimestamp(),
          });
          return; // worker handles the rest
        } else {
          log('warn', 'Media file not found, skipping video moderation', { storyId, filePath });
        }
      }

      // ---- 3. Final decision ----
      if (shouldReject) {
        if (storyData.media?.path) {
          try { await bucket.file(storyData.media.path).delete(); } catch (err) {
            log('warn', 'Rejected story media delete failed', { storyId, error: err.message });
          }
        }
        await storyRef.update({
          moderationStatus: 'rejected',
          isDeleted: true,
          moderationNotes: rejectionReason,
          moderatedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          moderationScore: 1.0,
        });
        log('info', 'Story rejected', { storyId, reason: rejectionReason });
      } else {
        await storyRef.update({
          moderationStatus: 'approved',
          moderationScore: 0.0,
          moderatedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (storyData.visibility && storyData.visibility !== 'private' && storyData.userId) {
          const taskRef = db.collection('fanout_tasks').doc(`story_${storyId}`);
          taskRef.create({
            storyId,
            ownerId: storyData.userId,
            snapshot: {
              id: storyId,
              userId: storyData.userId,
              type: storyData.type || 'image',
              visibility: storyData.visibility,
              createdAt: storyData.createdAt || FieldValue.serverTimestamp(),
              expiresAt: storyData.expiresAt || Timestamp.fromMillis(Date.now() + 24 * 3600000),
            },
            status: 'pending',
            retries: 0,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          }).catch(() => {});
        }
        log('info', 'Story approved', { storyId });
      }
    } catch (error) {
      log('error', 'Moderation failed, resetting status to pending', {
        storyId,
        error: error.message,
      });
      await storyRef.update({
        moderationStatus: 'pending',
        moderationNotes: `Moderation failed – will retry. Error: ${error.message}`,
        updatedAt: FieldValue.serverTimestamp(),
      }).catch(() => {});
      throw error; // retry by Firebase
    }
  });

// ----------------------------------------------------------------------
//  3. processVideoModeration – HTTP worker (OIDC‑authenticated, correct polling)
// ----------------------------------------------------------------------
exports.processVideoModeration = functions.https.onRequest(async (req, res) => {
  // Authenticate the Cloud Tasks request. The queue sends an OIDC token, so
  // the worker must verify OIDC — verifying a Firebase ID token here (the
  // previous code) rejected every task with 403 and no story video was ever
  // moderated.
  try {
    await assertOidcTask(req);
  } catch (err) {
    log('warn', 'Rejected video moderation request', { error: err.message });
    res.status(403).send('Forbidden');
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).send('Method Not Allowed');
    return;
  }

  const { storyId, gcsUri } = req.body;
  if (!storyId || !gcsUri) {
    res.status(400).json({ error: 'Missing storyId or gcsUri' });
    return;
  }

  const storyRef = db.collection('stories').doc(storyId);
  try {
    const storySnap = await storyRef.get();
    if (!storySnap.exists || storySnap.data().moderationStatus !== 'pending_media_review') {
      res.status(200).json({ status: 'already processed' });
      return;
    }

    const [operation] = await videoClient.annotateVideo({
      inputUri: gcsUri,
      features: ['EXPLICIT_CONTENT_DETECTION'],
    });

    // Wait for operation completion with timeout (no busy polling)
    let result;
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Video analysis timeout')), MODERATION_VIDEO_TIMEOUT_MS)
    );
    try {
      const [opResult] = await Promise.race([operation.promise(), timeoutPromise]);
      result = opResult;
    } catch (err) {
      log('error', 'Video analysis timed out', { storyId, error: err.message });
      await storyRef.update({
        moderationStatus: 'pending_manual_review',
        moderationNotes: 'Video analysis timed out',
        updatedAt: FieldValue.serverTimestamp(),
      });
      res.status(200).json({ status: 'timeout' });
      return;
    }

    const annotation = result.annotationResults[0];
    const explicitFrames = annotation?.explicitAnnotation?.frames || [];
    const badLikelihoods = ['LIKELY', 'VERY_LIKELY', 'POSSIBLE'];
    const hasExplicit = explicitFrames.some(frame => badLikelihoods.includes(frame.likelihood));

    if (hasExplicit) {
      const storyData = storySnap.data();
      if (storyData.media?.path) {
        try { await bucket.file(storyData.media.path).delete(); } catch (e) {
          log('warn', 'Explicit story media delete failed', { storyId, error: e.message });
        }
      }
      await storyRef.update({
        moderationStatus: 'rejected',
        isDeleted: true,
        moderationNotes: 'Explicit video content',
        moderatedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        moderationScore: 1.0,
      });
    } else {
      const storyData = storySnap.data() || {};
      await storyRef.update({
        moderationStatus: 'approved',
        moderationScore: 0.0,
        moderatedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (storyData.visibility && storyData.visibility !== 'private' && storyData.userId) {
        db.collection('fanout_tasks').doc(`story_${storyId}`).create({
          storyId,
          ownerId: storyData.userId,
          snapshot: {
            id: storyId,
            userId: storyData.userId,
            type: storyData.type || 'video',
            visibility: storyData.visibility,
            createdAt: storyData.createdAt || FieldValue.serverTimestamp(),
            expiresAt: storyData.expiresAt || Timestamp.fromMillis(Date.now() + 24 * 3600000),
          },
          status: 'pending',
          retries: 0,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }).catch(() => {});
      }
    }
    res.status(200).json({ status: 'completed' });
  } catch (error) {
    log('error', 'Video moderation worker failed', { storyId, error: error.message });
    await storyRef.update({
      moderationStatus: 'pending_manual_review',
      moderationNotes: `Analysis error: ${error.message}`,
      updatedAt: FieldValue.serverTimestamp(),
    }).catch(() => {});
    res.status(500).json({ error: error.message });
  }
});

// ----------------------------------------------------------------------
//  4. aggregateStoryStats – scheduled sharded counter merge
// ----------------------------------------------------------------------
exports.aggregateStoryStats = functions.pubsub
  .schedule('every 30 minutes')
  .onRun(async (_context) => {
    log('info', 'Starting story stats aggregation');
    const batchSize = STORY_SCORE_UPDATE_LIMIT;
    const storiesRef = db.collection('stories');
    const cursorRef = db.collection('system').doc('story_stats_cursor');
    const cursorSnap = await cursorRef.get();
    let lastStoryId = cursorSnap.exists ? cursorSnap.data().lastStoryId : null;
    let totalAggregated = 0;
    let hasMore = true;
    let safety = 0;

    while (hasMore && safety++ < 1000) {
      let q = storiesRef
        .where('expiresAt', '>', new Date())
        .where('isDeleted', '==', false)
        .orderBy('__name__')
        .limit(batchSize);
      if (lastStoryId) {
        const lastDoc = await storiesRef.doc(lastStoryId).get();
        if (lastDoc.exists) q = q.startAfter(lastDoc);
        else lastStoryId = null;
      }
      const snap = await q.get();
      if (snap.empty) break;

      const aggregated = await mapWithConcurrency(snap.docs, STORY_AGGREGATE_CONCURRENCY, async (doc) => {
        try {
          let totalViews = 0;
          // `recordVibeEngagement` (the live writer) claims one doc in
          // `views/{viewerId}`. `viewers` is the legacy fallback collection, and
          // `view_shards` is only written by the client fallback. Counting only
          // `viewers` returned 0 for every current Vibe and erased its real
          // `stats.views` on the next sweep.
          const [viewShardsSnap, viewsCountSnap, viewersCountSnap] = await Promise.all([
            doc.ref.collection('view_shards').limit(SHARD_COUNT_MAX).get(),
            doc.ref.collection('views').count().get().catch(() => null),
            doc.ref.collection('viewers').count().get().catch(() => null),
          ]);
          viewShardsSnap.forEach(s => totalViews += s.data().count || 0);
          const viewDocs = viewsCountSnap?.data?.()?.count;
          const legacyViewDocs = viewersCountSnap?.data?.()?.count;

          // Aggregate interaction counters (completions + forward/back taps)
          // from the analytics shards (spec §58 — client only ever writes
          // batched shards; the aggregator owns the story-doc stats).
          let completions = 0;
          let forwardTaps = 0;
          let backTaps = 0;
          let replies = 0;
          let comments = 0;
          const analyticsShardsSnap = await doc.ref.collection('analytics_shards').limit(SHARD_COUNT_MAX).get();
          analyticsShardsSnap.forEach((s) => {
            const d = s.data() || {};
            completions += d.completions || 0;
            forwardTaps += d.forwardTaps || 0;
            backTaps += d.backTaps || 0;
            replies += d.replies || 0;
            comments += d.comments || 0;
          });

          const existingStats = doc.data()?.stats || {};
          // Reconcile against the authoritative view docs when available so a
          // forged N370 view_shard cannot inflate views, but never let a missing
          // legacy collection erase a real count. Views are monotonic.
          const authoritativeViews = [viewDocs, legacyViewDocs]
            .filter((n) => typeof n === 'number' && Number.isFinite(n));
          const finalViews = Math.max(
            totalViews,
            Number(existingStats.views) || 0,
            ...authoritativeViews,
          );
          const finalCompletions = Math.max(completions, Number(existingStats.completions) || 0);
          const finalForwardTaps = Math.max(forwardTaps, Number(existingStats.forwardTaps) || 0);
          const finalBackTaps = Math.max(backTaps, Number(existingStats.backTaps) || 0);
          const finalReplies = Math.max(replies, Number(existingStats.replies) || 0);
          const finalComments = Math.max(comments, Number(existingStats.comments) || 0);

          // `reactToVibe` callable owns `stats.reactionBreakdown` atomically per user;
          // mirror that server-authoritative map rather than letting forged
          // client `reaction_shards` inflate `stats.reactions`.
          const mergedReactions =
            existingStats.reactionBreakdown && typeof existingStats.reactionBreakdown === 'object'
              ? { ...existingStats.reactionBreakdown }
              : (existingStats.reactions && typeof existingStats.reactions === 'object'
                  ? { ...existingStats.reactions }
                  : {});

          await doc.ref.update({
            'stats.views': finalViews,
            'stats.reactions': mergedReactions,
            'stats.completions': finalCompletions,
            'stats.forwardTaps': finalForwardTaps,
            'stats.backTaps': finalBackTaps,
            'stats.replies': finalReplies,
            'stats.comments': finalComments,
            'stats.completionRate': finalViews > 0 ? Math.min(1, finalCompletions / finalViews) : 0,
            updatedAt: FieldValue.serverTimestamp(),
          });
          return 1;
        } catch (err) {
          log('error', 'Failed to aggregate story', { storyId: doc.id, error: err.message });
          return 0;
        }
      });
      totalAggregated += aggregated.reduce((sum, value) => sum + value, 0);

      lastStoryId = snap.docs[snap.docs.length - 1].id;
      hasMore = snap.size === batchSize;
      // A completed sweep restarts from the top next run; otherwise the cursor
      // parks at the highest id and later stories never aggregate.
      if (!hasMore) lastStoryId = null;
    }

    await cursorRef.set({
      lastStoryId,
      updatedAt: Timestamp.fromDate(new Date()),
      totalProcessed: totalAggregated,
    }, { merge: true });

    log('info', 'Story stats aggregation completed', { aggregated: totalAggregated });
    return null;
  });

// ----------------------------------------------------------------------
//  5. cleanupExpiredStories – scheduled hard deletion (optimised)
// ----------------------------------------------------------------------
async function deleteSubcollection(subRef, pageSize = 500) {
  let last = null;
  for (;;) {
    let query = subRef.limit(pageSize);
    if (last) query = query.startAfter(last);
    const snap = await query.get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    await commitBatchWithRetry(batch);
    if (snap.size < pageSize) break;
    last = snap.docs[snap.docs.length - 1];
  }
}

exports.cleanupExpiredStories = functions.pubsub
  .schedule('every 60 minutes')
  .onRun(async (_context) => {
    log('info', 'Starting expired story cleanup');
    const now = new Date();
    const storiesRef = db.collection('stories');
    let lastDoc = null;
    let totalDeleted = 0;
    const MAX_LOOPS = 50;

    for (let loops = 0; loops < MAX_LOOPS; loops++) {
      let q = storiesRef
        .where('expiresAt', '<=', now)
        .where('isDeleted', '==', false)
        .orderBy('__name__')
        .limit(500);
      if (lastDoc) q = q.startAfter(lastDoc);
      const snap = await q.get();
      if (snap.empty) break;

      for (const doc of snap.docs) {
        const storyId = doc.id;
        const storyData = doc.data();

        // Delete subcollections in parallel (limited concurrency)
        await Promise.all([
          deleteSubcollection(doc.ref.collection('viewers')),
          deleteSubcollection(doc.ref.collection('view_shards')),
          deleteSubcollection(doc.ref.collection('reactions')),
          deleteSubcollection(doc.ref.collection('reaction_shards')),
          deleteSubcollection(doc.ref.collection('analytics_shards')),
          deleteSubcollection(doc.ref.collection('views')),
          deleteSubcollection(doc.ref.collection('gifts')),
          deleteSubcollection(doc.ref.collection('polls')),
          deleteSubcollection(doc.ref.collection('quizzes')),
          deleteSubcollection(doc.ref.collection('countdowns')),
          deleteSubcollection(doc.ref.collection('emoji_sliders')),
        ]);

        // Keep the media object when the story was archived at creation — the
        // archive (and the highlights built from it) still render that file.
        // Deleting it left every archived story with a broken image.
        let archived = false;
        try {
          const archiveSnap = await db.collection('archived_stories').doc(storyId).get();
          archived = archiveSnap.exists;
        } catch (err) {
          archived = false;
        }

        if (!archived && storyData.media?.path) {
          try { await bucket.file(storyData.media.path).delete(); } catch (err) {
            log('warn', 'Expired story media delete failed', { storyId, error: err.message });
          }
        }

        await deleteStoryFanoutEntries(storyId);
        await doc.ref.delete();
        totalDeleted++;
      }

      lastDoc = snap.docs[snap.docs.length - 1];
      if (snap.size < 500) break;
    }

    log('info', 'Expired story cleanup completed', { totalDeleted });
    return null;
  });

// Fan-out entries live at users/{followerId}/feeds/{storyId}. Deleting the
// story without them left a dead row in every follower's strip, so the feed
// kept paging over entries whose story no longer exists.
async function deleteStoryFanoutEntries(storyId) {
  if (!storyId) return;
  let safety = 0;
  while (safety++ < 20) {
    const snap = await db.collectionGroup('feeds')
      .where('storyId', '==', storyId)
      .limit(400)
      .get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    await commitBatchWithRetry(batch);
    if (snap.size < 400) break;
  }
}


// ----------------------------------------------------------------------
//  7. retryFailedFanoutTasks – retry recent failed tasks
// ----------------------------------------------------------------------
exports.retryFailedFanoutTasks = functions.pubsub
  .schedule('every 15 minutes')
  .onRun(async (_context) => {
    const cutoff = new Date(Date.now() - FAILED_TASK_RETRY_AGE_MS);
    const failedSnap = await db.collection('fanout_tasks')
      .where('status', '==', 'failed')
      .where('createdAt', '>=', Timestamp.fromDate(cutoff))
      .where('retries', '<', 3)
      .limit(10)
      .get();

    for (const doc of failedSnap.docs) {
      const data = doc.data();
      // Only story tasks (post tasks carry `postId` and are retried by
      // `feed.js#cleanupAndRetryFanoutTasks`). Without this guard the story
      // retrier would mark every failed POST task as "Missing required fields".
      if (!data.storyId) continue;
      await doc.ref.update({
        status: 'pending',
        retries: (data.retries || 0) + 1,
        updatedAt: FieldValue.serverTimestamp(),
      });
      const freshData = (await doc.ref.get()).data();
      await processFanoutTaskInternal(doc.ref, doc.id, freshData);
    }
    return null;
  });

// ----------------------------------------------------------------------
//  8. recoverStuckModerations – reset stories stuck in 'processing' state
// ----------------------------------------------------------------------
exports.recoverStuckModerations = functions.pubsub
  .schedule('every 15 minutes')
  .onRun(async (_context) => {
    const stuckTimeout = new Date(Date.now() - STUCK_TASK_TIMEOUT_MS);
    const stuckSnap = await db.collection('stories')
      .where('moderationStatus', '==', 'processing')
      .where('moderationStartedAt', '<', admin.firestore.Timestamp.fromDate(stuckTimeout))
      .limit(100)
      .get();

    if (!stuckSnap.empty) {
      const batch = db.batch();
      stuckSnap.forEach(doc => {
        batch.update(doc.ref, {
          moderationStatus: 'pending',
          moderationNotes: 'Automatically recovered from stuck moderation',
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
      await commitBatchWithRetry(batch);
      log('info', `Recovered ${stuckSnap.size} stuck story moderations`);
    }
    return null;
  });

// ----------------------------------------------------------------------
//  9. personalizeFeed – callable: blended public + followed stories
// ----------------------------------------------------------------------
exports.personalizeFeed = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  const pageSize = Math.min(50, Math.max(1, Number(data?.pageSize) || 20));
  const lastStoryId = data?.lastStoryId || null;
  const targetUserId = typeof data?.targetUserId === 'string' && data.targetUserId.trim()
    ? data.targetUserId.trim()
    : null;

  await checkRateLimit(userId, 'personalizeFeed', 30, 60000);

  const now = new Date();

  // Blocked, muted & restricted users (mutual block + outgoing mutes + creator restricts)
  const blockedIds = new Set();
  const blockers = new Set();
  const mutedIds = new Set();
  const restrictedBy = new Set();
  try {
    const [blocked, blockedMe, muted, restricted] = await Promise.all([
      readAllEdgeIds('blocks', 'blockerId', 'blockedId', userId),
      readAllEdgeIds('blocks', 'blockedId', 'blockerId', userId),
      readAllEdgeIds('mutes', 'muterId', 'mutedId', userId),
      readAllEdgeIds('restricts', 'restrictedId', 'restricterId', userId),
    ]);
    blocked.forEach((id) => blockedIds.add(id));
    blockedMe.forEach((id) => blockers.add(id));
    muted.forEach((id) => mutedIds.add(id));
    restricted.forEach((id) => restrictedBy.add(id));
  } catch (err) {
    // A personalized feed without the block/mute/restrict filter leaks hidden
    // creators. Propagate so the callable fails closed and the client retries.
    log('error', 'Failed to load moderation lists', { userId, error: err.message });
    throw err;
  }

  // Followed & mutual connection users (bounded)
  const followedUserIds = [];
  const followedSet = new Set();
  const mutualSet = new Set();
  try {
    const [followsSnap, followersSnap, pairSnap] = await Promise.all([
      db.collection('follows').where('followerId', '==', userId).select('followingId').limit(300).get(),
      db.collection('follows').where('followingId', '==', userId).select('followerId').limit(300).get(),
      db.collection('friend_pairs').where('participants', 'array-contains', userId).limit(300).get().catch(() => ({ docs: [] })),
    ]);
    const followerSet = new Set(followersSnap.docs.map((d) => d.data().followerId));
    followsSnap.docs.forEach((d) => {
      const targetId = d.data().followingId;
      if (!targetId) return;
      followedUserIds.push(targetId);
      followedSet.add(targetId);
      if (followerSet.has(targetId)) mutualSet.add(targetId);
    });
    pairSnap.docs.forEach((d) => {
      const parts = d.data()?.participants;
      if (!Array.isArray(parts)) return;
      parts.forEach((peerId) => {
        if (!peerId || peerId === userId) return;
        mutualSet.add(peerId);
        if (!followedSet.has(peerId)) {
          followedSet.add(peerId);
          followedUserIds.push(peerId);
        }
      });
    });
  } catch (err) {
    log('error', 'Failed to load follows', { userId, error: err.message });
  }

  const storiesRef = db.collection('stories');

  function toMillis(ts) {
    if (!ts) return 0;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
    const ms = new Date(ts).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }

  const authorPrivacyCache = new Map();
  const closeCircleCache = new Map();
  async function authorIsPrivate(authorId) {
    if (!authorId) return false;
    if (authorPrivacyCache.has(authorId)) return authorPrivacyCache.get(authorId);
    let isPrivate = false;
    try {
      const snap = await db.collection('users').doc(authorId).get();
      isPrivate = snap.exists && snap.data()?.isPrivate === true;
    } catch (err) {
      // Fail closed for a legacy public row whose author privacy is unknown.
      log('warn', 'Vibe author privacy read failed; withholding public row', { authorId, error: err.message });
      isPrivate = true;
    }
    authorPrivacyCache.set(authorId, isPrivate);
    return isPrivate;
  }

  async function isCloseCircleMember(ownerId) {
    if (!ownerId) return false;
    if (closeCircleCache.has(ownerId)) return closeCircleCache.get(ownerId);
    let member = false;
    try {
      const snap = await db.collection('users').doc(ownerId).collection('close_circle').doc(userId).get();
      member = snap.exists;
    } catch (err) {
      log('warn', 'Vibe close-circle read failed; withholding row', { ownerId, error: err.message });
      member = false;
    }
    closeCircleCache.set(ownerId, member);
    return member;
  }

  async function canViewerSeeStory(docData) {
    if (!docData || docData.isDeleted) return false;
    if (docData.status === 'expired' || docData.status === 'removed') return false;
    if (docData.moderationStatus === 'rejected' || docData.moderationStatus === 'removed') return false;
    if (docData.expiresAt) {
      const expMs = toMillis(docData.expiresAt);
      if (expMs > 0 && expMs <= now.getTime()) return false;
    }
    if (docData.userId === userId) return true;
    if (blockedIds.has(docData.userId) || blockers.has(docData.userId) || mutedIds.has(docData.userId) || restrictedBy.has(docData.userId)) {
      return false;
    }
    const vis = docData.visibility || 'public';
    if (vis === 'public') {
      // Legacy public rows may predate the write-time widening of a private
      // author's public Vibe to `followers`; discovery must still honour it.
      const privateAuthor = docData.authorIsPrivate === true
        || (docData.authorIsPrivate === undefined && await authorIsPrivate(docData.userId));
      if (privateAuthor) return followedSet.has(docData.userId);
      return true;
    }
    if (vis === 'followers') return followedSet.has(docData.userId);
    if (vis === 'connections') return mutualSet.has(docData.userId);
    if (vis === 'selected') {
      return Array.isArray(docData.selectedUserIds) && docData.selectedUserIds.includes(userId);
    }
    if (vis === 'close_circle') {
      return isCloseCircleMember(docData.userId);
    }
    return false;
  }

  async function fetchStories(query, fallbackQuery, limitCount) {
    let snap;
    try {
      snap = await query.limit(limitCount).get();
    } catch (err) {
      if (!fallbackQuery) throw err;
      log('warn', 'Ordered stories query failed; using unordered fallback', { error: err.message });
      snap = await fallbackQuery.limit(limitCount).get();
    }
    const docs = snap.docs.map((doc) => ({ id: doc.id, data: doc.data() }));
    // Legacy Vibes may predate `authorIsPrivate`; resolve every missing author
    // in one batched getAll instead of one sequential users read per row.
    const missingPrivacyAuthorIds = [...new Set(docs
      .filter(({ data }) => data?.visibility !== 'private'
        && data?.userId !== userId
        && data?.authorIsPrivate === undefined)
      .map(({ data }) => data.userId)
      .filter(Boolean))];
    if (missingPrivacyAuthorIds.length > 0) {
      try {
        const userSnaps = await db.getAll(...missingPrivacyAuthorIds.map((authorId) => db.collection('users').doc(authorId)));
        userSnaps.forEach((userSnap) => {
          if (!userSnap?.id) return;
          authorPrivacyCache.set(userSnap.id, userSnap.exists && userSnap.data()?.isPrivate === true);
        });
      } catch (err) {
        log('warn', 'Vibe author privacy batch read failed; resolving per row', { error: err.message });
      }
    }
    const closeCircleOwnerIds = [...new Set(docs
      .filter(({ data }) => data?.visibility === 'close_circle' && data?.userId !== userId)
      .map(({ data }) => data.userId)
      .filter(Boolean))];
    if (closeCircleOwnerIds.length > 0) {
      try {
        const memberSnaps = await db.getAll(...closeCircleOwnerIds.map((ownerId) =>
          db.collection('users').doc(ownerId).collection('close_circle').doc(userId)));
        memberSnaps.forEach((memberSnap, index) => {
          if (!memberSnap) return;
          const ownerId = closeCircleOwnerIds[index];
          if (ownerId) closeCircleCache.set(ownerId, memberSnap.exists === true);
        });
      } catch (err) {
        log('warn', 'Vibe close-circle batch read failed; resolving per row', { error: err.message });
      }
    }
    const result = [];
    for (const { id, data } of docs) {
      if (await canViewerSeeStory(data)) {
        result.push({ id, ...data });
      }
    }
    return result.sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
  }

  // Targeted profile/creator story pull (admits followers/connections/close_circle/selected when viewer is eligible)
  if (targetUserId) {
    const orderedTargetQ = storiesRef
      .where('userId', '==', targetUserId)
      .where('isDeleted', '==', false)
      .orderBy('createdAt', 'desc');
    const fallbackTargetQ = storiesRef
      .where('userId', '==', targetUserId)
      .where('isDeleted', '==', false);
    const targetStories = await fetchStories(orderedTargetQ, fallbackTargetQ, pageSize);
    return {
      success: true,
      feed: targetStories,
      hasMore: false,
      generatedAt: now.toISOString(),
    };
  }

  // Public stories (filter moderation/expiry in canViewerSeeStory to avoid inequality+orderBy failures and admit pending)
  const publicQuery = storiesRef
    .where('visibility', '==', 'public')
    .where('isDeleted', '==', false)
    .orderBy('createdAt', 'desc');
  const publicFallbackQuery = storiesRef
    .where('visibility', '==', 'public')
    .where('isDeleted', '==', false);
  const publicStories = await fetchStories(publicQuery, publicFallbackQuery, pageSize * 2);

  // Own active stories
  const ownQuery = storiesRef
    .where('userId', '==', userId)
    .where('isDeleted', '==', false)
    .orderBy('createdAt', 'desc');
  const ownFallbackQuery = storiesRef
    .where('userId', '==', userId)
    .where('isDeleted', '==', false);
  const ownStories = await fetchStories(ownQuery, ownFallbackQuery, 20);

  // Followed users (batched IN queries)
  let followedStories = [];
  if (followedUserIds.length > 0) {
    const batchSize = 30;
    const batches = [];
    for (let i = 0; i < followedUserIds.length; i += batchSize) {
      batches.push(followedUserIds.slice(i, i + batchSize));
    }
    const batchPromises = batches.map(chunk => {
      const q = storiesRef
        .where('userId', 'in', chunk)
        .where('isDeleted', '==', false)
        .orderBy('createdAt', 'desc');
      const fq = storiesRef
        .where('userId', 'in', chunk)
        .where('isDeleted', '==', false);
      return fetchStories(q, fq, pageSize * 2);
    });
    const results = await Promise.all(batchPromises);
    const seen = new Set();
    for (const arr of results) {
      for (const s of arr) {
        if (!seen.has(s.id)) {
          seen.add(s.id);
          followedStories.push(s);
        }
      }
    }
  }

  // Vibes explicitly shared with viewer via Selected Users (covers non-followed recipients)
  const selectedQuery = storiesRef
    .where('selectedUserIds', 'array-contains', userId)
    .where('isDeleted', '==', false)
    .orderBy('createdAt', 'desc');
  const selectedFallbackQuery = storiesRef
    .where('selectedUserIds', 'array-contains', userId)
    .where('isDeleted', '==', false);
  const selectedStories = await fetchStories(selectedQuery, selectedFallbackQuery, 20).catch(() => []);

  // Merge & score
  const merged = [];
  const seenIds = new Set();
  for (const s of [...ownStories, ...followedStories, ...selectedStories, ...publicStories]) {
    if (!seenIds.has(s.id)) {
      seenIds.add(s.id);
      merged.push(s);
    }
  }

  const scored = merged.map(s => {
    const stats = s.stats || {};
    const reactions = Object.values(stats.reactions || {}).reduce((a, b) => a + (Number(b) || 0), 0);
    const engagement = reactions * 2.5 + (stats.comments || 0) * 2.5
      + (stats.replies || 0) * 2 + (stats.shares || 0) * 4 + (stats.views || 0) * 0.2;
    const ageHours = (now.getTime() - toMillis(s.createdAt)) / 3600000;
    const decay = Math.exp(-ageHours / 12);
    const randomFactor = 0.95 + Math.random() * 0.1;
    return { ...s, _score: engagement * decay * randomFactor };
  });
  scored.sort((a,b) => b._score - a._score);

  let startIndex = 0;
  if (lastStoryId) {
    const idx = scored.findIndex(s => s.id === lastStoryId);
    if (idx !== -1) startIndex = idx + 1;
  }

  const feed = scored.slice(startIndex, startIndex + pageSize);
  return {
    success: true,
    feed,
    hasMore: (startIndex + pageSize) < scored.length,
    generatedAt: now.toISOString(),
  };
});

// ----------------------------------------------------------------------
//  10. publishVibe – authoritative server publish + idempotency + 24h expiry
// ----------------------------------------------------------------------
const ALLOWED_VIBE_TYPES = new Set(['image', 'video', 'text', 'audio', 'event']);
const ALLOWED_VIBE_AUDIENCES = new Set(['public', 'followers', 'connections', 'close_circle', 'selected', 'private']);

exports.publishVibe = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'publishVibe', 10, 60000);

  const payload = data && typeof data === 'object' ? data : {};
  const idempotencyKey = typeof payload.idempotencyKey === 'string'
    ? payload.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120)
    : '';
  const type = String(payload.type || '').toLowerCase();
  let visibility = String(payload.visibility || 'public').toLowerCase();

  if (!ALLOWED_VIBE_TYPES.has(type)) {
    throw new functions.https.HttpsError('invalid-argument', 'Unsupported Vibe type.');
  }
  if (!ALLOWED_VIBE_AUDIENCES.has(visibility)) {
    throw new functions.https.HttpsError('invalid-argument', 'Unsupported audience.');
  }

  const selectedUserIds = Array.isArray(payload.selectedUserIds)
    ? [...new Set(payload.selectedUserIds.map((id) => String(id || '').trim()).filter((id) => id && id !== uid))].slice(0, 100)
    : [];
  if (visibility === 'selected' && selectedUserIds.length === 0) {
    throw new functions.https.HttpsError('invalid-argument', 'Select at least one recipient.');
  }

  const content = typeof payload.content === 'string' ? payload.content.trim().slice(0, 500) : '';
  if (type === 'text' && !content) {
    throw new functions.https.HttpsError('invalid-argument', 'Text Vibe requires content.');
  }

  const requireSafeHttpUrl = (val, label) => {
    if (typeof val !== 'string' || !val.trim()) return null;
    try {
      const parsed = new URL(val.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('bad-scheme');
      }
      return parsed.href.slice(0, 500);
    } catch {
      throw new functions.https.HttpsError('invalid-argument', `${label} must use http or https.`);
    }
  };

  // A same-origin absolute path is a valid in-app destination. Protocol-relative
  // `//host` is not: it leaves the origin.
  const requireSafeLinkUrl = (val, label) => {
    if (typeof val !== 'string' || !val.trim()) return null;
    const trimmed = val.trim();
    if (/^\/(?!\/)/.test(trimmed)) return trimmed.slice(0, 500);
    return requireSafeHttpUrl(trimmed, label);
  };

  // Stickers are a client-authored array. A per-input composer bound is not a
  // server boundary, so rebuild each known sticker instead of persisting it.
  const sanitizeStoryStickers = (rawStickers) => {
    if (!Array.isArray(rawStickers)) return null;
    const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);
    const cleanPosition = (position) => ({
      x: Math.max(0, Math.min(1, Number(position?.x) || 0.5)),
      y: Math.max(0, Math.min(1, Number(position?.y) || 0.5)),
    });
    const cleanOptions = (options) =>
      (Array.isArray(options) ? options : [])
        .map((option) => cleanText(option, 80))
        .filter(Boolean)
        .slice(0, 4);

    const stickers = [];
    for (const sticker of rawStickers.slice(0, 10)) {
      if (!sticker || typeof sticker !== 'object') continue;
      const type = cleanText(sticker.type, 30);
      const data = sticker.data && typeof sticker.data === 'object' ? sticker.data : {};
      let cleanData = null;
      if (type === 'gif') {
        const url = requireSafeHttpUrl(data.url, 'GIF URL');
        if (url) cleanData = { url, title: cleanText(data.title, 80) };
      } else if (type === 'poll' || type === 'quiz') {
        const question = cleanText(data.question, 140);
        const options = cleanOptions(data.options);
        if (question && options.length >= 2) {
          // The answer key never travels in the public sticker payload.
          cleanData = { question, options };
        }
      } else if (type === 'emoji_slider') {
        const prompt = cleanText(data.prompt, 120);
        if (prompt) cleanData = { prompt, emoji: cleanText(data.emoji, 8) || '🔥' };
      } else if (type === 'question') {
        const prompt = cleanText(data.prompt, 140);
        if (prompt) cleanData = { prompt };
      } else if (type === 'mention') {
        const handle = cleanText(data.handle, 50).replace(/^@+/, '');
        if (handle) {
          cleanData = { handle };
          const userId = cleanText(data.userId, 128);
          if (userId) cleanData.userId = userId;
        }
      } else if (type === 'location') {
        const name = cleanText(data.name, 140);
        if (name) cleanData = { name };
      } else if (type === 'link') {
        const url = requireSafeLinkUrl(data.url, 'Sticker link URL');
        if (url) cleanData = { url };
      } else if (type === 'countdown') {
        const seconds = Math.round(Number(data.seconds) || 0);
        if (seconds > 0) {
          cleanData = {
            title: cleanText(data.title, 80) || 'Countdown',
            seconds: Math.max(1, Math.min(86400, seconds)),
          };
        }
      }
      if (cleanData) {
        stickers.push({ type, data: cleanData, position: cleanPosition(sticker.position) });
      }
    }
    return stickers.length ? stickers : null;
  };

  let media = null;
  if (['image', 'video', 'audio'].includes(type)) {
    const m = payload.media;
    if (!m || typeof m.url !== 'string' || !m.path || typeof m.path !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'Uploaded media reference is required.');
    }
    if (!m.path.startsWith(`stories/${uid}/`)) {
      throw new functions.https.HttpsError('permission-denied', 'Media path does not belong to creator.');
    }
    const safeMediaUrl = requireSafeHttpUrl(m.url, 'Media URL');
    if (!safeMediaUrl) {
      throw new functions.https.HttpsError('invalid-argument', 'Uploaded media URL is invalid.');
    }
    const safeCoverUrl = m.coverUrl ? requireSafeHttpUrl(String(m.coverUrl), 'Media cover URL') : null;
    media = {
      url: safeMediaUrl,
      path: m.path,
      size: Number(m.size) || 0,
      type: String(m.type || ''),
      name: String(m.name || '').slice(0, 180),
      ...(safeCoverUrl ? { coverUrl: safeCoverUrl, coverPath: String(m.coverPath || '') } : {}),
      ...(Number.isFinite(Number(m.duration)) ? { duration: Math.min(60, Math.max(1, Number(m.duration))) } : {}),
    };
  } else if (type === 'event' && payload.media && typeof payload.media.url === 'string' && typeof payload.media.path === 'string') {
    if (!payload.media.path.startsWith(`stories/${uid}/`)) {
      throw new functions.https.HttpsError('permission-denied', 'Media path does not belong to creator.');
    }
    const safeEventMediaUrl = requireSafeHttpUrl(payload.media.url, 'Event media URL');
    if (!safeEventMediaUrl) {
      throw new functions.https.HttpsError('invalid-argument', 'Event media URL is invalid.');
    }
    media = {
      url: safeEventMediaUrl,
      path: payload.media.path,
      size: Number(payload.media.size) || 0,
      type: String(payload.media.type || 'image/jpeg'),
      name: String(payload.media.name || '').slice(0, 180),
    };
  }

  let eventData = null;
  if (type === 'event') {
    const rawEv = payload.eventData && typeof payload.eventData === 'object' ? payload.eventData : {};
    const title = String(rawEv.title || content || '').trim().slice(0, 120);
    if (!title) {
      throw new functions.https.HttpsError('invalid-argument', 'Event Vibe requires a title.');
    }
    eventData = {
      title,
      startsAt: typeof rawEv.startsAt === 'string' ? rawEv.startsAt.trim().slice(0, 64) : null,
      location: typeof rawEv.location === 'string' ? rawEv.location.trim().slice(0, 140) : null,
      ctaText: typeof rawEv.ctaText === 'string' && rawEv.ctaText.trim() ? rawEv.ctaText.trim().slice(0, 40) : 'RSVP / Details',
      ctaUrl: typeof rawEv.ctaUrl === 'string' && rawEv.ctaUrl.trim() ? requireSafeLinkUrl(rawEv.ctaUrl, 'Event CTA URL') : null,
      description: typeof rawEv.description === 'string' ? rawEv.description.trim().slice(0, 300) : null,
    };
  }

  const requestedStoryId = typeof payload.storyId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(payload.storyId)
    ? payload.storyId
    : db.collection('stories').doc().id;

  // A client-supplied id may only name a story the caller already owns. The
  // callable writes with the Admin SDK (bypassing rules), so without this an
  // attacker who knew another creator's story id could overwrite that story.
  if (typeof payload.storyId === 'string') {
    const existingStory = await db.collection('stories').doc(requestedStoryId).get();
    if (existingStory.exists && existingStory.data()?.userId !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'That story id belongs to another account.');
    }
  }

  // Idempotency guard: avoid duplicate story docs when clients retry
  if (idempotencyKey) {
    const idemRef = db.collection('vibe_idempotency').doc(`${uid}_${idempotencyKey}`);
    const existingIdem = await idemRef.get();
    if (existingIdem.exists && existingIdem.data()?.storyId) {
      const existingStory = await db.collection('stories').doc(existingIdem.data().storyId).get();
      if (existingStory.exists) {
        return {
          success: true,
          deduped: true,
          storyId: existingStory.id,
          expiresAtMs: existingStory.data().expiresAt?.toMillis?.() || Date.now() + 24 * 3600000,
        };
      }
    }
  }

  // Respect user's autoArchive opt-in/opt-out setting and default Vibe interaction policies
  let shouldAutoArchive = true;
  let userVibeSettings = {};
  let authorIsPrivate = false;
  try {
    const userSnap = await db.collection('users').doc(uid).get();
    if (userSnap.exists) {
      const userData = userSnap.data() || {};
      userVibeSettings = userData?.settings?.vibes || {};
      authorIsPrivate = userData.isPrivate === true;
      if (userVibeSettings.autoArchive === false) {
        shouldAutoArchive = false;
      }
    }
  } catch (err) {
    log('warn', 'Could not read user vibe settings; using defaults', { uid, error: err.message });
  }

  // A private account's content is follower-only, even if the composer asked
  // for a public Vibe. Narrower audiences (selected/close circle/private) are
  // left alone; only the public default is widened.
  if (authorIsPrivate && visibility === 'public') visibility = 'followers';

  // A client-supplied id can also collide with an archived copy whose original
  // story was deleted; the auto-archive write below would overwrite it.
  if (shouldAutoArchive && typeof payload.storyId === 'string') {
    const existingArchive = await db.collection('archived_stories').doc(requestedStoryId).get();
    if (existingArchive.exists && existingArchive.data()?.userId !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'That archived story id belongs to another account.');
    }
  }

  const ALLOWED_POLICY = new Set(['everyone', 'followers', 'connections', 'close_circle', 'nobody']);
  const normalizePolicy = (raw, fallback, legacyFlag) => {
    if (legacyFlag === false) return 'nobody';
    if (typeof raw === 'string' && ALLOWED_POLICY.has(raw.toLowerCase())) {
      return raw.toLowerCase();
    }
    if (typeof fallback === 'string' && ALLOWED_POLICY.has(fallback.toLowerCase())) {
      return fallback.toLowerCase();
    }
    return 'everyone';
  };

  const whoCanReact = normalizePolicy(payload.whoCanReact, userVibeSettings.whoCanReact, payload.allowReactions);
  const whoCanReply = normalizePolicy(payload.whoCanReply, userVibeSettings.whoCanReply, payload.allowReplies);
  const whoCanShare = normalizePolicy(payload.whoCanShare, userVibeSettings.whoCanShare || 'followers', undefined);
  const whoCanSendGifts = normalizePolicy(payload.whoCanSendGifts, userVibeSettings.whoCanSendGifts, payload.allowGifts);

  const nowMs = Date.now();
  const expiresAtTs = Timestamp.fromMillis(nowMs + 24 * 3600000);
  const nowTs = FieldValue.serverTimestamp();
  const overlayText = Array.isArray(payload.textOverlays)
    ? payload.textOverlays.map((ov) => (ov && typeof ov.text === 'string' ? ov.text : '')).join(' ')
    : '';
  const combinedEntityText = `${content} ${overlayText}`.trim();
  const explicitHashtags = Array.isArray(payload.hashtags) ? payload.hashtags : [];
  const extractedTagMatches = combinedEntityText.match(/#([a-zA-Z0-9_]{1,50})/g) || [];
  const hashtags = [...new Set(
    [...explicitHashtags, ...extractedTagMatches]
      .map((t) => String(t || '').trim().replace(/^#+/, '').toLowerCase().replace(/[^a-z0-9_]/g, ''))
      .filter((t) => t.length > 0 && t.length <= 50)
  )]
    .slice(0, 30)
    .map((t) => `#${t}`);

  const explicitMentions = Array.isArray(payload.mentions) ? payload.mentions : [];
  const extractedMentionMatches =
    combinedEntityText.match(/(?:^|[\s([{"'.,!?;:\n\r])@([a-zA-Z0-9_][a-zA-Z0-9_.]*)/g) || [];
  const mentions = [...new Set(
    [...explicitMentions, ...extractedMentionMatches.map((m) => m.replace(/^.*@/, ''))]
      .map((m) => String(m || '').trim().replace(/^@+/, '').replace(/\.+$/, '').toLowerCase())
      .filter((m) => m.length >= 2 && m.length <= 30 && /^[a-z0-9_.]+$/.test(m))
  )].slice(0, 20);

  const durationNum = Number(payload.duration);
  const duration = Number.isFinite(durationNum) && durationNum > 0
    ? Math.min(60, Math.max(1, durationNum))
    : (type === 'video' || type === 'audio' ? 15 : type === 'event' ? 7 : 5);

  const storyDoc = {
    id: requestedStoryId,
    userId: uid,
    status: 'published',
    processingState: 'done',
    type,
    content,
    // Denormalised so discovery can gate a private author's public row without
    // a per-story users read.
    authorIsPrivate,
    hashtags,
    mentions,
    media,
    mediaEdits: payload.mediaEdits && typeof payload.mediaEdits === 'object' ? payload.mediaEdits : null,
    textOverlays: Array.isArray(payload.textOverlays) ? payload.textOverlays.slice(0, 10) : [],
    drawingPaths: Array.isArray(payload.drawingPaths) ? payload.drawingPaths.slice(0, 120) : [],
    textStyle: payload.textStyle && typeof payload.textStyle === 'object' ? payload.textStyle : null,
    duration,
    visibility,
    selectedUserIds,
    whoCanReact,
    whoCanReply,
    whoCanShare,
    whoCanSendGifts,
    allowReactions: whoCanReact !== 'nobody',
    allowReplies: whoCanReply !== 'nobody',
    allowGifts: whoCanSendGifts !== 'nobody',
    allowComments: payload.allowComments !== false,
    music: payload.music || null,
    location: payload.location || eventData?.location || null,
    taggedUsers: Array.isArray(payload.taggedUsers) ? payload.taggedUsers.slice(0, 20) : [],
    backgroundColor: typeof payload.backgroundColor === 'string' ? payload.backgroundColor : '#000000',
    textColor: typeof payload.textColor === 'string' ? payload.textColor : '#FFFFFF',
    font: typeof payload.font === 'string' ? payload.font : 'display',
    isSponsored: false,
    moderationStatus: 'pending',
    stickers: sanitizeStoryStickers(payload.stickers),
    collaborators: Array.isArray(payload.collaborators) ? payload.collaborators.slice(0, 10) : [],
    linkUrl: typeof payload.linkUrl === 'string' && payload.linkUrl.trim() ? requireSafeLinkUrl(payload.linkUrl, 'Link URL') : (eventData?.ctaUrl || null),
    ctaText: typeof payload.ctaText === 'string' ? payload.ctaText.slice(0, 40) : (eventData?.ctaText || null),
    ctaUrl: typeof payload.ctaUrl === 'string' && payload.ctaUrl.trim() ? requireSafeLinkUrl(payload.ctaUrl, 'CTA URL') : (eventData?.ctaUrl || null),
    eventData,
    templateId: typeof payload.templateId === 'string' ? payload.templateId : null,
    stats: {
      views: 0,
      uniqueViewers: 0,
      completions: 0,
      replays: 0,
      comments: 0,
      shares: 0,
      replies: 0,
      gifts: 0,
      giftCoins: 0,
      totalReactions: 0,
      reactionBreakdown: {},
      reactions: {},
    },
    createdAt: nowTs,
    publishedAt: nowTs,
    updatedAt: nowTs,
    expiresAt: expiresAtTs,
    isDeleted: false,
  };

  const batch = db.batch();
  const storyRef = db.collection('stories').doc(requestedStoryId);
  batch.set(storyRef, storyDoc);

  // Materialize interactive sticker subdocuments inside the same atomic batch
  const rawPoll = payload.pollData && typeof payload.pollData === 'object' ? payload.pollData : null;
  if (rawPoll && typeof rawPoll.question === 'string' && rawPoll.question.trim() && Array.isArray(rawPoll.options)) {
    const cleanOpts = rawPoll.options.map((o) => String(o || '').trim().slice(0, 80)).filter(Boolean).slice(0, 4);
    if (cleanOpts.length >= 2) {
      const pollId = typeof rawPoll.pollId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(rawPoll.pollId)
        ? rawPoll.pollId
        : storyRef.collection('polls').doc().id;
      batch.set(storyRef.collection('polls').doc(pollId), {
        question: rawPoll.question.trim().slice(0, 140),
        options: cleanOpts,
        votes: cleanOpts.map(() => 0),
        userVotes: [],
        userChoices: {},
        createdAt: nowTs,
      });
    }
  }

  const rawQuiz = payload.quizData && typeof payload.quizData === 'object' ? payload.quizData : null;
  if (rawQuiz && typeof rawQuiz.question === 'string' && rawQuiz.question.trim() && Array.isArray(rawQuiz.options)) {
    const cleanOpts = rawQuiz.options.map((o) => String(o || '').trim().slice(0, 80)).filter(Boolean).slice(0, 4);
    if (cleanOpts.length >= 2) {
      const quizId = typeof rawQuiz.quizId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(rawQuiz.quizId)
        ? rawQuiz.quizId
        : storyRef.collection('quizzes').doc().id;
      const correctOption = Math.max(0, Math.min(cleanOpts.length - 1, Math.trunc(Number(rawQuiz.correctOption) || 0)));
      batch.set(storyRef.collection('quizzes').doc(quizId), {
        question: rawQuiz.question.trim().slice(0, 140),
        options: cleanOpts,
        answers: {},
        userAnswers: {},
        coinReward: 0,
        createdAt: nowTs,
      });
      batch.set(db.collection('quiz_answer_keys').doc(`${storyRef.id}_${quizId}`), {
        storyId: storyRef.id,
        quizId,
        correctOption,
        ownerId: storyRef.id ? payload.userId || null : null,
        createdAt: nowTs,
      });
    }
  }

  const rawSlider = payload.emojiSliderData && typeof payload.emojiSliderData === 'object' ? payload.emojiSliderData : null;
  if (rawSlider && typeof rawSlider.prompt === 'string' && rawSlider.prompt.trim()) {
    const sliderId = typeof rawSlider.sliderId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(rawSlider.sliderId)
      ? rawSlider.sliderId
      : storyRef.collection('emoji_sliders').doc().id;
    batch.set(storyRef.collection('emoji_sliders').doc(sliderId), {
      prompt: rawSlider.prompt.trim().slice(0, 120),
      emoji: typeof rawSlider.emoji === 'string' && rawSlider.emoji.trim() ? rawSlider.emoji.trim().slice(0, 8) : '🔥',
      sum: 0,
      count: 0,
      average: 0,
      userVotes: [],
      createdAt: nowTs,
    });
  }

  const rawCountdown = payload.countdownData && typeof payload.countdownData === 'object' ? payload.countdownData : null;
  if (rawCountdown && Number(rawCountdown.seconds) > 0) {
    const countdownId = typeof rawCountdown.countdownId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(rawCountdown.countdownId)
      ? rawCountdown.countdownId
      : storyRef.collection('countdowns').doc().id;
    const secs = Math.max(1, Math.min(86400, Math.round(Number(rawCountdown.seconds))));
    batch.set(storyRef.collection('countdowns').doc(countdownId), {
      title: typeof rawCountdown.title === 'string' && rawCountdown.title.trim() ? rawCountdown.title.trim().slice(0, 80) : 'Countdown',
      seconds: secs,
      endsAt: Number.isFinite(Number(rawCountdown.endsAt)) ? Number(rawCountdown.endsAt) : nowMs + secs * 1000,
      createdAt: nowTs,
    });
  }

  if (idempotencyKey) {
    batch.set(db.collection('vibe_idempotency').doc(`${uid}_${idempotencyKey}`), {
      userId: uid,
      storyId: requestedStoryId,
      createdAt: nowTs,
      expireAt: Timestamp.fromMillis(nowMs + 7 * 24 * 3600000),
    });
  }

  if (shouldAutoArchive) {
    batch.set(db.collection('archived_stories').doc(requestedStoryId), {
      ...storyDoc,
      originalStoryId: requestedStoryId,
      archivedAt: nowTs,
      userId: uid,
    });
  }

  if (visibility !== 'private') {
    const fanoutSnapshot = {
      id: requestedStoryId,
      userId: uid,
      type,
      visibility,
      createdAt: Timestamp.fromMillis(nowMs),
      expiresAt: expiresAtTs,
    };
    batch.set(db.collection('fanout_tasks').doc(`story_${requestedStoryId}`), {
      storyId: requestedStoryId,
      ownerId: uid,
      snapshot: fanoutSnapshot,
      status: 'pending',
      retries: 0,
      createdAt: nowTs,
      updatedAt: nowTs,
    });
  }

  await batch.commit();
  log('info', 'Authoritative Vibe published', { storyId: requestedStoryId, uid, visibility, shouldAutoArchive });

  // XP/achievement progression is a secondary concern: the `stories/{id}`
  // onWrite trigger re-derives it from the persisted document and `awardXp` is
  // idempotent by source. Waiting up to 2.5s here made every Vibe publish feel
  // slow, so the callable returns as soon as the authoritative batch commits.
  awardXpSafe(uid, 'story_created', { source: requestedStoryId }).catch((err) => {
    log('warn', 'Vibe XP award deferred to trigger', { storyId: requestedStoryId, error: err.message });
  });

  return {
    success: true,
    storyId: requestedStoryId,
    archived: shouldAutoArchive,
    stickersMaterialized: true,
    expiresAtMs: expiresAtTs.toMillis(),
  };
});

// ----------------------------------------------------------------------
//  11. deleteVibe – authoritative creator delete & feed/media cleanup
// ----------------------------------------------------------------------
exports.deleteVibe = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  const storyId = typeof data?.storyId === 'string' ? data.storyId.trim() : '';
  if (!storyId) {
    throw new functions.https.HttpsError('invalid-argument', 'storyId is required.');
  }

  const storyRef = db.collection('stories').doc(storyId);
  const snap = await storyRef.get();
  if (!snap.exists) {
    throw new functions.https.HttpsError('not-found', 'Vibe not found.');
  }
  const story = snap.data();
  if (story.userId !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'You can only delete your own Vibes.');
  }

  await storyRef.update({
    isDeleted: true,
    status: 'removed',
    deletedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  await deleteStoryFanoutEntries(storyId);

  // Delete media only if NOT preserved inside creator's archive
  const archiveSnap = await db.collection('archived_stories').doc(storyId).get().catch(() => null);
  const keepArchived = Boolean(archiveSnap && archiveSnap.exists);
  if (!keepArchived && story.media?.path) {
    await bucket.file(story.media.path).delete().catch((err) => {
      log('warn', 'Failed deleting deleted Vibe media', { storyId, path: story.media.path, error: err.message });
    });
  }

  log('info', 'Authoritative Vibe deleted', { storyId, uid, keepArchived });
  return { success: true, storyId, keptInArchive: keepArchived };
});

// ----------------------------------------------------------------------
//  12. cleanupAbandonedVibeMedia – remove orphan uploads >26h old
// ----------------------------------------------------------------------
exports.cleanupAbandonedVibeMedia = functions.pubsub
  .schedule('every 24 hours')
  .onRun(async () => {
    const cutoffMs = Date.now() - 26 * 60 * 60 * 1000;
    let cleaned = 0;
    try {
      const [files] = await bucket.getFiles({ prefix: 'stories/', maxResults: 200 });
      for (const file of files) {
        const createdMs = file.metadata?.timeCreated ? Date.parse(file.metadata.timeCreated) : 0;
        if (!createdMs || createdMs > cutoffMs) continue;
        const [activeSnap, archiveSnap] = await Promise.all([
          db.collection('stories').where('media.path', '==', file.name).limit(1).get(),
          db.collection('archived_stories').where('media.path', '==', file.name).limit(1).get(),
        ]);
        if (activeSnap.empty && archiveSnap.empty) {
          await file.delete().catch((err) => {
            log('warn', 'Orphan vibe media delete skipped', { path: file.name, error: err.message });
          });
          cleaned++;
        }
      }
    } catch (err) {
      log('warn', 'Abandoned Vibe media scan failed', { error: err.message });
    }
    log('info', 'Abandoned Vibe media cleanup finished', { cleaned });
    return null;
  });

// ----------------------------------------------------------------------
//  10. onStoryReactionCreate – rate limit reactions
// ----------------------------------------------------------------------
exports.onStoryReactionCreate = functions.firestore
  .document('stories/{storyId}/reactions/{userId}')
  .onCreate(async (snap, context) => {
    const userId = context.params.userId;
    try {
      await checkRateLimit(userId, 'story_reaction', 30, 60000);
    } catch (err) {
      log('warn', 'Reaction rate limit exceeded', { userId });
      await snap.ref.delete(); // rollback
    }
  });

// ----------------------------------------------------------------------
//  11. generateCaptionForImage – callable: AI caption for an image story
//
//  storyService calls this (STORY_CONFIG.AI_CAPTION.CLOUD_FUNCTION) before
//  publishing an image story with no text. The caller supplies either an
//  `imageUrl` (as today) or a ready-made `mediaDescription`. The image URL is
//  never fetched server-side (SSRF surface); the caption is produced from the
//  caller's own description or draft text via the AI gateway, and is scoped to
//  the authenticated uid like every other AI write.
// ----------------------------------------------------------------------
exports.generateCaptionForImage = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);

  const description = typeof data?.mediaDescription === 'string'
    ? data.mediaDescription.slice(0, 500)
    : '';
  const draft = typeof data?.content === 'string' ? data.content.slice(0, 500) : '';
  // `imageUrl` is accepted for call-site compatibility but is not dereferenced.
  const hasImageReference = typeof data?.imageUrl === 'string' && data.imageUrl.length > 0;

  if (!description && !draft && !hasImageReference) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Provide a mediaDescription, draft content, or imageUrl.'
    );
  }

  await checkRateLimit(userId, 'generateCaptionForImage', 20, 60000);

  const apiKey = process.env.AI_OPENAI_API_KEY;
  if (!apiKey) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'AI captioning is not configured. Contact support.'
    );
  }

  const prompt = [
    'Write one short, vivid caption for an image story (max 140 characters).',
    draft ? `Draft/topic: ${draft}` : '',
    description ? `Image description: ${description}` : '',
    !description && !draft ? 'No description was provided; write a neutral, inviting caption.' : '',
    'Return only the caption text, no quotes, no hashtags.',
  ].filter(Boolean).join('\n');

  const model = process.env.AI_MODEL || 'gpt-4o-mini';
  let res;
  try {
    res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: 'You write concise, engaging social captions.' },
          { role: 'user', content: prompt },
        ],
        temperature: 0.8,
        max_tokens: 120,
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new functions.https.HttpsError('unavailable', `AI provider unreachable: ${err.message}`);
  }

  if (!res.ok) {
    throw new functions.https.HttpsError('internal', `AI provider error (${res.status})`);
  }

  const json = await res.json();
  const caption = json?.choices?.[0]?.message?.content?.trim();
  if (!caption) {
    throw new functions.https.HttpsError('internal', 'AI provider returned no caption.');
  }

  log('info', 'Story caption generated', { userId, model });
  return { success: true, caption };
});

// ----------------------------------------------------------------------
//  ARVDOUL VIBES — PART 2 AUTHORITATIVE HELPERS & CALLABLES
// ----------------------------------------------------------------------
const VIBE_REACTION_KEYS = new Set(['like', 'love', 'laugh', 'celebrate', 'wow', 'support', 'sad']);
const VIBE_REACTION_LABELS = {
  like: 'Like',
  love: 'Love',
  laugh: 'Laugh',
  celebrate: 'Celebrate',
  wow: 'Wow',
  support: 'Support',
  sad: 'Sad',
};
const VIBE_LEGACY_REACTION_MAP = {
  '👍': 'like',
  '❤️': 'love',
  '❤': 'love',
  '♥️': 'love',
  '😂': 'laugh',
  '👏': 'celebrate',
  '🔥': 'celebrate',
  '😮': 'wow',
  '💎': 'support',
  '🙌': 'support',
  '😢': 'sad',
};
const VIBE_MILESTONES = [25, 100, 500, 1000];

function normalizeVibeReactionKey(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  const lower = trimmed.toLowerCase();
  if (VIBE_REACTION_KEYS.has(lower)) return lower;
  return VIBE_LEGACY_REACTION_MAP[trimmed] || null;
}

function stripVibeText(value, maxLen = 500) {
  if (typeof value !== 'string') return '';
  return value.replace(/<[^>]*>/g, '').trim().slice(0, maxLen);
}

async function isMutualBlockedOrRestricted(uidA, uidB) {
  if (!uidA || !uidB || uidA === uidB) return false;
  // Actor-field queries: legacy edges can carry an arbitrary document id
  // (N842), and a missed edge would leak a Vibe to a blocked viewer.
  const [b1, b2, r1, r2] = await Promise.all([
    db.collection('blocks').where('blockerId', '==', uidA).where('blockedId', '==', uidB).limit(1).get(),
    db.collection('blocks').where('blockerId', '==', uidB).where('blockedId', '==', uidA).limit(1).get(),
    db.collection('restricts').where('restricterId', '==', uidA).where('restrictedId', '==', uidB).limit(1).get(),
    db.collection('restricts').where('restricterId', '==', uidB).where('restrictedId', '==', uidA).limit(1).get(),
  ]);
  return !b1.empty || !b2.empty || !r1.empty || !r2.empty;
}

async function isMutualBlockedOnly(uidA, uidB) {
  if (!uidA || !uidB || uidA === uidB) return false;
  const [b1, b2] = await Promise.all([
    db.collection('blocks').where('blockerId', '==', uidA).where('blockedId', '==', uidB).limit(1).get(),
    db.collection('blocks').where('blockerId', '==', uidB).where('blockedId', '==', uidA).limit(1).get(),
  ]);
  return !b1.empty || !b2.empty;
}

async function hasFollowEdge(followerId, followingId) {
  if (!followerId || !followingId) return false;
  const snap = await db.collection('follows')
    .where('followerId', '==', followerId)
    .where('followingId', '==', followingId)
    .limit(1)
    .get();
  return !snap.empty;
}

async function satisfiesVibeScope(ownerId, viewerId, scope, storyData = {}) {
  if (!ownerId || !viewerId) return false;
  if (ownerId === viewerId) return true;
  const s = String(scope || 'everyone').toLowerCase();
  if (s === 'nobody' || s === 'private') return false;
  if (s === 'everyone' || s === 'public') return true;
  if (s === 'selected') {
    return Array.isArray(storyData.selectedUserIds) && storyData.selectedUserIds.includes(viewerId);
  }
  if (s === 'followers') {
    return hasFollowEdge(viewerId, ownerId);
  }
  if (s === 'connections') {
    const pairId = viewerId < ownerId ? `${viewerId}_${ownerId}` : `${ownerId}_${viewerId}`;
    const [f1, f2, pairSnap] = await Promise.all([
      hasFollowEdge(viewerId, ownerId),
      hasFollowEdge(ownerId, viewerId),
      db.doc(`friend_pairs/${pairId}`).get(),
    ]);
    return (f1 && f2) || pairSnap.exists;
  }
  if (s === 'close_circle') {
    const cc = await db.doc(`users/${ownerId}/close_circle/${viewerId}`).get();
    return cc.exists;
  }
  return false;
}

async function resolveVibeForViewer(storyId, viewerId) {
  if (!storyId || typeof storyId !== 'string') {
    return { ok: false, reason: 'not_found' };
  }
  const ref = db.collection('stories').doc(storyId);
  const snap = await ref.get();
  if (!snap.exists) return { ok: false, reason: 'not_found' };
  const story = { id: snap.id, ...snap.data() };
  if (story.isDeleted || story.status === 'removed' || story.moderationStatus === 'rejected') {
    return { ok: false, reason: 'removed', story, ref };
  }
  const expiresMs = story.expiresAt?.toMillis?.() || 0;
  if (story.userId !== viewerId && (story.status === 'expired' || (expiresMs && expiresMs <= Date.now()))) {
    return { ok: false, reason: 'expired', story, ref };
  }
  if (await isMutualBlockedOrRestricted(viewerId, story.userId)) {
    return { ok: false, reason: 'blocked', story, ref };
  }
  const visible = await satisfiesVibeScope(story.userId, viewerId, story.visibility || 'public', story);
  if (!visible) {
    return { ok: false, reason: 'unauthorized', story, ref };
  }
  // Legacy public Vibes written before private accounts forced follower-only
  // audiences must not stay world-readable.
  if ((story.visibility || 'public') === 'public' && story.userId !== viewerId) {
    const ownerSnap = await db.collection('users').doc(story.userId).get().catch(() => null);
    if (ownerSnap?.data()?.isPrivate === true && !(await hasFollowEdge(viewerId, story.userId))) {
      return { ok: false, reason: 'unauthorized', story, ref };
    }
  }
  return { ok: true, story, ref };
}

async function notifyVibeEventSafely({
  recipientId,
  senderId,
  senderName = null,
  type,
  title,
  message,
  privateMessage = null,
  metadata = {},
  dedupKey = null,
  storyVisibility = 'public',
}) {
  if (!recipientId) return { skipped: true, reason: 'no_recipient' };
  if (senderId && recipientId === senderId) return { skipped: true, reason: 'self' };

  if (senderId && await isMutualBlockedOnly(recipientId, senderId)) {
    return { skipped: true, reason: 'blocked' };
  }

  if (dedupKey) {
    const cleanKey = dedupKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 140);
    const dedupRef = db.collection('vibe_idempotency').doc(`notif_${cleanKey}`);
    try {
      // `create` is atomic: a read-then-set let two concurrent events both pass
      // the check and deliver duplicate notifications.
      await dedupRef.create({
        recipientId,
        type,
        createdAt: FieldValue.serverTimestamp(),
        expireAt: Timestamp.fromMillis(Date.now() + 24 * 3600000),
      });
    } catch (err) {
      if (err?.code === 6 || String(err?.message || '').includes('ALREADY_EXISTS')) {
        return { skipped: true, reason: 'duplicate' };
      }
      throw err;
    }
  }

  const [userSnap, settingsSnap] = await Promise.all([
    db.collection('users').doc(recipientId).get().catch(() => null),
    db.collection('user_settings').doc(recipientId).get().catch(() => null),
  ]);
  const userData = userSnap?.exists ? userSnap.data() : {};
  const settingsData = settingsSnap?.exists ? settingsSnap.data() : {};
  const vibePrefs = userData?.settings?.vibes || {};

  if (type === 'gift_received' && vibePrefs.giftNotifications === false) {
    return { skipped: true, reason: 'gift_notifications_disabled' };
  }
  if (type !== 'gift_received' && vibePrefs.vibeNotifications === false) {
    return { skipped: true, reason: 'vibe_notifications_disabled' };
  }

  const pushEnabled = settingsData?.notifications?.push !== false && userData?.settings?.notifications?.push !== false;
  const isRestrictedAudience = storyVisibility === 'close_circle' || storyVisibility === 'selected' || storyVisibility === 'private';
  const safeBody = (isRestrictedAudience && privateMessage) ? privateMessage : message;

  await writeNotification(recipientId, {
    type,
    title,
    message: safeBody,
    senderId: senderId || null,
    senderName: senderName || null,
    metadata,
  });

  if (pushEnabled) {
    enqueuePush(recipientId, {
      title,
      body: isRestrictedAudience ? 'New Vibe activity' : safeBody,
      type,
      data: metadata,
    }).catch((err) => log('warn', 'Vibe push enqueue failed', { recipientId, type, error: err.message }));
  }

  return { sent: true };
}

// One canonical message collection for every conversation (N634): a Firestore
// composite index is bound to a collection id, so month-sharded names could
// never be indexed and every supergroup read failed once the month rolled over.
function getConversationShardPath(conversationId) {
  return `conversations/${conversationId}/messages`;
}

function buildVibePreviewPayload(story) {
  const thumb = story.media?.coverUrl || (story.type === 'image' ? story.media?.url : null) || story.media?.thumbnailUrl || null;
  return {
    type: 'vibe',
    vibeId: story.id,
    storyId: story.id,
    creatorId: story.userId,
    mediaType: story.type || 'image',
    previewUrl: thumb,
    caption: stripVibeText(story.content || '', 120),
    backgroundColor: story.backgroundColor || null,
    expiresAtMs: story.expiresAt?.toMillis?.() || null,
  };
}

// ----------------------------------------------------------------------
//  13. reactToVibe – curated semantic reactions (max 1 per user per Vibe)
// ----------------------------------------------------------------------
exports.reactToVibe = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'reactToVibe', 40, 60000);

  const vibeId = typeof data?.vibeId === 'string' ? data.vibeId.trim() : (typeof data?.storyId === 'string' ? data.storyId.trim() : '');
  const rawReaction = data?.reaction;
  const isRemoval = rawReaction === null || rawReaction === '' || rawReaction === 'remove';
  const reactionKey = isRemoval ? null : normalizeVibeReactionKey(rawReaction);

  if (!vibeId) {
    throw new functions.https.HttpsError('invalid-argument', 'vibeId is required.');
  }
  if (!isRemoval && !reactionKey) {
    throw new functions.https.HttpsError('invalid-argument', 'Unsupported Vibe reaction.');
  }

  const access = await resolveVibeForViewer(vibeId, uid);
  if (!access.ok) {
    throw new functions.https.HttpsError(
      access.reason === 'not_found' ? 'not-found' : 'permission-denied',
      'This Vibe is no longer available.'
    );
  }
  const reactPolicy = access.story.whoCanReact || (access.story.allowReactions === false ? 'nobody' : 'everyone');
  if (access.story.userId !== uid && !(await satisfiesVibeScope(access.story.userId, uid, reactPolicy, access.story))) {
    throw new functions.https.HttpsError('permission-denied', 'Reactions are restricted on this Vibe.');
  }

  const reactorSnap = await db.collection('users').doc(uid).get().catch(() => null);
  const reactorData = reactorSnap?.exists ? reactorSnap.data() : {};
  const reactorName = reactorData.displayName || reactorData.username || `user ${uid.slice(0, 6)}`;
  const reactorAvatar = reactorData.photoURL || null;

  const storyRef = db.collection('stories').doc(vibeId);
  const reactionRef = storyRef.collection('reactions').doc(uid);

  const txResult = await db.runTransaction(async (t) => {
    const [storySnap, existingReactionSnap] = await Promise.all([t.get(storyRef), t.get(reactionRef)]);
    if (!storySnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Vibe not found.');
    }
    const s = storySnap.data() || {};
    if (s.isDeleted || s.status === 'removed' || s.moderationStatus === 'rejected') {
      throw new functions.https.HttpsError('failed-precondition', 'This Vibe is no longer active.');
    }

    const prevKey = existingReactionSnap.exists
      ? normalizeVibeReactionKey(existingReactionSnap.data()?.reaction || existingReactionSnap.data()?.reactionType)
      : null;

    const currentBreakdown = {};
    const rawMap = s.stats?.reactionBreakdown || s.stats?.reactions || {};
    for (const [k, count] of Object.entries(rawMap)) {
      const normalized = normalizeVibeReactionKey(k);
      if (normalized) {
        currentBreakdown[normalized] = (currentBreakdown[normalized] || 0) + Math.max(0, Number(count) || 0);
      }
    }

    let nextKey = reactionKey;
    if (isRemoval || prevKey === reactionKey) {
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

    if (nextKey === null) {
      if (existingReactionSnap.exists) {
        t.delete(reactionRef);
      }
    } else {
      t.set(reactionRef, {
        userId: uid,
        storyId: vibeId,
        targetType: 'vibe',
        reaction: nextKey,
        reactionType: nextKey,
        reactorName,
        reactorAvatar,
        createdAt: existingReactionSnap.exists ? (existingReactionSnap.data().createdAt || FieldValue.serverTimestamp()) : FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    t.update(storyRef, {
      'stats.reactionBreakdown': currentBreakdown,
      'stats.reactions': currentBreakdown,
      'stats.totalReactions': totalReactions,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return {
      userReaction: nextKey,
      reactionBreakdown: currentBreakdown,
      totalReactions,
      isNewOrUpdated: Boolean(nextKey && nextKey !== prevKey),
      creatorId: s.userId,
      visibility: s.visibility || 'public',
    };
  });

  if (txResult.isNewOrUpdated && txResult.creatorId && txResult.creatorId !== uid) {
    const label = VIBE_REACTION_LABELS[txResult.userReaction] || txResult.userReaction;
    await notifyVibeEventSafely({
      recipientId: txResult.creatorId,
      senderId: uid,
      senderName: reactorName,
      type: 'vibe_reaction',
      title: 'New Vibe reaction',
      message: `${reactorName} reacted (${label}) to your Vibe.`,
      privateMessage: 'Someone reacted to your Vibe.',
      metadata: {
        vibeId,
        storyId: vibeId,
        reaction: txResult.userReaction,
        actionUrl: `/stories?vibeId=${vibeId}`,
      },
      dedupKey: `react_${vibeId}_${uid}_${txResult.userReaction}`,
      storyVisibility: txResult.visibility,
    }).catch((e) => log('warn', 'vibe_reaction notification failed', { vibeId, error: e.message }));

    await awardXpSafe(uid, 'vibe_reaction_sent', { source: vibeId });
    try {
      const { evaluateAchievementsForUser } = require('./levelSystem');
      await evaluateAchievementsForUser(uid);
    } catch (_) {
      /* best-effort post-reaction achievements */
    }
  }

  return {
    success: true,
    vibeId,
    userReaction: txResult.userReaction,
    reactionBreakdown: txResult.reactionBreakdown,
    totalReactions: txResult.totalReactions,
  };
});

// ----------------------------------------------------------------------
//  14. replyToVibe – send a direct reply referencing the Vibe into 1:1 chat
// ----------------------------------------------------------------------
exports.replyToVibe = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
  const uid = getUserIdFromContext(context);
  try {
    await checkRateLimit(uid, 'replyToVibe', 20, 60000);
  } catch (rlErr) {
    if (rlErr instanceof functions.https.HttpsError && rlErr.code === 'resource-exhausted') {
      throw rlErr;
    }
    log('warn', 'replyToVibe checkRateLimit non-fatal failure', { error: rlErr?.message });
  }

  const vibeId = typeof data?.vibeId === 'string' ? data.vibeId.trim() : (typeof data?.storyId === 'string' ? data.storyId.trim() : '');
  const cleanText = stripVibeText(data?.text ?? data?.reply ?? '', 500);
  if (!vibeId || !cleanText) {
    throw new functions.https.HttpsError('invalid-argument', 'vibeId and non-empty reply text are required.');
  }

  const access = await resolveVibeForViewer(vibeId, uid);
  if (!access.ok) {
    throw new functions.https.HttpsError(
      access.reason === 'not_found' ? 'not-found' : 'permission-denied',
      'This Vibe is no longer available.'
    );
  }
  const story = access.story;
  if (story.userId === uid) {
    throw new functions.https.HttpsError('invalid-argument', 'You cannot reply to your own Vibe.');
  }

  const replyPolicy = story.whoCanReply || (story.allowReplies === false ? 'nobody' : 'everyone');
  if (!(await satisfiesVibeScope(story.userId, uid, replyPolicy, story))) {
    throw new functions.https.HttpsError('permission-denied', 'Replies are restricted on this Vibe.');
  }
  // A Vibe reply lands in a direct conversation, so the recipient's DM policy
  // applies too. Admin SDK writes bypass the `conversations` rules.
  if (!(await canSendDirectMessage(uid, story.userId))) {
    throw new functions.https.HttpsError('permission-denied', 'This creator does not accept direct messages.');
  }

  const senderSnap = await db.collection('users').doc(uid).get().catch(() => null);
  const senderData = senderSnap?.exists ? senderSnap.data() : {};
  const senderName = senderData.displayName || senderData.username || `user ${uid.slice(0, 6)}`;
  const senderPhoto = senderData.photoURL || null;

  const participants = [uid, story.userId].sort();
  const conversationId = `direct_${participants.join('_')}`;
  const messageId = uuidv4();
  const convRef = db.collection('conversations').doc(conversationId);
  const msgRef = db.collection(getConversationShardPath(conversationId, { type: 'direct' })).doc(messageId);
  const lastMsgRef = db.collection('last_messages').doc(conversationId);
  const replyLogRef = db.collection('story_replies').doc(messageId);
  const storyRef = db.collection('stories').doc(vibeId);

  const attachment = buildVibePreviewPayload(story);
  const nowTs = FieldValue.serverTimestamp();
  const ttlExpiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

  const txResult = await db.runTransaction(async (t) => {
    const [convSnap, storySnap] = await Promise.all([t.get(convRef), t.get(storyRef)]);
    if (!storySnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Vibe not found.');
    }
    const freshStory = storySnap.data() || {};
    if (freshStory.isDeleted || freshStory.status === 'removed' || freshStory.allowReplies === false || freshStory.whoCanReply === 'nobody') {
      throw new functions.https.HttpsError('failed-precondition', 'Replies are unavailable for this Vibe.');
    }

    if (!convSnap.exists) {
      t.set(convRef, {
        id: conversationId,
        type: 'direct',
        participants,
        participantCount: 2,
        createdBy: uid,
        createdAt: nowTs,
        updatedAt: nowTs,
        lastActivity: nowTs,
        isActive: true,
        isDeleted: false,
        lastRead: { [participants[0]]: null, [participants[1]]: null },
        mutedBy: [],
        silencedBy: [],
        pinnedBy: [],
        archivedBy: [],
        hiddenFor: [],
      });
    } else {
      t.update(convRef, {
        lastActivity: nowTs,
        updatedAt: nowTs,
        isActive: true,
        isDeleted: false,
        hiddenFor: FieldValue.arrayRemove(uid, story.userId),
      });
    }

    t.set(msgRef, {
      id: messageId,
      conversationId,
      senderId: uid,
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
        creatorId: story.userId,
        previewText: stripVibeText(story.content || '', 120),
      },
      mentions: [],
      threadId: null,
      threadDepth: 0,
      reactions: {},
      isEdited: false,
      isDeleted: false,
      deletedFor: [],
      readBy: [uid],
      deliveredTo: [],
      createdAt: nowTs,
      updatedAt: nowTs,
      ttlExpiresAt,
    });

    t.set(lastMsgRef, {
      messageId,
      text: cleanText.slice(0, 60),
      senderId: uid,
      type: 'text',
      timestamp: nowTs,
      updatedAt: nowTs,
    });

    t.set(replyLogRef, {
      id: messageId,
      storyId: vibeId,
      vibeId,
      userId: uid,
      authorId: uid,
      toUserId: story.userId,
      conversationId,
      text: cleanText,
      createdAt: nowTs,
    });

    const existingStats = (freshStory.stats && typeof freshStory.stats === 'object') ? freshStory.stats : null;
    const nextReplyCount = (Number(existingStats?.replies) || 0) + 1;
    if (existingStats) {
      t.update(storyRef, {
        'stats.replies': FieldValue.increment(1),
        updatedAt: nowTs,
      });
    } else {
      t.set(storyRef, {
        stats: { replies: nextReplyCount },
        updatedAt: nowTs,
      }, { merge: true });
    }

    return {
      replyCount: nextReplyCount,
    };
  });

  await notifyVibeEventSafely({
    recipientId: story.userId,
    senderId: uid,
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
    dedupKey: `reply_${vibeId}_${messageId}`,
    storyVisibility: story.visibility || 'public',
  }).catch((e) => log('warn', 'vibe_reply notification failed', { vibeId, error: e.message }));

  await awardXpSafe(uid, 'vibe_reply_sent', { source: `${vibeId}_${messageId}` }).catch((e) => {
    log('warn', 'vibe_reply XP award skipped', { vibeId, error: e?.message });
  });
  try {
    const { evaluateAchievementsForUser } = require('./levelSystem');
    await evaluateAchievementsForUser(uid);
  } catch (_) {
    /* best-effort post-reply achievements */
  }

  return {
    success: true,
    vibeId,
    messageId,
    conversationId,
    replyCount: txResult.replyCount,
  };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    log('error', 'replyToVibe failed', { error: err?.message || String(err) });
    throw new functions.https.HttpsError('unavailable', 'Reply could not be sent right now. Please try again.');
  }
});

// ----------------------------------------------------------------------
//  15. shareVibe – share to direct/group chat or copy authorized deep-link
// ----------------------------------------------------------------------
exports.shareVibe = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'shareVibe', 25, 60000);

  const vibeId = typeof data?.vibeId === 'string' ? data.vibeId.trim() : (typeof data?.storyId === 'string' ? data.storyId.trim() : '');
  const mode = String(data?.mode || 'link').toLowerCase();
  const caption = stripVibeText(data?.caption || '', 300);
  const targetConversationIds = Array.isArray(data?.conversationIds)
    ? [...new Set(data.conversationIds.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 10)
    : (typeof data?.conversationId === 'string' && data.conversationId.trim() ? [data.conversationId.trim()] : []);
  const recipientIds = Array.isArray(data?.recipientIds)
    ? [...new Set(data.recipientIds.map((id) => String(id || '').trim()).filter((id) => id && id !== uid))].slice(0, 10)
    : [];

  if (!vibeId || !['direct', 'group', 'link'].includes(mode)) {
    throw new functions.https.HttpsError('invalid-argument', 'Valid vibeId and share mode are required.');
  }

  const access = await resolveVibeForViewer(vibeId, uid);
  if (!access.ok) {
    throw new functions.https.HttpsError(
      access.reason === 'not_found' ? 'not-found' : 'permission-denied',
      'This Vibe cannot be shared.'
    );
  }
  const story = access.story;
  const sharePolicy = story.whoCanShare || 'followers';
  if (story.userId !== uid && !(await satisfiesVibeScope(story.userId, uid, sharePolicy, story))) {
    throw new functions.https.HttpsError('permission-denied', 'Sharing is restricted on this Vibe.');
  }

  const visibility = String(story.visibility || 'public').toLowerCase();
  if (visibility === 'private') {
    throw new functions.https.HttpsError('permission-denied', 'Private Vibes cannot be shared.');
  }
  if (mode === 'link' && visibility === 'selected') {
    throw new functions.https.HttpsError('permission-denied', 'Selected-audience Vibes cannot be shared via link.');
  }

  const senderSnap = await db.collection('users').doc(uid).get().catch(() => null);
  const senderData = senderSnap?.exists ? senderSnap.data() : {};
  const senderName = senderData.displayName || senderData.username || `user ${uid.slice(0, 6)}`;
  const senderPhoto = senderData.photoURL || null;
  const attachment = buildVibePreviewPayload(story);
  const deepLink = `/stories?vibeId=${encodeURIComponent(vibeId)}`;
  const nowTs = FieldValue.serverTimestamp();
  const ttlExpiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

  const deliveredConversations = [];
  const shareDateKey = new Date().toISOString().slice(0, 10);
  const shareEventRef = (suffix) => db.collection('vibe_share_events')
    .doc(`${vibeId}_${uid}_${String(suffix).replace(/[^A-Za-z0-9_-]/g, '_')}_${shareDateKey}`);

  let linkShareIsNew = false;
  if (mode === 'direct' || mode === 'group') {
    // Resolve direct recipients into direct conversation entries
    const directTargets = [];
    for (const recipientId of recipientIds) {
      if (await isMutualBlockedOrRestricted(uid, recipientId)) continue;
      if (story.userId !== recipientId && await isMutualBlockedOrRestricted(story.userId, recipientId)) continue;
      if (!(await canSendDirectMessage(uid, recipientId))) continue;
      const recipientAllowed = visibility === 'public'
        ? true
        : await satisfiesVibeScope(story.userId, recipientId, visibility, story);
      if (!recipientAllowed) continue;
      const sorted = [uid, recipientId].sort();
      directTargets.push({ conversationId: `direct_${sorted.join('_')}`, participants: sorted, createIfMissing: true });
    }

    // Batched conversation read: a Vibe sent to many conversations used to
    // issue one `get` per target inside the send path.
    const convById = new Map();
    if (targetConversationIds.length) {
      const convSnaps = await db.getAll(...targetConversationIds.map((cid) => db.collection('conversations').doc(cid)));
      convSnaps.forEach((snap) => { if (snap?.exists) convById.set(snap.id, snap.data() || {}); });
    }

    for (const cid of targetConversationIds) {
      const conv = convById.get(cid);
      if (!conv) continue;
      const parts = Array.isArray(conv.participants) ? conv.participants : [];
      if (!parts.includes(uid) || conv.isDeleted) continue;

      if (conv.type === 'direct') {
        const otherId = parts.find((p) => p !== uid);
        if (!otherId) continue;
        if (await isMutualBlockedOrRestricted(uid, otherId)) continue;
        if (story.userId !== otherId && await isMutualBlockedOrRestricted(story.userId, otherId)) continue;
        if (!(await canSendDirectMessage(uid, otherId))) continue;
        const allowed = visibility === 'public'
          ? true
          : await satisfiesVibeScope(story.userId, otherId, visibility, story);
        if (!allowed) continue;
        directTargets.push({ conversationId: cid, conv, participants: parts, createIfMissing: false });
      } else {
        // Group / channel sharing is only allowed when Vibe audience is public/everyone
        if (visibility !== 'public') continue;
        directTargets.push({ conversationId: cid, conv, participants: parts, createIfMissing: false });
      }
    }

    if (directTargets.length === 0) {
      throw new functions.https.HttpsError('permission-denied', 'No eligible recipients can view this Vibe.');
    }

    const dedupTargets = new Map();
    for (const target of directTargets) {
      dedupTargets.set(target.conversationId, target);
    }

    const allTargets = [...dedupTargets.values()];
    const eventRefs = allTargets.map((target) => shareEventRef(target.conversationId));
    const eventSnaps = eventRefs.length
      ? await db.getAll(...eventRefs)
      : [];
    const freshTargets = allTargets.filter((_, idx) => !eventSnaps[idx]?.exists);
    if (freshTargets.length === 0) {
      return { success: true, alreadyShared: true, vibeId, mode, sharedCount: 0, conversationIds: [], deepLink };
    }

    const batch = db.batch();
    for (let targetIdx = 0; targetIdx < freshTargets.length; targetIdx += 1) {
      const target = freshTargets[targetIdx];
      const msgId = uuidv4();
      const convRef = db.collection('conversations').doc(target.conversationId);
      const shardPath = getConversationShardPath(target.conversationId, target.conv || { type: 'direct' });
      const msgRef = db.collection(shardPath).doc(msgId);
      const lastMsgRef = db.collection('last_messages').doc(target.conversationId);

      if (target.createIfMissing) {
        batch.set(convRef, {
          id: target.conversationId,
          type: 'direct',
          participants: target.participants,
          participantCount: 2,
          createdBy: uid,
          createdAt: nowTs,
          updatedAt: nowTs,
          lastActivity: nowTs,
          isActive: true,
          isDeleted: false,
          lastRead: { [target.participants[0]]: null, [target.participants[1]]: null },
          mutedBy: [],
          silencedBy: [],
          pinnedBy: [],
          archivedBy: [],
          hiddenFor: [],
        }, { merge: true });
      } else {
        const unhideTargets = target.conv?.type === 'direct'
          ? [...new Set([uid, ...(target.participants || [])].filter(Boolean))]
          : [uid];
        batch.update(convRef, {
          lastActivity: nowTs,
          updatedAt: nowTs,
          isActive: true,
          isDeleted: false,
          hiddenFor: FieldValue.arrayRemove(...unhideTargets),
        });
      }

      batch.set(msgRef, {
        id: msgId,
        conversationId: target.conversationId,
        senderId: uid,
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
          creatorId: story.userId,
        },
        mentions: [],
        threadId: null,
        threadDepth: 0,
        reactions: {},
        isEdited: false,
        isDeleted: false,
        deletedFor: [],
        readBy: [uid],
        deliveredTo: [],
        createdAt: nowTs,
        updatedAt: nowTs,
        ttlExpiresAt,
      });

      batch.set(lastMsgRef, {
        messageId: msgId,
        text: caption ? caption.slice(0, 60) : 'Shared a Vibe',
        senderId: uid,
        type: 'text',
        timestamp: nowTs,
        updatedAt: nowTs,
      });
      deliveredConversations.push(target.conversationId);
      batch.set(eventRefs[targetIdx], {
        vibeId,
        userId: uid,
        conversationId: target.conversationId,
        dateKey: shareDateKey,
        createdAt: nowTs,
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
    }

    batch.update(db.collection('stories').doc(vibeId), {
      'stats.shares': FieldValue.increment(deliveredConversations.length),
      updatedAt: nowTs,
    });
    await batch.commit();
  } else {
    // A copied link is one logical share per viewer per day; repeated taps
    // must not inflate the public share count.
    const linkEventRef = shareEventRef('link');
    const linkSnap = await linkEventRef.get();
    if (!linkSnap.exists) {
      const batch = db.batch();
      batch.update(db.collection('stories').doc(vibeId), {
        'stats.shares': FieldValue.increment(1),
        updatedAt: nowTs,
      });
      batch.set(linkEventRef, {
        vibeId,
        userId: uid,
        conversationId: null,
        dateKey: shareDateKey,
        createdAt: nowTs,
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      await batch.commit();
      linkShareIsNew = true;
    }
  }

  const shareDelta = mode === 'link' ? (linkShareIsNew ? 1 : 0) : deliveredConversations.length;
  if (shareDelta === 0) {
    return { success: true, alreadyShared: true, vibeId, mode, sharedCount: 0, conversationIds: [], deepLink };
  }
  if (story.userId !== uid) {
    await notifyVibeEventSafely({
      recipientId: story.userId,
      senderId: uid,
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
      dedupKey: `share_${vibeId}_${uid}`,
      storyVisibility: visibility,
    }).catch((e) => log('warn', 'vibe_share notification failed', { vibeId, error: e.message }));
  }

  await awardXpSafe(uid, 'vibe_shared', { source: vibeId });

  return {
    success: true,
    vibeId,
    mode,
    sharedCount: shareDelta,
    conversationIds: deliveredConversations,
    deepLink,
  };
});

// ----------------------------------------------------------------------
//  16. recordVibeEngagement – idempotent view, completion, replay & milestones
// ----------------------------------------------------------------------
exports.recordVibeEngagement = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'recordVibeEngagement', 120, 60000);

  const vibeId = typeof data?.vibeId === 'string' ? data.vibeId.trim() : (typeof data?.storyId === 'string' ? data.storyId.trim() : '');
  const eventType = String(data?.eventType || 'view').toLowerCase();
  if (!vibeId || !['view', 'completion', 'replay'].includes(eventType)) {
    throw new functions.https.HttpsError('invalid-argument', 'vibeId and valid eventType are required.');
  }

  const access = await resolveVibeForViewer(vibeId, uid);
  if (!access.ok) {
    throw new functions.https.HttpsError(
      access.reason === 'not_found' ? 'not-found' : 'permission-denied',
      'This Vibe is no longer available.'
    );
  }
  const story = access.story;
  if (story.userId === uid) {
    return { success: true, vibeId, ignoredOwner: true, stats: story.stats || {} };
  }

  const viewerSnap = await db.collection('users').doc(uid).get().catch(() => null);
  const viewerData = viewerSnap?.exists ? viewerSnap.data() : {};
  const showViewingActivity = viewerData?.settings?.vibes?.showViewingActivity !== false;
  const viewerName = showViewingActivity ? (viewerData.displayName || viewerData.username || null) : null;
  const viewerAvatar = showViewingActivity ? (viewerData.photoURL || null) : null;

  const storyRef = db.collection('stories').doc(vibeId);
  const viewRef = storyRef.collection('views').doc(uid);

  const txResult = await db.runTransaction(async (t) => {
    const [storySnap, viewSnap] = await Promise.all([t.get(storyRef), t.get(viewRef)]);
    if (!storySnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Vibe not found.');
    }
    const s = storySnap.data() || {};
    const stats = s.stats || {};
    const currentViews = Number(stats.views) || 0;
    const currentUnique = Number(stats.uniqueViewers) || 0;
    const currentCompletions = Number(stats.completions) || 0;
    const currentReplays = Number(stats.replays) || 0;

    let isNewView = false;
    let nextViews = currentViews;
    let nextUnique = currentUnique;
    let nextCompletions = currentCompletions;
    let nextReplays = currentReplays;
    const milestonesAwarded = Array.isArray(s.milestonesAwarded) ? [...s.milestonesAwarded] : [];
    const triggeredMilestones = [];

    if (!viewSnap.exists) {
      isNewView = true;
      nextViews += 1;
      nextUnique += 1;
      t.set(viewRef, {
        viewerId: uid,
        hiddenFromCreator: !showViewingActivity,
        viewerName,
        viewerAvatar,
        viewCount: 1,
        completed: eventType === 'completion',
        replayCount: 0,
        viewedAt: FieldValue.serverTimestamp(),
        lastViewedAt: FieldValue.serverTimestamp(),
      });
      if (eventType === 'completion') nextCompletions += 1;
    } else {
      const vd = viewSnap.data() || {};
      const viewUpdate = {
        hiddenFromCreator: !showViewingActivity,
        viewerName,
        viewerAvatar,
        lastViewedAt: FieldValue.serverTimestamp(),
      };
      if (eventType === 'completion' && !vd.completed) {
        viewUpdate.completed = true;
        viewUpdate.completedAt = FieldValue.serverTimestamp();
        nextCompletions += 1;
      } else if (eventType === 'replay' && (Number(vd.replayCount) || 0) < 5) {
        viewUpdate.replayCount = (Number(vd.replayCount) || 0) + 1;
        nextReplays += 1;
      }
      t.update(viewRef, viewUpdate);
    }

    for (const threshold of VIBE_MILESTONES) {
      if (nextViews >= threshold && !milestonesAwarded.includes(threshold)) {
        milestonesAwarded.push(threshold);
        triggeredMilestones.push(threshold);
      }
    }

    t.update(storyRef, {
      'stats.views': nextViews,
      'stats.uniqueViewers': nextUnique,
      'stats.completions': nextCompletions,
      'stats.replays': nextReplays,
      ...(triggeredMilestones.length > 0 ? { milestonesAwarded } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    });

    return {
      isNewView,
      creatorId: s.userId,
      visibility: s.visibility || 'public',
      triggeredMilestones,
      stats: {
        ...stats,
        views: nextViews,
        uniqueViewers: nextUnique,
        completions: nextCompletions,
        replays: nextReplays,
      },
    };
  });

  if (txResult.isNewView) {
    await awardXpSafe(uid, 'story_viewed', { source: vibeId });
  }

  for (const milestone of txResult.triggeredMilestones) {
    await notifyVibeEventSafely({
      recipientId: txResult.creatorId,
      senderId: null,
      type: 'vibe_milestone',
      title: `Vibe milestone: ${milestone} views`,
      message: `Your Vibe reached ${milestone} genuine views.`,
      metadata: {
        vibeId,
        storyId: vibeId,
        milestone,
        actionUrl: `/stories?vibeId=${vibeId}`,
      },
      dedupKey: `milestone_${vibeId}_${milestone}`,
      storyVisibility: txResult.visibility,
    }).catch((e) => log('warn', 'vibe_milestone notification failed', { vibeId, milestone, error: e.message }));

    await awardXpSafe(txResult.creatorId, 'vibe_milestone_reached', { source: `${vibeId}_${milestone}` });
  }

  if (txResult.triggeredMilestones.length > 0) {
    try {
      const { evaluateAchievementsForUser } = require('./levelSystem');
      await evaluateAchievementsForUser(txResult.creatorId);
    } catch (_) {
      /* best-effort milestone achievement eval */
    }
  }

  return {
    success: true,
    vibeId,
    isNewView: txResult.isNewView,
    stats: txResult.stats,
  };
});

// ----------------------------------------------------------------------
//  17. getVibeInsights – creator-only engagement & reactor/gift breakdown
// ----------------------------------------------------------------------
exports.getVibeInsights = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getVibeInsights', 30, 60000);

  const vibeId = typeof data?.vibeId === 'string' ? data.vibeId.trim() : (typeof data?.storyId === 'string' ? data.storyId.trim() : '');
  if (!vibeId) {
    throw new functions.https.HttpsError('invalid-argument', 'vibeId is required.');
  }

  const storyRef = db.collection('stories').doc(vibeId);
  const storySnap = await storyRef.get();
  let story = storySnap.exists ? storySnap.data() : null;
  if (!story) {
    const archiveSnap = await db.collection('archived_stories').doc(vibeId).get();
    story = archiveSnap.exists ? archiveSnap.data() : null;
  }
  if (!story) {
    throw new functions.https.HttpsError('not-found', 'Vibe not found.');
  }
  if (story.userId !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'Only the creator can inspect Vibe insights.');
  }

  const creatorSnap = await db.collection('users').doc(uid).get().catch(() => null);
  const showReactionDetails = creatorSnap?.exists ? creatorSnap.data()?.settings?.vibes?.showReactionDetails !== false : true;

  const [viewsSnap, reactionsSnap, giftsSnap, repliesSnap] = await Promise.all([
    storyRef.collection('views').orderBy('lastViewedAt', 'desc').limit(100).get().catch(() => ({ docs: [] })),
    showReactionDetails
      ? storyRef.collection('reactions').orderBy('updatedAt', 'desc').limit(100).get().catch(() => ({ docs: [] }))
      : Promise.resolve({ docs: [] }),
    storyRef.collection('gifts').orderBy('createdAt', 'desc').limit(100).get().catch(() => ({ docs: [] })),
    db.collection('story_replies')
      .where('storyId', '==', vibeId)
      .where('toUserId', '==', uid)
      .limit(100)
      .get()
      .catch(() => ({ docs: [] })),
  ]);

  const rawViewers = viewsSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((v) => !v.hiddenFromCreator && v.viewerId && v.viewerId !== uid);
  const rawReactors = reactionsSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((r) => r.userId && r.userId !== uid);
  const rawGifts = giftsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const rawReplies = repliesSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((r) => (r.userId || r.authorId) && (r.userId || r.authorId) !== uid);

  // Exclude users blocked in either direction
  const candidateIds = [...new Set([
    ...rawViewers.map((v) => v.viewerId),
    ...rawReactors.map((r) => r.userId),
    ...rawGifts.map((g) => g.senderId).filter(Boolean),
    ...rawReplies.map((r) => r.userId || r.authorId).filter(Boolean),
  ])];

  // Both block directions, resolved once (legacy ids included).
  const blockedSet = await readMutualBlockIds(uid);
  const profileMap = new Map();
  // Hydrate every candidate, not the first 60. A truncated hydrate left the
  // remaining viewers/reactors unmasked (and unnamed), so a blocked user could
  // still appear in the creator's insights panel.
  const HYDRATE_CHUNK = 100;
  for (let i = 0; i < candidateIds.length; i += HYDRATE_CHUNK) {
    const chunk = candidateIds.slice(i, i + HYDRATE_CHUNK);
    const userRefs = chunk.map((cid) => db.collection('users').doc(cid));
    const userSnaps = await db.getAll(...userRefs);
    userSnaps.forEach((s) => {
      if (s.exists) profileMap.set(s.id, s.data());
    });
  }

  const stats = story.stats || {};
  const reactionBreakdown = {};
  const rawBd = stats.reactionBreakdown || stats.reactions || {};
  for (const [k, count] of Object.entries(rawBd)) {
    const norm = normalizeVibeReactionKey(k);
    if (norm) reactionBreakdown[norm] = (reactionBreakdown[norm] || 0) + Math.max(0, Number(count) || 0);
  }
  const totalReactions = Number(stats.totalReactions ?? Object.values(reactionBreakdown).reduce((a, b) => a + b, 0)) || 0;
  // `rawReplies` is capped at 100. Using its length as the reply total showed a
  // fabricated 100 once a Vibe passed the page size.
  let repliesTotal = Number(stats.replies);
  if (!Number.isFinite(repliesTotal)) {
    try {
      const replyCountSnap = await db.collection('story_replies')
        .where('storyId', '==', vibeId)
        .where('toUserId', '==', uid)
        .count()
        .get();
      repliesTotal = Number(replyCountSnap.data()?.count) || 0;
    } catch (err) {
      repliesTotal = null;
    }
  }

  return {
    success: true,
    vibeId,
    showReactionDetails,
    stats: {
      views: Number(stats.views) || 0,
      uniqueViewers: Number(stats.uniqueViewers) || 0,
      completions: Number(stats.completions) || 0,
      replays: Number(stats.replays) || 0,
      totalReactions,
      reactionBreakdown,
      replies: repliesTotal,
      viewerListTruncated: rawViewers.length >= 100,
      reactorListTruncated: rawReactors.length >= 100,
      giftListTruncated: rawGifts.length >= 100,
      replyListTruncated: rawReplies.length >= 100,
      shares: Number(stats.shares) || 0,
      gifts: Number(stats.gifts) || 0,
      giftCoins: Number(stats.giftCoins) || 0,
    },
    viewers: rawViewers
      .filter((v) => !blockedSet.has(v.viewerId))
      .map((v) => {
        const p = profileMap.get(v.viewerId) || {};
        return {
          userId: v.viewerId,
          displayName: p.displayName || p.username || v.viewerName || null,
          username: p.username || null,
          photoURL: p.photoURL || v.viewerAvatar || null,
          completed: Boolean(v.completed),
          viewedAtMs: v.lastViewedAt?.toMillis?.() || v.viewedAt?.toMillis?.() || null,
        };
      }),
    reactors: showReactionDetails
      ? rawReactors
          .filter((r) => !blockedSet.has(r.userId))
          .map((r) => {
            const p = profileMap.get(r.userId) || {};
            return {
              userId: r.userId,
              displayName: p.displayName || p.username || r.reactorName || null,
              username: p.username || null,
              photoURL: p.photoURL || r.reactorAvatar || null,
              reaction: normalizeVibeReactionKey(r.reaction || r.reactionType),
              updatedAtMs: r.updatedAt?.toMillis?.() || null,
            };
          })
      : [],
    gifts: rawGifts
      .filter((g) => !blockedSet.has(g.senderId))
      .map((g) => {
        const p = profileMap.get(g.senderId) || {};
        return {
          id: g.id,
          senderId: g.senderId,
          displayName: p.displayName || p.username || g.senderName || null,
          photoURL: p.photoURL || g.senderAvatar || null,
          giftType: g.giftType,
          coins: Number(g.coins) || 0,
          createdAtMs: g.createdAt?.toMillis?.() || null,
        };
      }),
    replies: rawReplies
      .filter((r) => !blockedSet.has(r.userId || r.authorId))
      .sort((a, b) => {
        const bMs = b.createdAt?.toMillis?.() || b.timestamp?.toMillis?.() || 0;
        const aMs = a.createdAt?.toMillis?.() || a.timestamp?.toMillis?.() || 0;
        return bMs - aMs;
      })
      .map((r) => {
        const senderUid = r.userId || r.authorId;
        const p = profileMap.get(senderUid) || {};
        return {
          id: r.id,
          userId: senderUid,
          displayName: p.displayName || p.username || null,
          username: p.username || null,
          photoURL: p.photoURL || null,
          text: r.text || '',
          conversationId: r.conversationId || null,
          createdAtMs: r.createdAt?.toMillis?.() || r.timestamp?.toMillis?.() || null,
        };
      }),
  };
});

// ----------------------------------------------------------------------
//  18. reorderHighlights – owner-verified persistent highlight ordering
// ----------------------------------------------------------------------
exports.reorderHighlights = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'reorderHighlights', 30, 60000);

  const orderedIds = Array.isArray(data?.orderedIds)
    ? [...new Set(data.orderedIds.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 50)
    : [];
  if (orderedIds.length === 0) {
    throw new functions.https.HttpsError('invalid-argument', 'orderedIds array is required.');
  }

  const refs = orderedIds.map((id) => db.collection('highlights').doc(id));
  const snaps = await db.getAll(...refs);
  const batch = db.batch();

  snaps.forEach((snap, idx) => {
    if (!snap.exists) {
      throw new functions.https.HttpsError('not-found', `Highlight ${orderedIds[idx]} not found.`);
    }
    if (snap.data()?.userId !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'You can only reorder your own Highlights.');
    }
    batch.update(snap.ref, {
      sortOrder: idx,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  await batch.commit();
  return { success: true, orderedIds };
});

// ==================== REQUIRED FIRESTORE INDEXES ====================
/*
  Create the following composite indexes in the Firebase Console:

  1. stories: visibility ASC, moderationStatus ASC, isDeleted ASC, expiresAt ASC, createdAt DESC
  2. stories: userId ASC, moderationStatus ASC, isDeleted ASC, expiresAt ASC, createdAt DESC
  3. follows: followingId ASC, followerId ASC
  4. blocks: blockerId ASC
  5. blocks: blockedId ASC
  6. fanout_tasks: status ASC, createdAt ASC
  7. fanout_tasks: status ASC, processingStartedAt ASC

  TTL POLICY:
  Enable TTL on rate_limits/<shard>/shards.expireAt to automatically clean up old rate limit documents.
*/
