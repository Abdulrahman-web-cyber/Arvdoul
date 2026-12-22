/**
 * src/__tests__/wave1Integrity.test.js
 *
 * Wave 1 permanent regression guards covering Priorities 1–5:
 *   1. Admin SDK composite index coverage in firestore.indexes.json
 *   2. Counter reconciliation against authoritative edge collections + transactional comment reactions
 *   3. Monetization Stripe Connect account reuse, returnUrl sanitization, subscription idempotency, period-end cancel, ledger mapping
 *   4. Achievement notification safety on empty newlyEarned + bounded userMetrics
 *   5. Transactional profile/post view shard writes + live shard stats + owner-only creator ranking
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Wave 1 Priority 1 — Admin SDK composite indexes', () => {
  const indexes = JSON.parse(read('firestore.indexes.json')).indexes || [];

  const hasIndex = (collectionGroup, expectedFields) =>
    indexes.some((ix) => {
      if (ix.collectionGroup !== collectionGroup) return false;
      const fields = ix.fields || [];
      if (fields.length < expectedFields.length) return false;
      return expectedFields.every((exp, idx) => {
        const f = fields[idx];
        return f && f.fieldPath === exp.fieldPath && (f.order || f.arrayConfig) === exp.mode;
      });
    });

  test('covers all 6 previously-missing Admin SDK queries', () => {
    expect(hasIndex('ad_authorizations', [
      { fieldPath: 'postId', mode: 'ASCENDING' },
      { fieldPath: 'authCode', mode: 'ASCENDING' },
      { fieldPath: 'status', mode: 'ASCENDING' },
    ])).toBe(true);

    expect(hasIndex('ads', [
      { fieldPath: 'active', mode: 'ASCENDING' },
      { fieldPath: 'placements', mode: 'CONTAINS' },
      { fieldPath: 'priority', mode: 'DESCENDING' },
    ])).toBe(true);

    expect(hasIndex('gift_transactions', [
      { fieldPath: 'receiverId', mode: 'ASCENDING' },
      { fieldPath: 'createdAt', mode: 'DESCENDING' },
    ])).toBe(true);

    expect(hasIndex('story_replies', [
      { fieldPath: 'storyId', mode: 'ASCENDING' },
      { fieldPath: 'toUserId', mode: 'ASCENDING' },
    ])).toBe(true);

    expect(hasIndex('user_events', [
      { fieldPath: 'userId', mode: 'ASCENDING' },
      { fieldPath: 'timestamp', mode: 'DESCENDING' },
    ])).toBe(true);

    expect(hasIndex('posts', [
      { fieldPath: 'liveStreamId', mode: 'ASCENDING' },
      { fieldPath: 'authorId', mode: 'ASCENDING' },
    ])).toBe(true);
  });
});

describe('Wave 1 Priority 2 — Counter reconciliation & transactional comment reactions', () => {
  test('postCounters reconciles shards against authoritative likes/saves/comments/shares/viewers', () => {
    const src = read('functions/postCounters.js');
    expect(src).toMatch(/readAuthoritativePostCount/);
    expect(src).toMatch(/reconcilePostFieldShards/);
    expect(src).toMatch(/\.collection\('likes'\)\.count\(\)\.get\(\)/);
    expect(src).toMatch(/\.collection\('saves'\)\.count\(\)\.get\(\)/);
    expect(src).toMatch(/\.collection\('comments'\)/);
    expect(src).toMatch(/\.collection\('shares'\)/);
    expect(src).toMatch(/\.collection\('daily_stats'\)/);
    expect(src).toMatch(/AggregateField\.sum\('views'\)/);
  });

  test('userCounters reconciles followerCount/followingCount shards against follows', () => {
    const src = read('functions/userCounters.js');
    expect(src).toMatch(/readAuthoritativeFollowCount/);
    expect(src).toMatch(/reconcileUserCounterShards/);
    expect(src).toMatch(/collection\('follows'\)\.where\('followingId', '==', userId\)/);
    expect(src).toMatch(/collection\('follows'\)\.where\('followerId', '==', userId\)/);
  });

  test('stories aggregateStoryStats reconciles views against viewers subcollection and avoids forged reaction_shards', () => {
    const src = read('functions/stories.js');
    const fnStart = src.indexOf('exports.aggregateStoryStats');
    const fnBlock = src.slice(fnStart, fnStart + 4500);
    expect(fnBlock).toMatch(/collection\('viewers'\)\.count\(\)\.get\(\)/);
    expect(fnBlock).not.toMatch(/collection\('reaction_shards'\)/);
    expect(fnBlock).toMatch(/existingStats\.reactionBreakdown/);
  });

  test('commentService likeComment, dislikeComment, and removeLikeDislike run inside runTransaction', () => {
    const src = read('src/services/commentService.js');
    for (const method of ['likeComment', 'dislikeComment', 'removeLikeDislike']) {
      const start = src.indexOf(`async ${method}(`);
      expect(start).toBeGreaterThan(-1);
      const body = src.slice(start, start + 2600);
      expect(body).toMatch(/runTransaction\(this\.firestore/);
      expect(body).toMatch(/countersManager\.incrementInTransaction\(/);
    }
  });
});

describe('Wave 1 Priority 3 — Monetization, Stripe idempotency, payouts & ledger', () => {
  const monSrc = read('functions/monetization.js');

  test('createSubscription passes Stripe idempotencyKey options', () => {
    const start = monSrc.indexOf('exports.createSubscription');
    const body = monSrc.slice(start, start + 3500);
    expect(body).toMatch(/idempotencyKey:\s*`sub_price_\$\{key\}`/);
    expect(body).toMatch(/idempotencyKey:\s*`sub_create_\$\{key\}`/);
  });

  test('cancelSubscription preserves active status during billing period when cancelAtPeriodEnd is set', () => {
    const start = monSrc.indexOf('exports.cancelSubscription');
    const body = monSrc.slice(start, start + 2200);
    expect(body).toMatch(/cancelAtPeriodEnd:\s*true/);
    expect(body).toMatch(/stillInPeriod/);
  });

  test('createPayoutAccount reuses existing stripeAccountId and validates returnUrl', () => {
    const start = monSrc.indexOf('exports.createPayoutAccount');
    const body = monSrc.slice(start, start + 2500);
    expect(body).toMatch(/sanitizePayoutReturnUrl/);
    expect(body).toMatch(/existingSettings\.stripeAccountId/);
    expect(body).toMatch(/existingSettings\.status === 'ready'/);
  });

  test('CreatorPayoutScreen maps server ledger fields (sourceType, coinsEquivalent) and uses logger', () => {
    const screen = read('src/screens/CreatorPayoutScreen.jsx');
    expect(screen).toMatch(/entry\.sourceType/);
    expect(screen).toMatch(/entry\.coinsEquivalent/);
    expect(screen).not.toMatch(/console\.warn\(/);

    const coinsScreen = read('src/screens/CoinsScreen.jsx');
    expect(coinsScreen).not.toMatch(/console\.warn\(/);
  });
});

describe('Wave 1 Priority 4 — Achievements notification safety & bounded userMetrics', () => {
  test('evaluateAchievementsForUser guards notification dispatch on newlyEarned.length > 0', () => {
    const src = read('functions/levelSystem.js');
    const start = src.indexOf('async function evaluateAchievementsForUser');
    const end = src.indexOf('exports.evaluateAchievements', start);
    const body = src.slice(start, end);
    expect(body).toMatch(/if \(newlyEarned\.length > 0\) \{\s*try \{\s*const \{ writeNotification \}/);
  });

  test('userMetrics computes bounded friendsCount and lifetimeCoinsEarned', () => {
    const src = read('functions/userMetrics.js');
    expect(src).toMatch(/safeFriendsCount/);
    expect(src).toMatch(/\.where\('followerId', '==', uid\)\s*\.limit\(100\)/);
    expect(src).toMatch(/metrics\.friendsCount = friendsCount/);
    expect(src).toMatch(/metrics\.lifetimeCoinsEarned =/);
  });
});

describe('Wave 1 Priority 5 — Analytics atomicity, live shards & cache-first load', () => {
  test('analytics.js writes view shards inside the transaction and reads live shards in getPostSeparatedAnalytics', () => {
    const src = read('functions/analytics.js');
    expect(src).toMatch(/async function incrementShardedCounter\(docPath, field, amount = 1, transaction = null\)/);
    expect(src).toMatch(/incrementShardedCounter\(docPath, 'totalViews', 1, transaction\)/);
    expect(src).toMatch(/incrementShardedCounter\(`posts\/\$\{postId\}`, 'views', 1, transaction\)/);
    const sepStart = src.indexOf('exports.getPostSeparatedAnalytics');
    const sepBody = src.slice(sepStart, sepStart + 3200);
    expect(sepBody).toMatch(/readPostCounterShards\(postId, \[/);
  });

  test('getCreatorRanking does not run guaranteed-denied cross-user profile_analytics query', () => {
    const src = read('src/services/analyticsService.js');
    const start = src.indexOf('async getCreatorRanking(');
    const body = src.slice(start, start + 1500);
    expect(body).toMatch(/getDoc\(doc\(this\.firestore, 'profile_analytics', userId\)\)/);
    expect(body).not.toMatch(/getDocs\(topCreatorsQuery\)/);
  });

  test('CreatorDashboardScreen uses cache-first load on mount and analytics screens/stores use logger', () => {
    const dash = read('src/screens/Profile/CreatorDashboardScreen.jsx');
    expect(dash).toMatch(/loadAnalytics\(currentUserId, timeframe\);/);
    const postAnalytics = read('src/screens/PostAnalyticsScreen.jsx');
    expect(postAnalytics).not.toMatch(/console\.warn\(/);
    const store = read('src/store/analyticsStore.js');
    expect(store).not.toMatch(/console\.error\(/);
  });
});
