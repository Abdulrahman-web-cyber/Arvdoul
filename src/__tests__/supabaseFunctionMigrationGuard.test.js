import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

describe('Firebase Functions to Supabase migration guards', () => {
  test('the client callable migration baseline is empty', () => {
    const baseline = JSON.parse(read('scripts/callableRoutingBaseline.json'));
    expect(baseline.keys).toEqual([]);
  });

  test('spendCoins is routed to the PostgreSQL purchased-allocation pipeline', () => {
    const routes = read('src/services/supabaseEdgeClient.js');
    const gateway = read('supabase/functions/commerce-gateway/index.ts');
    const handlers = read('supabase/functions/_shared/stripeAndMonetization.ts');

    expect(routes).toMatch(/spendCoins:\s*\{\s*fn:\s*'commerce-gateway',\s*path:\s*'\/rpc\/spendCoins'/);
    expect(gateway).toContain("rpc === 'spendCoins'");
    expect(gateway).toContain('handleSpendCoins');
    expect(handlers).toContain('export async function handleSpendCoins');
    expect(handlers).toContain("entryType: 'coin_spend'");
    expect(handlers).toContain('senderUid: caller.uid');
    expect(handlers).toContain('applyInternalCoinSpend(supabase');
  });

  test('call expiration cannot be acknowledged without Firebase Admin', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    expect(worker).toContain("throw new Error('Firebase Admin is required to process call.expire')");
    expect(worker).not.toContain("skippedReason: 'firebase_admin_unconfigured'");
  });

  test('outbox claims use fencing tokens and only the claimant can acknowledge', () => {
    const worker = read('supabase/functions/outbox-worker/index.ts');
    const migration = read('supabase/migrations/20261225000001_outbox_worker_leases.sql');

    expect(migration).toContain('ADD COLUMN IF NOT EXISTS lock_token uuid');
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS locked_until timestamptz');
    expect(worker).toContain('lock_token: claimToken');
    expect(worker).toContain(".eq('lock_token', claimToken)");
    expect(worker).toContain('locked_until: null');
  });

  test('cron setup refuses missing or incorrect Vault secrets', () => {
    const schedule = read('supabase/cron/schedule_workers.sql');
    expect(schedule).toContain("WHERE name = 'outbox_worker_url'");
    expect(schedule).toContain("WHERE name = 'outbox_cron_secret'");
    expect(schedule).toContain('char_length(v_cron_secret) < 32');
    expect(schedule).toContain('does not match the expected Arvdoul worker endpoint');
  });

  test('coin spend idempotency is bound to actor and immutable request shape', () => {
    const migration = read('supabase/migrations/20261225000002_coin_spend_idempotency_scope.sql');
    expect(migration).toContain("v_existing.firebase_uid <> p_uid");
    expect(migration).toContain("v_existing.coins_spent <> p_coins");
    expect(migration).toContain("RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT'");
    expect(migration).toContain('v_existing_ledger.credit_account <> p_credit_uid');
  });

  test('coin allocation projection failures are not swallowed', () => {
    const handlers = read('supabase/functions/_shared/stripeAndMonetization.ts');
    expect(handlers).toContain('One or more PostgreSQL coin allocations could not be resolved');
    expect(handlers).toContain('Firestore coin allocation projection is missing');
    expect(handlers).not.toContain('buildFirestoreAllocationSpendWrites(\n      supabase,\n      { idempotencyKey: params.idempotencyKey },\n      allocations,\n    ).catch(() => [])');
  });
});
