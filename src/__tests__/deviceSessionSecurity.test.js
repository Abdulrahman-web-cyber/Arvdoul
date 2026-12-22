import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const user = fs.readFileSync(path.join(ROOT, 'functions/user.js'), 'utf8');
const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const settings = fs.readFileSync(path.join(ROOT, 'src/screens/SettingsScreen.jsx'), 'utf8');

describe('device sessions are server-owned evidence', () => {
  test('the registry is capped', () => {
    expect(user).toMatch(/MAX_DEVICE_SESSIONS = 20/);
    expect(user).toMatch(/offset\(MAX_DEVICE_SESSIONS\)/);
  });

  test('every session callable authenticates and rate-limits', () => {
    for (const name of ['registerDeviceSession', 'listDeviceSessions', 'revokeDeviceSession', 'revokeAllSessions']) {
      const start = user.indexOf(`exports.${name} = functions.https.onCall`);
      expect(start).toBeGreaterThan(-1);
      const body = user.slice(start, start + 1600);
      expect(body).toContain('getUserIdFromContext(context)');
      expect(body).toContain('checkRateLimit(');
    }
  });

  test('"sign out everywhere" revokes refresh tokens and audits', () => {
    expect(user).toMatch(/revokeRefreshTokens\(uid\)/);
    expect(user).toMatch(/writeAudit\(uid, 'sessions_revoked_all'/);
  });

  test('the client cannot write its own session rows', () => {
    expect(rules).toMatch(/match \/user_devices\/\{userId\} \{[\s\S]{0,200}allow write: if false;/);
    expect(rules).toMatch(/match \/sessions\/\{deviceId\} \{[\s\S]{0,120}allow write: if false;/);
  });

  test('the UI does not promise a per-device token revocation', () => {
    expect(settings).toMatch(/sign out of all devices/i);
    expect(settings).not.toMatch(/sign out (of )?this device/i);
  });

  test('the GDPR export covers messages, money, devices, reports and ads', () => {
    const source = fs.readFileSync(path.join(ROOT, 'supabase/functions/_shared/sessionAndPrivacyHandlers.ts'), 'utf8');
    for (const marker of [
      'saved_videos', 'notifications', 'profile_info/details', 'profile_info/creator',
      'user_devices/sessions', 'follow_requests/out', 'follow_requests/in', 'mutes',
      'restricts', 'support_tickets', 'coin_transactions', 'gift_transactions/sent',
      'video_purchases', 'event_tickets', 'orders', 'creator_earnings', 'conversations',
      'conversationMessages', 'ad_accounts', 'ad_campaigns', 'ad_billing_ledger',
    ]) {
      expect(source).toContain(marker);
    }
    expect(source).toMatch(/safeCollect\(/);
    expect(source).toMatch(/warnings/);
  });
});
