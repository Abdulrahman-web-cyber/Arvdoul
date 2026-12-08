import { isMessageExpired, filterLiveMessages, toMillis } from '../utils/messageExpiry.js';

describe('disappearing-message read-time expiry', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');

  test('an expired message is hidden on every read path', () => {
    expect(isMessageExpired({ ttlExpiresAt: new Date(now - 1) }, now)).toBe(true);
    expect(isMessageExpired({ ttlExpiresAt: now - 1 }, now)).toBe(true);
    expect(isMessageExpired({ ttlExpiresAt: { seconds: (now - 1000) / 1000 } }, now)).toBe(true);
  });

  test('a live or non-expiring message is kept', () => {
    expect(isMessageExpired({ ttlExpiresAt: new Date(now + 1000) }, now)).toBe(false);
    expect(isMessageExpired({ ttlExpiresAt: null }, now)).toBe(false);
    expect(isMessageExpired({}, now)).toBe(false);
    expect(isMessageExpired(null, now)).toBe(false);
  });

  test('filterLiveMessages drops only expired entries', () => {
    const messages = [
      { id: 'old', ttlExpiresAt: now - 1 },
      { id: 'live', ttlExpiresAt: now + 60_000 },
      { id: 'permanent' },
    ];
    expect(filterLiveMessages(messages, now).map((m) => m.id)).toEqual(['live', 'permanent']);
    expect(filterLiveMessages(null, now)).toEqual([]);
  });

  test('toMillis tolerates the timestamp shapes used by Firestore and cache', () => {
    expect(toMillis({ toDate: () => new Date(now) })).toBe(now);
    expect(toMillis({ toMillis: () => now })).toBe(now);
    expect(toMillis('not-a-date')).toBeNull();
  });
});
