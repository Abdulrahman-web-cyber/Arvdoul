/**
 * Notification unread total guard.
 *
 * `subscribeToUserNotifications` pages the inbox (limit 50), so a count derived
 * from the loaded window under-reports ("3 unread" while 40 exist). The sharded
 * `notification_counters` sum is the authoritative total and every other
 * surface (nav badge, stats) already reads it. The screen must not present its
 * page length as the account's unread total.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const screen = fs.readFileSync(path.join(root, 'src/screens/NotificationsScreen.jsx'), 'utf8');

describe('notifications screen unread total', () => {
  test('reads the sharded counter through the service', () => {
    expect(screen).toContain('notificationsService.getUnreadTotal(');
    // The sharded total is authoritative, but a fresher local window must not
    // be under-reported after an optimistic read/deletion. Take the larger.
    expect(screen).toContain('const unreadCount = Math.max(authoritativeUnread ?? 0, windowUnreadCount);');
    expect(screen).not.toContain('const unreadCount = windowUnreadCount;');
  });

  test('does not open one realtime listener per counter shard', () => {
    expect(screen).not.toContain('subscribeToNotificationCount');
    const service = fs.readFileSync(path.join(root, 'src/services/notificationsService.js'), 'utf8');
    expect(service).not.toContain('subscribeToNotificationCount');
  });

  test('does not present the loaded page as the account unread total', () => {
    expect(screen).not.toMatch(/const unreadCount = useMemo\(\(\) => \{\s*return notifications\.filter\(\(n\) => n\.unread\)\.length;/);
  });

  test('clamps a negative shard sum instead of rendering it', () => {
    expect(screen).toMatch(/setAuthoritativeUnread\(Math\.max\(0, Number\(total\)\)\)/);
  });
});
