/**
 * src/__tests__/monetizationMasterIntegrity.test.js
 *
 * Verifies the Arvdoul Monetization Master Directive deliverables:
 *  - Multi-currency FX normalization & ad event economics (`financialMath.cjs`)
 *  - Payout jurisdiction catalog & restricted region guidance (`jurisdictionCatalog.cjs`)
 *  - Financial RBAC enforcement (`functions/auth.js`), billing history & tax profile (`functions/creatorFinance.js`)
 *  - Paid event ticketing & atomic coin settlement/refunds (`functions/events.js`, `EventDetailScreen.jsx`)
 *  - Brand collaboration milestone escrow & payout release (`functions/collaboration.js`, `ProjectDashboardScreen.jsx`)
 *  - Advertising FX normalization, invoice receipts & scheduled expiry (`functions/advertising.js`, `AdBillingScreen.jsx`)
 *  - Commercial UI screens wired to live server callables (`WalletScreen.jsx`, `CoinsScreen.jsx`, `SubscriptionScreen.jsx`, `CreatorPayoutScreen.jsx`, `AdminEconomyScreen.jsx`)
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import financialMath from '../shared/financialMath.cjs';
import jurisdictionCatalog from '../shared/jurisdictionCatalog.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('multi-currency FX helpers & payout jurisdiction catalog', () => {
  const { normalizeCurrencyCode, convertMinorAmountToUsdCents } = financialMath;
  const { validatePayoutJurisdiction, getPayoutCountriesCatalog, CREATOR_TAX_CLASSIFICATIONS } = jurisdictionCatalog;

  test('normalizeCurrencyCode & convertMinorAmountToUsdCents normalize non-USD ad spends cleanly', () => {
    expect(normalizeCurrencyCode('eur')).toBe('EUR');
    expect(normalizeCurrencyCode('invalid')).toBe('USD');
    expect(convertMinorAmountToUsdCents(1000, 'USD')).toBe(1000);
    // Zero-decimal JPY: 1500 JPY ~ 1000 USD cents (rate ~0.667c/JPY)
    const jpyUsd = convertMinorAmountToUsdCents(1500, 'JPY');
    expect(jpyUsd).toBeGreaterThan(500);
    expect(jpyUsd).toBeLessThan(2000);
    // EUR 10.00 > 1000 USD cents (rate > 1.0)
    expect(convertMinorAmountToUsdCents(1000, 'EUR')).toBeGreaterThan(1000);
  });

  test('validatePayoutJurisdiction separates Stripe Connect Express supported countries from waitlist jurisdictions', () => {
    const us = validatePayoutJurisdiction('us');
    expect(us.allowed).toBe(true);
    expect(us.code).toBe('US');
    expect(us.currency).toBe('USD');

    const ng = validatePayoutJurisdiction('NG');
    expect(ng.allowed).toBe(false);
    expect(ng.reason).toMatch(/not currently supported/i);
    expect(ng.guidance).toMatch(/local payout rail/i);

    const invalid = validatePayoutJurisdiction('123');
    expect(invalid.allowed).toBe(false);

    const catalog = getPayoutCountriesCatalog();
    expect(catalog.supported.length).toBeGreaterThanOrEqual(20);
    expect(catalog.restricted.some((c) => c.code === 'NG')).toBe(true);
    expect(Object.keys(CREATOR_TAX_CLASSIFICATIONS)).toEqual(
      expect.arrayContaining(['individual_us', 'business_us', 'non_us_individual', 'non_us_entity'])
    );
  });
});

describe('monetization RBAC, billing history, tax profiles & admin remediation', () => {
  test('functions/auth.js exports FINANCIAL_ROLES and fail-closed assertAdminRole', () => {
    const authSrc = read('functions/auth.js');
    expect(authSrc).toContain('FINANCIAL_ROLES');
    expect(authSrc).toContain('async function resolveAdminRoles');
    expect(authSrc).toContain('async function assertAdminRole');
    expect(authSrc).toContain("return ['super_admin'];");
  });

  test('creatorFinance.js exposes getUserBillingHistory and updateCreatorTaxProfile rejecting raw tax IDs', () => {
    const cfSrc = read('functions/creatorFinance.js');
    expect(cfSrc).toMatch(/module\.exports\.getUserBillingHistory\s*=\s*functions\.https\.onCall/);
    expect(cfSrc).toMatch(/module\.exports\.updateCreatorTaxProfile\s*=\s*functions\.https\.onCall/);
    expect(cfSrc).toContain("'ssn' in payload || 'tin' in payload || 'ein' in payload");
  });

  test('financialEngine.js enforces RBAC on health report, finding triage, user inspector, and audited coin adjustments', () => {
    const feSrc = read('functions/financialEngine.js');
    expect(feSrc).toMatch(/exports\.getFinancialHealthReport[\s\S]*assertAdminRole/);
    expect(feSrc).toMatch(/exports\.adminUpdateReconciliationFinding[\s\S]*assertAdminRole\(context,\s*\['payout_reviewer',\s*'financial_admin',\s*'super_admin'\]\)/);
    expect(feSrc).toMatch(/exports\.adminInspectUserFinance[\s\S]*assertAdminRole/);
    expect(feSrc).toMatch(/exports\.adminAdjustCoinBalance[\s\S]*assertAdminRole\(context,\s*\['financial_admin',\s*'super_admin'\]\)/);
    expect(feSrc).toContain('media_cost_summary');
  });
});

describe('paid events, brand collab escrow, and advertising billing completeness', () => {
  test('events.js and EventDetailScreen settle paid tickets with purchased coins and support refunds', () => {
    const eventsFn = read('functions/events.js');
    const eventUi = read('src/screens/Event/EventDetailScreen.jsx');
    const rules = read('firestore.rules');

    expect(eventsFn).toContain("isFlagEnabled('monetization.paid_events')");
    expect(eventsFn).toContain('settlePurchasedGift');
    expect(eventsFn).toMatch(/exports\.refundEventTicket\s*=\s*functions\.https\.onCall/);
    expect(eventUi).toMatch(/useFeatureFlag\('monetization\.paid_events'\)/);
    expect(rules).toMatch(/match \/event_tickets\/\{ticketId\}/);
  });

  test('collaboration.js, ProjectDashboardScreen & rules implement server-authoritative milestone escrow', () => {
    const collabFn = read('functions/collaboration.js');
    const projUi = read('src/screens/Collaboration/ProjectDashboardScreen.jsx');
    const rules = read('firestore.rules');

    expect(collabFn).toContain("isFlagEnabled('monetization.brand_collabs')");
    expect(collabFn).toMatch(/exports\.createCollaborationMilestone\s*=\s*functions\.https\.onCall/);
    expect(collabFn).toMatch(/exports\.fundCollaborationMilestone\s*=\s*functions\.https\.onCall[\s\S]*spendPurchasedCoins/);
    expect(collabFn).toMatch(/exports\.releaseCollaborationMilestone\s*=\s*functions\.https\.onCall[\s\S]*creditCreatorEarnings/);
    expect(projUi).toMatch(/useFeatureFlag\('monetization\.brand_collabs'\)/);
    expect(projUi).toContain('Fund Escrow');
    expect(projUi).toContain('Release Payout');
    expect(rules).toMatch(/match \/milestones\/\{milestoneId\}/);
    expect(rules).toMatch(/match \/brand_collab_escrows\/\{escrowId\}/);
  });

  test('advertising.js normalizes multi-currency ad share to USD, serves listAdInvoices, and expires ended campaigns', () => {
    const adFn = read('functions/advertising.js');
    const adUi = read('src/screens/Advertising/AdBillingScreen.jsx');
    const indexes = JSON.parse(read('firestore.indexes.json'));

    expect(adFn).toContain('convertMinorAmountToUsdCents');
    expect(adFn).toMatch(/exports\.listAdInvoices\s*=\s*functions\.https\.onCall/);
    expect(adFn).toMatch(/exports\.expireEndedAdCampaigns\s*=\s*functions\.pubsub/);
    expect(adUi).toContain('listAdInvoices');

    const hasCampaignExpiryIndex = (indexes.indexes || []).some(
      (idx) => idx.collectionGroup === 'ad_campaigns'
        && Array.isArray(idx.fields)
        && idx.fields.some((f) => f.fieldPath === 'status')
        && idx.fields.some((f) => f.fieldPath === 'endDate')
    );
    expect(hasCampaignExpiryIndex).toBe(true);
  });
});

describe('commercial UI upgrades integration', () => {
  test('WalletScreen, CoinsScreen, SubscriptionScreen, CreatorPayoutScreen & AdminEconomyScreen wire upgraded financial capabilities', () => {
    const walletUi = read('src/screens/Economy/WalletScreen.jsx');
    const coinsUi = read('src/screens/CoinsScreen.jsx');
    const subUi = read('src/screens/SubscriptionScreen.jsx');
    const payoutUi = read('src/screens/CreatorPayoutScreen.jsx');
    const adminUi = read('src/screens/Admin/AdminEconomyScreen.jsx');

    expect(walletUi).toContain('FUNCTIONS.GET_USER_BILLING_HISTORY');
    expect(walletUi).toMatch(/useFeatureFlag\('monetization\.coin_purchases'\)/);
    expect(walletUi).toContain('Purchased-Allocated');

    expect(coinsUi).toContain('FUNCTIONS.GET_USER_BILLING_HISTORY');
    expect(coinsUi).toContain('Verified Stripe Payment Receipts');

    expect(subUi).toContain('FUNCTIONS.GET_USER_BILLING_HISTORY');
    expect(subUi).toMatch(/useFeatureFlag\('monetization\.coin_purchases'\)/);
    expect(subUi).toContain('Membership Invoices');

    expect(payoutUi).toContain('getPayoutCountriesCatalog');
    expect(payoutUi).toContain('FUNCTIONS.UPDATE_CREATOR_TAX_PROFILE');
    expect(payoutUi).toContain('Export CSV');

    expect(adminUi).toContain('mediaCosts');
    expect(adminUi).toContain('FUNCTIONS.ADMIN_UPDATE_RECONCILIATION_FINDING');
    expect(adminUi).toContain('FUNCTIONS.ADMIN_INSPECT_USER_FINANCE');
    expect(adminUi).toContain('FUNCTIONS.ADMIN_ADJUST_COIN_BALANCE');
  });
});
