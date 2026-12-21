/**
 * @jest-environment jsdom
 */
import fs from 'node:fs';
import path from 'node:path';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockRecordActiveDay = jest.fn();
const mockGetLevelInfo = jest.fn();

jest.mock('../context/AuthContext.jsx', () => ({
  __esModule: true,
  useAuth: () => ({
    user: { uid: 'user_level_1' },
    userProfile: { uid: 'user_level_1', level: 5, experience: 620 },
  }),
}));

jest.mock('../context/ThemeContext.jsx', () => ({
  __esModule: true,
  useTheme: () => ({ theme: 'dark', isDark: true }),
}));

function mockMonetizationFactory() {
  return {
    __esModule: true,
    getMonetizationService: () => ({
      getBalance: jest.fn().mockResolvedValue(null),
    }),
  };
}
jest.mock('../services/monetizationService.js', () => mockMonetizationFactory());
jest.unstable_mockModule('../services/monetizationService.js', () => mockMonetizationFactory());

function mockUserServiceFactory() {
  return {
    __esModule: true,
    getUserService: () => ({
      getUserProfile: jest.fn().mockResolvedValue(null),
    }),
  };
}
jest.mock('../services/userService.js', () => mockUserServiceFactory());
jest.unstable_mockModule('../services/userService.js', () => mockUserServiceFactory());

function mockLevelSystemFactory() {
  return {
    __esModule: true,
    CITIZEN_TIERS: [
      { tier: 'Resident', minLevel: 1, minDays: 0, description: 'Verified community member.' },
      { tier: 'Citizen', minLevel: 4, minDays: 7, description: 'Active civic contributor.' },
    ],
    XP_RULES: {
      daily_login: { xp: 15 },
      streak_milestone: { xp: 50 },
      post_created: { xp: 20, dailyCap: 10 },
      story_created: { xp: 10, dailyCap: 10 },
      audio_track_created: { xp: 25, dailyCap: 5 },
      comment_created: { xp: 5, dailyCap: 30 },
      follow_received: { xp: 10 },
      gift_sent: { xp: 15, dailyCap: 20 },
      gift_received: { xp: 10, dailyCap: 30 },
      post_shared: { xp: 10, dailyCap: 15 },
      civic_vote_cast: { xp: 5 },
    },
    LEVEL_PERKS: [
      { minLevel: 1, title: 'Community Participation', description: 'Post, comment, and react.' },
      { minLevel: 8, title: 'Creator Studio', description: 'Unlock creator tools.' },
    ],
    getCitizenTier: (lvl) => ({ tier: lvl >= 4 ? 'Citizen' : 'Resident', description: 'Active civic contributor.' }),
    getCreatorCapabilities: () => ({
      canStreamLive: true,
      canReceiveTips: true,
      canCreateShop: false,
      canWithdraw: false,
    }),
    getPerksForLevel: () => [{ minLevel: 1, title: 'Community Participation', description: 'Post, comment, and react.' }],
    getPrestigeInfo: () => ({ isPrestige: false, prestigeRoman: '' }),
    getLevelInfo: () => ({ level: 5, progress: 30 }),
    levelSystemService: {
      getLevelInfo: (...args) => mockGetLevelInfo(...args),
      recordActiveDay: (...args) => mockRecordActiveDay(...args),
      invalidate: jest.fn(),
    },
  };
}
jest.mock('../services/levelSystemService.js', () => mockLevelSystemFactory());
jest.unstable_mockModule('../services/levelSystemService.js', () => mockLevelSystemFactory());

