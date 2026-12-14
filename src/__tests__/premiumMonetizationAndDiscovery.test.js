import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import videoConfig from '../shared/videoConfig.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('paid entitlement is server-owned and mirrored', () => {
  const monetization = read('functions/monetization.js');
  const rules = read('firestore.rules');
  const contracts = read('src/config/profileContracts.js');

  test('the Stripe-backed subscription writes the public entitlement mirror', () => {
    expect(monetization).toContain('async function syncUserSubscriptionEntitlement');
    expect(monetization).toMatch(/subscriptionTier:\s*activeTier/);
    expect(monetization).toMatch(/isPremium:\s*Boolean\(activeTier\)/);
    expect(monetization).toMatch(/currentPeriodEnd:\s*subData\?\.currentPeriodEnd/);
    expect((monetization.match(/syncUserSubscriptionEntitlement\(/g) || []).length).toBeGreaterThanOrEqual(6);
  });

  test('a client cannot mint a premium badge or a higher upload tier', () => {
    for (const field of ['isPremium', 'subscriptionTier', 'subscriptionStatus', 'subscriptionUpdatedAt']) {
      expect(contracts).toContain(`'${field}'`);
      expect(rules).toContain(`'${field}'`);
    }
  });

  test('paid membership raises the real daily Spark upload limit', () => {
    const shared = read('src/shared/videoConfig.cjs');
    expect(shared).toContain('SUBSCRIPTION_UPLOAD_LIMITS');
    expect(shared).toMatch(/profile\.subscription\?\.tier\s*\|\|\s*profile\.subscriptionTier/);
    expect(read('functions/videoConfig.cjs')).toBe(shared);

    const now = Date.now();
    expect(videoConfig.getDailyUploadLimit({
      subscription: { tier: 'premium', status: 'active', currentPeriodEnd: now + 86400000 },
    }, now)).toBe(75);
    expect(videoConfig.getDailyUploadLimit({
      subscription: { tier: 'premium', status: 'active', currentPeriodEnd: now - 86400000 },
    }, now)).toBe(15);
  });
});

describe('paywalled Sparks keep their metadata behind the visibility gate', () => {
  const service = read('src/services/videoService.js');

  test('the full read and the paywall read share one gate', () => {
    expect(service).toContain('async _checkSparkViewerGate');
    expect(service).toMatch(/getVideo[\s\S]{0,2500}_checkSparkViewerGate/);
    const paywall = service.slice(service.indexOf('async getVideoPaywallInfo'));
    expect(paywall).toMatch(/_checkSparkViewerGate/);
    expect(paywall).toMatch(/if \(!gate\.allowed\) return null/);
  });
});

describe('paid content is visible in billing history and the wallet', () => {
  const finance = read('functions/creatorFinance.js');
  const wallet = read('src/screens/Economy/WalletScreen.jsx');

  test('the billing callable reads every coin purchase path with bounded owner-scoped queries', () => {
    expect(finance).toContain("db.collection('video_purchases').where('userId', '==', uid).limit(30)");
    expect(finance).toContain("db.collection('event_tickets').where('userId', '==', uid).limit(30)");
    expect(finance).toContain("db.collection('orders').where('buyerId', '==', uid).limit(30)");
    expect(finance).toContain('contentPurchases');
    expect(read('functions/video.js')).toMatch(/t\.set\(purchaseRef,\s*\{[\s\S]{0,220}title:/);
  });

  test('the wallet renders entitlements rather than only Stripe invoices', () => {
    expect(wallet).toContain('billingHistory.contentPurchases');
    expect(wallet).toContain('Paid Content');
    expect(wallet).toMatch(/purchase\.kind === 'event_ticket'/);
  });
});

describe('search and menu match the premium liquid-glass shell', () => {
  const search = read('src/screens/SearchScreen.jsx');
  const menu = read('src/screens/Menu/MenuScreen.jsx');
  const routes = read('src/routes/AppRoutes.jsx');

  test('search has ambient glass, a keyboard shortcut, and an announced status', () => {
    expect(search).toContain('Ambient liquid-glass wash');
    expect(search).toContain('brandRgba(0.34)');
    expect(search).toContain('aria-keyshortcuts="/"');
    expect(search).toContain('handleClearFilters');
    expect(search).toMatch(/role="status"\s+aria-live="polite"/);
  });

  test('the menu shows the mirrored plan and every hub destination resolves to a route', () => {
    expect(menu).toContain('activeUser?.subscriptionTier');
    expect(menu).toContain('resolveSubscriptionEntitlement');
    expect(menu).toContain('activePlan');
    expect(menu).toContain('Manage Plan');

    const menuPaths = [...menu.matchAll(/path:\s*"([^"]+)"/g)]
      .map((match) => match[1].split(/[?#]/)[0]);
    const routePaths = new Set(
      [...routes.matchAll(/path="([^"]+)"/g)].map((match) => match[1].split(/[?#]/)[0])
    );
    expect(menuPaths.length).toBeGreaterThan(30);
    for (const menuPath of menuPaths) {
      expect(routePaths.has(menuPath)).toBe(true);
    }
  });
});

describe('Vibe composer interaction controls are persisted', () => {
  const composer = read('src/screens/CreateStory.jsx');

  test('the composer sends the same policy fields the server validates', () => {
    for (const field of ['whoCanReply', 'whoCanReact', 'whoCanShare', 'whoCanSendGifts']) {
      expect(composer).toContain(field);
    }
    expect(composer).toContain('VIBE_POLICY_SCOPE_OPTIONS');
    expect(composer).toContain('VIBE_DEFAULT_SETTINGS');
  });

  test('draft save and resume carry the controls', () => {
    const save = composer.slice(composer.indexOf('vibeDraftService.saveDraft'), composer.indexOf('const publishOptions'));
    expect(save).toContain('whoCanReply');
    const resume = composer.slice(composer.indexOf('const handleResumeDraft'), composer.indexOf('const handleResumeDraft') + 3000);
    expect(resume).toContain('draft.whoCanReply');
  });
});
