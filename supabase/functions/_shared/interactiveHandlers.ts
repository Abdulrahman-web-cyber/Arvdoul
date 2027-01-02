// supabase/functions/_shared/interactiveHandlers.ts
//
// Server-authoritative handlers for Arvdoul interactive content executed on
// Supabase Edge Functions (Firebase Spark compatible — zero Cloud Functions):
//   - Standalone Polls: votePoll, getMyPollVotes
//   - Post-embedded Polls: votePostPoll
//   - Q&A: addAnswer, editAnswer, deleteAnswer, castAnswerVote, acceptAnswer
//   - Post Analytics & Safety: recordPostView, reportContent / report* aliases
//
// Every mutation uses Firestore REST v1 optimistic compare-and-swap
// (`currentDocument.updateTime`) + `currentDocument.exists: false` dedupe docs
// inside atomic `:commit` batches, retrying up to 3 times on concurrent conflict.

import {
  encodeFirestoreFields,
  firestoreBatchGetDocs,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestorePatchDoc,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  isFirestoreConflictError,
} from './firebaseAdminRest.ts';
import { dispatchAuthoritativeNotification } from './notificationPipeline.ts';
import { awardXpSafeInternal } from './progressionHandlers.ts';
import { hashString } from './progressionHandlers.ts';
import {
  GatewayHttpError,
  checkBlockedPairServer,
  checkIsAdminCaller,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const MAX_ANSWER_LENGTH = 5000;
const MAX_ANSWERS = 200;
const MAX_CAS_RETRIES = 3;
const AUTO_HIDE_REPORT_THRESHOLD = 3;

// Only targets with a reversible read gate are auto-hidden. A story/message
// report is queued for a human instead of being half-hidden.
const AUTO_HIDE_TARGETS: Record<string, { collection: string; fields: Record<string, unknown> }> = {
  post: { collection: 'posts', fields: { status: 'under_review', moderationStatus: 'under_review' } },
  video: { collection: 'videos', fields: { status: 'under_review', moderationStatus: 'under_review' } },
  comment: { collection: 'comments', fields: { isHidden: true, moderationStatus: 'under_review' } },
};

function requireFirebaseAdmin(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function stripHtml(value: unknown): string {
  return String(value || '').replace(/<[^>]*>/g, '').trim();
}

function sanitizeKeyPart(value: unknown, maxLen = 100): string {
  return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, maxLen);
}

function parseTimestampMs(raw: unknown): number | null {
  if (!raw) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const ms = new Date(raw).getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof raw === 'object' && raw !== null && 'seconds' in raw) {
    const s = Number((raw as { seconds?: unknown }).seconds);
    return Number.isFinite(s) ? s * 1000 : null;
  }
  return null;
}

/**
 * Largest-remainder integer percentages so shares sum to exactly 100 when
 * total > 0 (never 99% or 101% due to independent rounding).
 */
function computePercentages(options: Array<Record<string, unknown>>, total: number): number[] {
  if (total <= 0 || options.length === 0) return options.map(() => 0);
  const raw = options.map((o, idx) => {
    const v = Math.max(0, Number(o.votes) || 0);
    const exact = (v / total) * 100;
    return { idx, floor: Math.floor(exact), frac: exact - Math.floor(exact), votes: v };
  });
  const sumVotes = raw.reduce((acc, r) => acc + r.votes, 0);
  const result = raw.map((r) => r.floor);
  if (sumVotes === total) {
    let remainder = 100 - result.reduce((acc, n) => acc + n, 0);
    const byFrac = [...raw].sort((a, b) => b.frac - a.frac || b.votes - a.votes || a.idx - b.idx);
    for (let i = 0; i < byFrac.length && remainder > 0; i += 1) {
      result[byFrac[i].idx] += 1;
      remainder -= 1;
    }
  }
  return result;
}

function stripInternalDocFields(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k.startsWith('__')) continue;
    out[k] = v;
  }
  return out;
}

function normalizeAnswersList(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((a) => (typeof a === 'string' ? { answer: a } : a))
    .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object' && !Array.isArray(a)))
    .map((a) => ({ ...a }));
}

