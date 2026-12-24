// functions/questions.js – ARVDOUL Q&A (server-authoritative)
//
// Post-embedded questions were a fully-built UI with no backend: the composer
// published `question` as a plain string while QuestionCard renders
// `question.text`/`question.bounty`/`question.closed`, answers lived in a
// client array nothing ever read, and nothing could post, vote on, accept,
// edit or delete an answer. Every Q&A control was therefore dead.
//
// Answers and their counters (upvotes / best answer) live on the post document
// under `question.answers`, and firestore.rules only let the post author update
// the post — an answerer is not the author, so a direct client write would be
// denied (and if it were allowed, the client could forge `isBest` or inflate
// `upvotes`). Every mutation therefore goes through a callable here:
//   - addAnswer        – append an answer (answerer)
//   - editAnswer       – edit your own answer
//   - deleteAnswer     – delete your own answer (or the question author / admin)
//   - castAnswerVote   – one vote per (answer, voter); toggles up/down
//   - acceptAnswer     – question author marks one answer best, closes the question
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const admin = require('firebase-admin');
const { checkRateLimit } = require('./rateLimit');
const { getUserIdFromContext, isAdmin } = require('./auth');
const { createPostAccess } = require('./postAccess');
const { awardXpSafe } = require('./xpAward');
const { writeNotification } = require('./notificationWriter');
const { enqueuePush } = require('./pushQueue');
const { log } = require('./logger');

const db = admin.firestore();
const postAccess = createPostAccess({ db });
const FieldValue = admin.firestore.FieldValue;

const MAX_ANSWER_LENGTH = 5000;
// Answers live in one array on the post document; every vote/edit rewrites it.
// Without a cap a question could grow past Firestore's 1 MiB document limit,
// which makes the post permanently unwritable (no answer, edit or vote).
const MAX_ANSWERS = 200;

function stripHtml(value) {
  return String(value || '').replace(/<[^>]*>/g, '').trim();
}

function sanitizeKeyPart(value, maxLen = 100) {
  return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, maxLen);
}

function isFirestoreSentinel(val) {
  if (!val || typeof val !== 'object') return false;
  if (val instanceof Date) return true;
  if (typeof val.toDate === 'function' || typeof val.isEqual === 'function') return true;
  const ctorName = val.constructor && val.constructor.name;
  return Boolean(ctorName && ctorName !== 'Object' && ctorName !== 'Array');
}

function stripUndefinedDeep(val) {
  if (val === undefined) return null;
  if (val === null || typeof val !== 'object') return val;
  if (isFirestoreSentinel(val)) return val;
  if (Array.isArray(val)) return val.map((item) => stripUndefinedDeep(item));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v !== undefined) out[k] = stripUndefinedDeep(v);
  }
  return out;
}

/** Accepts either an array of answer objects or a legacy string array. */
function normaliseAnswers(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((a) => (typeof a === 'string' ? { answer: a } : a))
    .filter((a) => a && typeof a === 'object' && !Array.isArray(a))
    .map((a) => stripUndefinedDeep(a));
}

function normalizeQuestionDoc(raw, postData = null) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const text =
      (typeof raw.text === 'string' && raw.text.trim()) ||
      (typeof raw.question === 'string' && raw.question.trim()) ||
      (typeof postData?.content === 'string' ? postData.content.trim() : '') ||
      '';
    return {
      ...stripUndefinedDeep(raw),
      text,
      bounty: Number(raw.bounty) || 0,
      closed: raw.closed === true,
      answers: normaliseAnswers(raw.answers),
    };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) return { text: trimmed, bounty: 0, closed: false, answers: [] };
  }
  if (postData?.type === 'question') {
    const fallbackText = typeof postData.content === 'string' ? postData.content.trim() : '';
    return { text: fallbackText, bounty: 0, closed: false, answers: [] };
  }
  return null;
}

function mapUnexpectedError(opName, err) {
  if (err instanceof functions.https.HttpsError) throw err;
  functions.logger.error(`[questions] ${opName} unexpected failure`, {
    error: err?.message,
    code: err?.code || null,
  });
  throw new functions.https.HttpsError('internal', err?.message || `Failed to complete ${opName}`);
}

