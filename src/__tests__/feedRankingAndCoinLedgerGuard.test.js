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

describe('coin ledger integrity', () => {
  const fn = read('functions/monetization.js');

  test('a paid boost leaves system/coin_supply', () => {
    const boostBlock = fn.slice(fn.indexOf('const newBalance = boostBal.coins - totalCost;'));
    const window = boostBlock.slice(0, 2000);
    expect(window).toMatch(/system'\)\.doc\('coin_supply'\)/);
    expect(window).toMatch(/increment\(-totalCost\)/);
  });

  test('self-gifting is rejected, not merely flagged', () => {
    expect(fn).toMatch(/You cannot send a gift to yourself\./);
    expect(fn).not.toMatch(/if \(preAuthorUid && senderUid === preAuthorUid && GIFT_SELF_SEND_FLAG\) \{/);
  });

  test('the ad reward is a fixed unit and rejects a malformed duration', () => {
    expect(fn).toMatch(/Number\.isFinite\(reportedSeconds\) \|\| reportedSeconds <= 0/);
    expect(fn).toMatch(/const reward = AD_REWARD_PER_30S;/);
    expect(fn).not.toMatch(/Math\.max\(1, Math\.floor\(watchedSeconds \/ 30\)\) \* AD_REWARD_PER_30S/);
  });

  test('a second live subscription cannot be created over an existing one', () => {
    expect(fn).toMatch(/collection\('subscriptions'\)\.doc\(uid\)\.get\(\)/);
    expect(fn).toMatch(/already have an active/);
  });

  test('the per-reason daily cap is atomic and bounded', () => {
    const addCoins = fn.slice(fn.indexOf('CLIENT_ADD_REASON_LIMITS'));
    const body = addCoins.slice(0, 12000);
    expect(body).toMatch(/enforceDailyLimit\(uid, amount, `addcoins_\$\{reason\}`, dailyLimit\.dailyCoins\)/);
    // The old shape: an unbounded read of every transaction for the day.
    expect(body).not.toMatch(/\.where\('createdAt', '>=', todayStart\)[\s\S]{0,200}\.get\(\);/);
  });
});

describe('client-mintable reward reasons', () => {
  const fn = read('functions/monetization.js');
  const src = fs.readdirSync('src', { recursive: true })
    .filter((f) => typeof f === 'string' && /\.(js|jsx)$/.test(f) && !f.includes('__tests__'))
    .map((f) => fs.readFileSync(path.join('src', f), 'utf8'))
    .join('\n');

  test('every reason the server lets a client mint has a real caller', () => {
    const block = fn.slice(fn.indexOf('CLIENT_ADD_REASON_LIMITS'));
    const body = block.slice(0, block.indexOf('};'));
    const reasons = [...body.matchAll(/^\s{2}([a-z_]+):\s*\{ perTx/gm)].map((m) => m[1]);
    expect(reasons.length).toBeGreaterThan(0);
    for (const reason of reasons) {
      expect(src).toContain(`'${reason}'`);
    }
  });

  test('the verified ad path is not duplicated by a client-mintable reason', () => {
    const block = fn.slice(fn.indexOf('CLIENT_ADD_REASON_LIMITS'));
    expect(block.slice(0, block.indexOf('};'))).not.toContain('watch_ad:');
  });
});