import ProgressScreen from '../screens/Progression/ProgressScreen.jsx';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Dynamic Import, Warmup, CORS & Slow-Screen Performance Fixes', () => {
  test('server.ts and supabase firebaseAuth.ts use strict AI Studio preview/dev regex without wildcard .endsWith(".run.app")', () => {
    const serverSrc = read('server.ts');
    const authSrc = read('supabase/functions/_shared/firebaseAuth.ts');

    for (const src of [serverSrc, authSrc]) {
      expect(src).not.toContain("endsWith('.run.app')");
      expect(src).not.toContain('endsWith(".run.app")');
      expect(src).toMatch(/\^ais-\(\?:dev\|pre\)-/);
      expect(src).toContain('europe-west2\\.run\\.app');
    }
  });

  test('vite.config.js warms primary lazy screens including HomeScreen.jsx', () => {
    const viteCfg = read('vite.config.js');
    expect(viteCfg).toContain('warmup');
    expect(viteCfg).toContain('clientFiles');
    expect(viteCfg).toContain('./src/screens/HomeScreen.jsx');
    expect(viteCfg).toContain('./src/layouts/MainLayout.jsx');
    expect(viteCfg).toContain('./src/screens/ChatScreen.jsx');
  });

  test('lazyWithRetry supports devModulePath cache-bust retry and AppRoutes passes it for primary screens', () => {
    const lazySrc = read('src/utils/lazyWithRetry.js');
    const routesSrc = read('src/routes/AppRoutes.jsx');
    const prefetcherSrc = read('src/utils/routePrefetcher.js');
    const commentsSrc = read('src/services/commentService.js');
    const coinsSrc = read('src/screens/CoinsScreen.jsx');
    const notifSrc = read('src/screens/NotificationsScreen.jsx');

    expect(lazySrc).toContain('devModulePath = null');
    expect(lazySrc).toContain('?retry=${Date.now()}');
    expect(routesSrc).toContain('"/src/screens/HomeScreen.jsx"');
    expect(routesSrc).toContain('"/src/layouts/MainLayout.jsx"');
    expect(prefetcherSrc).toContain('2200');
    expect(prefetcherSrc).toContain('4500');
    expect(commentsSrc).toContain('Promise.all([');
    expect(coinsSrc).toContain('loadBillingHistory()');
    expect(notifSrc).toContain('2400');
  });
});

