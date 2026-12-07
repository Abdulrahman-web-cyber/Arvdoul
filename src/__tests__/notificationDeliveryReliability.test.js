/**
 * Notification delivery reliability guards.
 *
 * These pin the gaps that made notifications look implemented while a channel
 * silently dropped:
 *   - a foreground FCM message was posted to the service worker, but the
 *     worker had no `SHOW_NOTIFICATION` listener;
 *   - the push channel preference was checked by the client callable only, so
 *     every server producer bypassed `notifications.push`;
 *   - a push task created before its trigger ran had no `nextRetryAt`, so the
 *     sweeper could never recover it;
 *   - server-side writers bypassed the mutual block check;
 *   - a notification with no registered device was deleted instead of retried.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const require = createRequire(import.meta.url);
const { derivePushLink } = require('../../functions/pushLinks.js');

describe('notification delivery reliability', () => {
  test('foreground pushes are rendered by the service worker', () => {
    for (const rel of ['public/sw.js', 'public/firebase-messaging-sw.js']) {
      const sw = read(rel);
      expect(sw).toMatch(/addEventListener\('message'/);
      expect(sw).toContain("event.data?.type !== 'SHOW_NOTIFICATION'");
      expect(sw).toMatch(/registration\.showNotification/);
    }
    // A SW change must bump the cache so clients pick up the new worker.
    expect(read('public/sw.js')).toMatch(/const CACHE_NAME = 'arvdoul-v4'/);
  });

  test('the push channel preference is enforced by the shared delivery gate', () => {
    const writer = read('functions/notificationWriter.js');
    expect(writer).toMatch(/shouldDeliver\(recipientId,\s*type,\s*channel = 'inApp'\)/);
    expect(writer).toMatch(/channel === 'push' && prefs\.push === false/);
    expect(writer).toMatch(/channel === 'inApp' && prefs\.inApp === false/);
    expect(read('functions/pushQueue.js')).toMatch(/shouldDeliver\([^)]*'push'\)/);
  });

  test('a foreground push refreshes the nav badge outside the inbox', () => {
    const service = read('src/services/notificationsService.js');
    expect(service).toMatch(/_pushMessageUnsub = this\.messagingMethods\.onMessage/);
    expect(service).toMatch(/dispatchEvent\(new CustomEvent\('arvdoul:notification-incoming'\)\)/);
    const hook = read('src/hooks/useNavBadges.js');
    expect(hook).toContain("addEventListener('arvdoul:notification-incoming'");
  });

  test('bulk fan-out pages past the first batch instead of completing early', () => {
    const src = read('functions/notifications.js');
    expect(src).toMatch(/nextCursor: snap\.size === BULK_BATCH_SIZE/);
    expect(src).toMatch(/status: nextCursor \? 'pending' : 'completed'/);
    expect(src).toMatch(/exports\.drainBulkNotificationJobs/);
    expect(src).toMatch(/where\('status', '==', 'pending'\)/);
  });

  test('the writer stamps the recipient fields the read rules authorize on', () => {
    const writer = read('functions/notificationWriter.js');
    expect(writer).toMatch(/recipientId,\s*\n\s*userId:\s*recipientId,/);
    const rules = read('firestore.rules');
    expect(rules).toMatch(/match \/notifications\/\{notificationId\}[\s\S]*?resource\.data\.userId == uid\(\) \|\| resource\.data\.recipientId == uid\(\)/);
  });

  test('server producers cannot write social notifications across a block', () => {
    const writer = read('functions/notificationWriter.js');
    expect(writer).toMatch(/isBlockedPair\(db, notificationDoc\.senderId, recipientId\)/);
    expect(writer).toMatch(/db\.collection\('blocks'\)\.doc\(`\$\{senderId\}_\$\{recipientId\}`\)/);
    expect(writer).toMatch(/db\.collection\('blocks'\)\.doc\(`\$\{recipientId\}_\$\{senderId\}`\)/);
  });

  test('push tasks created before their trigger are recoverable', () => {
    const queue = read('functions/pushQueue.js');
    expect(queue).toMatch(/nextRetryAt:\s*new Date\(\)/);
    const notifications = read('functions/notifications.js');
    expect(notifications).toMatch(/nextRetryAt:\s*new Date\(\)/);
    // No registered device is a retryable state, not a deletion.
    expect(notifications).toMatch(/lastError:\s*'no_push_tokens'/);
    expect(notifications).not.toMatch(/if \(tokensSnap\.empty\) \{ await docRef\.delete\(\); return; \}/);
    // A replayed callable must not overwrite a completed push task.
    expect(notifications).toMatch(/collection\('push_queue'\)\.doc\(pushId\)\.create\(/);
  });

  test('push messages only use fcmOptions.link for an absolute HTTPS URL', () => {
    const notifications = read('functions/notifications.js');
    expect(notifications).toMatch(/if \(\/\^https:.*test\(pushLink\)\)/);
    expect(notifications).not.toMatch(/if \(pushLink\) \{\s*message\.webpush/);
  });

  test('unread stats repair from the real unread rows in both directions', () => {
    const notifications = read('functions/notifications.js');
    expect(notifications).toMatch(/where\('read', '==', false\)\.count\(\)/);
    expect(notifications).toMatch(/if \(unread !== actualUnread\)/);
    expect(notifications).toMatch(/unread = actualUnread/);
  });

  test('scheduled-post notifications carry a destination and honour push settings', () => {
    const scheduled = read('functions/scheduledPosts.js');
    expect(scheduled).toMatch(/actionUrl:\s*`\/post\/\$\{postId\}`/);
    expect(scheduled).toMatch(/enqueuePush\(authorId/);
    expect(scheduled).toMatch(/shouldDeliver\(authorId, 'system'\)/);
    expect(scheduled).toMatch(/recipientId:\s*authorId/);
  });

  test('push links reject protocol-relative and external targets', () => {
    expect(derivePushLink({ data: { actionUrl: '/post/p1' } })).toBe('/post/p1');
    expect(derivePushLink({ data: { actionUrl: '//evil.example/x' } })).toBe('');
    expect(derivePushLink({ data: { actionUrl: '/\\evil.example' } })).toBe('');
    expect(derivePushLink({ data: { actionUrl: 'https://evil.example/x' } })).toBe('');
    expect(derivePushLink({ data: { actionUrl: 'javascript:alert(1)' } })).toBe('');
  });

  test('enabling push in Settings acquires a token before persisting the toggle', () => {
    const screen = read('src/screens/SettingsScreen.jsx');
    expect(screen).toMatch(/channel === 'push' && value/);
    expect(screen).toMatch(/requestPushPermission\(uid\)/);
    expect(screen.indexOf('requestPushPermission(uid)')).toBeLessThan(
      screen.indexOf('updateUserNotificationPreferences(uid, { [channel]: value })')
    );
  });
});
