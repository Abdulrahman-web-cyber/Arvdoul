/**
 * A coin-moving callable that bypasses `monetizationService` still changes the
 * real ledger. If the caller then reads the 15 s balance cache, it renders the
 * pre-purchase total until the cache expires. Every such path must either
 * invalidate the cache or force a fresh read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('balance cache freshness after coin moves', () => {
  test('marketplace purchase keeps the server post-debit balance and clears the cache', () => {
    const src = read('src/services/marketplaceService.js');
    expect(src).toMatch(/newBalance:\s*typeof result\.newBalance === 'number'/);
    expect(src).toMatch(/invalidateBalanceCache\(buyerUser\.uid\)/);
    expect(read('src/screens/Marketplace/MarketplaceScreen.jsx'))
      .toMatch(/typeof order\.newBalance === 'number'/);
  });

  test('creator tips invalidate the sender balance cache', () => {
    const src = read('src/services/creatorEarningsService.js');
    expect(src).toMatch(/invalidateBalanceCache\(\)/);
  });

  test('spark tips invalidate the sender balance cache', () => {
    const src = read('src/services/videoService.js');
    expect(src).toMatch(/invalidateBalanceCache\(\)/);
  });

  test('the gift modal refreshes the balance with a forced read', () => {
    expect(read('src/components/Videos/VideoGiftModal.jsx'))
      .toMatch(/getBalance\(user\.uid, \{ forceRefresh: true \}\)/);
  });
});