describe('Chat Emoji & Reaction Drawers Upgrade', () => {
  test('MessageBubble implements searchable categorized reaction catalog, per-uid recents, and Who Reacted breakdown without "U" fallback', () => {
    const bubbleSrc = read('src/components/messaging/MessageBubble.jsx');
    const chatSrc = read('src/screens/ChatScreen.jsx');

    expect(bubbleSrc).toContain('REACTION_CATALOG');
    expect(bubbleSrc).toContain('REACTION_CATEGORIES');
    expect(bubbleSrc).toContain('arvdoul:chat:recent_reactions:');
    expect(bubbleSrc).toContain('filteredReactionCatalog');
    expect(bubbleSrc).toContain('participantProfiles');
    expect(bubbleSrc).not.toMatch(/charAt\(0\)\s*\|\|\s*['"]U['"]/);
    expect(chatSrc).toContain('participantProfiles={participantProfiles}');
  });

  test('MessageInput implements unclipped responsive emoji drawer, Keep open toggle, recent emojis, and cursor insertion', () => {
    const inputSrc = read('src/components/messaging/MessageInput.jsx');

    expect(inputSrc).toContain('w-[min(370px,calc(100vw-24px))]');
    expect(inputSrc).toContain('Keep open');
    expect(inputSrc).toContain('arvdoul:chat:recent_emojis:');
    expect(inputSrc).toContain('insertEmojiAtCursor');
    expect(inputSrc).toContain("e.key === 'Escape'");
  });
});

describe('Dual-Backend Supabase Monetization & Profitability Architecture', () => {
  test('PostgreSQL monetization migration defines FIFO allocations, revenue profitability table, creator payouts, and strict service_role RLS', () => {
    const sql = read('supabase/migrations/20261221000001_arvdoul_monetization_complete.sql');
    const requiredTables = [
      'coin_allocations',
      'platform_revenue_entries',
      'user_subscriptions',
      'creator_earnings_entries',
      'payout_settings',
      'creator_tax_profiles',
      'creator_payouts',
      'affiliate_links',
      'promo_codes',
      'affiliate_events',
      'ppv_unlocks',
      'marketplace_orders',
    ];
    for (const table of requiredTables) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS public.${table}`);
      expect(sql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`REVOKE ALL ON TABLE public.${table} FROM PUBLIC, anon, authenticated`);
      expect(sql).toContain(`GRANT ALL ON TABLE public.${table} TO service_role`);
    }
    expect(sql).toContain("'post_boost'");
    expect(sql).toContain("'boost_post'");
    expect(sql).toContain('arvdoul_spend_purchased_coins');
    expect(sql).toContain('arvdoul_release_due_creator_earnings');
    expect(sql).toContain('SET search_path = public, pg_temp');
  });

  test('commerce-gateway, stripeAndMonetization.ts, commerceHandlers.ts, and supabaseEdgeClient.js maintain strict profitability & fail-closed contracts', () => {
    const gatewaySrc = read('supabase/functions/commerce-gateway/index.ts');
    const stripeModSrc = read('supabase/functions/_shared/stripeAndMonetization.ts');
    const handlersSrc = read('supabase/functions/_shared/commerceHandlers.ts');
    const edgeClientSrc = read('src/services/supabaseEdgeClient.js');

    // Legacy self-minting coin/withdrawal RPCs must fail closed (HTTP 409)
    expect(gatewaySrc).toContain("if (rpc === 'addCoins')");
    expect(gatewaySrc).toContain("if (rpc === 'transferCoins')");
    expect(gatewaySrc).toContain("if (rpc === 'requestWithdrawal')");
    expect(gatewaySrc).toContain('409');
    expect(gatewaySrc).toContain('handleRecordAdDeliveryEvent');
    expect(gatewaySrc).toContain('payment_intent.succeeded');
    expect(gatewaySrc).toContain('invoice.payment_failed');
    expect(gatewaySrc).toContain('charge.dispute.created');

    // Aligned ad bid floor + profitability tracking
    expect(handlersSrc).toContain('const MIN_AD_BID_CAP_CENTS = 50;');
    expect(handlersSrc).toContain('platform_revenue_entries');

    // Stripe REST integration + zero-coin watchAd integrity + exact creator balance contract
    expect(stripeModSrc).toContain('https://api.stripe.com/v1');
    expect(stripeModSrc).toContain('coinsAdded: 0');
    expect(stripeModSrc).toContain('xpAwarded: 0');
    expect(stripeModSrc).toContain('minPayoutMinor: MIN_CREATOR_PAYOUT_MINOR');
    expect(stripeModSrc).toContain('maxPayoutMinor: MAX_CREATOR_PAYOUT_MINOR');
    expect(stripeModSrc).toContain('supportedCurrencies: CREATOR_PAYOUT_CURRENCIES');

    const expectedRoutes = [
      'purchaseCoins',
      'confirmCoinPurchaseIntent',
      'fundAdAccount',
      'getSubscriptionStatus',
      'createSubscription',
      'changeSubscriptionTier',
      'cancelSubscription',
      'getCreatorCashBalance',
      'getPayoutSettings',
      'createPayoutAccount',
      'requestCreatorPayout',
      'getCreatorPayouts',
      'adminListCreatorPayouts',
      'approveCreatorPayout',
      'rejectCreatorPayout',
      'updateCreatorTaxProfile',
      'getCreatorEarningsLedger',
      'getUserBillingHistory',
      'createAffiliateLink',
      'createPromoCode',
      'listCreatorAffiliateAssets',
      'trackAffiliateConversion',
      'payPerView',
      'sendTip',
      'purchaseMarketplaceItem',
      'getAd',
      'watchAd',
      'recordAdImpression',
      'reportAd',
      'getSponsoredSearchResult',
    ];
    for (const routeName of expectedRoutes) {
      expect(edgeClientSrc).toContain(`${routeName}: { fn: 'commerce-gateway'`);
      expect(gatewaySrc).toContain(`'${routeName}'`);
    }
  });
});

describe('ProgressScreen Levels Enhancements & Honest Unknown Handling', () => {
  beforeEach(() => {
    mockRecordActiveDay.mockReset();
    mockGetLevelInfo.mockReset();
  });

  test('renders Daily Check-In, Streak Milestones, Citizenship Tier & Creator Capabilities, and handles empty metrics honestly', async () => {
    mockGetLevelInfo.mockResolvedValue({
      level: 5,
      title: 'Contributor',
      experience: 620,
      xpIntoLevel: 120,
      xpToNext: 280,
      progress: 30,
      isMaxLevel: false,
      activeStreak: null,
      activeDaysCount: null,
    });
    mockRecordActiveDay.mockResolvedValue({
      activeStreak: 7,
      activeDaysCount: 7,
      xpAwarded: 15,
      alreadyRecordedToday: false,
    });

    render(
      <MemoryRouter>
        <ProgressScreen />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getAllByText(/Level 5/i).length).toBeGreaterThanOrEqual(1);
    });

    // Missing streak/days/coins remain honest dashes until recorded
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Daily Presence & Streak Milestone/i)).toBeTruthy();
    expect(screen.getByText(/Digital Citizenship Tier/i)).toBeTruthy();
    expect(screen.getByText(/Creator Capabilities/i)).toBeTruthy();
    expect(screen.getByText(/Live Streaming/i)).toBeTruthy();

    const checkInBtn = screen.getByRole('button', { name: /Record Daily Check-In/i });
    fireEvent.click(checkInBtn);

    await waitFor(() => {
      expect(mockRecordActiveDay).toHaveBeenCalledWith({ userId: 'user_level_1' });
      expect(screen.getByText(/Checked In Today/i)).toBeTruthy();
    });
  });
});
