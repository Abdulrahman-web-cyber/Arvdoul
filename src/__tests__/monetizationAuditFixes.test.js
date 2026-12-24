// src/__tests__/monetizationAuditFixes.test.js
//
// Verifies shared financial policy/math behavior, reconciliation anomaly
// detection, and static backend/frontend contracts introduced during the
// monetization financial integrity continuation.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const {
  SUBSCRIPTION_GRACE_PERIOD_MS,
  resolveSubscriptionEntitlement,
  COMMISSION_POLICIES,
  resolveCommissionPolicy,
} = require('../shared/levelConfig.cjs');

const {
  evaluateReconciliationFindings,
} = require('../shared/financialMath.cjs');

const ROOT = path.resolve(process.cwd());
const readText = (relPath) => fs.readFileSync(path.join(ROOT, relPath), 'utf8');

describe('Monetization Audit Fixes — Shared Policies & Entitlements', () => {
  test('defines 72h grace period and evaluates subscription entitlements accurately', () => {
    expect(SUBSCRIPTION_GRACE_PERIOD_MS).toBe(72 * 60 * 60 * 1000);

    const now = 1_750_000_000_000;
    expect(resolveSubscriptionEntitlement(null, now)).toEqual({
      active: false,
      status: 'none',
      tier: null,
      inGracePeriod: false,
      gracePeriodEndsAtMs: null,
    });

    expect(resolveSubscriptionEntitlement({ status: 'active', tier: 'pro' }, now)).toEqual({
      active: true,
      status: 'active',
      tier: 'pro',
      inGracePeriod: false,
      gracePeriodEndsAtMs: null,
    });

    expect(resolveSubscriptionEntitlement({ status: 'trialing', tier: 'basic' }, now)).toEqual({
      active: true,
      status: 'trialing',
      tier: 'basic',
      inGracePeriod: false,
      gracePeriodEndsAtMs: null,
    });

    // Past due within 72h grace window remains entitled with inGracePeriod = true
    const pastDueWithinGrace = resolveSubscriptionEntitlement({
      status: 'past_due',
      tier: 'premium',
      lastPaymentFailedAt: now - 10 * 3600 * 1000,
    }, now);
    expect(pastDueWithinGrace.active).toBe(true);
    expect(pastDueWithinGrace.status).toBe('past_due');
    expect(pastDueWithinGrace.tier).toBe('premium');
    expect(pastDueWithinGrace.inGracePeriod).toBe(true);
    expect(pastDueWithinGrace.gracePeriodEndsAtMs).toBe(now - 10 * 3600 * 1000 + SUBSCRIPTION_GRACE_PERIOD_MS);

    // Past due after 72h grace window lapses
    const pastDueExpired = resolveSubscriptionEntitlement({
      status: 'past_due',
      tier: 'premium',
      lastPaymentFailedAt: now - 80 * 3600 * 1000,
    }, now);
    expect(pastDueExpired.active).toBe(false);
    expect(pastDueExpired.tier).toBeNull();
    expect(pastDueExpired.inGracePeriod).toBe(false);

    // Canceled subscriptions stay inactive
    expect(resolveSubscriptionEntitlement({ status: 'canceled', tier: 'pro' }, now).active).toBe(false);
  });

  test('event_ticket and brand_collab policies preserve live 80/20 coin split', () => {
    for (const key of ['event_ticket', 'brand_collab']) {
      const policy = COMMISSION_POLICIES[key];
      expect(policy).toBeDefined();
      expect(policy.category).toBe(key);
      expect(policy.creatorRate).toBe(0.8);
      expect(policy.platformRate).toBe(0.2);
      expect(resolveCommissionPolicy(key)).toEqual(policy);
    }
  });
});