function normalizeQuestionDoc(raw: unknown, postData: Record<string, unknown> | null): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const text =
      (typeof obj.text === 'string' && obj.text.trim()) ||
      (typeof obj.question === 'string' && obj.question.trim()) ||
      (typeof postData?.content === 'string' ? postData.content.trim() : '') ||
      '';
    return {
      ...obj,
      text,
      bounty: Number(obj.bounty) || 0,
      closed: obj.closed === true,
      answers: normalizeAnswersList(obj.answers),
    };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) return { text: trimmed, bounty: 0, closed: false, answers: [] };
  }
  if (postData?.type === 'question') {
    return {
      text: typeof postData.content === 'string' ? postData.content.trim() : '',
      bounty: 0,
      closed: false,
      answers: [],
    };
  }
  return null;
}

function normalizePollOptions(rawOptions: unknown, defaultPrefix: 'opt-' | 'opt_'): Array<Record<string, unknown>> {
  if (!Array.isArray(rawOptions)) return [];
  return rawOptions.map((o, idx) => {
    if (typeof o === 'string') {
      return { id: `${defaultPrefix}${idx}`, text: o, votes: 0 };
    }
    const obj = o && typeof o === 'object' ? (o as Record<string, unknown>) : {};
    return {
      ...obj,
      id: obj.id ?? `${defaultPrefix}${idx}`,
      text: obj.text ?? obj.label ?? '',
      votes: Number.isFinite(Number(obj.votes)) ? Math.max(0, Number(obj.votes)) : 0,
    };
  });
}

function findPollOptionIndex(options: Array<Record<string, unknown>>, rawOptionKey: string): number {
  const normalizedSuffix = rawOptionKey.startsWith('opt_')
    ? rawOptionKey.slice(4).trim()
    : rawOptionKey.replace(/^opt[-_]/, '');
  return options.findIndex((o, idx) => {
    const oid = String(o?.id ?? `opt-${idx}`);
    return (
      oid === rawOptionKey ||
      oid === normalizedSuffix ||
      oid.replace(/^opt[-_]/, '') === normalizedSuffix
    );
  });
}

async function withCasRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (isFirestoreConflictError(err) && attempt < MAX_CAS_RETRIES - 1) {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new GatewayHttpError(409, 'functions/aborted', 'Concurrent update conflict. Please try again.');
}

// ---------------------------------------------------------------------------
// Standalone Polls: `votePoll` & `getMyPollVotes`
// ---------------------------------------------------------------------------
export async function handleVotePoll(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `vote_poll:${caller.uid}`, 30, 60);

  const pollId = typeof body.pollId === 'string' ? body.pollId.trim() : '';
  const hasOptionId = body.optionId !== undefined && body.optionId !== null && String(body.optionId).trim() !== '';
  if (!pollId || pollId.includes('/') || !hasOptionId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'pollId and optionId are required.');
  }
  if (Number(body.wagerCoins || 0) > 0) {
    throw new GatewayHttpError(
      409,
      'functions/failed-precondition',
      'Prediction wagers are not available: there is no settlement engine to pay out or refund a pool.',
    );
  }
  const rawOptionKey = String(body.optionId).trim();
  const voteDocPath = `poll_votes/${caller.uid}_${pollId}`;

  const outcome = await withCasRetry(async () => {
    const [poll, existingVote] = await Promise.all([
      firestoreGetDoc(`polls/${pollId}`, { useAdmin: true }),
      firestoreGetDoc(voteDocPath, { useAdmin: true }),
    ]);
    if (!poll) throw new GatewayHttpError(404, 'functions/not-found', 'Poll not found.');
    if (existingVote) throw new GatewayHttpError(409, 'functions/already-exists', 'You have already voted on this poll.');

    const creatorId = String(poll.creatorId || '');
    if (creatorId && creatorId !== caller.uid && await checkBlockedPairServer(caller.uid, creatorId, caller.token)) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'You cannot vote on this poll.');
    }

    if (poll.status === 'closed') {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This poll has closed.');
    }
    const endMs = parseTimestampMs(poll.endsAt || poll.closesAt);
    if (endMs !== null && endMs < Date.now()) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This poll has closed.');
    }

    const options = normalizePollOptions(poll.options, 'opt-');
    const targetIndex = findPollOptionIndex(options, rawOptionKey);
    if (targetIndex < 0) throw new GatewayHttpError(400, 'functions/invalid-argument', 'Option not found.');
    const matchedOptionId = String(options[targetIndex].id);

    const baseTotal = Number.isFinite(Number(poll.totalVotes))
      ? Math.max(Number(poll.totalVotes), options.reduce((s, o) => s + (Number(o.votes) || 0), 0))
      : options.reduce((s, o) => s + (Number(o.votes) || 0), 0);
    options[targetIndex].votes = (Number(options[targetIndex].votes) || 0) + 1;
    const newTotal = baseTotal + 1;
    const pcts = computePercentages(options, newTotal);
    options.forEach((o, i) => {
      o.percentage = pcts[i];
    });

    const updateTime = typeof poll.__updateTime === 'string' ? poll.__updateTime : undefined;
    try {
      await firestoreCommitWrites([
        {
          update: {
            name: fullFirestoreDocResourceName(`polls/${pollId}`),
            fields: encodeFirestoreFields({
              options,
              totalVotes: newTotal,
              updatedAt: new Date(),
            }),
          },
          updateMask: { fieldPaths: ['options', 'totalVotes', 'updatedAt'] },
          ...(updateTime ? { currentDocument: { updateTime } } : {}),
        },
        {
          update: {
            name: fullFirestoreDocResourceName(voteDocPath),
            fields: encodeFirestoreFields({
              pollId,
              optionId: matchedOptionId,
              optionIndex: targetIndex,
              userId: caller.uid,
              votedAt: new Date(),
            }),
          },
          currentDocument: { exists: false },
        },
      ]);
    } catch (err) {
      if (isFirestoreConflictError(err)) {
        const recheck = await firestoreGetDoc(voteDocPath, { useAdmin: true });
        if (recheck) {
          throw new GatewayHttpError(409, 'functions/already-exists', 'You have already voted on this poll.');
        }
      }
      throw err;
    }

    return {
      creatorId,
      poll: {
        id: pollId,
        ...stripInternalDocFields(poll),
        options,
        totalVotes: newTotal,
        hasVoted: matchedOptionId,
      },
    };
  });

  if (outcome.creatorId && outcome.creatorId !== caller.uid) {
    const senderName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: outcome.creatorId,
      type: 'poll_vote',
      title: 'New vote on your poll',
      message: `${senderName} voted on your poll`,
      senderId: caller.uid,
      senderName,
      actionUrl: '/polls',
      metadata: { pollId, targetId: pollId, targetType: 'poll' },
      idempotencyKey: `poll_vote_${pollId}_${caller.uid}`,
    }).catch(() => null);
  }

  // Best-effort server-authoritative civic vote XP (idempotent per poll).
  await awardXpSafeInternal(supabase, caller.uid, 'civic_vote_cast', { source: `poll_${pollId}` });

  return { success: true, poll: outcome.poll };
}