/** Loads a post, asserts it is a question, and returns its answers inside an optional transaction. */
async function loadQuestionAnswers(postId, tx = null, viewerId = null, { skipVisibility = false } = {}) {
  const ref = db.collection('posts').doc(postId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Post not found');
  const postData = snap.data() || {};
  // Q&A callables bypass firestore.rules, so the parent post's visibility is
  // re-checked before any answer is read or written. `deleteAnswer` opts out:
  // it returns no content and is separately authorized by answer ownership,
  // question authorship or admin standing, so an owner can still withdraw an
  // answer after the post becomes private.
  if (!skipVisibility && viewerId) {
    if (!tx) throw new Error('loadQuestionAnswers requires a transaction for visibility');
    await postAccess.assertVisible(tx, postData, viewerId);
  }
  const rawQuestion = postData.question;
  const question = normalizeQuestionDoc(rawQuestion, postData);
  if (!question) {
    throw new functions.https.HttpsError('failed-precondition', 'This post has no question');
  }
  return { rawQuestion, question, answers: normaliseAnswers(question.answers) };
}

exports.addAnswer = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'addAnswer', 20, 60000);

    const postId = typeof data?.postId === 'string' ? data.postId.trim() : '';
    const { idempotencyKey } = data || {};
    const text = stripHtml(data?.answer).slice(0, MAX_ANSWER_LENGTH);
    if (!postId || postId.includes('/')) {
      throw new functions.https.HttpsError('invalid-argument', 'Valid postId required');
    }
    if (!text) throw new functions.https.HttpsError('invalid-argument', 'Answer cannot be empty');

    const postRef = db.collection('posts').doc(postId);
    const answerId = `ans_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    // Retry-stable: the same idempotency key from the same user on the same post
    // replays the stored answer id instead of appending a duplicate answer. The
    // client already generates a per-submit key (QuestionCard) but nothing read it,
    // so a retry after a dropped response appended a second answer.
    const safeKey = typeof idempotencyKey === 'string' ? sanitizeKeyPart(idempotencyKey, 120) : '';
    const dedupeRef = safeKey
      ? db.collection('answer_idempotency').doc(`${sanitizeKeyPart(uid, 64)}_${sanitizeKeyPart(postId, 64)}_${safeKey}`)
      : null;
    const profileSnap = await db.collection('users').doc(uid).get().catch((err) => {
      log('WARNING', 'addAnswer profile read failed; answer will render from userId', {
        uid, error: err?.message || String(err),
      });
      return null;
    });
    const profile = profileSnap && profileSnap.exists ? (profileSnap.data() || {}) : {};

    const result = await db.runTransaction(async (t) => {
      if (dedupeRef) {
        const dedupeSnap = await t.get(dedupeRef);
        if (dedupeSnap.exists) return { answerId: dedupeSnap.data().answerId, replayed: true, authorId: null };
      }
      const postSnap = await t.get(postRef);
      if (!postSnap.exists) throw new functions.https.HttpsError('not-found', 'Post not found');
      const postData = postSnap.data() || {};
      await postAccess.assertVisible(t, postData, uid);
      const rawQuestion = postData.question;
      const question = normalizeQuestionDoc(rawQuestion, postData);
      if (!question) {
        throw new functions.https.HttpsError('failed-precondition', 'This post has no question');
      }
      if (question.closed === true) {
        throw new functions.https.HttpsError('failed-precondition', 'This question is closed');
      }
      const answers = normaliseAnswers(question.answers);
      if (answers.length >= MAX_ANSWERS) {
        throw new functions.https.HttpsError('failed-precondition', 'This question has reached its answer limit');
      }
      answers.push({
        id: answerId,
        userId: uid,
        // Empty means "unknown": the client resolves the display name from
        // `userId` through `resolveActorName`, so never store a fabricated one.
        userName: profile.displayName || profile.name || profile.username || '',
        userPhoto: profile.photoURL || '',
        userReputation: typeof profile.reputation === 'number' ? profile.reputation : null,
        answer: text,
        upvotes: 0,
        downvotes: 0,
        isBest: false,
        createdAt: new Date().toISOString(),
      });
      const safeAnswers = stripUndefinedDeep(answers);
      if (!rawQuestion || typeof rawQuestion !== 'object' || Array.isArray(rawQuestion)) {
        t.update(postRef, {
          question: stripUndefinedDeep({ ...question, answers: safeAnswers }),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        t.update(postRef, { 'question.answers': safeAnswers, updatedAt: FieldValue.serverTimestamp() });
      }
      if (dedupeRef) {
        t.set(dedupeRef, {
          answerId, userId: uid, postId,
          createdAt: FieldValue.serverTimestamp(),
          // TTL field (Firestore TTL policy reaps it), matching the ledger pattern.
          expireAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        });
      }
      return {
        answerId,
        replayed: false,
        authorId: postData.authorId || null,
        authorName: postData.authorName || null,
      };
    });

    if (!result.replayed) await awardXpSafe(uid, 'answer_created', { source: result.answerId });

    // The answerer used to be invisible to the question author: no inbox row,
    // no push, no badge. A Q&A answer is social activity and goes through the
    // canonical writer (preferences, DND, blocking, unread shard all apply).
    if (!result.replayed && result.authorId && result.authorId !== uid) {
      const answererLabel = profile.displayName || profile.name || profile.username
        || `user ${String(uid).slice(0, 6)}`;
      try {
        await writeNotification(result.authorId, {
          type: 'answer',
          title: 'New answer',
          message: `${answererLabel} answered your question`,
          senderId: uid,
          senderName: profile.displayName || profile.name || profile.username || null,
          senderAvatar: profile.photoURL || null,
          metadata: { postId, answerId: result.answerId },
          actionUrl: `/post/${postId}`,
        });
        await enqueuePush(result.authorId, {
          type: 'answer',
          senderId: uid,
          title: 'New answer to your question',
          body: `${answererLabel} answered your question`,
          data: { postId, answerId: result.answerId },
        });
      } catch (notifyErr) {
        log('WARN', 'Q&A answer notification failed', {
          postId, answerId: result.answerId, recipientId: result.authorId, error: notifyErr.message,
        });
      }
    }

    return { success: true, answerId: result.answerId };
  } catch (err) {
    mapUnexpectedError('addAnswer', err);
  }
});

exports.editAnswer = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'editAnswer', 30, 60000);

    const postId = typeof data?.postId === 'string' ? data.postId.trim() : '';
    const answerId = typeof data?.answerId === 'string' ? data.answerId.trim() : '';
    const text = stripHtml(data?.answer).slice(0, MAX_ANSWER_LENGTH);
    if (!postId || postId.includes('/') || !answerId) {
      throw new functions.https.HttpsError('invalid-argument', 'postId and answerId required');
    }
    if (!text) throw new functions.https.HttpsError('invalid-argument', 'Answer cannot be empty');

    const postRef = db.collection('posts').doc(postId);
    await db.runTransaction(async (t) => {
      const { rawQuestion, question, answers } = await loadQuestionAnswers(postId, t, uid);
      const index = answers.findIndex((a) => a.id === answerId);
      if (index < 0) throw new functions.https.HttpsError('not-found', 'Answer not found');
      if (answers[index].userId !== uid) {
        throw new functions.https.HttpsError('permission-denied', 'You can only edit your own answer');
      }
      answers[index] = stripUndefinedDeep({
        ...answers[index],
        answer: text,
        editedAt: new Date().toISOString(),
      });
      if (!rawQuestion || typeof rawQuestion !== 'object' || Array.isArray(rawQuestion)) {
        t.update(postRef, {
          question: stripUndefinedDeep({ ...question, answers }),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        t.update(postRef, { 'question.answers': answers, updatedAt: FieldValue.serverTimestamp() });
      }
    });

    return { success: true };
  } catch (err) {
    mapUnexpectedError('editAnswer', err);
  }
});

exports.deleteAnswer = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'deleteAnswer', 30, 60000);

    const postId = typeof data?.postId === 'string' ? data.postId.trim() : '';
    const answerId = typeof data?.answerId === 'string' ? data.answerId.trim() : '';
    if (!postId || postId.includes('/') || !answerId) {
      throw new functions.https.HttpsError('invalid-argument', 'postId and answerId required');
    }

    const postRef = db.collection('posts').doc(postId);
    const [postSnap, adminUser] = await Promise.all([
      postRef.get().catch(() => null),
      isAdmin(uid).catch(() => false),
    ]);
    const postAuthorId = postSnap && postSnap.exists ? postSnap.data().authorId : null;

    await db.runTransaction(async (t) => {
      const { rawQuestion, question, answers } = await loadQuestionAnswers(
        postId, t, null, { skipVisibility: true }
      );
      const index = answers.findIndex((a) => a.id === answerId);
      if (index < 0) throw new functions.https.HttpsError('not-found', 'Answer not found');
      const owner = answers[index].userId;
      if (owner !== uid && postAuthorId !== uid && !adminUser) {
        throw new functions.https.HttpsError('permission-denied', 'You cannot delete this answer');
      }
      const wasAccepted = answers[index].isBest === true || question.acceptedAnswerId === answerId;
      answers.splice(index, 1);
      if (!rawQuestion || typeof rawQuestion !== 'object' || Array.isArray(rawQuestion)) {
        t.update(postRef, {
          question: stripUndefinedDeep({
            ...question,
            answers,
            ...(wasAccepted ? { acceptedAnswerId: null } : {}),
          }),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        t.update(postRef, {
          'question.answers': answers,
          ...(wasAccepted ? { 'question.acceptedAnswerId': null } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    });

    return { success: true };
  } catch (err) {
    mapUnexpectedError('deleteAnswer', err);
  }
});

exports.castAnswerVote = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'castAnswerVote', 60, 60000);

    const postId = typeof data?.postId === 'string' ? data.postId.trim() : '';
    const answerId = typeof data?.answerId === 'string' ? data.answerId.trim() : '';
    const { direction } = data || {};
    if (!postId || postId.includes('/') || !answerId) {
      throw new functions.https.HttpsError('invalid-argument', 'postId and answerId required');
    }
    if (direction !== undefined && direction !== null && direction !== 'up' && direction !== 'down') {
      throw new functions.https.HttpsError('invalid-argument', 'direction must be up, down, or null');
    }
    const newVote = direction === 'up' ? 'up' : direction === 'down' ? 'down' : null;

    const postRef = db.collection('posts').doc(postId);
    const voteRef = postRef.collection('answer_votes').doc(`${sanitizeKeyPart(answerId, 80)}_${sanitizeKeyPart(uid, 64)}`);

    const result = await db.runTransaction(async (t) => {
      const { rawQuestion, question, answers } = await loadQuestionAnswers(postId, t, uid);
      const index = answers.findIndex((a) => a.id === answerId);
      if (index < 0) throw new functions.https.HttpsError('not-found', 'Answer not found');
      // Self-upvotes are a fabricated signal (and self-downvotes a self-harm
      // gadget); a vote can still be withdrawn.
      if (newVote && answers[index].userId === uid) {
        throw new functions.https.HttpsError('invalid-argument', 'You cannot vote on your own answer');
      }

      const voteSnap = await t.get(voteRef);
      const previousVote = voteSnap.exists ? voteSnap.data().direction : null;

      const answer = { ...answers[index] };
      let upvotes = typeof answer.upvotes === 'number' ? answer.upvotes : 0;
      let downvotes = typeof answer.downvotes === 'number' ? answer.downvotes : 0;

      // Reverse the old vote, then apply the new one.
      if (previousVote === 'up') upvotes -= 1;
      if (previousVote === 'down') downvotes -= 1;
      if (newVote === 'up') upvotes += 1;
      if (newVote === 'down') downvotes += 1;

      answer.upvotes = Math.max(0, upvotes);
      answer.downvotes = Math.max(0, downvotes);
      answers[index] = stripUndefinedDeep(answer);

      if (!rawQuestion || typeof rawQuestion !== 'object' || Array.isArray(rawQuestion)) {
        t.update(postRef, { question: stripUndefinedDeep({ ...question, answers }) });
      } else {
        t.update(postRef, { 'question.answers': answers });
      }
      if (newVote) {
        t.set(voteRef, { userId: uid, answerId, direction: newVote, updatedAt: FieldValue.serverTimestamp() });
      } else {
        t.delete(voteRef);
      }

      return { answer: answers[index], vote: newVote };
    });

    return { success: true, answer: result.answer, vote: result.vote };
  } catch (err) {
    mapUnexpectedError('castAnswerVote', err);
  }
});

exports.acceptAnswer = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'acceptAnswer', 30, 60000);

    const postId = typeof data?.postId === 'string' ? data.postId.trim() : '';
    const answerId = typeof data?.answerId === 'string' ? data.answerId.trim() : '';
    if (!postId || postId.includes('/') || !answerId) {
      throw new functions.https.HttpsError('invalid-argument', 'postId and answerId required');
    }

    const postRef = db.collection('posts').doc(postId);
    let acceptedUserId = null;
    let authorName = null;

    await db.runTransaction(async (t) => {
      const postSnap = await t.get(postRef);
      if (!postSnap.exists) throw new functions.https.HttpsError('not-found', 'Post not found');
      const post = postSnap.data() || {};
      if (post.authorId !== uid) {
        throw new functions.https.HttpsError('permission-denied', 'Only the question author can accept an answer');
      }
      await postAccess.assertVisible(t, post, uid);
      authorName = post.authorName || null;
      const question = normalizeQuestionDoc(post.question, post);
      const answers = normaliseAnswers(question?.answers);
      const index = answers.findIndex((a) => a.id === answerId);
      if (index < 0) throw new functions.https.HttpsError('not-found', 'Answer not found');
      if (answers[index].userId === uid) {
        throw new functions.https.HttpsError('invalid-argument', 'You cannot accept your own answer');
      }
      acceptedUserId = answers[index].userId || null;

      const updated = answers.map((a, i) => stripUndefinedDeep({ ...a, isBest: i === index }));

      if (!post.question || typeof post.question !== 'object' || Array.isArray(post.question)) {
        t.update(postRef, {
          question: stripUndefinedDeep({ ...(question || {}), answers: updated, acceptedAnswerId: answerId, closed: true }),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        t.update(postRef, {
          'question.answers': updated,
          'question.acceptedAnswerId': answerId,
          'question.closed': true,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    });

    if (acceptedUserId) {
      await awardXpSafe(acceptedUserId, 'answer_accepted', { source: `${postId}_${answerId}` });
      // The answer author is the one person who needs to know their answer was
      // accepted; acceptance previously changed the post and awarded XP with no
      // inbox row or push at all.
      if (acceptedUserId !== uid) {
        try {
          await writeNotification(acceptedUserId, {
            type: 'answer_accepted',
            title: 'Answer accepted',
            message: authorName ? `${authorName} accepted your answer` : 'Your answer was accepted',
            senderId: uid,
            senderName: authorName,
            metadata: { postId, answerId },
            actionUrl: `/post/${postId}`,
          });
          await enqueuePush(acceptedUserId, {
            type: 'answer_accepted',
            senderId: uid,
            title: 'Your answer was accepted',
            body: authorName ? `${authorName} accepted your answer` : 'Your answer was accepted',
            data: { postId, answerId },
          });
        } catch (notifyErr) {
          log('WARN', 'Q&A acceptance notification failed', {
            postId, answerId, recipientId: acceptedUserId, error: notifyErr.message,
          });
        }
      }
    }

    return { success: true };
  } catch (err) {
    mapUnexpectedError('acceptAnswer', err);
  }
});
