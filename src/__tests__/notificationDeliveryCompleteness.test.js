// src/__tests__/notificationDeliveryCompleteness.test.js
//
// Notification delivery contracts:
// - the Firestore and Supabase preference maps must agree (a drift makes a
//   toggle work on one pipeline and silently fail on the other)
// - likes/follows are real, user-visible categories
// - a push produces exactly one alert (system banner OR in-app toast)
// - a reconnect must not discard an already-loaded older page

import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

function parseCategoryMap(rel) {
  const src = read(rel);
  const start = src.indexOf('CATEGORY_PREF_MAP');
  const end = src.indexOf('};', start);
  const body = src.slice(start, end);
  const keys = new Map();
  for (const line of body.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_]+):\s*'([A-Za-z]+)'/);
    if (m) keys.set(m[1], m[2]);
  }
  return keys;
}

describe('notification delivery completeness', () => {
  it('keeps the Firestore and Supabase category maps in exact parity', () => {
    const firestore = parseCategoryMap('functions/notificationWriter.js');
    const supabase = parseCategoryMap('supabase/functions/_shared/notificationPipeline.ts');
    expect(firestore.size).toBeGreaterThan(20);
    expect([...supabase.entries()].sort()).toEqual([...firestore.entries()].sort());
  });

  it('honours the message-preview privacy setting on both push pipelines', () => {
    expect(read('src/services/settingsService.js')).toContain('messagePreview: true');
    expect(read('functions/notifications.js')).toContain('prefs?.messagePreview !== false');
    expect(read('functions/messaging.js')).toContain('messagePreview');
    const supabase = read('supabase/functions/_shared/notificationPipeline.ts');
    expect(supabase).toContain('shouldIncludeMessagePreview');
    expect(supabase).toContain('messageBody');
  });

  it('routes likes and follows to real preference categories', () => {
    const map = parseCategoryMap('functions/notificationWriter.js');
    for (const type of ['like', 'post_like', 'story_like', 'vibe_like', 'reaction']) {
      expect(map.get(type)).toBe('likes');
    }
    for (const type of ['follow', 'follow_request', 'follow_accepted', 'friend_request', 'friend_accepted']) {
      expect(map.get(type)).toBe('followers');
    }
    const settings = read('src/services/settingsService.js');
    expect(settings).toContain('likes: true');
    expect(settings).toContain('followers: true');
    const screen = read('src/screens/SettingsScreen.jsx');
    expect(screen).toContain("handleNotificationCategory('likes'");
    expect(screen).toContain("handleNotificationCategory('followers'");
  });

  it('keeps DND-exempt transactional types identical in both pipelines', () => {
    const parseDnd = (rel) => {
      const src = read(rel);
      const start = src.indexOf('DND_EXEMPT_TYPES');
      const body = src.slice(start, src.indexOf(']', start));
      return new Set([...body.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
    };
    const firestore = parseDnd('functions/notificationWriter.js');
    const supabase = parseDnd('supabase/functions/_shared/notificationPipeline.ts');
    expect(firestore.size).toBeGreaterThan(10);
    expect([...supabase].sort()).toEqual([...firestore].sort());
  });

  it('shows a system banner only when no tab is visible', () => {
    for (const rel of ['public/sw.js', 'public/firebase-messaging-sw.js']) {
      const sw = read(rel);
      expect(sw).toContain('const hasVisibleClient');
      expect(sw).toContain('if (!hasVisibleClient) jobs.push(self.registration.showNotification');
    }
    const service = read('src/services/notificationsService.js');
    expect(service).toContain("payload?._alreadyShownBySw !== true && !isVisible");
    expect(service).toContain('if (isVisible) playUiSound');
  });

  it('revokes the departing account token on an account switch', () => {
    const auth = read('src/context/AuthContext.jsx');
    expect(auth).toContain('getNotificationsService().removePushToken(departingUid)');
  });

  it('keeps older inbox pages across a reconnect snapshot', () => {
    const screen = read('src/screens/NotificationsScreen.jsx');
    expect(screen).toContain('const snapshotOldestMs');
    expect(screen).toContain('(n.createdAtMs || 0) < snapshotOldestMs');
  });
});