export async function handleGetMyPollVotes(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `get_my_poll_votes:${caller.uid}`, 60, 60);

  const rawIds = Array.isArray(body.pollIds) ? body.pollIds : [];
  const pollIds = Array.from(new Set(
    rawIds
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0 && !id.includes('/'))
      .map((id) => id.trim()),
  )).slice(0, 50);

  if (pollIds.length === 0) return { success: true, votes: {} };

  const paths = pollIds.map((id) => `poll_votes/${caller.uid}_${id}`);
  const docsMap = await firestoreBatchGetDocs(paths, { useAdmin: true });
  const votes: Record<string, string> = {};
  pollIds.forEach((pollId, idx) => {
    const doc = docsMap[paths[idx]];
    const optId = typeof doc?.optionId === 'string' ? doc.optionId : null;
    if (optId) votes[pollId] = optId;
  });
  return { success: true, votes };
}

// ---------------------------------------------------------------------------
// Post-Embedded Polls: `votePostPoll`
// ---------------------------------------------------------------------------
export async function handleVotePostPoll(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `vote_post_poll:${caller.uid}`, 30, 60);

  const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
  const hasOptionId = body.optionId !== undefined && body.optionId !== null && String(body.optionId).trim() !== '';
  if (!postId || postId.includes('/') || !hasOptionId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId and optionId are required.');
  }
  const rawOptionKey = String(body.optionId).trim();

  const outcome = await withCasRetry(async () => {
    const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true });
    if (!post || post.isDeleted === true) {
      throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
    }
    const authorId = String(post.authorId || '');
    if (authorId && authorId !== caller.uid && await checkBlockedPairServer(caller.uid, authorId, caller.token)) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'You cannot vote on this poll.');
    }
    const poll = post.poll && typeof post.poll === 'object' && !Array.isArray(post.poll)
      ? (post.poll as Record<string, unknown>)
      : null;
    if (!poll || !Array.isArray(poll.options) || poll.options.length === 0) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This post has no poll.');
    }
    if (poll.closed === true || poll.isClosed === true) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This poll has closed.');
    }
    const closesMs = parseTimestampMs(poll.closesAt || poll.endsAt);
    if (closesMs !== null && closesMs < Date.now()) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This poll has closed.');
    }

    const options = normalizePollOptions(poll.options, 'opt_');
    const targetIndex = findPollOptionIndex(options, rawOptionKey);
    if (targetIndex < 0) {
      throw new GatewayHttpError(400, 'functions/invalid-argument', 'Option not found.');
    }
    const matchedOptionId = String(options[targetIndex].id);
    const allowMultiple = poll.allowMultiple === true;
    const voteId = allowMultiple ? `${caller.uid}_${matchedOptionId}` : caller.uid;
    const voteDocPath = `posts/${postId}/poll_votes/${voteId}`;

    const existingVote = await firestoreGetDoc(voteDocPath, { useAdmin: true });
    if (existingVote) {
      throw new GatewayHttpError(409, 'functions/already-exists', 'You have already voted on this poll.');
    }

    const baseTotal = Number.isFinite(Number(poll.totalVotes))
      ? Math.max(Number(poll.totalVotes), options.reduce((s, o) => s + (Number(o.votes) || 0), 0))
      : options.reduce((s, o) => s + (Number(o.votes) || 0), 0);
    options[targetIndex].votes = (Number(options[targetIndex].votes) || 0) + 1;
    const totalVotes = baseTotal + 1;
    const pcts = computePercentages(options, totalVotes);
    options.forEach((o, i) => {
      o.percentage = pcts[i];
    });

    const nextPoll = {
      ...poll,
      options,
      totalVotes,
    };
    const updateTime = typeof post.__updateTime === 'string' ? post.__updateTime : undefined;
    const writes: Array<Record<string, unknown>> = [
      {
        update: {
          name: fullFirestoreDocResourceName(`posts/${postId}`),
          fields: encodeFirestoreFields({
            poll: nextPoll,
            updatedAt: new Date(),
          }),
        },
        updateMask: { fieldPaths: ['poll', 'updatedAt'] },
        updateTransforms: [
          { fieldPath: 'stats.pollVotes', increment: { integerValue: '1' } },
        ],
        ...(updateTime ? { currentDocument: { updateTime } } : {}),
      },
      {
        update: {
          name: fullFirestoreDocResourceName(voteDocPath),
          fields: encodeFirestoreFields({
            userId: caller.uid,
            optionId: matchedOptionId,
            optionIndex: targetIndex,
            votedAt: new Date(),
          }),
        },
        currentDocument: { exists: false },
      },
    ];

    try {
      await firestoreCommitWrites(writes);
    } catch (err) {
      if (isFirestoreConflictError(err)) {
        const recheck = await firestoreGetDoc(voteDocPath, { useAdmin: true });
        if (recheck) {
          throw new GatewayHttpError(409, 'functions/already-exists', 'You have already voted on this poll.');
        }
      }
      throw err;
    }

    return { authorId, options, totalVotes, matchedOptionId };
  });

  // The vote is committed. Notification and XP are secondary effects and must
  // not keep the caller waiting until the gateway deadline; run them after the
  // response when the runtime supports waitUntil, otherwise await them.
  const postVoteEffects = (async () => {
    if (outcome.authorId && outcome.authorId !== caller.uid) {
      const senderName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);
      await dispatchAuthoritativeNotification(supabase, {
        recipientId: outcome.authorId,
        type: 'poll_vote',
        title: 'New vote on your poll',
        message: `${senderName} voted on your poll`,
        senderId: caller.uid,
        senderName,
        actionUrl: `/post/${postId}`,
        metadata: { postId, targetId: postId, targetType: 'post' },
        idempotencyKey: `post_poll_vote_${postId}_${caller.uid}`,
      }).catch(() => null);
    }
    await awardXpSafeInternal(supabase, caller.uid, 'civic_vote_cast', { source: `post_poll_${postId}` }).catch(() => null);
  })();
  const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (typeof edgeRuntime?.waitUntil === 'function') {
    edgeRuntime.waitUntil(postVoteEffects);
  } else {
    await postVoteEffects;
  }

  return {
    success: true,
    options: outcome.options,
    totalVotes: outcome.totalVotes,
    optionId: outcome.matchedOptionId,
  };
}

