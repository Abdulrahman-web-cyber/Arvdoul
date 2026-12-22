import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPostExpired, toExpiryMillis, filterExpiredPosts } from '../utils/postLifecycle.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

describe('post lifecycle expiry', () => {
  test('reads the canonical expiresAt field and the nested lifecycle alias', () => {
    expect(isPostExpired({ expiresAt: NOW - 1 }, NOW)).toBe(true);
    expect(isPostExpired({ lifecycleSettings: { expiresAt: NOW - 1 } }, NOW)).toBe(true);
    expect(isPostExpired({ expiresAt: NOW + 1 }, NOW)).toBe(false);
  });

  test('supports Firestore Timestamp-like, Date and ISO values', () => {
    expect(toExpiryMillis({ toMillis: () => NOW })).toBe(NOW);
    expect(toExpiryMillis({ toDate: () => new Date(NOW) })).toBe(NOW);
    expect(toExpiryMillis(new Date(NOW))).toBe(NOW);
    expect(toExpiryMillis(new Date(NOW).toISOString())).toBe(NOW);
    expect(toExpiryMillis(null)).toBeNull();
    expect(toExpiryMillis('not-a-date')).toBeNull();
    expect(toExpiryMillis(1_700_000_000)).toBe(1_700_000_000_000);
    expect(toExpiryMillis(1_700_000_000_000)).toBe(1_700_000_000_000);
  });

  test('a post without an expiry never expires', () => {
    expect(isPostExpired({}, NOW)).toBe(false);
    expect(isPostExpired({ expiresAt: null }, NOW)).toBe(false);
  });

  test('every read surface and the search index carry the expiry gate', () => {
    expect(read('src/services/firestoreService.js')).toContain('filterExpiredPosts');
    expect(read('src/services/feedService.js')).toContain('isPostExpired(post)');
    expect(read('src/services/videoService.js')).toContain('isPostExpired(video)');
    expect(read('src/services/searchService.js')).toContain('isPostExpired(hit)');
    expect(read('src/screens/HomeScreen.jsx')).toContain('isPostExpired(post)');
    expect(read('src/store/profileStore.js')).toContain('!isPostExpired(p)');
    const searchFn = read('functions/search.js');
    expect(searchFn).toContain('expiresAt: data.expiresAt ? toUnixTimestamp(data.expiresAt) : null');
    expect(searchFn).toContain("expiresAt * 1000 > Date.now()");
  });

  test('filtering removes only expired posts', () => {
    const posts = [
      { id: 'live', expiresAt: NOW + 1000 },
      { id: 'expired', expiresAt: NOW - 1000 },
      { id: 'never' },
      null,
    ];
    expect(filterExpiredPosts(posts, NOW).map((post) => post.id)).toEqual(['live', 'never']);
  });
});
