import fs from 'fs';
import path from 'path';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('platform audit phase 1 — financial schema compatibility', () => {
  const schema = read('supabase/migrations/20261219000001_arvdoul_supabase_backend_complete.sql');
  const hardening = read('supabase/migrations/20261221000001_financial_integrity_hardening.sql');
  const followup = read('supabase/migrations/20261221000002_platform_audit_phase1.sql');
  const gateway = read('supabase/functions/commerce-gateway/index.ts');
  const monetization = read('supabase/functions/_shared/stripeAndMonetization.ts');
  const commerce = read('supabase/functions/_shared/commerceHandlers.ts');

  test('every literal ledger entry type exists in the SQL CHECK', () => {
    const check = schema.match(/entry_type text NOT NULL CHECK \(\s*entry_type IN \(([\s\S]*?)\)\s*\)/);
    expect(check).toBeTruthy();
    const allowed = new Set([...check[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
    const emitted = new Set(
      [monetization, commerce]
        .flatMap((source) => [...source.matchAll(/entryType: '([^']+)'/g)].map((m) => m[1]))
    );
    expect(emitted.size).toBeGreaterThan(0);
    expect([...emitted].filter((type) => !allowed.has(type))).toEqual([]);
  });

  test('coin purchase idempotency uses a provider the schema accepts', () => {
    expect(schema).toMatch(/provider text NOT NULL CHECK \(provider IN \('stripe', 'paystack', 'manual', 'internal'\)\)/);
    expect(monetization).not.toContain("'stripe_rpc'");
    expect(monetization).toMatch(/\.eq\('provider', 'stripe'\)\s*\.eq\('provider_event_id', `coin:\$\{key\}`\)/);
  });

  test('ad impression reads only columns that exist', () => {
    expect(monetization).toContain(".select('id, owner_uid, status')");
    expect(monetization).not.toMatch(/select\('id, owner_uid, status, moderation_status'\)/);
    expect(monetization).not.toContain('pgCampaign.moderation_status');
  });

  test('a Stripe webhook cannot credit a client-supplied coin amount', () => {
    expect(gateway).not.toMatch(/Number\(metadata\.coins \|\| 0\)/);
    expect(gateway).toMatch(/currency === 'USD'[\s\S]{0,120}Math\.round\(amountMinor\) === pkg\.priceUsdCents/);
    expect(gateway).toMatch(/packageId: pkgId \|\| 'stripe_pkg'/);
  });

  test('a boost is granted only when the debit exists, and replay re-projects it', () => {
    expect(commerce).toMatch(/if \(!ledger\.ledgerId\) \{/);
    expect(commerce).toMatch(/applyMoneySideEffectsOnce\(boostEffectMarker/);
  });

  test('creator tax status cannot be self-verified', () => {
    expect(monetization).toMatch(/const taxFormStatus = 'declared';/);
    expect(monetization).toMatch(/Tax verification status is set by the verification provider/);
  });

  test('ad funds start unverified and a restricted account cannot be funded', () => {
    expect(hardening).toContain("VALUES (p_owner_uid, 'USD_CENTS', 'unverified')");
    expect(hardening).toContain("IF v_account.status <> 'active' THEN");
    expect(followup).toContain("VALUES (p_owner_uid, 'USD_CENTS', 'unverified')");
    expect(followup).toContain("IF v_account.status <> 'active' THEN");
  });

  test('an approved ad refund consumes the spend it refunds atomically', () => {
    expect(commerce).toMatch(/supabase\.rpc\('arvdoul_resolve_ad_dispute'/);
    expect(commerce).toMatch(/Dispute has already been resolved/);
  });

  test('an edited ad campaign needs a fresh approval before activation', () => {
    expect(commerce).toMatch(/if \(campaign\.status === 'rejected' \|\| reviewStatus !== 'approved'\)/);
    expect(commerce).not.toMatch(/reviewStatus !== 'approved' && campaign\.status !== 'approved'/);
  });
});

describe('platform audit phase 1 — Firestore rule hardening', () => {
  const rules = read('firestore.rules');

  test('the users subcollection catch-all cannot bypass profile_info limits', () => {
    expect(rules).toMatch(/subcollection != 'notifications'[\s\S]{0,120}subcollection != 'feeds'[\s\S]{0,120}subcollection != 'profile_info'/);
  });

  test('comment reaction totals are delta-bounded and arrays stay capped', () => {
    expect(rules).toMatch(/reactionMapDeltaBounded\(\s*resource\.data\.get\('reactionCounts', \{\}\),\s*request\.resource\.data\.get\('reactionCounts', \{\}\)\s*\)/);
    expect(rules).toMatch(/request\.resource\.data\.get\('likesBy', \[\]\)\.size\(\) <= 200/);
    expect(rules).toMatch(/request\.resource\.data\.get\('dislikesBy', \[\]\)\.size\(\) <= 200/);
  });
});

describe('platform audit phase 1 — read amplification', () => {
  const graph = read('src/services/socialGraphService.js');
  const standing = read('src/hooks/useAuthorStanding.js');

  test('author badges skip follower-count shard reads', () => {
    expect(graph).toMatch(/withCounts = false/);
    expect(graph).toMatch(/withCounts: true/); // explicit people-list opt-in
    expect(graph).toMatch(/if \(withCounts\) \{[\s\S]{0,180}fields: \['followerCount', 'followingCount'\]/);
    expect(standing).toContain('hydrateProfiles(ids, { withCounts: false })');
  });

  test('the author-standing read cap remains bounded', () => {
    expect(standing).toMatch(/MAX_IDS/);
    expect(standing).toMatch(/authorIds\.length >= MAX_IDS/);
  });
});