// ---------------------------------------------------------------------------
// Q&A: `addAnswer`, `editAnswer`, `deleteAnswer`, `castAnswerVote`, `acceptAnswer`
// ---------------------------------------------------------------------------
export async function handleAddAnswer(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `add_answer:${caller.uid}`, 20, 60);

  const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
  const text = stripHtml(body.answer).slice(0, MAX_ANSWER_LENGTH);
  if (!postId || postId.includes('/')) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid postId is required.');
  }
  if (!text) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Answer cannot be empty.');
  }

  const safeKey = typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
    ? sanitizeKeyPart(body.idempotencyKey.trim(), 120)
    : '';
  const dedupePath = safeKey
    ? `answer_idempotency/${sanitizeKeyPart(caller.uid, 64)}_${sanitizeKeyPart(postId, 64)}_${safeKey}`
    : null;
  const generatedAnswerId = `ans_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const outcome = await withCasRetry(async () => {
    if (dedupePath) {
      const existingDedupe = await firestoreGetDoc(dedupePath, { useAdmin: true });
      if (existingDedupe?.answerId) {
        return { answerId: String(existingDedupe.answerId), replayed: true, authorId: '' };
      }
    }
    const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true });
    if (!post || post.isDeleted === true) {
      throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
    }
    const authorId = String(post.authorId || '');
    if (authorId && authorId !== caller.uid && await checkBlockedPairServer(caller.uid, authorId, caller.token)) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'You cannot answer this question.');
    }
    const question = normalizeQuestionDoc(post.question, post);
    if (!question) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This post has no question.');
    }
    if (question.closed === true) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This question is closed.');
    }
    const answers = normalizeAnswersList(question.answers);
    if (answers.length >= MAX_ANSWERS) {
      throw new GatewayHttpError(409, 'functions/failed-precondition', 'This question has reached its answer limit.');
    }

    const answerObj: Record<string, unknown> = {
      id: generatedAnswerId,
      userId: caller.uid,
      userName: String(callerDoc?.displayName || callerDoc?.name || callerDoc?.username || 'A member').slice(0, 80),
      userPhoto: typeof callerDoc?.photoURL === 'string' ? callerDoc.photoURL : '',
      userReputation: typeof callerDoc?.reputation === 'number' ? callerDoc.reputation : null,
      answer: text,
      upvotes: 0,
      downvotes: 0,
      isBest: false,
      createdAt: new Date().toISOString(),
    };
    answers.push(answerObj);

    const nextQuestion = { ...question, answers };
    const updateTime = typeof post.__updateTime === 'string' ? post.__updateTime : undefined;
    const writes: Array<Record<string, unknown>> = [
      {
        update: {
          name: fullFirestoreDocResourceName(`posts/${postId}`),
          fields: encodeFirestoreFields({ question: nextQuestion, updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['question', 'updatedAt'] },
        ...(updateTime ? { currentDocument: { updateTime } } : {}),
      },
    ];
    if (dedupePath) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(dedupePath),
          fields: encodeFirestoreFields({
            answerId: generatedAnswerId,
            userId: caller.uid,
            postId,
            createdAt: new Date(),
            expireAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          }),
        },
        currentDocument: { exists: false },
      });
    }
    await firestoreCommitWrites(writes);
    return { answerId: generatedAnswerId, replayed: false, authorId, answer: answerObj };
  });

  if (!outcome.replayed && outcome.authorId && outcome.authorId !== caller.uid) {
    const senderName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: outcome.authorId,
      type: 'question_answer',
      title: `${senderName} answered your question`,
      message: text.slice(0, 140),
      senderId: caller.uid,
      senderName,
      actionUrl: `/post/${postId}`,
      metadata: { postId, answerId: outcome.answerId, targetId: postId, targetType: 'post' },
      idempotencyKey: `question_answer_${outcome.answerId}`,
    }).catch(() => null);
  }

  if (!outcome.replayed) {
    await awardXpSafeInternal(supabase, caller.uid, 'answer_created', { source: outcome.answerId });
  }

  return { success: true, answerId: outcome.answerId, replayed: outcome.replayed };
}

export async function handleEditAnswer(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `edit_answer:${caller.uid}`, 30, 60);

  const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
  const answerId = typeof body.answerId === 'string' ? body.answerId.trim() : '';
  const text = stripHtml(body.answer).slice(0, MAX_ANSWER_LENGTH);
  if (!postId || postId.includes('/') || !answerId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId and answerId are required.');
  }
  if (!text) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Answer cannot be empty.');
  }

  await withCasRetry(async () => {
    const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true });
    if (!post || post.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
    const question = normalizeQuestionDoc(post.question, post);
    if (!question) throw new GatewayHttpError(409, 'functions/failed-precondition', 'This post has no question.');
    const answers = normalizeAnswersList(question.answers);
    const index = answers.findIndex((a) => a.id === answerId);
    if (index < 0) throw new GatewayHttpError(404, 'functions/not-found', 'Answer not found.');
    if (answers[index].userId !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'You can only edit your own answer.');
    }
    answers[index] = {
      ...answers[index],
      answer: text,
      editedAt: new Date().toISOString(),
    };
    const updateTime = typeof post.__updateTime === 'string' ? post.__updateTime : undefined;
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(`posts/${postId}`),
          fields: encodeFirestoreFields({ question: { ...question, answers }, updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['question', 'updatedAt'] },
        ...(updateTime ? { currentDocument: { updateTime } } : {}),
      },
    ]);
  });

  return { success: true };
}

export async function handleDeleteAnswer(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `delete_answer:${caller.uid}`, 30, 60);

  const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
  const answerId = typeof body.answerId === 'string' ? body.answerId.trim() : '';
  if (!postId || postId.includes('/') || !answerId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId and answerId are required.');
  }

  const adminCaller = await checkIsAdminCaller(caller).catch(() => false);
  await withCasRetry(async () => {
    const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true });
    if (!post || post.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
    const question = normalizeQuestionDoc(post.question, post);
    if (!question) throw new GatewayHttpError(409, 'functions/failed-precondition', 'This post has no question.');
    const answers = normalizeAnswersList(question.answers);
    const index = answers.findIndex((a) => a.id === answerId);
    if (index < 0) throw new GatewayHttpError(404, 'functions/not-found', 'Answer not found.');
    const ownerId = String(answers[index].userId || '');
    const postAuthorId = String(post.authorId || '');
    if (ownerId !== caller.uid && postAuthorId !== caller.uid && !adminCaller) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'You cannot delete this answer.');
    }
    const wasAccepted = question.acceptedAnswerId === answerId || answers[index].isBest === true;
    answers.splice(index, 1);
    const nextQuestion: Record<string, unknown> = { ...question, answers };
    if (wasAccepted) {
      nextQuestion.acceptedAnswerId = null;
      nextQuestion.closed = false;
    }
    const updateTime = typeof post.__updateTime === 'string' ? post.__updateTime : undefined;
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(`posts/${postId}`),
          fields: encodeFirestoreFields({ question: nextQuestion, updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['question', 'updatedAt'] },
        ...(updateTime ? { currentDocument: { updateTime } } : {}),
      },
    ]);
  });

  return { success: true };
}

export async function handleCastAnswerVote(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `cast_answer_vote:${caller.uid}`, 60, 60);

  const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
  const answerId = typeof body.answerId === 'string' ? body.answerId.trim() : '';
  if (!postId || postId.includes('/') || !answerId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId and answerId are required.');
  }
  const newVote = body.direction === 'up' ? 'up' : body.direction === 'down' ? 'down' : null;
  const voteDocPath = `posts/${postId}/answer_votes/${sanitizeKeyPart(answerId, 80)}_${sanitizeKeyPart(caller.uid, 64)}`;

  const result = await withCasRetry(async () => {
    const [post, voteDoc] = await Promise.all([
      firestoreGetDoc(`posts/${postId}`, { useAdmin: true }),
      firestoreGetDoc(voteDocPath, { useAdmin: true }),
    ]);
    if (!post || post.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
    const postAuthorId = String(post.authorId || '');
    if (postAuthorId && postAuthorId !== caller.uid && await checkBlockedPairServer(caller.uid, postAuthorId, caller.token)) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'You cannot vote on this answer.');
    }
    const question = normalizeQuestionDoc(post.question, post);
    if (!question) throw new GatewayHttpError(409, 'functions/failed-precondition', 'This post has no question.');
    const answers = normalizeAnswersList(question.answers);
    const index = answers.findIndex((a) => a.id === answerId);
    if (index < 0) throw new GatewayHttpError(404, 'functions/not-found', 'Answer not found.');

    const previousVote = typeof voteDoc?.direction === 'string' ? voteDoc.direction : null;
    const answer = { ...answers[index] };
    let upvotes = typeof answer.upvotes === 'number' ? answer.upvotes : 0;
    let downvotes = typeof answer.downvotes === 'number' ? answer.downvotes : 0;
    if (previousVote === 'up') upvotes -= 1;
    if (previousVote === 'down') downvotes -= 1;
    if (newVote === 'up') upvotes += 1;
    if (newVote === 'down') downvotes += 1;
    answer.upvotes = Math.max(0, upvotes);
    answer.downvotes = Math.max(0, downvotes);
    answers[index] = answer;

    const updateTime = typeof post.__updateTime === 'string' ? post.__updateTime : undefined;
    const writes: Array<Record<string, unknown>> = [
      {
        update: {
          name: fullFirestoreDocResourceName(`posts/${postId}`),
          fields: encodeFirestoreFields({ question: { ...question, answers }, updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['question', 'updatedAt'] },
        ...(updateTime ? { currentDocument: { updateTime } } : {}),
      },
    ];
    if (newVote) {
      writes.push({
        update: {
          name: fullFirestoreDocResourceName(voteDocPath),
          fields: encodeFirestoreFields({
            userId: caller.uid,
            answerId,
            direction: newVote,
            updatedAt: new Date(),
          }),
        },
      });
    } else if (voteDoc) {
      writes.push({ delete: fullFirestoreDocResourceName(voteDocPath) });
    }
    await firestoreCommitWrites(writes);
    return { answer, vote: newVote };
  });

  return { success: true, answer: result.answer, vote: result.vote };
}

export async function handleAcceptAnswer(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  callerDoc: Record<string, unknown> | null,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `accept_answer:${caller.uid}`, 30, 60);

  const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
  const answerId = typeof body.answerId === 'string' ? body.answerId.trim() : '';
  if (!postId || postId.includes('/') || !answerId) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'postId and answerId are required.');
  }

  const outcome = await withCasRetry(async () => {
    const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true });
    if (!post || post.isDeleted === true) throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
    if (post.authorId !== caller.uid) {
      throw new GatewayHttpError(403, 'functions/permission-denied', 'Only the question author can accept an answer.');
    }
    const question = normalizeQuestionDoc(post.question, post);
    if (!question) throw new GatewayHttpError(409, 'functions/failed-precondition', 'This post has no question.');
    const answers = normalizeAnswersList(question.answers);
    const index = answers.findIndex((a) => a.id === answerId);
    if (index < 0) throw new GatewayHttpError(404, 'functions/not-found', 'Answer not found.');
    const acceptedUserId = typeof answers[index].userId === 'string' ? answers[index].userId : '';
    const updatedAnswers = answers.map((a, i) => ({ ...a, isBest: i === index }));
    const updateTime = typeof post.__updateTime === 'string' ? post.__updateTime : undefined;
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(`posts/${postId}`),
          fields: encodeFirestoreFields({
            question: { ...question, answers: updatedAnswers, acceptedAnswerId: answerId, closed: true },
            updatedAt: new Date(),
          }),
        },
        updateMask: { fieldPaths: ['question', 'updatedAt'] },
        ...(updateTime ? { currentDocument: { updateTime } } : {}),
      },
    ]);
    return { acceptedUserId };
  });

  if (outcome.acceptedUserId && outcome.acceptedUserId !== caller.uid) {
    const senderName = String(callerDoc?.displayName || callerDoc?.username || 'A member').slice(0, 80);
    await dispatchAuthoritativeNotification(supabase, {
      recipientId: outcome.acceptedUserId,
      type: 'answer_accepted',
      title: 'Your answer was accepted!',
      message: `${senderName} marked your answer as the best answer`,
      senderId: caller.uid,
      senderName,
      actionUrl: `/post/${postId}`,
      metadata: { postId, answerId, targetId: postId, targetType: 'post' },
      idempotencyKey: `answer_accepted_${postId}_${answerId}`,
    }).catch(() => null);
  }

  if (outcome.acceptedUserId && outcome.acceptedUserId !== caller.uid) {
    await awardXpSafeInternal(supabase, outcome.acceptedUserId, 'answer_accepted', {
      source: `${postId}_${answerId}`,
    });
  }

  return { success: true };
}

// ---------------------------------------------------------------------------
// Post view dedupe (`recordPostView`) & Reports (`report*`)
// ---------------------------------------------------------------------------
export async function handleRecordPostView(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `post_view:${caller.uid}`, 120, 60);
  const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
  if (!postId || postId.includes('/')) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'Valid postId is required.');
  }
  const post = await firestoreGetDoc(`posts/${postId}`, { useAdmin: true }).catch(() => null);
  if (!post) {
    throw new GatewayHttpError(404, 'functions/not-found', 'Post not found.');
  }
  if (post.isDeleted === true || post.status === 'deleted' || post.moderationStatus === 'removed') {
    throw new GatewayHttpError(404, 'functions/not-found', 'Post is unavailable.');
  }
  if (String(post.authorId || '') === caller.uid) {
    return { success: true, counted: false, reason: 'self-view' };
  }
  if (await checkBlockedPairServer(caller.uid, String(post.authorId || ''), caller.token)) {
    throw new GatewayHttpError(403, 'functions/permission-denied', 'Post is unavailable.');
  }
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const viewPath = `posts/${postId}/views/${caller.uid}_${day}`;
  // Shard allocation is stable for a viewer/day, so a retry lands on the same
  // shard; Math.random() here was flagged as an insecure PRNG and gave no
  // distribution benefit over a hash.
  const shardIndex = parseInt(hashString(`${caller.uid}:${day}`), 36) % 10;
  const shardPath = `counter_shards/${hashString(`posts/${postId}`)}__views__${shardIndex}`;
  try {
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(viewPath),
          fields: encodeFirestoreFields({ userId: caller.uid, day, createdAt: new Date() }),
        },
        currentDocument: { exists: false },
      },
      {
        transform: {
          document: fullFirestoreDocResourceName(`posts/${postId}`),
          fieldTransforms: [
            { fieldPath: 'stats.views', increment: { integerValue: '1' } },
            { fieldPath: 'viewsCount', increment: { integerValue: '1' } },
          ],
        },
      },
      {
        transform: {
          document: fullFirestoreDocResourceName(shardPath),
          fieldTransforms: [{ fieldPath: 'value', increment: { integerValue: '1' } }],
        },
      },
    ]);
    return { success: true, counted: true };
  } catch (err) {
    if (isFirestoreConflictError(err)) {
      return { success: true, counted: false };
    }
    throw err;
  }
}

export async function handleReportContent(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  targetType: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireFirebaseAdmin();
  await enforceRateLimit(supabase, `report:${caller.uid}`, 20, 60);

  const targetId = String(body.targetId || body.postId || body.commentId || body.userId || body.storyId || '').trim();
  const reason = stripHtml(body.reason || 'Reported content').slice(0, 160);
  const details = stripHtml(body.details || '').slice(0, 1500);
  if (!targetId || targetId.includes('/') || targetId.includes('..')) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid targetId is required.');
  }
  if (!/^[a-z_]{2,24}$/.test(targetType)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid targetType is required.');
  }
  const reportId = `${sanitizeKeyPart(caller.uid, 48)}_${sanitizeKeyPart(targetType, 24)}_${sanitizeKeyPart(targetId, 80)}`;
  const reportPath = `reports/${reportId}`;
  const countPath = `report_counts/${sanitizeKeyPart(targetType, 24)}_${sanitizeKeyPart(targetId, 80)}`;
  try {
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(reportPath),
          fields: encodeFirestoreFields({
            id: reportId,
            reporterId: caller.uid,
            targetType,
            targetId,
            reason,
            details,
            status: 'pending',
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
        },
        currentDocument: { exists: false },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(countPath),
          fields: encodeFirestoreFields({ targetType, targetId, updatedAt: new Date() }),
        },
        updateMask: { fieldPaths: ['targetType', 'targetId', 'updatedAt'] },
        updateTransforms: [{ fieldPath: 'reportCount', increment: { integerValue: '1' } }],
      },
    ]);
  } catch (err) {
    if (isFirestoreConflictError(err)) {
      return { success: true, reportId, duplicate: true };
    }
    throw err;
  }

  const rule = AUTO_HIDE_TARGETS[targetType];
  if (rule) {
    const counts = await firestoreGetDoc(countPath, { useAdmin: true }).catch(() => null);
    const reportCount = Number(counts?.reportCount || 0);
    if (reportCount >= AUTO_HIDE_REPORT_THRESHOLD) {
      const targetPath = `${rule.collection}/${targetId}`;
      const target = await firestoreGetDoc(targetPath, { useAdmin: true }).catch(() => null);
      const alreadyRemoved = !target
        || target.isDeleted === true
        || target.status === 'removed'
        || target.moderationStatus === 'rejected';
      if (!alreadyRemoved) {
        await firestorePatchDoc(targetPath, {
          ...rule.fields,
          updatedAt: new Date(),
        }, { useAdmin: true, fieldPaths: [...Object.keys(rule.fields), 'updatedAt'] });
      }
    }
  }

  return { success: true, reportId, duplicate: false };
}
