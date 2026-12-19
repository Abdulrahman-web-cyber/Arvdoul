/**
 * src/__tests__/commerceAndSessionsParity.test.js
 *
 * Verifies contract & security parity across:
 *   1. Internal Advertising Center RPCs, DB objective constraints, admin moderation & URL/placement guards
 *   2. Server-authoritative Tips, Gifts & Post Boosts (GIFT_VALUES & BOOST_DAILY_RATE_COINS parity)
 *   3. Multi-device security sessions, Identity Toolkit token revocation & GDPR Article 20 export
 *   4. Cross-screen Explore & Search follower-count synchronization without private-request drift
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { SUPABASE_EDGE_ROUTES, resolveEdgeRoute } from '../services/supabaseEdgeClient.js';
import {
  applyFollowerDeltaToSearchResults,
  bumpUserFollowerRecord,
  computeFollowFollowerDelta,
  readFollowerCount,
} from '../lib/followCountSync.js';

const require = createRequire(import.meta.url);
const levelConfig = require('../shared/levelConfig.cjs');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Advertising Center, Gifts/Tips/Boost & Sessions Edge Routing', () => {
  test('registers all Advertising, Monetization, Session & GDPR Export callables in SUPABASE_EDGE_ROUTES', () => {
    const adRoutes = [
      'getOrCreateAdAccount',
      'createAdCampaign',
      'updateAdCampaign',
      'setAdCampaignStatus',
      'submitAdCampaignForReview',
      'listAdCampaigns',
      'getEligibleFeedAds',
      'getAdCampaignAnalytics',
      'recordAdDeliveryEvent',
      'trackAdConversion',
      'getAdBillingLedger',
      'listAdInvoices',
      'requestAdRefundOrDispute',
      'listAdModerationQueue',
      'reviewAdCampaign',
      'adminResolveAdDispute',
    ];
    for (const fn of adRoutes) {
      expect(resolveEdgeRoute(fn)).toEqual({ fn: 'commerce-gateway', path: `/rpc/${fn}` });
    }

    const monetizationRoutes = [
      'sendCreatorTip',
      'sendMessageGift',
      'sendVibeGift',
      'sendLiveGift',
      'sendLiveTip',
      'boostPost',
    ];
    for (const fn of monetizationRoutes) {
      expect(resolveEdgeRoute(fn)).toEqual({ fn: 'commerce-gateway', path: `/rpc/${fn}` });
    }

    const sessionRoutes = [
      'registerDeviceSession',
      'listDeviceSessions',
      'revokeDeviceSession',
      'revokeAllSessions',
      'exportUserData',
    ];
    for (const fn of sessionRoutes) {
      expect(resolveEdgeRoute(fn)).toEqual({ fn: 'social-gateway', path: `/rpc/${fn}` });
    }

    expect(Object.keys(SUPABASE_EDGE_ROUTES).length).toBeGreaterThanOrEqual(107);
  });

  test('commerceHandlers preserves SQL objective CHECK constraints, placement guards, admin audit logging, and levelConfig coin constants', () => {
    const handlers = read('supabase/functions/_shared/commerceHandlers.ts');
    const sql = read('supabase/migrations/20261219000001_arvdoul_supabase_backend_complete.sql');

    expect(sql).toContain("objective IN ('awareness', 'traffic', 'engagement', 'conversion', 'post_boost')");
    expect(handlers).toContain("case 'clicks':");
    expect(handlers).toContain("case 'profile_visits':");
    expect(handlers).toContain("return 'traffic';");
    expect(handlers).toContain("return 'awareness';");
    expect(handlers).toContain("return 'engagement';");
    expect(handlers).toContain("return 'conversion';");

    expect(handlers).toContain('BLOCKED_PRIVATE_PLACEMENTS');
    expect(handlers).toContain('assertSafeAdUrl');
    expect(handlers).toContain('checkIsAdminCaller');
    expect(handlers).toContain('moderation_logs');
    expect(handlers).not.toMatch(/\.or\([^)]*starts_at[^)]*\)\s*\.or\(/);

    // GIFT_VALUES and BOOST_DAILY_RATE_COINS must match src/shared/levelConfig.cjs
    for (const [giftKey, giftCoins] of Object.entries(levelConfig.GIFT_VALUES)) {
      expect(handlers).toMatch(new RegExp(`${giftKey}\\s*:\\s*${giftCoins}\\b`));
    }
    expect(handlers).toContain(`BOOST_DAILY_RATE_COINS = ${levelConfig.BOOST_DAILY_RATE_COINS}`);
    expect(handlers).toContain('arvdoul_apply_ledger_entry');
    expect(handlers).toContain('checkBlockedPairServer');
  });

  test('firebaseAdminRest & sessionAndPrivacyHandlers enforce real token revocation and clean GDPR export without secret leaks', () => {
    const restSrc = read('supabase/functions/_shared/firebaseAdminRest.ts');
    const sessionSrc = read('supabase/functions/_shared/sessionAndPrivacyHandlers.ts');
    const dataUsageSrc = read('src/screens/DataUsageScreen.jsx');

    expect(restSrc).toContain('revokeFirebaseRefreshTokens');
    expect(restSrc).toContain('/accounts:update');
    expect(restSrc).toContain('validSince');

    expect(sessionSrc).toContain('revokeFirebaseRefreshTokens');
    expect(sessionSrc).toContain("enforceRateLimit(supabase, `export_data:${caller.uid}`, 1, 300)");
    expect(sessionSrc).toContain("throw new GatewayHttpError(404, 'functions/not-found', 'No such device session.')");
    for (const key of [
      'profile',
      'privateProfile',
      'settings',
      'posts',
      'videos',
      'comments',
      'stories',
      'highlights',
      'reels',
      'following',
      'followers',
      'blockedUsers',
      'savedPosts',
      'likedPosts',
    ]) {
      expect(sessionSrc).toContain(key);
    }

    expect(dataUsageSrc).not.toMatch(/Cloud Function/i);

    for (const fileSrc of [restSrc, sessionSrc, read('supabase/functions/_shared/commerceHandlers.ts')]) {
      expect(fileSrc).not.toMatch(/sb_secret_[A-Za-z0-9_]{10,}/);
      expect(fileSrc).not.toMatch(/BEGIN PRIVATE KEY-----/);
    }
  });
});

describe('Explore & Search cross-screen follower count synchronization', () => {
  test('computeFollowFollowerDelta prevents double counting and ignores pending follow requests', () => {
    expect(computeFollowFollowerDelta('none', 'following')).toBe(1);
    expect(computeFollowFollowerDelta('follow_back', 'following')).toBe(1);
    // Duplicate echo of same target state must be 0
    expect(computeFollowFollowerDelta('following', 'following')).toBe(0);
    // Private-account resolution rolls back optimistic +1
    expect(computeFollowFollowerDelta('following', 'requested')).toBe(-1);
    // Direct private follow request never changes follower count
    expect(computeFollowFollowerDelta('none', 'requested')).toBe(0);
    expect(computeFollowFollowerDelta('requested', 'none')).toBe(0);
    // Real unfollow decrements once
    expect(computeFollowFollowerDelta('following', 'none')).toBe(-1);
    expect(computeFollowFollowerDelta('following', 'follow_back')).toBe(-1);
  });

  test('bumpUserFollowerRecord & applyFollowerDeltaToSearchResults update top-level and raw counts accurately while clamping at 0', () => {
    const record = {
      id: 'u_creator',
      type: 'user',
      followers: 10,
      followerCount: 10,
      raw: { id: 'u_creator', type: 'user', followersCount: 10, followerCount: 10 },
    };

    expect(readFollowerCount(record)).toBe(10);
    const bumped = bumpUserFollowerRecord(record, 1);
    expect(bumped.followerCount).toBe(11);
    expect(bumped.followers).toBe(11);
    expect(bumped.raw.followerCount).toBe(11);
    expect(bumped.raw.followersCount).toBe(11);

    const zeroed = bumpUserFollowerRecord({ id: 'u_zero', followerCount: 0 }, -1);
    expect(zeroed.followerCount).toBe(0);

    const postItem = { id: 'p1', type: 'post', authorId: 'u_creator', followerCount: 99 };
    const results = [record, postItem];
    const updated = applyFollowerDeltaToSearchResults(results, 'u_creator', 1);
    expect(updated[0].followerCount).toBe(11);
    expect(updated[0].raw.followerCount).toBe(11);
    // Non-user items remain untouched
    expect(updated[1]).toBe(postItem);
  });

  test('ExploreScreen and SearchScreen both consume followCountSync utilities', () => {
    const exploreSrc = read('src/screens/ExploreScreen.jsx');
    const searchSrc = read('src/screens/SearchScreen.jsx');
    expect(exploreSrc).toContain('computeFollowFollowerDelta');
    expect(exploreSrc).toContain('bumpUserFollowerRecord');
    expect(searchSrc).toContain('applyFollowerDeltaToSearchResults');
    expect(searchSrc).toContain('bumpUserFollowerRecord');
  });
});
