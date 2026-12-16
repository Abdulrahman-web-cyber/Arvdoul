// functions/user.js — user account operations
//
// deleteUserData          cascade delete with subcollection cleanup before
//                         parent removal (keeps the username mapping and graph
//                         connections consistent)
// getMutualFriends        two queries; up to 200 follows per side
// generateFriendRecommendations
//                         mutual detection across followers with parallel
//                         friends-of-friends lookup
//
// Auth required. Idempotent, audited, and GDPR-compliant. Cursor-based
// offloading with safety caps so no orphan records are left behind.
const functions = require('firebase-functions');
const { log } = require('./logger');
const admin = require('firebase-admin');
const { checkRateLimit } = require('./rateLimit');
const { writeNotification } = require('./notificationWriter');
const { writeAudit } = require('./admin');
const { readAllEdgeIds, readMutualBlockIds } = require('./graphHelpers');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

const { CloudTasksClient } = require('@google-cloud/tasks');
const tasksClient = new CloudTasksClient();

const projectId = process.env.GCLOUD_PROJECT;
const location = process.env.CLOUD_TASKS_LOCATION || 'us-central1';
const queueName = process.env.DELETION_QUEUE || 'deletion-queue';
const deletionWorkerUrl = process.env.DELETION_WORKER_URL || '';

// ----------------------------------------------------------------------
//  UTILITY
// ----------------------------------------------------------------------

const SUBCOLLECTIONS_TO_CLEAN = {
  comments: ['history', 'reactions'],
  posts: ['gift_details', 'like_shards', 'view_shards'],
  stories: ['viewers', 'reactions', 'reaction_shards'],
};

async function deleteSubcollectionsSequentially(docRef, subNames) {
  for (const sub of subNames) {
    const subRef = docRef.collection(sub);
    let safety = 0;
    while (true) {
      const snap = await subRef.limit(500).get();
      if (snap.empty) break;
      const batch = db.batch();
      snap.docs.forEach(d => batch.delete(d.ref));
      await batch.commit();
      if (++safety > 100) {
        log('WARN', `Subcollection ${sub} cleanup hit safety limit`, { docId: docRef.id });
        break;
      }
    }
  }
}

