/**
 * Security hardening ratchet for the quiz answer boundary, restriction
 * enforcement on direct messages, server-only upload quota, App Check on every
 * user gateway, and the single scheduler owner.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('quiz answer keys are server-only', () => {
  test('the public quiz document no longer carries the answer key', () => {
    const edge = read('supabase/functions/_shared/socialDiscoveryHandlers.ts');
    const block = edge.slice(
      edge.indexOf('const rawQuiz = body.quizData'),
      edge.indexOf('const rawSlider = body.emojiSliderData')
    );
    expect(block).not.toMatch(/correctOption,\s*answers:/);
    expect(block).toContain('quiz_answer_keys/${requestedStoryId}_${quizId}');
    expect(block).toContain('correctOption,');
    // A client-supplied sticker must not smuggle the key back in.
    expect(edge).toContain('delete data.correctOption;');
  });

  test('the client cannot read or write a quiz answer key', () => {
    const rules = read('firestore.rules');
    const block = rules.slice(
      rules.indexOf('match /quiz_answer_keys'),
      rules.indexOf('match /rate_limits')
    );
    expect(block).toContain('allow read, write: if false;');
  });

  test('the answer callable reads the key with Admin credentials and is race-safe', () => {
    const src = read('supabase/functions/_shared/quizHandlers.ts');
    expect(src).toContain('quiz_answer_keys/${storyId}_${quizId}');
    expect(src).toContain('useAdmin: true');
    expect(src).toContain('updateTime');
    expect(src).toContain('isFirestoreConflictError');
    expect(src).toContain('quiz_responses/${storyId}_${quizId}_${caller.uid}');
    expect(src).toContain("updateMask: { fieldPaths: ['answers', 'updatedAt'] }");
    expect(src).not.toContain("fieldPaths: ['answers', 'userAnswers', 'updatedAt']");
  });

  test('storyService routes quiz reads and answers through the Edge callables', () => {
    const src = read('src/services/storyService.js');
    expect(src).toContain('callFunction(FUNCTIONS.GET_QUIZ');
    expect(src).toContain('callFunction(FUNCTIONS.ANSWER_QUIZ');
    expect(src).not.toMatch(/'stories', story\.id, 'quizzes'/);
  });
});

describe('restrictions cannot be bypassed by a direct message write', () => {
  test('the message create rule denies a peer-restricted sender', () => {
    const rules = read('firestore.rules');
    expect(rules).toContain('function restrictedByPeer()');
    expect(rules).toContain("restricts/$(parts[1] + '_' + uid())");
    expect(rules).toContain('!restrictedByPeer()');
  });
});

describe('daily Spark upload quota is server-authoritative', () => {
  test('the client no longer writes a shard counter', () => {
    const src = read('src/services/videoService.js');
    expect(src).not.toContain('_checkDailyUploadLimitSharded');
    expect(src).not.toContain('daily_upload_counters');
  });

  test('the server reserves atomically and releases on failure', () => {
    const quota = read('supabase/functions/_shared/uploadQuota.ts');
    expect(quota).toContain('currentDocument: { updateTime: current.__updateTime }');
    expect(quota).toContain('currentDocument: { exists: false }');
    expect(quota).toContain('export async function releaseUploadQuota');
    const mux = read('supabase/functions/_shared/videoAndMediaHandlers.ts');
    expect(mux).toContain('reserveUploadQuota(caller.uid, userDoc, {');
    expect(mux).toContain('releaseUploadQuota(caller.uid, quota.date, { bucket: quota.bucket, claimId: quota.claimId })');
    const media = read('supabase/functions/media-gateway/index.ts');
    expect(media).toContain('reserveUploadQuota(caller.uid, userDoc, {');
  });

  test('rules deny every client access to the legacy shard collection', () => {
    const rules = read('firestore.rules');
    const block = rules.slice(
      rules.indexOf('match /daily_upload_counters'),
      rules.indexOf('match /coin_events')
    );
    expect(block).toContain('allow read, write: if false;');
  });
});

describe('App Check is enforced on every user gateway', () => {
  test.each([
    'supabase/functions/social-gateway/index.ts',
    'supabase/functions/community-events-gateway/index.ts',
    'supabase/functions/notify-gateway/index.ts',
    'supabase/functions/commerce-gateway/index.ts',
    'supabase/functions/media-gateway/index.ts',
    'supabase/functions/media-lifecycle/index.ts',
  ])('%s checks App Check', (rel) => {
    const src = read(rel);
    expect(src).toMatch(/AppCheck|appcheck/i);
  });

  test('the default is enforcement, not silent opt-out', () => {
    const src = read('supabase/functions/_shared/firebaseAuth.ts');
    expect(src).toContain('if (raw == null || String(raw).trim() === \'\') return true;');
    expect(src).toContain('export async function verifyRequestAppCheck');
  });
});

describe('ad delivery cannot leak a restricted source post', () => {
  const src = read('supabase/functions/_shared/commerceHandlers.ts');
  test('a creator-sponsored ad verifies the referenced post in one batch', () => {
    expect(src).toContain('sourcePostId');
    expect(src).toContain("sourcePost.isDeleted === true");
    expect(src).toContain("sourcePost.visibility && sourcePost.visibility !== 'public'");
    expect(src).toContain('firestoreBatchGetDocs(sourceIds.map((id) => `posts/${id}`), { useAdmin: true })');
  });

  test('block filtering is batched in both directions', () => {
    expect(src).toContain("collectionId: 'blocks'");
    expect(src).toContain("fieldPath: 'blockerId'");
    expect(src).toContain("fieldPath: 'blockedId'");
    expect(src).not.toContain('ownerUids.map(async (advId) =>');
  });
});

describe('one background scheduler owner', () => {
  test('the GitHub Actions adapter exists and never reports an unconfigured run as success', () => {
    const wf = read('.github/workflows/outbox-scheduler.yml');
    expect(wf).toContain("cron: '*/5 * * * *'");
    expect(wf).toContain("configured=false");
    expect(wf).toContain('::error::Scheduler not configured');
    expect(wf).toContain('exit 1');
    expect(wf).toContain("if [ \"${code}\" -lt 200 ]");
  });

  test('the worker records a run and the scheduled job leases prevent overlap', () => {
    expect(read('supabase/functions/outbox-worker/index.ts')).toContain("from('worker_runs').insert");
    expect(read('supabase/functions/_shared/scheduledJobRunner.ts')).toContain('claimScheduledJob');
    expect(read('docs/runbooks/BACKGROUND_SCHEDULER.md')).toContain('GitHub Actions cron adapter');
  });
});
