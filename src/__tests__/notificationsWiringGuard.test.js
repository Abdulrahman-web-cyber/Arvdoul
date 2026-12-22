/**
 * Notifications screen wiring guard.
 *
 * The Firestore notifications subscription (`notificationsService
 * .subscribeToUserNotifications`) emits a change *batch*:
 *
 *     { type: 'update', added: [...], modified: [...], subscriptionId }
 *
 * The screen, however, only accepted a bare array
 * (`if (Array.isArray(payload) && payload.length > 0)`), so the branch never
 * ran: every real notification was silently dropped and the Alerts tab stayed
 * empty. On top of that:
 *
 *  - the screen's icon / gift-modal / Live-navigation logic was keyed on legacy
 *    type aliases (`post_like`, `coin_gift`, `live_stream`) while the service
 *    emits canonical ids (`like`, `gift_received`, `live_started`), so those
 *    branches were dead even once the payload arrived;
 *  - `handleMarkRead` flipped only local state and never called
 *    `markNotificationAsRead`, so the server unread counter (and the nav badge)
 *    never cleared.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('NotificationsScreen consumes the real subscription payload', () => {
  const screen = read('src/screens/NotificationsScreen.jsx');

  test('the change batch ({ added, modified }) is read, not only a bare array', () => {
    expect(screen).toMatch(/payload\?\.added/);
    expect(screen).toMatch(/payload\?\.modified/);
    // The old bug: an array-only guard that discarded the real payload.
    expect(screen).not.toMatch(/if \(Array\.isArray\(firestoreNotifs\)/);
  });

  test('canonical service type ids are normalised to the aliases the UI renders', () => {
    expect(screen).toMatch(/normalizeNotificationType/);
    expect(screen).toMatch(/gift_received:\s*'coin_gift'/);
    expect(screen).toMatch(/live_started:\s*'live_stream'/);
    expect(screen).toMatch(/like:\s*'post_like'/);
    // The mapped type must be what the icon/gift logic compares against.
    expect(screen).toMatch(/const type = normalizeNotificationType\(fn\.type\)/);
  });

  test('marking a single notification read is persisted, not just local', () => {
    const start = screen.indexOf('const handleMarkRead');
    const body = screen.slice(start, screen.indexOf('\n  };', start));
    expect(body).toMatch(/notificationsService\.markNotificationAsRead\(/);
    // `wasUnread` used to be captured inside the setState updater, which React
    // runs after the synchronous `if (!wasUnread) return` — so every tap
    // returned early and the server was never told. Read the flag first.
    expect(body).toMatch(/const wasUnread = Boolean\(target\?\.unread\)/);
    expect(body.indexOf('const wasUnread')).toBeLessThan(body.indexOf('setNotifications'));
  });

  test('a failed mark-all restores flags by id instead of replacing the list', () => {
    const start = screen.indexOf('const handleMarkAllRead');
    const body = screen.slice(start, screen.indexOf('\n  }, [', start));
    expect(body).toMatch(/const previousById = new Map\(previousNotifications/);
    expect(body).toMatch(/prev\.map\(\(n\) => previousById\.get\(n\.id\) \|\| n\)/);
  });

  test('the System filter tab can actually match a notification (N256)', () => {
    // Every other tab had a `type`-based fallback in the filter, but System
    // keyed on `category === 'System'` alone and no notification was ever
    // categorised as System — the tab matched nothing.
    expect(screen).toMatch(/SYSTEM_NOTIFICATION_TYPES/);
    expect(screen).toMatch(/SYSTEM_NOTIFICATION_TYPES\.has\(type\) \? 'System'/);
    // Platform-generated types (senderId 'system') must be in the set.
    expect(screen).toMatch(/'system_alert'/);
    expect(screen).toMatch(/'security_alert'/);
  });
});

describe('push-token lifecycle is complete', () => {
  const auth = read('src/context/AuthContext.jsx');

  test('sign-out deregisters the device push token (removePushToken)', () => {
    // removePushToken is the only writer that deletes push_tokens/{uid}/devices
    // /{deviceId}; without a sign-out call the device kept receiving the
    // account's notifications after logout. It must be invoked before signOut().
    const start = auth.indexOf('const signOut = useCallback');
    const body = auth.slice(start, auth.indexOf('}, [authService, navigate', start));
    expect(body).toContain('removePushToken');
    expect(body.indexOf('removePushToken')).toBeLessThan(body.indexOf('authService.signOut()'));
  });
});

describe('N387 — every notification lands in a rendered time group', () => {
  const screen = read('src/screens/NotificationsScreen.jsx');
  test('timeGroup is always one of Now/Today/Yesterday/Earlier', () => {
    // The old value was a raw `toLocaleDateString()` for anything older than an
    // hour, which matched no rendered group key, so every notification past the
    // one-hour window silently vanished from the list.
    expect(screen).not.toMatch(/timeGroup:.*toLocaleDateString\(\)/);
    expect(screen).toMatch(/const timeGroup = !createdAtMs/);
    for (const key of ['Now', 'Today', 'Yesterday', 'Earlier']) {
      expect(screen).toContain(`'${key}'`);
    }
  });

  test('the grouping never falls back to a non-rendered group key', () => {
    expect(screen).not.toMatch(/timeGroup \|\| 'Recent'/);
    expect(screen).toMatch(/groups\[n\.timeGroup\] \? n\.timeGroup : 'Earlier'/);
  });
});

describe('N682 — a gift notification opens the surface the gift happened on', () => {
  const screen = read('src/screens/NotificationsScreen.jsx');

  test('the gift branch prefers the stored in-app destination', () => {
    const start = screen.indexOf("notif.type?.includes('gift')");
    const branch = screen.slice(start, screen.indexOf('return;', start));
    expect(branch).toMatch(/notif\.actionUrl && String\(notif\.actionUrl\)\.startsWith\('\/'\)/);
    expect(branch).toMatch(/: '\/coins';/);
  });

  test('post, chat and Vibe gifts all stamp a real destination server-side', () => {
    const monetization = read('functions/monetization.js');
    expect(monetization).toMatch(/actionUrl: `\/post\/\$\{postId\}`/);
    expect(monetization).toMatch(/actionUrl: conversationId \? `\/messages\/\$\{conversationId\}` : null/);
    expect(monetization).toContain('actionUrl: `/stories?vibeId=${vibeId}`');
  });
});
