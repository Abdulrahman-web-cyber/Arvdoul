// Runtime tests for the Edge helpers that do not need a live Supabase/Firebase.
// These run with `deno test` as part of `npm run check:edge`.
import { deepStrictEqual, equal, ok, throws } from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  decodeFirestoreDoc,
  decodeFirestoreValue,
  encodeFirestoreFields,
  encodeFirestoreValue,
  firestoreDocBaseUrl,
  fullFirestoreDocResourceName,
  isFirestoreConflictError,
} from './firebaseAdminRest.ts';
import {
  constantTimeEqual,
  extractBearerToken,
  isVerifiedSessionClaims,
} from './firebaseAuth.ts';
import { deriveCollapseKey, isDndActive } from './notificationPipeline.ts';
import { buildTurnCredentials, DEFAULT_TURN_TTL_MS } from './turnCredentials.ts';
import { computeCivicStanding, computeLevelInfo } from './progressionHandlers.ts';
import {
  PRODUCT_EVENT_TYPES,
  SERVER_ONLY_PRODUCT_EVENT_TYPES,
  addDaysToDateKey,
  buildProductEventKey,
  isCohortObserved,
  isMeaningfulProductEvent,
  lagosDateKey,
  retentionRate,
} from './productAnalytics.ts';

Deno.test('Firestore REST codec round-trips primitives, maps, arrays and dates', () => {
  const fields = encodeFirestoreFields({
    name: 'Ada',
    count: 7,
    ratio: 1.5,
    active: true,
    empty: null,
    nested: { role: 'admin' },
    list: [1, 'two', false],
    createdAt: new Date('2026-01-02T03:04:05.000Z'),
    skipped: undefined,
  });
  const decoded = decodeFirestoreDoc({
    name: 'projects/demo/databases/(default)/documents/users/ada',
    updateTime: '2026-01-02T03:04:06.000Z',
    fields,
  });
  deepStrictEqual(decoded, {
    name: 'Ada',
    count: 7,
    ratio: 1.5,
    active: true,
    empty: null,
    nested: { role: 'admin' },
    list: [1, 'two', false],
    createdAt: '2026-01-02T03:04:05.000Z',
    __id: 'ada',
    __path: 'users/ada',
    __updateTime: '2026-01-02T03:04:06.000Z',
  });
});

Deno.test('Firestore value codec fails closed on malformed values', () => {
  equal(decodeFirestoreValue(null), null);
  equal(decodeFirestoreValue({ unknownValue: 'x' }), null);
  equal(decodeFirestoreValue({ arrayValue: {} }) instanceof Array, true);
  deepStrictEqual(decodeFirestoreValue({ arrayValue: {} }), []);
  equal(encodeFirestoreValue(Number.NaN).doubleValue, 0);
  equal(encodeFirestoreValue(10).integerValue, '10');
});

Deno.test('Firestore document paths are deterministic', () => {
  equal(
    firestoreDocBaseUrl('demo', '(default)'),
    'https://firestore.googleapis.com/v1/projects/demo/databases/(default)/documents',
  );
  equal(
    fullFirestoreDocResourceName('/users/ada/', 'demo', '(default)'),
    'projects/demo/databases/(default)/documents/users/ada',
  );
});

Deno.test('Firestore conflicts are recognised without treating 500s as conflicts', () => {
  equal(isFirestoreConflictError({ status: 409 }), true);
  equal(isFirestoreConflictError(new Error('(409) conflict')), true);
  equal(isFirestoreConflictError(new Error('FAILED_PRECONDITION')), true);
  equal(isFirestoreConflictError(new Error('(500) unavailable')), false);
});

Deno.test('Bearer extraction and constant-time comparison are strict', () => {
  const req = new Request('https://example.test', { headers: { Authorization: 'Bearer  token  ' } });
  equal(extractBearerToken(req), 'token');
  equal(extractBearerToken(new Request('https://example.test')), '');
  equal(constantTimeEqual('abc', 'abc'), true);
  equal(constantTimeEqual('abc', 'abd'), false);
  equal(constantTimeEqual('abc', 'ab'), false);
  equal(constantTimeEqual('', ''), false);
});