describe('Monetization Audit Fixes — Reconciliation Findings', () => {
  test('flags ad reservation invariant mismatches as critical and stale processing payouts as warning', () => {
    const clean = evaluateReconciliationFindings({
      systemCoinSupplyCoins: 1000,
      totalWalletCoins: 1000,
      totalAllocatedCoins: 1000,
      totalAllocatedRemainingMinor: 500,
    });
    expect(clean.status).toBe('healthy');
    expect(clean.metrics.adReservationMismatchCount).toBe(0);
    expect(clean.metrics.staleProcessingPayoutCount).toBe(0);

    const adMismatch = evaluateReconciliationFindings({
      systemCoinSupplyCoins: 1000,
      totalWalletCoins: 1000,
      totalAllocatedCoins: 1000,
      totalAllocatedRemainingMinor: 500,
      adReservationMismatchCount: 2,
    });
    expect(adMismatch.status).toBe('critical');
    expect(adMismatch.anomalies.some((a) => a.code === 'AD_RESERVATION_INVARIANT_MISMATCH')).toBe(true);

    const stalePayouts = evaluateReconciliationFindings({
      systemCoinSupplyCoins: 1000,
      totalWalletCoins: 1000,
      totalAllocatedCoins: 1000,
      totalAllocatedRemainingMinor: 500,
      staleProcessingPayoutCount: 3,
    });
    expect(stalePayouts.status).toBe('warning');
    expect(stalePayouts.anomalies.some((a) => a.code === 'STALE_PROCESSING_CREATOR_PAYOUTS')).toBe(true);
  });
});

