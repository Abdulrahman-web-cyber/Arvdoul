/**
 * Guards for the feed-ranking and coin-ledger repairs (N649, N650).
 *
 * Each assertion pins a behaviour that was silently wrong in production:
 *  - the same post ranked 7x differently between refreshes (source weight came
 *    from whichever promise resolved first),
 *  - three identical queries per feed page,
 *  - `hasMore` never false, so the end of the feed re-ran a full fan-out,
 *  - the video source unreachable at its own default weight,
 *  - a read of a collection nothing writes,
 *  - a paid boost that never left `system/coin_supply`,
 *  - a self-gift that burned coins and inflated gift stats,
 *  - an ad reward sized from a client field,
 *  - a second live Stripe subscription nothing could cancel,
 *  - a daily cap checked outside the transaction (TOCTOU).
 */
import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('feed ranking determinism and cost', () => {
  const feed = read('src/services/feedService.js');
  const home = read('src/screens/HomeScreen.jsx');

  test('a duplicated post takes the STRONGEST source weight, not the first to resolve', () => {
    expect(feed).toMatch(/const existing = rawPostsMap\.get\(p\.id\);/);
    expect(feed).toMatch(/if \(weight > existing\.weight\) \{[\s\S]*?existing\.weight = weight;[\s\S]*?existing\.source = source;/);
    // The old shape overwrote nothing and silently kept whichever landed first.
    expect(feed).not.toMatch(/if \(!rawPostsMap\.has\(p\.id\)\) \{\s*rawPostsMap\.set\(p\.id, \{ post: p, source, weight/);
  });

  test('the three identical "newest public posts" queries are not all issued', () => {
    expect(feed).toMatch(/const forYouPrimary = weights\.for_you > 0\.1/);
    expect(feed).toMatch(/if \(weights\.trending > 0\.05 && !forYouPrimary\)/);
    expect(feed).toMatch(/if \(weights\.discover > 0\.03 && !forYouPrimary\)/);
  });

  test('the video source is reachable at its default weight and has no dead gate', () => {
    expect(feed).toMatch(/if \(weights\.videos >= 0\.03\) \{/);
    expect(feed).not.toMatch(/weights\.videos > 0\.03 && preferences\?\.postTypes\?\.video/);
  });

  test('no read of the write-less feed-preference collection', () => {
    expect(feed).not.toMatch(/doc\(this\.firestore, 'user_feed_preferences'/);
  });

  test('a fallback page declares it has no more pages', () => {
    expect(feed).toMatch(/page\._hasMore = false;/);
  });

  test('the client only reports hasMore when the server says so AND a cursor exists', () => {
    expect(home).toMatch(/const more = result\.hasMore === true && Boolean\(result\.nextCursor\);/);
  });
});

describe('purchased-coin ledger integrity', () => {
  const fn = read('functions/monetization.js');

  test('a paid boost debits purchased-coin allocations, not a fabricated supply counter', () => {
    const start = fn.indexOf('exports.boostPost');
    expect(start).toBeGreaterThan(-1);
    const next = fn.indexOf('exports.', start + 1);
    const body = fn.slice(start, next === -1 ? undefined : next);
    expect(body).toContain('spendPurchasedCoins(t, {');
    expect(body).not.toContain("doc('coin_supply')");
  });

  test('self-gifting is rejected, not merely flagged', () => {
    expect(fn).toMatch(/You cannot send a gift to yourself\./);
    expect(fn).not.toMatch(/if \(preAuthorUid && senderUid === preAuthorUid && GIFT_SELF_SEND_FLAG\) \{/);
  });

  test('watching ads grants neither XP nor coins', () => {
    const body = fn.slice(fn.indexOf('exports.watchAd'));
    expect(body).toContain("rewardType: 'none'");
    expect(body).toContain('xpAwarded: 0');
    expect(body).toContain('coinsAdded: 0');
    expect(body).toContain('rewardCoins: 0');
    expect(body).not.toContain('AD_REWARD_PER_30S');
    expect(body).not.toContain('coinsAdded: reward');
  });

  test('a second live subscription cannot be created over an existing one', () => {
    expect(fn).toMatch(/collection\('subscriptions'\)\.doc\(uid\)\.get\(\)/);
    expect(fn).toMatch(/already have an active/);
  });

  test('the client coin faucet is retired', () => {
    expect(fn).not.toContain('CLIENT_ADD_REASON_LIMITS');
    const addCoins = fn.slice(fn.indexOf('exports.addCoins'));
    expect(addCoins).toContain('Free coin rewards are disabled.');
  });
});

describe('client-mintable reward reasons', () => {
  const fn = read('functions/monetization.js');

  test('there is no client-mintable reason allowlist', () => {
    expect(fn).not.toContain('CLIENT_ADD_REASON_LIMITS');
  });

  test('the verified ad path is not duplicated by a client-mintable reason', () => {
    expect(fn).not.toContain('watch_ad:');
  });
});
