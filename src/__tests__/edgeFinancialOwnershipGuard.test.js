import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

const money = fs.readFileSync('supabase/functions/_shared/stripeAndMonetization.ts', 'utf8');

describe('Edge financial ownership checks', () => {
  it('proves a cached ad deposit belongs to the caller before returning its balance', () => {
    expect(money).toMatch(/if \(existingEntry\) \{[\s\S]*\.eq\('id', existingEntry\.ad_account_id\)[\s\S]*\.eq\('owner_uid', caller\.uid\)/);
    expect(money).toContain('Deposit reference belongs to another ad account.');
  });

  it('proves a Stripe PaymentIntent belongs to the caller before depositing', () => {
    expect(money).toContain("pi.metadata?.userId !== caller.uid || pi.metadata?.type !== 'ad_account_deposit'");
  });
});