Deno.test('verified-session claims match the Firestore rules contract', () => {
  equal(isVerifiedSessionClaims({ email_verified: true }), true);
  equal(isVerifiedSessionClaims({ email_verified: 'true' }), true);
  equal(isVerifiedSessionClaims({ phone_number: '+15550001' }), true);
  equal(isVerifiedSessionClaims({ firebase: { sign_in_provider: 'google.com' } }), true);
  equal(isVerifiedSessionClaims({ firebase: { sign_in_provider: 'password' } }), false);
  equal(isVerifiedSessionClaims({ email_verified: false }), false);
  equal(isVerifiedSessionClaims(null), false);
});

Deno.test('DND handles overnight windows and explicit until timestamps', () => {
  const late = new Date('2026-01-01T23:30:00.000Z');
  const noon = new Date('2026-01-01T12:00:00.000Z');
  equal(isDndActive({ enabled: true, start: 22, end: 7, timezone: 'UTC' }, late), true);
  equal(isDndActive({ enabled: true, start: 22, end: 7, timezone: 'UTC' }, noon), false);
  equal(isDndActive({ enabled: false, start: 22, end: 7 }, late), false);
  equal(isDndActive({ enabled: true, until: '2026-01-02T00:00:00.000Z' }, late), true);
  equal(isDndActive({ enabled: true, until: '2025-01-01T00:00:00.000Z' }, noon), false);
});

Deno.test('push collapse keys are bounded and safe for APNs/Web Push', () => {
  equal(deriveCollapseKey({ type: 'message', targetId: 'conv 1' }), 'message_conv_1');
  equal(deriveCollapseKey({ type: 'message', conversationId: 'abc' }), 'message_abc');
  equal(deriveCollapseKey({ type: 'general' }), 'general');
  const long = deriveCollapseKey({ type: 'x'.repeat(80), targetId: 'y'.repeat(80) });
  ok(long.length <= 64);
  ok(/^[a-zA-Z0-9_-]+$/.test(long));
});

Deno.test('level and civic-standing math stay bounded', () => {
  const start = computeLevelInfo(0);
  equal(start.level, 1);
  equal(start.xpIntoLevel, 0);
  const max = computeLevelInfo(Number.MAX_SAFE_INTEGER);
  equal(max.isMaxLevel, true);
  equal(max.level, 100);
  const standing = computeCivicStanding({ level: 999, activeDaysCount: 999999, achievementsCount: 999999 }, {});
  for (const key of ['reputation', 'influence', 'contribution'] as const) {
    ok(Number(standing[key]) >= 0 && Number(standing[key]) <= 100, `${key} must be 0..100`);
  }
});

Deno.test('invalid civic input does not throw', () => {
  throws(() => computeLevelInfo(Symbol('bad') as unknown as number));
  const standing = computeCivicStanding({ level: 'not-a-number' }, {});
  equal(Number.isFinite(Number(standing.reputation)), true);
});


Deno.test('TURN credentials are short-lived, user-bound coturn REST credentials', () => {
  const now = 1_700_000_000_000;
  const turn = buildTurnCredentials({ urls: 'turn:relay.example:3478', secret: 's3cret', uid: 'alice', now });
  if (!turn) throw new Error('expected TURN credentials');
  equal(turn.username, `${Math.floor((now + DEFAULT_TURN_TTL_MS) / 1000)}:alice`);
  equal(turn.credential, createHmac('sha1', 's3cret').update(turn.username).digest('base64'));
  equal(turn.expiresAt, Math.floor((now + DEFAULT_TURN_TTL_MS) / 1000) * 1000);
  equal(buildTurnCredentials({ urls: '', secret: 's3cret', uid: 'alice' }), null);
  equal(buildTurnCredentials({ urls: 'turn:relay', secret: '', uid: 'alice' }), null);
  equal(buildTurnCredentials({ urls: 'turn:relay', secret: 's3cret', uid: '' }), null);
});

import { expireDueAdCampaigns } from './firestoreScheduledJobs.ts';

Deno.test('ad campaign expiry calls the authoritative RPC and returns ended_count', async () => {
  let calledRpc = '';
  const fake = {
    rpc: (name: string) => {
      calledRpc = name;
      return Promise.resolve({ data: { ended_count: 3 }, error: null });
    },
  };
  const result = await expireDueAdCampaigns(fake as never);
  if (calledRpc !== 'arvdoul_expire_ad_campaigns') throw new Error(`unexpected rpc: ${calledRpc}`);
  if (result.ended !== 3) throw new Error(`expected 3 ended, got ${result.ended}`);
});