describe('Monetization Audit Fixes — Backend & Frontend Contracts', () => {
  test('creatorFinance.js enforces separation of duties and tax profile compliance on payouts', () => {
    const src = readText('functions/creatorFinance.js');
    expect(src).toMatch(/payout\.creatorId\s*===\s*adminUid/);
    expect(src).toMatch(/creator_tax_profiles/);
    expect(src).toMatch(/payoutJurisdictionSupported\s*===\s*false/);
  });

  test('advertising.js blocks private DM placements, tracks reservedCents, and keeps 17 onCall callables', () => {
    const src = readText('functions/advertising.js');
    expect(src).toMatch(/BLOCKED_PRIVATE_PLACEMENTS/);
    expect(src).toMatch(/reservedBudgetCents/);
    expect(src).toMatch(/reservedCents/);
    expect(src).toMatch(/allow3ds/);
    expect(src).toMatch(/paymentIntentId/);
    expect(src).toMatch(/exports\.expireEndedAdCampaigns\s*=\s*functions\.pubsub/);
    const exportedCallables = src.match(/exports\.[A-Za-z0-9_]+\s*=\s*functions\.https\.onCall\(/g) || [];
    expect(exportedCallables.length).toBe(17);
  });

  test('monetization.js, events.js, and financialEngine.js expose hardened callables and guards', () => {
    const monSrc = readText('functions/monetization.js');
    expect(monSrc).toMatch(/exports\.confirmCoinPurchaseIntent\s*=/);
    expect(monSrc).toMatch(/exports\.changeSubscriptionTier\s*=/);
    expect(monSrc).toMatch(/case 'payment_intent\.succeeded':/);
    expect(monSrc).toMatch(/resolveSubscriptionEntitlement/);
    // The both-direction block read is centralized in `readMutualBlockIds`
    // (blockerId == uid and blockedId == uid); the guard follows the helper.
    expect(monSrc).toMatch(/readMutualBlockIds/);

    const evtSrc = readText('functions/events.js');
    expect(evtSrc).toMatch(/exports\.cancelEventAndRefundTickets\s*=/);
    expect(evtSrc).toMatch(/ticketCode/);
    expect(evtSrc).toMatch(/soldCount/);

    const engSrc = readText('functions/financialEngine.js');
    expect(engSrc).toMatch(/exports\.adminQueryFinancialLedger\s*=/);
    expect(engSrc).toMatch(/advertiserReservedCents/);
    expect(engSrc).toMatch(/advertiserUnreservedCents/);
    expect(engSrc).toMatch(/staleProcessingPayoutCount/);
  });

  test('firestore.indexes.json includes composite index for event_tickets ticketCode lookup', () => {
    const parsed = JSON.parse(readText('firestore.indexes.json'));
    const hasTicketCodeIndex = parsed.indexes.some(
      (idx) =>
        idx.collectionGroup === 'event_tickets' &&
        Array.isArray(idx.fields) &&
        idx.fields.length === 2 &&
        idx.fields[0].fieldPath === 'eventId' &&
        idx.fields[1].fieldPath === 'ticketCode'
    );
    expect(hasTicketCodeIndex).toBe(true);
  });

  test('frontend services and screens wire 3DS, tier switching, event cancellation, and ledger query', () => {
    const callableSrc = readText('src/services/callableService.js');
    expect(callableSrc).toMatch(/CONFIRM_COIN_PURCHASE_INTENT/);
    expect(callableSrc).toMatch(/CHANGE_SUBSCRIPTION_TIER/);
    expect(callableSrc).toMatch(/CANCEL_EVENT_AND_REFUND_TICKETS/);
    expect(callableSrc).toMatch(/ADMIN_QUERY_FINANCIAL_LEDGER/);

    expect(readText('src/components/Shared/PaymentModal.jsx')).toMatch(/confirmCardPayment/);
    expect(readText('src/services/monetizationService.js')).toMatch(/cfConfirmCoinPurchaseIntent/);
    expect(readText('src/services/monetizationService.js')).toMatch(/changeSubscriptionTier/);
    expect(readText('src/services/advertisingService.js')).toMatch(/confirmCardPayment/);
    expect(readText('src/screens/SubscriptionScreen.jsx')).toMatch(/changeSubscriptionTier/);
    expect(readText('src/screens/CoinsScreen.jsx')).toMatch(/changeSubscriptionTier/);
    expect(readText('src/services/eventService.js')).toMatch(/CANCEL_EVENT_AND_REFUND_TICKETS/);
    expect(readText('src/screens/Event/EventDetailScreen.jsx')).toMatch(/ticketCodeInput/);
    expect(readText('src/screens/Admin/AdminEconomyScreen.jsx')).toMatch(/ADMIN_QUERY_FINANCIAL_LEDGER/);
  });

  test('coin-purchase confirmation is idempotent on the server-stamped PaymentIntent key', () => {
    const monSrc = readText('functions/monetization.js');
    const start = monSrc.indexOf('exports.confirmCoinPurchaseIntent =');
    const next = monSrc.indexOf('\nexports.', start + 10);
    const body = monSrc.slice(start, next === -1 ? undefined : next);
    // A client-supplied key must never be the ledger scope: one paid intent
    // could otherwise mint the package again on every fresh key.
    expect(body).not.toMatch(/generateIdempotencyKey\s*\(\s*idempotencyKey/);
    expect(body).toMatch(/paymentIntent\.metadata\?\.idempotencyKey\s*\|\|\s*paymentIntent\.id/);
    expect(body).toMatch(/existingIdempotentResult\(ledgerRef, uid, 'purchaseCoins'\)/);
  });

  test('event ticket refunds restore the purchase lots that funded the ticket', () => {
    const eventsSrc = readText('functions/events.js');
    expect(eventsSrc).toMatch(/coinAllocations: settlement\.allocations \|\| \[\]/);
    const start = eventsSrc.indexOf('async function executeTicketRefund(');
    const end = eventsSrc.indexOf('exports.refundEventTicket =', start);
    const body = eventsSrc.slice(start, end);
    expect(body).toMatch(/remainingCoins: FieldValue\.increment\(allocation\.coins\)/);
    expect(body).toMatch(/remainingValueMinor: FieldValue\.increment\(allocation\.valueMinor\)/);
    expect(body).toMatch(/entryType: 'event_ticket_refund'/);
  });

  test('refund clawback debits and voids the same allocation units', () => {
    const monSrc = readText('functions/monetization.js');
    const start = monSrc.indexOf('async function _applyStripeReversal(');
    const end = monSrc.indexOf('async function restoreDisputeClawback(', start);
    const body = monSrc.slice(start, end);
    expect(body).toMatch(/Math\.min\(clawbackCoinsRequested, allocRemaining\)/);
    expect(body).toMatch(/const voidCoins = Math\.min\(remainingCoins, coinsClawedBack\)/);
  });

  test('every gift path prices from the canonical GIFT_VALUES table', () => {
    const monSrc = readText('functions/monetization.js');
    // A runtime override let a Vibe gift charge a different price than the
    // catalog (and than the same gift in post/chat/live paths).
    expect(monSrc).not.toMatch(/getRuntimeConfig\(\s*['"]APP_GIFT_TYPES['"]/);
    const start = monSrc.indexOf('exports.sendVibeGift =');
    const next = monSrc.indexOf('\nexports.', start + 10);
    const body = monSrc.slice(start, next === -1 ? undefined : next);
    expect(body).toMatch(/const giftValue = DEFAULT_GIFT_TYPES\[giftType\]/);
  });
});
