// supabase/functions/_shared/quizHandlers.ts
//
// Quiz questions are public to viewers who can see the Vibe. The answer key is
// never stored on the public quiz document; it lives in the server-only
// `quiz_answer_keys` collection and is read with Admin credentials. An answer
// is recorded by this handler inside a Firestore update-time precondition, so a
// direct client write can neither learn the key nor double-record an answer.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encodeFirestoreFields,
  firestoreCommitWrites,
  firestoreGetDoc,
  fullFirestoreDocResourceName,
  getFirebaseAdminAvailability,
  isFirestoreConflictError,
} from './firebaseAdminRest.ts';
import {
  GatewayHttpError,
  enforceRateLimit,
  type VerifiedCaller,
} from './supabaseClient.ts';

const QUIZ_ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;

function requireAdminCreds(): void {
  if (!getFirebaseAdminAvailability().configured) {
    throw new GatewayHttpError(
      503,
      'functions/unavailable',
      'Server database credentials are not configured yet (FIREBASE_SERVICE_ACCOUNT_JSON).',
    );
  }
}

function cleanId(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!QUIZ_ID_RE.test(value)) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid storyId and quizId are required.');
  }
  return value;
}

function publicQuizView(
  quiz: Record<string, unknown>,
  answerKey: Record<string, unknown> | null,
  answered: Record<string, unknown> | null,
): Record<string, unknown> {
  const revealed = answered !== null;
  return {
    id: String(quiz.__id || ''),
    question: String(quiz.question || ''),
    options: Array.isArray(quiz.options) ? quiz.options.map(String) : [],
    answers: revealed && quiz.answers && typeof quiz.answers === 'object' ? quiz.answers : {},
    correctOption: revealed ? Number(answerKey?.correctOption ?? 0) : null,
    answered: revealed ? Number(answered?.option ?? 0) : null,
    isCorrect: revealed ? answered?.isCorrect === true : null,
  };
}

export async function handleGetQuiz(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  const storyId = cleanId(body.storyId);
  const quizId = cleanId(body.quizId);
  await enforceRateLimit(supabase, `quiz_get:${caller.uid}`, 120, 60);

  // The caller-token read keeps Firestore's existing Vibe visibility rules in
  // force. The answer key is fetched separately with Admin credentials.
  const quiz = await firestoreGetDoc(`stories/${storyId}/quizzes/${quizId}`, {
    callerToken: caller.token,
    useAdmin: false,
  });
  if (!quiz) return { success: true, quiz: null, answered: null };
  const answerKey = await firestoreGetDoc(`quiz_answer_keys/${storyId}_${quizId}`, { useAdmin: true })
    .catch(() => null);
  const response = await firestoreGetDoc(`quiz_responses/${storyId}_${quizId}_${caller.uid}`, { useAdmin: true })
    .catch(() => null);
  return { success: true, quiz: publicQuizView(quiz, answerKey, response) };
}

export async function handleAnswerQuiz(
  supabase: SupabaseClient,
  caller: VerifiedCaller,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  requireAdminCreds();
  const storyId = cleanId(body.storyId);
  const quizId = cleanId(body.quizId);
  const optionIndex = Number(body.optionIndex);
  if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex > 3) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'A valid option index is required.');
  }
  await enforceRateLimit(supabase, `quiz_answer:${caller.uid}`, 30, 60);

  const quizPath = `stories/${storyId}/quizzes/${quizId}`;
  const quiz = await firestoreGetDoc(quizPath, { callerToken: caller.token, useAdmin: false });
  if (!quiz) throw new GatewayHttpError(404, 'functions/not-found', 'Quiz not found.');
  const options = Array.isArray(quiz.options) ? quiz.options : [];
  if (optionIndex >= options.length) {
    throw new GatewayHttpError(400, 'functions/invalid-argument', 'That option does not exist.');
  }

  const responsePath = `quiz_responses/${storyId}_${quizId}_${caller.uid}`;
  const existingResponse = await firestoreGetDoc(responsePath, { useAdmin: true }).catch(() => null);
  if (existingResponse) {
    throw new GatewayHttpError(409, 'functions/already-exists', 'You have already answered this quiz.');
  }

  const answerKey = await firestoreGetDoc(`quiz_answer_keys/${storyId}_${quizId}`, { useAdmin: true });
  if (!answerKey) {
    throw new GatewayHttpError(503, 'functions/unavailable', 'This quiz answer key is unavailable.');
  }
  const correctOption = Math.max(0, Math.min(options.length - 1, Math.trunc(Number(answerKey.correctOption) || 0)));
  const isCorrect = correctOption === optionIndex;
  const answers = quiz.answers && typeof quiz.answers === 'object'
    ? { ...(quiz.answers as Record<string, number>) }
    : {};
  answers[optionIndex] = (Number(answers[optionIndex]) || 0) + 1;
  const answeredAt = new Date();

  try {
    await firestoreCommitWrites([
      {
        update: {
          name: fullFirestoreDocResourceName(responsePath),
          fields: encodeFirestoreFields({
            storyId,
            quizId,
            uid: caller.uid,
            option: optionIndex,
            isCorrect,
            createdAt: answeredAt,
          }),
        },
        updateMask: { fieldPaths: ['storyId', 'quizId', 'uid', 'option', 'isCorrect', 'createdAt'] },
        currentDocument: { exists: false },
      },
      {
        update: {
          name: fullFirestoreDocResourceName(quizPath),
          fields: encodeFirestoreFields({ answers, updatedAt: answeredAt }),
        },
        updateMask: { fieldPaths: ['answers', 'updatedAt'] },
        ...(typeof quiz.__updateTime === 'string'
          ? { currentDocument: { updateTime: quiz.__updateTime } }
          : { currentDocument: { exists: true } }),
      },
    ]);
  } catch (err) {
    if (isFirestoreConflictError(err)) {
      throw new GatewayHttpError(409, 'functions/aborted', 'The quiz changed before your answer was recorded. Retry.');
    }
    throw err;
  }

  return {
    success: true,
    reward: 0,
    isCorrect,
    correctOption,
    answers,
  };
}