Deno.test('ad campaign expiry throws so the job is recorded failed on rpc error', async () => {
  const fake = { rpc: () => Promise.resolve({ data: null, error: { message: 'boom' } }) };
  let threw = false;
  try {
    await expireDueAdCampaigns(fake as never);
  } catch {
    threw = true;
  }
  if (!threw) throw new Error('expected expiry to throw on rpc error');
});


import { canViewRelationshipList } from './relationshipHandlers.ts';

Deno.test('relationship list visibility honors owner, private and scoped access', () => {
  equal(canViewRelationshipList({ isOwner: true, isPrivate: true, scope: 'ONLY_ME', isFollower: false, isConnection: false }), true);
  equal(canViewRelationshipList({ isOwner: false, isPrivate: true, scope: 'EVERYONE', isFollower: false, isConnection: false }), false);
  equal(canViewRelationshipList({ isOwner: false, isPrivate: true, scope: 'EVERYONE', isFollower: true, isConnection: false }), true);
  equal(canViewRelationshipList({ isOwner: false, isPrivate: false, scope: 'EVERYONE', isFollower: false, isConnection: false }), true);
  equal(canViewRelationshipList({ isOwner: false, isPrivate: false, scope: 'FOLLOWERS', isFollower: false, isConnection: false }), false);
  equal(canViewRelationshipList({ isOwner: false, isPrivate: false, scope: 'FOLLOWERS', isFollower: true, isConnection: false }), true);
  equal(canViewRelationshipList({ isOwner: false, isPrivate: false, scope: 'CONNECTIONS', isFollower: true, isConnection: false }), false);
  equal(canViewRelationshipList({ isOwner: false, isPrivate: false, scope: 'CONNECTIONS', isFollower: true, isConnection: true }), true);
  equal(canViewRelationshipList({ isOwner: false, isPrivate: false, scope: 'ONLY_ME', isFollower: true, isConnection: true }), false);
});


import { resolveDailyUploadLimit } from './uploadQuota.ts';

Deno.test('upload quota resolves Spark tier limits and separate namespace ceilings', () => {
  equal(resolveDailyUploadLimit({}, 'videos'), 15);
  equal(resolveDailyUploadLimit({ isVerified: true }, 'videos'), 100);
  equal(resolveDailyUploadLimit({}, 'comments'), 100);
  equal(resolveDailyUploadLimit({}, 'messages'), 500);
  equal(resolveDailyUploadLimit({}, 'avatars'), 50);
  equal(resolveDailyUploadLimit({}, 'posts'), 200);
});


import { paystackAmountKobo } from './paystackHandlers.ts';

Deno.test('Paystack NGN amount conversion is server-side and fails closed without a rate', () => {
  equal(paystackAmountKobo(1000, 1500), 1500000);
  let threw = false;
  try { paystackAmountKobo(1000, 0); } catch { threw = true; }
  equal(threw, true);
});


Deno.test('product analytics uses a Lagos calendar day and observes cohorts on the exact day', () => {
  equal(lagosDateKey(new Date('2026-01-01T22:30:00.000Z')), '2026-01-01');
  equal(lagosDateKey(new Date('2026-01-01T23:30:00.000Z')), '2026-01-02');
  equal(addDaysToDateKey('2026-01-31', 1), '2026-02-01');
  equal(isCohortObserved('2026-01-01', 7, '2026-01-08'), true);
  equal(isCohortObserved('2026-01-01', 7, '2026-01-07'), false);
  equal(isCohortObserved('2026-01-01', 30, '2026-01-30'), false);
});

Deno.test('retention never fabricates a rate for an unobserved or empty cohort', () => {
  equal(retentionRate(5, 10, false), null);
  equal(retentionRate(5, 0, true), null);
  equal(retentionRate(5, 10, true), 50);
});

Deno.test('product event keys are deterministic, bounded and event-classified', () => {
  equal(
    buildProductEventKey('post_created', 'user-1', { targetType: 'post', targetId: 'post-1' }),
    'post_created:user-1:post:post-1:',
  );
  ok(buildProductEventKey('post_created', 'x'.repeat(500), { targetId: 'y'.repeat(500) }).length <= 300);
  equal(isMeaningfulProductEvent('post_created'), true);
  equal(isMeaningfulProductEvent('registration_completed'), false);
  equal(PRODUCT_EVENT_TYPES.includes('referral_attributed'), true);
  equal(SERVER_ONLY_PRODUCT_EVENT_TYPES.has('referral_attributed'), true);
  equal(SERVER_ONLY_PRODUCT_EVENT_TYPES.has('post_created'), false);
});
