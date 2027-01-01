/**
 * Backend ownership, third-party relationship visibility, upload quota and
 * Paystack wiring guards. Static assertions here are cheap tripwires; the
 * behavioural decisions live in the Edge pure-logic suite and emulator tests.
 */
import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('third-party relationship visibility', () => {
  it('resolves third-party following/followers through the server-owned callable', () => {
    const src = read('src/services/socialGraphService.js');
    expect(src).toContain('GET_RELATIONSHIP_LIST');
    expect(src).toContain('_listEdgesViaServer');
    expect(src).toMatch(/userId !== viewerId[\s\S]{0,120}\['followers', 'following', 'friends'\]/);
  });

  it('server re-checks blocks, privacy scope and relationship state', () => {
    const handler = read('supabase/functions/_shared/relationshipHandlers.ts');
    expect(handler).toContain('canViewRelationshipList');
    expect(handler).toContain('blocks/${caller.uid}_${targetUid}');
    expect(handler).toContain('blocks/${targetUid}_${caller.uid}');
    expect(handler).toContain('followersList');
    expect(handler).toContain('followingList');
    expect(read('supabase/functions/social-gateway/index.ts')).toContain("rpc === 'getRelationshipList'");
  });
});

describe('server-authoritative upload quota', () => {
  it('uses an idempotency claim and per-namespace counters', () => {
    const quota = read('supabase/functions/_shared/uploadQuota.ts');
    expect(quota).toContain('upload_quota_claims');
    expect(quota).toContain('claimKey');
    expect(quota).toContain('currentDocument: { exists: false }');
    expect(quota).toContain('getNonSparkUploadLimit');
  });

  it('media-gateway reserves every bucket, not only videos', () => {
    const src = read('supabase/functions/media-gateway/index.ts');
    expect(src).toMatch(/reserveUploadQuota\(caller\.uid, userDoc, \{[\s\S]*bucket: parsed\.bucket/);
    expect(src).toMatch(/claimKey: `\$\{parsed\.bucket\}\/\$\{parsed\.objectKey\}`/);
  });
});

describe('background job ownership', () => {
  it('scheduled message jobs are seeded and claimed by the worker', () => {
    const migration = read('supabase/migrations/20261228000001_scheduled_message_jobs.sql');
    const worker = read('supabase/functions/outbox-worker/index.ts');
    expect(migration).toContain('scheduled_message_dispatch');
    expect(migration).toContain('scheduled_message_recovery');
    expect(worker).toContain("claimScheduledJob(supabase, 'scheduled_message_dispatch')");
    expect(worker).toContain("claimScheduledJob(supabase, 'scheduled_message_recovery')");
    expect(worker).toContain('dispatchDueScheduledMessages');
    expect(worker).toContain('recoverStuckScheduledMessages');
  });
});

describe('Paystack payment rail', () => {
  it('verifies webhook signature and settles only verified references', () => {
    const gw = read('supabase/functions/commerce-gateway/index.ts');
    const handler = read('supabase/functions/_shared/paystackHandlers.ts');
    expect(gw).toContain("route === '/webhooks/paystack'");
    expect(gw).toContain('verifyPaystackSignature');
    expect(gw).toContain("rpc === 'initializePaystackPurchase'");
    expect(gw).toContain("rpc === 'verifyPaystackPurchase'");
    expect(handler).toContain("paymentIntentId: referenceValue");
    expect(handler).toContain("provider: 'paystack'");
    expect(handler).toContain('paystackAmountKobo');
  });
});
