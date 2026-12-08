/**
 * Notification in-app routing guard.
 *
 * A notification whose `actionUrl` never reaches the stored document cannot be
 * navigated to: `eventService._notifyAttendees` sends
 * `data: { eventId, actionUrl: '/event/<id>' }`, but `sendNotification` used to
 * read only `metadata`, so the record was written with `metadata: {}` and no
 * `actionUrl` — tapping an `event_update` notification did nothing.
 *
 * Invariants pinned here:
 *   1. the writer persists `actionUrl` on the in-app notification document;
 *   2. `sendNotification` merges the `data` shape and passes a normalised
 *      `actionUrl` to the writer;
 *   3. normalisation only accepts a same-origin absolute path (an external or
 *      scheme URL sent by a client must never become a navigation target).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const require = createRequire(import.meta.url);
const { normalizeActionUrl } = require('../../functions/notificationWriter.js');

describe('notification in-app routing', () => {
  test('normalizeActionUrl accepts only a same-origin absolute path', () => {
    expect(normalizeActionUrl('/event/e1')).toBe('/event/e1');
    expect(normalizeActionUrl('/messages/c1?tab=requests')).toBe('/messages/c1?tab=requests');

    expect(normalizeActionUrl('https://evil.example/x')).toBeNull();
    expect(normalizeActionUrl('//evil.example/x')).toBeNull();
    expect(normalizeActionUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeActionUrl('/a b')).toBeNull();
    expect(normalizeActionUrl('/a\\b')).toBeNull();
    expect(normalizeActionUrl(null)).toBeNull();
    expect(normalizeActionUrl(42)).toBeNull();
  });

  test('the writer persists actionUrl so the inbox can navigate', () => {
    const writer = read('functions/notificationWriter.js');
    expect(writer).toMatch(/actionUrl:\s*normalizeActionUrl\(notificationDoc\.actionUrl\)/);
    expect(writer).toMatch(/normalizeActionUrl\(notificationDoc\.metadata\?\.actionUrl\)/);
  });

  test('sendNotification merges data and passes a normalised actionUrl', () => {
    const src = read('functions/notifications.js');
    expect(src).toContain('const metadata = { ...(notificationData.data || {}), ...(notificationData.metadata || {}) };');
    expect(src).toMatch(/const actionUrl = normalizeActionUrl\(notificationData\.actionUrl \|\| metadata\.actionUrl \|\| null\)/);
    expect(src).toMatch(/writeNotification\(recipientId,\s*\{[\s\S]*?\n\s*actionUrl,\n\s*\}\)/);
  });

  test('scheduled digest and bulk notices carry a real destination', () => {
    const src = read('functions/notifications.js');
    expect(src).toMatch(/type: 'digest',[\s\S]{0,200}?actionUrl: '\/notifications'/);
    expect(src).toMatch(/actionUrl: template\.actionUrl \|\| template\.metadata\?\.actionUrl \|\| '\/notifications'/);
  });

  test('the inbox screen reads the persisted actionUrl', () => {
    const screen = read('src/screens/NotificationsScreen.jsx');
    expect(screen).toContain('actionUrl: fn.actionUrl || fn.metadata?.actionUrl');
  });
});
