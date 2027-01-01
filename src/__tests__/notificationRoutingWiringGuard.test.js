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

  test('Supabase notification links point at real app routes', () => {
    const shared = fs.readdirSync(path.join(root, 'supabase/functions/_shared'))
      .filter((f) => f.endsWith('.ts'))
      .map((f) => read(`supabase/functions/_shared/${f}`))
      .join('\n');
    expect(shared).toContain('actionUrl: `/stories?vibeId=${vibeId}`');
    const serverSources = [
      ...fs.readdirSync(path.join(root, 'functions')).filter((f) => f.endsWith('.js')).map((f) => read(`functions/${f}`)),
      ...fs.readdirSync(path.join(root, 'supabase/functions')).filter((d) => {
        try { return fs.statSync(path.join(root, 'supabase/functions', d)).isDirectory(); } catch { return false; }
      }).flatMap((d) => {
        const dir = path.join(root, 'supabase/functions', d);
        return fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => read(`supabase/functions/${d}/${f}`));
      }),
    ].join('\n');
    expect(serverSources).not.toMatch(/actionUrl: `\/vibes\//);
    expect(serverSources).toMatch(/actionUrl: `\/stories\?vibeId=\$\{(?:storyId|vibeId)\}`/);
    const routes = read('src/routes/AppRoutes.jsx');
    for (const pathname of ['/polls', '/settings', '/subscription', '/achievements', '/titles', '/progress', '/stories', '/sparks/:videoId', '/messages/:conversationId', '/post/:postId']) {
      expect(routes).toContain(`path="${pathname}"`);
    }
  });

  test('the Supabase inbox pages every unread row and decrements by delta', () => {
    const gateway = read('supabase/functions/notify-gateway/index.ts');
    expect(gateway).toMatch(/for \(let page = 0; page < 20; page \+= 1\)/);
    // Firestore REST StructuredQuery has startAt/endAt (no `startAfter`); an
    // exclusive "start after" is startAt + Cursor{before:false}. Pinning a
    // `startAfter` field would send an invalid query and 400 the inbox.
    expect(gateway).toMatch(/startAt: startAtClause/);
    expect(gateway).not.toMatch(/startAfter: startAtClause/);
    expect(gateway).toMatch(/before: false/);
    expect(gateway).toMatch(/increment: \{ integerValue: String\(-take\) \}/);
    expect(gateway).toMatch(/unread_decrement_conflict/);
  });

  test('the Supabase notification aggregator uses a compare-and-swap update', () => {
    const pipeline = read('supabase/functions/_shared/notificationPipeline.ts');
    expect(pipeline).toMatch(/currentDocument: \{ updateTime: existing\.__updateTime \}/);
    expect(pipeline).toMatch(/isFirestoreConflictError/);
    expect(pipeline).toMatch(/notification_write_conflict/);
  });

  test('the inbox screen reads the persisted actionUrl', () => {
    const screen = read('src/screens/NotificationsScreen.jsx');
    expect(screen).toContain('actionUrl: fn.actionUrl || fn.metadata?.actionUrl');
  });

  test('moderation, support and verification outcomes reach the affected member', () => {
    const admin = read('functions/admin.js');
    // A report decision that removes/warns content must not live only in the
    // admin queue the member cannot read.
    expect(admin).toContain("type: 'content_removed'");
    expect(admin).toContain("type: 'account_warning'");
    expect(admin).toMatch(/actionUrl: '\/help'/);
    // A support agent reply must open the member's ticket surface.
    expect(admin).toMatch(/type: 'support_reply'/);
    // Verification approval/rejection/revocation changes the public badge.
    expect(admin).toMatch(/type: 'verification'/);
    expect(admin).toContain("actionUrl: '/profile/me'");
    // Account-level actions and direct content removal also reach the member.
    expect(admin).toContain("title: action === 'suspend' ? 'Account suspended' : 'Account banned'");
    // A restore/unban must tell the member their account is usable again.
    expect(admin).toContain("type: 'account_restored'");
    expect(admin).toContain('await notifyContentRemoval(ownerId, { contentId, contentType });');
    // writeNotification persists `message`; a `body` key would render an empty
    // inbox row while the producer believed it had explained the decision.
    expect(admin).not.toMatch(/\n\s*body:/);
    expect(admin).toMatch(/message: 'A moderator removed content associated with your account/);
  });
});
