import fs from 'fs';
import path from 'path';
import { getFeedService } from '../services/feedService.js';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('global discovery and connection invariants', () => {
  test('follow edges are pinned to the canonical pair id in rules', () => {
    const rules = read('firestore.rules');
    expect(rules).toMatch(/followId == request\.resource\.data\.followerId \+ '_' \+ request\.resource\.data\.followingId/);
  });

  test('viewer-scoped engagement flags cannot be written to a shared post', () => {
    const rules = read('firestore.rules');
    expect(rules).toMatch(/request\.resource\.data\.get\('isLiked', null\) == null/);
    expect(rules).toMatch(/'isLiked', 'likedByMe', 'hasLiked', 'isSaved', 'savedBy', 'userReaction'/);
  });

  test('followUser resolves a legacy pair edge and migrates it to the canonical id', () => {
    const service = read('src/services/userService.js');
    expect(service).toMatch(/_findFollowEdge\(followerId, followingId\)/);
    expect(service).toMatch(/existingEdge\.id !== `\$\{followerId\}_\$\{followingId\}`/);
    expect(service).toMatch(/if \(!forwardExists\) forwardExists = await this\._hasFollowEdge/);
  });

  test('unfollow, block and approval delete every duplicate pair edge', () => {
    const service = read('src/services/userService.js');
    expect(service).toMatch(/const discovered = await this\._findFollowEdges\(followerId, followingId\)/);
    expect(service).toMatch(/const outEdges = await this\._findFollowEdges\(blockerId, blockedId\)/);
    expect(service).toMatch(/const inEdges = await this\._findFollowEdges\(blockedId, blockerId\)/);
    expect(service).toMatch(/const legacyEdge = await this\._findFollowEdge\(preReq\.fromUserId, ownerId\)/);
  });

  test('unresolved viewer state is never cached or applied as "not liked"', () => {
    const service = read('src/services/firestoreService.js');
    expect(service).toMatch(/if \(!resolved\) return \{ \.\.\.state \}/);
    expect(read('src/screens/PostCard.jsx')).toMatch(/state\.resolved !== false/);
    expect(read('src/screens/PostOptionsDrawer.jsx')).toMatch(/state\.resolved !== false/);
  });

  test('wallet checkout receives exact cents and failed purchases reject the wallet event', () => {
    expect(read('src/screens/CoinsScreen.jsx')).toMatch(/amountCents=\{paymentPkg\?\.priceUsdCents\}/);
    expect(read('src/screens/Economy/WalletScreen.jsx')).toMatch(/amountCents=\{paymentPkg\?\.priceUsdCents\}/);
    expect(read('src/screens/SubscriptionScreen.jsx')).toMatch(/amountCents=\{selectedTier\?\.priceUsdCents\}/);
    expect(read('src/components/Shared/PaymentModal.jsx')).toMatch(/event\.complete\('fail'\)/);
  });

  test('legacy posts have a backfill for the authorIsPrivate discovery field', () => {
    expect(fs.existsSync(path.join(root, 'scripts/backfill-post-author-privacy.mjs'))).toBe(true);
  });

  test('For You injects public stranger posts from the fetched discovery pool', () => {
    const service = read('src/services/feedService.js');
    expect(service).toMatch(/_ensureGlobalDiscovery\(diversified, discoveryPool/);
    const feed = getFeedService();
    const followed = Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, authorId: 'friend' }));
    const pool = Array.from({ length: 3 }, (_, i) => ({ id: `s${i}`, authorId: `stranger${i}` }));
    const result = feed._ensureGlobalDiscovery(followed, pool, 'me', {
      limit: 6,
      followingSet: new Set(['friend']),
      hiddenPosts: new Set(),
    });
    expect(result.some((p) => p.authorId.startsWith('stranger'))).toBe(true);
  });

  test('empty-query discovery ranks the real directory instead of the first id page', () => {
    const search = read('src/services/searchService.js');
    expect(search).toMatch(/global directory by followers/);
    expect(search).toMatch(/orderBy\('followerCount', 'desc'\)/);
    expect(search).toMatch(/DIRECTORY_SCAN_MAX_PAGES/);
  });

  test('ads fall back to honest house inventory when no paid campaign exists', () => {
    const engine = read('src/services/adDecisionEngine.js');
    expect(engine).toMatch(/HOUSE_ADS/);
    expect(engine).toMatch(/const houseAd = \(\) =>/);
    expect(engine).toMatch(/if \(ad\.isHouseAd\) return false/);
    expect(engine).toMatch(/if \(!ad \|\| ad\.isHouseAd\) return;/);
  });

  test('viewer liked/saved batch reads report partial completeness', () => {
    const service = read('src/services/firestoreService.js');
    expect(service).toMatch(/liked\.complete = true/);
    expect(service).toMatch(/saved\.complete = true/);
    const hook = read('src/hooks/useFeedCardHydration.js');
    expect(hook).toMatch(/likedSet\.complete !== false/);
    expect(hook).toMatch(/window\.addEventListener\('focus', rehydrate\)/);
  });

  test('checkout exposes Apple Pay / Google Pay through the verified Stripe path', () => {
    const modal = read('src/components/Shared/PaymentModal.jsx');
    expect(modal).toMatch(/PaymentRequestButtonElement/);
    expect(modal).toMatch(/stripe\.paymentRequest\(/);
    expect(modal).toMatch(/event\.complete\('success'\)/);
    expect(modal).toMatch(/confirmCardPayment\(clientSecret, \{ payment_method: event\.paymentMethod\.id \}\)/);
  });
});
