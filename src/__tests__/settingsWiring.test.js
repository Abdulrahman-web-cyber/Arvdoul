/**
 * Settings wiring guards.
 *
 * The Settings screen persisted these toggles to `users/{uid}.settings`, but
 * nothing read them: sound effects played regardless, reduce-motion only applied
 * while the screen was mounted, and push/email opt-outs never reached the
 * server. These tests pin the wires that make each toggle real.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('settings wiring', () => {
  test('soundFx toggle is honoured by the sound hook', () => {
    const src = read('src/hooks/useSound.js');
    expect(src).toContain('setSoundFxEnabled');
    expect(src).toMatch(/if \(!soundFxEnabled\) return/);
  });

  test('reduce-motion and soundFx are applied session-wide, not only on the settings screen', () => {
    const hook = read('src/hooks/useUserSettings.js');
    expect(hook).toContain('arvdoul-reduce-motion');
    expect(hook).toContain('setSoundFxEnabled');
    // Mounted once inside AuthProvider.
    const auth = read('src/context/AuthContext.jsx');
    expect(auth).toContain('useUserSettings');
    expect(auth).toMatch(/useUserSettings\(user\?\.uid\)/);
  });

  test('the settings screen mirrors the push opt-out to the server document', () => {
    const src = read('src/screens/SettingsScreen.jsx');
    expect(src).toContain('handleNotificationChannel');
    expect(src).toContain('updateUserNotificationPreferences');
    expect(src).toMatch(/handleNotificationChannel\('notifications\.push'/);
    // `notifications.email` has no reader (no email-notification sender), so it
    // is not a setting the screen may expose.
    expect(src).not.toMatch(/notifications\.email/);
  });

  test('the server honours the push/inApp channel opt-outs', () => {
    const src = read('functions/notifications.js');
    expect(src).toContain('pushEnabled');
    expect(src).toContain('inAppEnabled');
    // The push gate now lives in the deferred enqueue helper (T19): the push is
    // only queued after the inbox write has actually delivered a record.
    expect(src).toMatch(/if \(!pushEnabled\) return;|if \(pushEnabled\)/);
    expect(src).toMatch(/if \(inAppEnabled\)/);
  });

  test('message preview opt-out reaches the server push body', () => {
    expect(read('src/services/settingsService.js')).toContain('messagePreview: true');
    const screen = read('src/screens/SettingsScreen.jsx');
    expect(screen).toContain("handleNotificationCategory('messagePreview'");
    expect(screen).toContain("t('settings.messagePreview')");
    const server = read('functions/notifications.js');
    expect(server).toContain('prefs?.messagePreview !== false');
    expect(server).toContain("'Sent you a new message'");
    expect(server).toContain('const message = isMessageType && !messagePreview ? pushBody : rawMessage;');
    const scheduled = read('functions/messaging.js');
    expect(scheduled).toContain("notificationPreferences?.messagePreview === false");
    expect(scheduled).toContain("body: previewDisabled.has(uid) ? 'Sent you a new message' : preview");
  });

  test('autoPlayVideos gates the feed autoplay, not just persists', () => {
    expect(read('src/components/Videos/VideoFeed.jsx')).toMatch(/autoPlay=\{autoPlayEnabled && index === safeIndex\}/);
    expect(read('src/screens/ReelsScreen.jsx')).toMatch(/autoPlay=\{autoPlayEnabled\}/);
    expect(read('src/services/settingsService.js')).toContain('getCachedSettings');
  });

  test('profile privacy is owned by the profile, not duplicated into settings', () => {
    // AGENTS.md: profile privacy lives on users/{uid}.isPrivate + profile.privacy.*
    expect(read('src/services/settingsService.js')).not.toContain('profilePrivate');
    const screen = read('src/screens/SettingsScreen.jsx');
    expect(screen).not.toMatch(/updateSetting\('privacy\.profilePrivate'/);
    expect(screen).toMatch(/updateUserProfile\(uid, \{ isPrivate: val \}\)/);
  });

  test('the long settings page has a working section jump-nav with real anchors', () => {
    const screen = read('src/screens/SettingsScreen.jsx');
    expect(screen).toContain('data-settings-jumpnav="true"');
    expect(screen).toContain('aria-label="Settings sections"');
    expect(screen).toContain('scrollToSetting(section.id)');
    expect(screen).toContain("aria-current={isActive ? 'location' : undefined}");
    expect(screen).toContain('IntersectionObserver');
    const navIds = [...screen.matchAll(/\{ id: '(settings-[^']+)', label:/g)].map((m) => m[1]);
    const sectionIds = [...screen.matchAll(/<Section id="(settings-[^"]+)"/g)].map((m) => m[1]);
    expect(navIds.length).toBeGreaterThanOrEqual(9);
    expect([...new Set(navIds)].sort()).toEqual([...new Set(sectionIds)].sort());
    expect(screen).toContain('arv-type-page');
  });

  test('settings expose no toggle the app cannot honour', () => {
    // spatialAudio had no spatial-audio graph and streamQuality no HLS ladder;
    // both were persisted and read by nothing. Removed rather than shipped as
    // theatre (a control that silently does nothing is a lie).
    const src = read('src/services/settingsService.js');
    expect(src).not.toContain('spatialAudio');
    expect(src).not.toContain('streamQuality');
    // `privacy.showActiveStatus` was written by a toggle that only ever called
    // handleUpdateProfilePrivacyScope('presence', …) — the setting key itself had
    // no reader; presence visibility is owned by `profile.privacy.presence`
    // (resolveCapabilities). The toggle duplicated the "Live Online Presence"
    // scope selector below it, so both the key and the toggle were removed.
    expect(src).not.toContain('showActiveStatus');
    const screen = read('src/screens/SettingsScreen.jsx');
    expect(screen).not.toContain('spatialAudio');
    expect(screen).not.toContain('streamQuality');
    expect(screen).not.toMatch(/updateSetting\('privacy\.showActiveStatus'/);
    expect(screen).not.toMatch(/settings\.privacy\.showActiveStatus/);
  });
});
