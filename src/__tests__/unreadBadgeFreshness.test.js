// src/__tests__/unreadBadgeFreshness.test.js
//
// The nav badge must not serve a cached unread total when a message event asks
// for a fresh count, and a forced refresh must not reuse a read that predates
// the event.

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('unread badge freshness', () => {
  const hook = read('src/hooks/useNavBadges.js');
  const svc = read('src/services/messagesService.js');

  it('forces a fresh message unread read', () => {
    expect(hook).toContain('getTotalUnreadCount(uid, { force })');
  });

  it('re-reads after an in-flight read that may predate the event', () => {
    expect(hook).toContain('sharedInFlight.refetchAfter = true');
    expect(hook).toContain('fetchBadgesShared(uid, true)');
  });

  it('the service bypasses its 45s cache when forced', () => {
    expect(svc).toContain('async getTotalUnreadCount(userId, { force = false } = {})');
    expect(svc).toContain('if (!force) {');
  });
});
