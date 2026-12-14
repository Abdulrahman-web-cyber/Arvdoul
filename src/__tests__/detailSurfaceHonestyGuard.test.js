/**
 * Detail-surface honesty guard (N814-N835).
 *
 * Two recurring classes are pinned here:
 * 1. A direct detail read (`getCommunity`/`getEvent`/`getLiveStream`/
 *    `getSpaceById`) must not bypass a block or mute against the owner.
 * 2. A money/count display must not coerce an absent server value to a
 *    measured `0` / `$0.00`; it renders `—` through the shared helpers.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatMoneyMinor, formatCountUnknown } from '../lib/displayValue.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('display value helpers', () => {
  test('unknown money renders unavailable, never zero', () => {
    expect(formatMoneyMinor(null)).toBe('—');
    expect(formatMoneyMinor(undefined)).toBe('—');
    expect(formatMoneyMinor('not-a-number')).toBe('—');
    expect(formatMoneyMinor(1234)).toBe('$12.34');
    expect(formatMoneyMinor(1234, 'EUR')).toBe('EUR 12.34');
  });

  test('unknown counts render unavailable, never zero', () => {
    expect(formatCountUnknown(undefined)).toBe('—');
    expect(formatCountUnknown(null)).toBe('—');
    expect(formatCountUnknown(0)).toBe('0');
    expect(formatCountUnknown(1234)).toBe('1,234');
  });
});

describe('detail reads gate blocked owners', () => {
  test('community detail resolves the hidden set before returning the community', () => {
    const src = read('src/services/communityService.js');
    expect(src).toMatch(/const ownerId = community\.createdBy \|\| community\.ownerId/);
    expect(src).toMatch(/hidden\.has\(ownerId\)/);
  });

  test('event detail and roster resolve the hidden set', () => {
    const src = read('src/services/eventService.js');
    expect(src).toMatch(/hidden\.has\(event\.organizerId\)/);
    expect(src).toMatch(/hidden\.has\(uid\)/);
  });

  test('live stream detail uses a viewer-scoped cache and hidden gate', () => {
    const src = read('src/services/liveService.js');
    expect(src).toMatch(/stream_\$\{streamId\}_\$\{viewerId \|\| 'anon'\}/);
    expect(src).toMatch(/hidden\.has\(stream\.userId\)/);
  });

  test('space detail gates a blocked host', () => {
    const src = read('src/services/spacesService.js');
    expect(src).toMatch(/getSpaceById\(spaceId, viewerId = null\)/);
    expect(src).toMatch(/hidden\.has\(space\.hostId\)/);
  });
});

describe('detail surfaces do not fabricate absent money/counts', () => {
  const forbidden = [
    ['src/components/Ads/SponsoredPostCard.jsx', /xpAwarded\) \|\| 0/],
    ['src/screens/Admin/AdminEconomyScreen.jsx', /payout\.amountMinor\) \|\| 0/],
    ['src/screens/Economy/WalletScreen.jsx', /amountMinor \|\| 0/],
    ['src/screens/Economy/WalletScreen.jsx', /grossCents \|\| 0/],
    ['src/screens/CoinsScreen.jsx', /purchasedRemainingValueMinor \|\| 0/],
    ['src/screens/SubscriptionScreen.jsx', /grossCents \|\| 0/],
    ['src/screens/Advertising/AdvertisingDashboardScreen.jsx', /metrics\.impressions \|\| 0/],
    ['src/screens/Advertising/AdAnalyticsScreen.jsx', /summary\.impressions \|\| 0/],
    ['src/screens/Advertising/AdBillingScreen.jsx', /const formatMoney = \(cents = 0/],
    ['src/screens/Advertising/AdReviewQueueScreen.jsx', /requestedAmountCents \|\| 0/],
    ['src/screens/Collaboration/ProjectDashboardScreen.jsx', /coinUnits \|\| 0/],
    ['src/screens/Collaboration/ProjectDashboardScreen.jsx', /\{m\.coinAmount \|\| 0/],
    ['src/screens/Event/EventDetailScreen.jsx', /coinsPaid \|\| 0/],
    ['src/screens/LiveScreen.jsx', /endedSummary\.totalGifts \|\| 0/],
    ['src/components/messaging/MessageBubble.jsx', /totalVotes \|\| 0/],
    ['src/screens/StoriesScreen.jsx', /emojiSlider\.data\.average \|\| 0/],
    ['src/screens/GroupInfoScreen.jsx', /inv\.uses \|\| 0/],
    ['src/screens/Admin/AdminEconomyScreen.jsx', /totalEvents \|\| 0/],
    ['src/components/Videos/VideoCard.jsx', /Math\.round\(duration\) \|\| 0/],
  ];

  test.each(forbidden)('%s no longer contains %s', (file, pattern) => {
    expect(read(file)).not.toMatch(pattern);
  });
});

describe('marketplace pages refill after a block-filtered empty page', () => {
  test('bounded retry advances the raw cursor instead of stopping at an empty page', () => {
    const src = read('src/services/marketplaceService.js');
    expect(src).toMatch(/for \(let attempt = 0; attempt < 3; attempt \+= 1\)/);
    expect(src).toMatch(/nextCursorId = snap\.docs\[snap\.docs\.length - 1\]\?\.id/);
  });
});
