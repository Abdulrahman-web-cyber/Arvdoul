/**
 * Revenue, admin and notification reliability guard.
 *
 * These invariants were silent failures in production: a proration invoice
 * minted a full month of withdrawable coins, the manual-review threshold was
 * unreachable, the withdrawal cooldown read the wrong document, "Remove" in
 * the moderation queue only relabelled the report, and tip notifications had
 * no destination when `actionUrl` was absent.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const require = createRequire(import.meta.url);

describe('monetization revenue safety', () => {
  const monetization = read('functions/monetization.js');
  const creatorFinance = read('functions/creatorFinance.js');
  const config = require('../../src/shared/levelConfig.cjs');

  test('subscription grants are worth less than their cash price at the payout rate', () => {
    for (const tier of Object.values(config.SUBSCRIPTION_TIERS)) {
      const payoutUsd = tier.coinsPerMonth / config.COINS_PER_DOLLAR;
      const priceUsd = tier.priceUsdCents / 100;
      expect(payoutUsd).toBeLessThan(priceUsd);
    }
  });

  test('proration and unpaid invoices never grant coins', () => {
    const grantBlock = monetization.slice(
      monetization.indexOf('const grantsCoins'),
      monetization.indexOf('const invoiceKey')
    );
    expect(grantBlock).toContain("billingReason === 'subscription_cycle'");
    expect(grantBlock).toContain("billingReason === 'manual'");
    expect(grantBlock).not.toContain('subscription_update');
    expect(grantBlock).toContain('invoicePaid');
    expect(monetization).toContain('invoice.paid === true || Number(invoice.amount_paid || 0) > 0');
  });

  test('creator payouts are reviewed and held from cash earnings, not coins', () => {
    expect(monetization).toContain('Coin withdrawals are disabled.');
    expect(monetization).not.toContain('lastWithdrawalCompletedAt');
    expect(creatorFinance).toContain("status: 'pending_review'");
    expect(creatorFinance).toContain('heldMinor');
    expect(creatorFinance).toContain('creator_payouts');
  });

  test('failed renewals and subscription updates revoke entitlement', () => {
    expect(monetization).toContain("case 'invoice.payment_failed'");
    expect(monetization).toContain("status: 'past_due'");
    expect(monetization).toContain("case 'customer.subscription.updated'");
    expect(monetization).toContain('cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end)');
    expect(monetization).toContain("case 'account.application.deauthorized'");
  });

  test('every gift path records creator cash earnings and platform revenue', () => {
    expect(creatorFinance).toContain('creator_earnings_ledger');
    expect(creatorFinance).toContain('platform_revenue');
    expect(creatorFinance).toContain('creditCreatorEarnings');
    expect(monetization.match(/settlePurchasedGift\(/g)?.length).toBeGreaterThanOrEqual(3);
  });

  test('rewarded ads keep a small, capped payout', () => {
    expect(config.AD_REWARD_COINS).toBeLessThanOrEqual(1);
    expect(config.MAX_ADS_PER_USER_PER_DAY).toBeLessThanOrEqual(10);
  });
});

describe('admin route zero-trust', () => {
  test('the console is never authorized from a warm client cache', () => {
    const routes = read('src/routes/AppRoutes.jsx');
    expect(routes).toContain('const [allowed, setAllowed] = useState(null);');
    expect(routes).toContain('if (cached === false && mounted) setAllowed(false);');
    expect(routes).toContain('if (mounted) setAllowed(false);');
  });
});

describe('admin moderation reliability', () => {
  const admin = read('functions/admin.js');
  const contentScreen = read('src/screens/Admin/AdminContentManagementScreen.jsx');
  const rules = read('firestore.rules');

  test('a removed report actually removes its content target', () => {
    expect(admin).toContain('const CONTENT_TARGETS = {');
    expect(admin).toContain("writeAudit(actorUid, 'content_removed'");
    expect(admin).toContain('A ${reportType} report has no moderatable content target');
  });

  test('the queue cannot be tricked by a report-supplied type/status field', () => {
    expect(admin).toContain('...doc,\n        id: d.id,\n        type,');
  });

  test('the user directory pages instead of truncating at 100 accounts', () => {
    expect(admin).toContain('limit(limitCount + 1)');
    expect(admin).toContain('nextCursor');
    const screen = read('src/screens/Admin/AdminUserManagementScreen.jsx');
    expect(screen).toContain('loadMoreUsers');
    expect(screen).toContain('listUsers(100, nextCursor)');
  });

  test('the dashboard pending KPI covers every report queue', () => {
    expect(admin).toContain('exports.adminReportSummary');
    expect(admin).toContain("where('status', '==', 'pending').count().get()");
    const dashboard = read('src/screens/Admin/AdminDashboardScreen.jsx');
    expect(dashboard).toContain('FUNCTIONS.ADMIN_REPORT_SUMMARY');
    expect(dashboard).toContain('reportSummary.total');
  });

  test('the content screen sends only the callable vocabulary and can restore', () => {
    expect(contentScreen).toContain("handleContentAction(item, 'remove')");
    expect(contentScreen).toContain("handleContentAction(item, 'restore')");
    expect(contentScreen).not.toContain("handleContentAction(item.id, 'hide')");
  });

  test('a stale custom claim cannot outlive a revoked admin grant', () => {
    const auth = read('functions/auth.js');
    expect(auth).not.toContain('token?.admin');
    expect(auth).not.toContain('hasAdminClaim');
    expect(auth).toContain('return isAdmin(uid);');
  });

  test('support tickets and admin access are server-authoritative', () => {
    const support = rules.match(/match \/support_tickets\/\{ticketId\} \{[\s\S]*?\n {4}\}/);
    expect(support).toBeTruthy();
    expect(support[0]).toContain('allow update, delete: if false;');
    expect(read('src/components/Admin/AdminNavHeader.jsx')).toContain("path: '/admin/access'");
    expect(read('src/routes/AppRoutes.jsx')).toContain('if (mounted) setAllowed(false);');
  });
});

describe('editor durability', () => {
  test('a saved video project stores clip bytes instead of dead blob URLs', () => {
    const editor = read('src/screens/VideoEditor/VideoEditorScreen.jsx');
    expect(editor).toContain('localforage.setItem(key, blob)');
    expect(editor).toContain('const key = mediaKey(projectId, clipKey)');
    expect(editor).toContain('idb://');
    expect(editor).toContain('hydrateTracksMedia');
    expect(editor).toContain('could not be stored');
  });
});

describe('legacy comment targets', () => {
  test('rules infer video/story targets from legacy id fields', () => {
    const rules = read('firestore.rules');
    expect(rules).toContain("d.get('videoId', null) != null && d.get('postId', null) == null");
    expect(rules).toContain("d.get('storyId', null) != null && d.get('postId', null) == null");
    expect(rules).toContain("d.get('targetId', d.get('postId', d.get('videoId', d.get('storyId', null))))");
  });
});

describe('notification routing fallbacks', () => {
  test('a tip notification without actionUrl still lands on its Spark, post or wallet', () => {
    const screen = read('src/screens/NotificationsScreen.jsx');
    expect(screen).toContain("notif.type === 'tip' || notif.type === 'tip_received'");
    expect(screen).toContain('tipTarget = `/sparks/${notif.videoId}`');
    expect(screen).toContain('tipTarget = `/post/${notif.postId}`');
    expect(screen).toContain("navigate(tipTarget || '/wallet')");
  });
});