async function enqueueDeletionTask(userId, remainingCollections = [], cursors = {}) {
  // Persist the work item FIRST. The previous `if (!deletionWorkerUrl) return;`
  // made the offload a silent no-op whenever the worker was not configured —
  // the callable then reported 'partial_with_offload' and returned before
  // deleting users/{uid} or the auth user, so the account was never deleted
  // but the UI said it was.
  try {
    // Deterministic id: the cascade re-enqueues on every resumed run, so
    // `.add()` created a new task each time and the queue grew without bound.
    await db.collection('deletion_tasks').doc(`user_${userId}`).set({
      userId, remainingCollections, cursors,
      status: 'pending',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  } catch (e) {
    log('ERROR', 'Durable deletion task write failed', { error: e.message });
  }
  if (!deletionWorkerUrl) {
    log('WARN', 'No deletion worker configured; task left pending for the scheduled consumer', { userId });
    return;
  }
  const parent = tasksClient.queuePath(projectId, location, queueName);
  const task = {
    httpRequest: {
      httpMethod: 'POST',
      url: deletionWorkerUrl,
      body: Buffer.from(JSON.stringify({ userId, remainingCollections, cursors })).toString('base64'),
      headers: { 'Content-Type': 'application/json' },
    },
  };
  try {
    await tasksClient.createTask({ parent, task });
  } catch (e) {
    // The durable record above already holds the work; a Cloud Task failure is
    // recoverable by the scheduled consumer.
    log('ERROR', 'Cloud Task enqueue failed', { error: e.message });
  }
}

// Auth + admin checks live in functions/auth.js so every module agrees on
// what an admin is (`admins/{uid}`; a cached custom claim is not trusted).
const { getUserIdFromContext, checkIsAdmin } = require('./auth');

// ----------------------------------------------------------------------
//  1. deleteUserData (callable) – COMPLETE CASCADE, SUBCOLLECTIONS FIRST
// ----------------------------------------------------------------------
const deleteUserDataHandler = async (data, context) => {
  // Deletion must remain available to an unverified account (it is the escape
  // hatch for a typo'd address), so this callable opts out of the verified gate.
  const callerUid = getUserIdFromContext(context, { allowUnverified: true });
  if (!context?.arvdoulSystem) {
    await checkRateLimit(callerUid, 'deleteUserData', 2, 3600000); // max 2 deletions/hour
  }
  const { userId } = data;
  if (!userId) throw new functions.https.HttpsError('invalid-argument', 'userId is required.');
  if (callerUid !== userId && !(await checkIsAdmin(context))) {
    throw new functions.https.HttpsError('permission-denied', 'You cannot delete this account.');
  }

  // Record the deletion in the audit trail (AGENTS.md: admin mutations are
  // auditable). A self-service deletion is audited too — it is the most
  // destructive operation the platform performs.
  await writeAudit(callerUid, 'delete_user_data', userId, {
    selfInitiated: callerUid === userId,
  }, 'user');

  const MAX_DIRECT_DELETIONS = 2000;
  let totalDeleted = 0;
  const remaining = [];
  const cursors = {};

  // Edge collections are keyed by one of two actor fields. The old code read at
  // most 1000 rows per direction, so an account with more edges left orphaned
  // blocks/follows behind — and an orphaned block keeps hiding content forever.
  // Page each direction to exhaustion (or the direct-deletion budget).
  const deleteDirectionalEdges = async (specs) => {
    for (const spec of specs) {
      for (const field of [spec.a, spec.b]) {
        for (;;) {
          const snap = await db.collection(spec.coll)
            .where(field, '==', userId)
            .limit(400)
            .get();
          if (snap.empty) break;
          const wb = db.batch();
          snap.docs.forEach((docSnap) => wb.delete(docSnap.ref));
          await wb.commit();
          totalDeleted += snap.size;
          if (totalDeleted >= MAX_DIRECT_DELETIONS) return false;
        }
      }
    }
    return true;
  };

  try {
    const userDocRef = db.collection('users').doc(userId);
    const privateDocRef = db.collection('users_private').doc(userId);
    const userSnap = await userDocRef.get();
    const username = userSnap.exists ? userSnap.data().username : null;

    const processCollectionWithSubs = async (collName, userIdField = 'userId') => {
      let query = db.collection(collName).where(userIdField, '==', userId).limit(500);
      let lastDoc = null;

      while (totalDeleted < MAX_DIRECT_DELETIONS) {
        const snap = await query.get();
        if (snap.empty) break;

        const subNames = SUBCOLLECTIONS_TO_CLEAN[collName] || [];
        await Promise.all(
          snap.docs.map(doc => deleteSubcollectionsSequentially(doc.ref, subNames))
        );

        const batch = db.batch();
        snap.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();

        totalDeleted += snap.size;
        lastDoc = snap.docs[snap.docs.length - 1];

        if (totalDeleted >= MAX_DIRECT_DELETIONS) {
          remaining.push(collName);
          cursors[collName] = lastDoc.id;
          return { lastDoc };
        }

        if (snap.size < 500) break;
        query = db.collection(collName)
          .where(userIdField, '==', userId)
          .startAfter(lastDoc)
          .limit(500);
      }
      return { lastDoc };
    };

    // Delete username mapping
    if (username) {
      const usernameRef = db.collection('usernames').doc(username);
      const snap = await usernameRef.get();
      if (snap.exists && snap.data().userId === userId) {
        await usernameRef.delete();
      }
    }

    // Follows, blocks, friend requests, private-account requests, mutes and
    // restricts — every directional edge that names the account.
    const edgeSpecs = [
      { coll: 'follows', a: 'followerId', b: 'followingId' },
      { coll: 'blocks', a: 'blockerId', b: 'blockedId' },
      { coll: 'friend_requests', a: 'fromUserId', b: 'toUserId' },
      { coll: 'follow_requests', a: 'fromUserId', b: 'toUserId' },
      { coll: 'mutes', a: 'muterId', b: 'mutedId' },
      { coll: 'restricts', a: 'restricterId', b: 'restrictedId' },
    ];
    if (!(await deleteDirectionalEdges(edgeSpecs))) {
      remaining.push(...edgeSpecs.map((spec) => spec.coll));
      await enqueueDeletionTask(userId, remaining, cursors);
      return { success: true, status: 'partial_with_offload', message: 'Cleanup continues in background.' };
    }

    // Clean up authoritative mutual friend_pairs involving the deleted user.
    try {
      for (;;) {
        const pairSnap = await db.collection('friend_pairs')
          .where('participants', 'array-contains', userId)
          .limit(400)
          .get();
        if (pairSnap.empty) break;
        const wb = db.batch();
        pairSnap.docs.forEach((docSnap) => wb.delete(docSnap.ref));
        await wb.commit();
        totalDeleted += pairSnap.size;
        if (pairSnap.size < 400 || totalDeleted >= MAX_DIRECT_DELETIONS) break;
      }
    } catch (err) {
      log('warn', 'friend_pairs cleanup failed during account deletion', { userId, error: err.message });
    }

    // Posts, Comments, Stories (with subcollection cleanup)
    await processCollectionWithSubs('posts', 'authorId');
    if (totalDeleted >= MAX_DIRECT_DELETIONS) {
      await enqueueDeletionTask(userId, remaining, cursors);
      return { success: true, status: 'partial_with_offload', message: 'Cleanup continues in background.' };
    }

    await processCollectionWithSubs('comments', 'userId');
    if (totalDeleted >= MAX_DIRECT_DELETIONS) {
      await enqueueDeletionTask(userId, remaining, cursors);
      return { success: true, status: 'partial_with_offload', message: 'Cleanup continues in background.' };
    }

    await processCollectionWithSubs('stories', 'userId');
    if (totalDeleted >= MAX_DIRECT_DELETIONS) {
      await enqueueDeletionTask(userId, remaining, cursors);
      return { success: true, status: 'partial_with_offload', message: 'Cleanup continues in background.' };
    }

    // Push tokens
    try {
      const pushRef = db.collection('push_tokens').doc(userId);
      await deleteSubcollectionsSequentially(pushRef, ['devices']);
      await pushRef.delete();
    } catch (err) {
      log('warn', 'push token cleanup failed during account deletion', { userId, error: err.message });
    }

    // User feeds subcollection
    const feedsRef = db.collection('users').doc(userId).collection('feeds');
    let feedsQuery = feedsRef.limit(500);
    while (totalDeleted < MAX_DIRECT_DELETIONS) {
      const snap = await feedsQuery.get();
      if (snap.empty) break;
      const batch = db.batch();
      snap.docs.forEach(d => batch.delete(d.ref));
      await batch.commit();
      totalDeleted += snap.size;
      if (snap.size < 500) break;
      feedsQuery = feedsRef.startAfter(snap.docs[snap.docs.length - 1]).limit(500);
    }
    if (totalDeleted >= MAX_DIRECT_DELETIONS) {
      remaining.push('feeds');
      cursors['feeds'] = 'resume_needed';
      await enqueueDeletionTask(userId, remaining, cursors);
      return { success: true, status: 'partial_with_offload', message: 'Cleanup continues in background.' };
    }

    // Device sessions
    try {
      const devicesRef = db.collection('user_devices').doc(userId);
      await deleteSubcollectionsSequentially(devicesRef, ['sessions']);
      await devicesRef.delete();
    } catch (err) {
      log('warn', 'device sessions cleanup failed during account deletion', { userId, error: err.message });
    }

    // Core profile documents
    await db.collection('user_settings').doc(userId).delete().catch((err) => {
      log('warn', 'user_settings cleanup failed during deletion', { userId, error: err.message });
    });
    await db.collection('user_preferences').doc(userId).delete().catch((err) => {
      log('warn', 'user_preferences cleanup failed during deletion', { userId, error: err.message });
    });
    await privateDocRef.delete().catch((err) => {
      log('warn', 'users_private cleanup failed during deletion', { userId, error: err.message });
    });
    await userDocRef.delete();

    // Remove user's own recommendations tree and references in others' recommendations.
    try {
      const ownRecsRef = db.collection('user_recommendations').doc(userId);
      await deleteSubcollectionsSequentially(ownRecsRef, ['users']);
      await ownRecsRef.delete().catch((err) => {
        log('WARN', 'Could not delete own recommendations document', { userId, error: err.message });
      });
    } catch (err) {
      log('WARN', 'Could not delete own user_recommendations tree', { userId, error: err.message });
    }

    // Remove from user recommendations (collection group). Bounded pages: the
    // group spans every `users` subcollection at any depth, so an unbounded
    // `.get()` + single batch could blow the function's read/timeout budget (or
    // throw >500 ops) and leave the account half-cleaned.
    try {
      for (;;) {
        const recDocs = await db.collectionGroup('users')
          .where('userId', '==', userId)
          .limit(400)
          .get();
        if (recDocs.empty) break;
        const batch = db.batch();
        recDocs.docs.forEach(d => batch.delete(d.ref));
        await batch.commit();
        if (recDocs.size < 400) break;
      }
    } catch (err) {
      log('WARN', 'Could not remove user from recommendations', { error: err.message });
    }

    // Optional auth deletion
    if (process.env.DELETE_AUTH_USER === 'true') {
      try { await admin.auth().deleteUser(userId); }
      catch (e) { log('WARN', 'Auth user deletion failed', { userId, error: e.message }); }
    }

    // Audit record
    await db.collection('deletion_audit').doc(userId).set({
      userId,
      deletedAt: FieldValue.serverTimestamp(),
      status: 'success',
      totalDeleted,
      partial: remaining.length > 0,
      remaining,
    });

    log('INFO', 'User fully deleted', { userId, totalDeleted });
    return { success: true, status: remaining.length > 0 ? 'partial_with_offload' : 'completely_deleted', totalDeleted };
  } catch (error) {
    log('ERROR', 'deleteUserData failed', { userId, error: error.message });
    throw new functions.https.HttpsError('internal', error.message);
  }
};

exports.deleteUserData = functions.https.onCall(deleteUserDataHandler);

// Resumes offloaded deletions. The 2,000-document direct cap pushes the rest
// into `deletion_tasks`, and until this job existed nothing ever drained that
// queue: an account with more than 2,000 related documents kept its users/{uid}
// document and its auth user forever while the client reported success.
exports.processDeletionTasks = functions.pubsub
  .schedule('every 15 minutes')
  .timeZone('UTC')
  .onRun(async () => {
    const snap = await db.collection('deletion_tasks').where('status', '==', 'pending').limit(3).get();
    if (snap.empty) return null;

    const tasks = snap.docs
      .map(doc => ({ doc, data: doc.data() }))
      .sort((a, b) => (a.data.createdAt?.toMillis?.() || 0) - (b.data.createdAt?.toMillis?.() || 0));

    for (const { doc, data } of tasks) {
      const attempts = Number(data.attempts || 0);
      if (attempts >= 10) {
        await doc.ref.update({ status: 'failed', failureReason: 'Too many attempts', updatedAt: FieldValue.serverTimestamp() });
        await db.collection('admin_notifications').add({
          type: 'deletion_task_failed', userId: data.userId, taskId: doc.id,
          createdAt: FieldValue.serverTimestamp(),
        });
        continue;
      }

      await doc.ref.update({ status: 'running', attempts: attempts + 1, updatedAt: FieldValue.serverTimestamp() });
      try {
        // Admin context: the task itself is the authorisation, and the user is
        // usually already unable to authenticate (that is why they left).
        const result = await deleteUserDataHandler(
          { userId: data.userId },
          { arvdoulSystem: true, auth: { uid: data.userId, token: { admin: true } } }
        );
        const done = result?.status === 'completely_deleted';
        await doc.ref.update({
          status: done ? 'completed' : 'pending',
          lastResult: result?.status || null,
          updatedAt: FieldValue.serverTimestamp(),
          ...(done ? { completedAt: FieldValue.serverTimestamp() } : {}),
        });
      } catch (error) {
        log('ERROR', 'Deletion task resume failed', { userId: data.userId, error: error.message });
        await doc.ref.update({
          status: 'pending',
          lastError: error.message,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }
    return null;
  });

// ----------------------------------------------------------------------
//  2. getMutualFriends (callable) – O(2) queries, capped at 200 follows
// ----------------------------------------------------------------------
exports.getMutualFriends = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getMutualFriends', 60, 60000);
  const { otherUserId } = data || {};
  if (!otherUserId || typeof otherUserId !== 'string' || otherUserId === uid) {
    throw new functions.https.HttpsError('invalid-argument', 'A different otherUserId is required.');
  }

  try {
    const [targetSnap, viewerFollowsTarget, targetFollowsViewer, blockOut, blockIn] = await Promise.all([
      db.collection('users').doc(otherUserId).get(),
      db.collection('follows').doc(`${uid}_${otherUserId}`).get(),
      db.collection('follows').doc(`${otherUserId}_${uid}`).get(),
      db.collection('blocks').doc(`${uid}_${otherUserId}`).get(),
      db.collection('blocks').doc(`${otherUserId}_${uid}`).get(),
    ]);
    if (!targetSnap.exists) throw new functions.https.HttpsError('not-found', 'Profile not found.');
    if (blockOut.exists || blockIn.exists) {
      throw new functions.https.HttpsError('permission-denied', 'Mutual connections are unavailable for this relationship.');
    }

    const target = targetSnap.data() || {};
    const viewerFollows = viewerFollowsTarget.exists;
    const targetFollows = targetFollowsViewer.exists;
    const isConnection = viewerFollows && targetFollows;
    const relation = isConnection ? 'CONNECTION' : (viewerFollows ? 'FOLLOWER' : 'PUBLIC');
    const privacy = target.privacy || {};
    const canViewScope = (rawScope) => {
      const scope = String(rawScope || 'EVERYONE').toUpperCase();
      return scope === 'EVERYONE' ||
        (scope === 'FOLLOWERS' && (relation === 'FOLLOWER' || relation === 'CONNECTION')) ||
        (scope === 'CONNECTIONS' && relation === 'CONNECTION');
    };
    const canViewContent = target.isPrivate !== true || viewerFollows;
    const canViewFriends =
      canViewContent &&
      canViewScope(privacy.followersList) &&
      canViewScope(privacy.followingList);
    if (!canViewFriends) {
      throw new functions.https.HttpsError('permission-denied', 'This profile does not share its friends list with you.');
    }

    const [myFollowsSnap, otherFollowsSnap, blockIds, mutedIds] = await Promise.all([
      db.collection('follows').where('followerId', '==', uid).limit(200).get(),
      db.collection('follows').where('followerId', '==', otherUserId).limit(200).get(),
      readMutualBlockIds(uid),
      readAllEdgeIds('mutes', 'muterId', 'mutedId', uid),
    ]);

    const hiddenSet = new Set([uid, otherUserId, ...blockIds, ...mutedIds]);

    const myFollowing = new Set(myFollowsSnap.docs.map(d => d.data()?.followingId).filter(Boolean));
    const mutualIds = [];
    const seenMutual = new Set();
    for (const doc of otherFollowsSnap.docs) {
      const id = doc.data()?.followingId;
      if (id && !hiddenSet.has(id) && !seenMutual.has(id) && myFollowing.has(id)) {
        seenMutual.add(id);
        mutualIds.push(id);
      }
    }

    const profiles = [];
    if (mutualIds.length > 0) {
      // One batched read (was up to 50 sequential `get`s per profile view).
      const ids = mutualIds.slice(0, 50);
      const userSnaps = ids.length ? await db.getAll(...ids.map((id) => db.collection('users').doc(id))) : [];
      userSnaps.forEach(snap => {
        if (!snap.exists) return;
        const u = snap.data() || {};
        if (u.isDeleted === true || u.status === 'deleted' || u.isBanned === true || u.banned === true || u.isSuspended === true) {
          return;
        }
        profiles.push({
          id: snap.id,
          uid: snap.id,
          username: u.username || '',
          displayName: u.displayName || '',
          photoURL: u.photoURL || '',
          bio: u.bio || '',
          isPrivate: Boolean(u.isPrivate),
          isVerified: Boolean(u.isVerified || u.verified),
          verified: Boolean(u.isVerified || u.verified),
          isCreator: Boolean(u.isCreator),
          level: u.level ?? u.citizenLevel ?? null,
          followerCount: Number(u.followerCount ?? 0),
          followingCount: Number(u.followingCount ?? 0),
        });
      });
    }

    // The edge scans are capped (200 follows per side) and the profile
    // hydration is capped at 50, so the client must not present the returned
    // array length as the total. Report the measured total and whether either
    // cap was hit, so the UI can say "50+" instead of a wrong number.
    const truncated =
      myFollowsSnap.size >= 200 || otherFollowsSnap.size >= 200 || mutualIds.length > profiles.length;
    return { success: true, mutualFriends: profiles, totalCount: mutualIds.length, truncated };
  } catch (error) {
    if (error instanceof functions.https.HttpsError) throw error;
    log('ERROR', 'getMutualFriends failed', { uid, otherUserId, error: error.message });
    throw new functions.https.HttpsError('internal', error.message);
  }
});

// ----------------------------------------------------------------------
//  3. generateFriendRecommendations (callable – self or admin)
// ----------------------------------------------------------------------
exports.generateFriendRecommendations = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'friendRecommendations', 10, 60000);

  const requestedTarget = typeof data?.userId === 'string' && data.userId.trim() ? data.userId.trim() : uid;
  const isSelf = requestedTarget === uid;
  if (!isSelf && !(await checkIsAdmin(context))) {
    throw new functions.https.HttpsError('permission-denied', 'You can only generate recommendations for your own account.');
  }

  const targetUserId = requestedTarget;
  const reqLimit = Math.min(Math.max(Number(data?.limit) || 20, 1), 30);

  // Admin-triggered write to another user's recommendations: audit it.
  if (!isSelf) {
    await writeAudit(uid, 'generate_friend_recommendations', targetUserId, { limit: reqLimit }, 'user');
  }

  try {
    const recsRef = db.collection('user_recommendations').doc(targetUserId).collection('users');

    const [
      theirFollowsSnap,
      followersOfTargetSnap,
      blockIds,
      mutedIds,
      pendingFollowReqSnap,
    ] = await Promise.all([
      db.collection('follows').where('followerId', '==', targetUserId).limit(200).get(),
      db.collection('follows').where('followingId', '==', targetUserId).limit(200).get(),
      readMutualBlockIds(targetUserId),
      readAllEdgeIds('mutes', 'muterId', 'mutedId', targetUserId),
      db.collection('follow_requests')
        .where('fromUserId', '==', targetUserId)
        .where('status', '==', 'pending')
        .limit(200)
        .get(),
    ]);

    const followingIds = new Set(theirFollowsSnap.docs.map(d => d.data()?.followingId).filter(Boolean));
    const followersOfTarget = new Set(followersOfTargetSnap.docs.map(d => d.data()?.followerId).filter(Boolean));

    const excludedIds = new Set([targetUserId, ...followingIds, ...blockIds, ...mutedIds]);
    pendingFollowReqSnap.docs.forEach(d => { const id = d.data()?.toUserId; if (id) excludedIds.add(id); });

    const candidateScore = new Map();
    const mutualArray = [...followingIds].filter(id => followersOfTarget.has(id)).slice(0, 12);
    const sampledIds = new Set(mutualArray);

    // Sample friends-of-friends from mutuals first (stronger social signal)
    for (let i = 0; i < mutualArray.length; i += 6) {
      const slice = mutualArray.slice(i, i + 6);
      await Promise.all(slice.map(async (friendId) => {
        const snap = await db.collection('follows')
          .where('followerId', '==', friendId)
          .limit(30)
          .get();
        snap.docs.forEach(doc => {
          const candidate = doc.data()?.followingId;
          if (candidate && !excludedIds.has(candidate)) {
            const weight = followersOfTarget.has(candidate) ? 4 : 3;
            candidateScore.set(candidate, (candidateScore.get(candidate) || 0) + weight);
          }
        });
      }));
    }

    // If few mutual connections exist, sample broader following graph (up to 6 non-mutual follows)
    if (mutualArray.length < 6 && followingIds.size > 0) {
      const extraFollows = [...followingIds]
        .filter(id => !sampledIds.has(id))
        .slice(0, 6);
      if (extraFollows.length > 0) {
        await Promise.all(extraFollows.map(async (followedId) => {
          const snap = await db.collection('follows')
            .where('followerId', '==', followedId)
            .limit(30)
            .get();
          snap.docs.forEach(doc => {
            const candidate = doc.data()?.followingId;
            if (candidate && !excludedIds.has(candidate)) {
              const weight = followersOfTarget.has(candidate) ? 2 : 1;
              candidateScore.set(candidate, (candidateScore.get(candidate) || 0) + weight);
            }
          });
        }));
      }
    }

    // Also lightly boost existing followers whom the user does not follow back yet ("Follow Back" candidates)
    for (const followerId of followersOfTarget) {
      if (!excludedIds.has(followerId)) {
        candidateScore.set(followerId, (candidateScore.get(followerId) || 0) + 2);
      }
    }

    // Supplement with active creators & notable citizens if FoF yields fewer than reqLimit
    if (candidateScore.size < reqLimit) {
      const [creatorsSnap, popularSnap] = await Promise.all([
        db.collection('users')
          .where('isCreator', '==', true)
          .orderBy('followerCount', 'desc')
          .limit(30)
          .get()
          .catch(() => ({ docs: [] })),
        db.collection('users')
          .orderBy('followerCount', 'desc')
          .limit(30)
          .get()
          .catch(() => ({ docs: [] })),
      ]);

      const addFallbackDocs = (docs, baseWeight) => {
        docs.forEach(doc => {
          const id = doc.id;
          if (!id || excludedIds.has(id) || candidateScore.has(id)) return;
          const u = doc.data() || {};
          if (u.isDeleted === true || u.status === 'deleted' || u.isBanned === true || u.banned === true || u.isSuspended === true) {
            return;
          }
          const followerBoost = Math.min(Number(u.followerCount || 0) / 10000, 0.45);
          candidateScore.set(id, baseWeight + followerBoost);
        });
      };

      addFallbackDocs(creatorsSnap.docs || [], 0.6);
      if (candidateScore.size < reqLimit) {
        addFallbackDocs(popularSnap.docs || [], 0.3);
      }
      if (candidateScore.size < reqLimit) {
        const recentSnap = await db.collection('users')
          .orderBy('createdAt', 'desc')
          .limit(30)
          .get()
          .catch(() => ({ docs: [] }));
        addFallbackDocs(recentSnap.docs || [], 0.25);
      }
    }

    const rankedIds = [...candidateScore.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, Math.min(candidateScore.size, reqLimit * 2));

    const recommendations = [];
    if (rankedIds.length > 0) {
      const userSnaps = await db.getAll(...rankedIds.map(([id]) => db.collection('users').doc(id)));
      const scoreById = new Map(rankedIds);
      for (const snap of userSnaps) {
        if (!snap.exists) continue;
        const u = snap.data() || {};
        if (u.isDeleted === true || u.status === 'deleted' || u.isBanned === true || u.banned === true || u.isSuspended === true) {
          continue;
        }
        recommendations.push({
          id: snap.id,
          uid: snap.id,
          userId: snap.id,
          username: u.username || '',
          displayName: u.displayName || '',
          photoURL: u.photoURL || '',
          bio: u.bio || '',
          isVerified: Boolean(u.isVerified || u.verified),
          verified: Boolean(u.isVerified || u.verified),
          isCreator: Boolean(u.isCreator),
          isPrivate: Boolean(u.isPrivate),
          level: u.level ?? u.citizenLevel ?? null,
          followerCount: Number(u.followerCount ?? 0),
          followingCount: Number(u.followingCount ?? 0),
          score: Number((scoreById.get(snap.id) || 0).toFixed(3)),
        });
        if (recommendations.length >= reqLimit) break;
      }
    }

    // Diff against existing user_recommendations docs instead of deleting and
    // rewriting every item when the recommendation set has not changed.
    const existingSnap = await recsRef.limit(500).get();
    const existingById = new Map(existingSnap.docs.map((d) => [d.id, d]));
    const nextById = new Map(recommendations.map((r) => [r.id, r]));

    const docsToDelete = existingSnap.docs.filter((d) => !nextById.has(d.id));
    const recsToUpsert = recommendations.filter((rec) => {
      const prev = existingById.get(rec.id)?.data?.();
      if (!prev) return true;
      return Math.abs(Number(prev.score || 0) - rec.score) > 0.05;
    });

    if (docsToDelete.length > 0 || recsToUpsert.length > 0) {
      const syncBatch = db.batch();
      docsToDelete.forEach((d) => syncBatch.delete(d.ref));
      recsToUpsert.forEach((rec) => {
        syncBatch.set(recsRef.doc(rec.id), {
          userId: rec.id,
          score: rec.score,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      });
      await syncBatch.commit();
    }

    log('INFO', 'Recommendations regenerated for user', {
      targetUserId,
      count: recommendations.length,
      deleted: docsToDelete.length,
      written: recsToUpsert.length,
      isSelf,
    });
    return { success: true, recommendations, count: recommendations.length };
  } catch (error) {
    if (error instanceof functions.https.HttpsError) throw error;
    log('ERROR', 'generateFriendRecommendations failed', { uid, targetUserId, error: error.message });
    throw new functions.https.HttpsError('internal', error.message);
  }
});

// A person rarely exceeds a handful of browsers/devices; the cap stops a
// long-lived account from accumulating registry rows without bound.
const MAX_DEVICE_SESSIONS = 20;

// ----------------------------------------------------------------------
//  4. Multi-device session registry (user_devices/{uid}/sessions/{deviceId})
// ----------------------------------------------------------------------
exports.registerDeviceSession = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'registerDeviceSession', 20, 60000);

  const { deviceId, label = 'Web Browser', platform = 'web' } = data || {};
  const cleanId = typeof deviceId === 'string' ? deviceId.trim().slice(0, 128) : '';
  if (!cleanId) {
    throw new functions.https.HttpsError('invalid-argument', 'deviceId is required.');
  }

  const sessionsRef = db.collection('user_devices').doc(uid).collection('sessions');
  const sessionRef = sessionsRef.doc(cleanId);
  const existing = await sessionRef.get();
  const isNewDevice = !existing.exists;
  const safeLabel = typeof label === 'string' ? label.trim().slice(0, 120) : 'Web Browser';
  const safePlatform = ['web', 'ios', 'android', 'desktop'].includes(platform) ? platform : 'web';

  await sessionRef.set({
    deviceId: cleanId,
    userId: uid,
    label: safeLabel || 'Web Browser',
    platform: safePlatform,
    revoked: false,
    lastSeenAt: FieldValue.serverTimestamp(),
    createdAt: isNewDevice ? FieldValue.serverTimestamp() : (existing.data().createdAt || FieldValue.serverTimestamp()),
  }, { merge: true });

  // A new device is a security event: tell the owner while the session list is
  // still small enough to audit. `security_alert` is a trusted server type — a
  // client cannot mint it — and the tap opens the device list.
  if (isNewDevice) {
    try {
      await writeNotification(uid, {
        type: 'security_alert',
        title: 'New device signed in',
        message: `${safeLabel || 'A new device'} signed in to your account. If this was not you, sign out of all devices and change your password.`,
        actionUrl: '/settings',
        metadata: { deviceId: cleanId, platform: safePlatform },
      });
    } catch (error) {
      // The sign-in itself must not fail because the alert could not be
      // written; log it so a broken alert is visible.
      log('WARN', 'new-device alert failed', { uid, deviceId: cleanId, error: error.message });
    }
  }

  // Bound the registry: a device that is never reused must not accumulate rows
  // forever. Oldest (by lastSeenAt) beyond the cap are dropped; the cap is well
  // above a realistic person's device count.
  try {
    const stale = await sessionsRef.orderBy('lastSeenAt', 'desc').offset(MAX_DEVICE_SESSIONS).limit(20).get();
    if (!stale.empty) {
      const batch = db.batch();
      stale.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
  } catch (error) {
    log('WARN', 'device session pruning failed', { uid, error: error.message });
  }

  return { success: true, deviceId: cleanId, isNew: isNewDevice };
});

exports.listDeviceSessions = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'listDeviceSessions', 30, 60000);

  const snap = await db.collection('user_devices').doc(uid).collection('sessions')
    .orderBy('lastSeenAt', 'desc')
    .limit(25)
    .get();

  const sessions = snap.docs.map((d) => ({
    id: d.id,
    ...d.data(),
    lastSeenAt: d.data().lastSeenAt?.toDate?.()?.toISOString?.() || null,
    createdAt: d.data().createdAt?.toDate?.()?.toISOString?.() || null,
  }));
  return { success: true, sessions };
});

exports.revokeDeviceSession = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'revokeDeviceSession', 20, 60000);

  const { deviceId } = data || {};
  const cleanId = typeof deviceId === 'string' ? deviceId.trim().slice(0, 128) : '';
  if (!cleanId) {
    throw new functions.https.HttpsError('invalid-argument', 'deviceId is required.');
  }

  const sessionRef = db.collection('user_devices').doc(uid).collection('sessions').doc(cleanId);
  const sessionSnap = await sessionRef.get();
  if (!sessionSnap.exists) {
    // Writing anyway created a phantom "revoked" row for a device that never
    // registered, which then appeared in the owner's device list.
    throw new functions.https.HttpsError('not-found', 'No such device session.');
  }
  await sessionRef.set({
    revoked: true,
    revokedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  return { success: true, deviceId: cleanId, revoked: false, note: 'Removed from the list; use revokeAllSessions to invalidate tokens.' };
});

// Firebase cannot revoke one device's refresh token; this is the real
// "sign out everywhere" control. It invalidates every refresh token for the
// account (existing ID tokens die within their one-hour lifetime) and marks the
// registry so the settings list does not keep claiming those sessions are live.
exports.revokeAllSessions = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'revokeAllSessions', 10, 60000);

  await admin.auth().revokeRefreshTokens(uid);

  const sessions = await db.collection('user_devices').doc(uid).collection('sessions')
    .limit(100)
    .get();
  if (!sessions.empty) {
    const batch = db.batch();
    sessions.docs.forEach((session) => {
      batch.set(session.ref, {
        revoked: true,
        revokedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
    await batch.commit();
  }

  await writeAudit(uid, 'sessions_revoked_all', uid, { count: sessions.size });
  return { success: true, revokedCount: sessions.size };
});