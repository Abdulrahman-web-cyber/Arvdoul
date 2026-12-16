import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

/**
 * The device registry is only evidence if a client cannot rewrite it, and a new
 * device is only a security control if the owner is told about it. These are
 * the parts that were missing: `user_devices` was owner-writable (a compromised
 * session could delete its own row), `registerDeviceSession` was silent, and
 * `revokeDeviceSession` happily created a phantom "revoked" row for a device
 * that never existed.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8');
const userFn = read('functions/user.js');
const rules = read('firestore.rules');
const settings = read('src/screens/SettingsScreen.jsx');
const notificationsFn = read('functions/notifications.js');

const sliceBetween = (text, startMarker, endMarker) => {
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
};

describe('device session registry', () => {
  const register = sliceBetween(userFn, 'exports.registerDeviceSession', 'exports.listDeviceSessions');
  const revoke = sliceBetween(userFn, 'exports.revokeDeviceSession', 'exports.revokeAllSessions');

  test('a new device raises a server-side security alert routed to settings', () => {
    expect(register).toContain('writeNotification');
    expect(register).toContain("type: 'security_alert'");
    expect(register).toContain("actionUrl: '/settings'");
    expect(register).toContain('if (isNewDevice)');
  });

  test('the alert type cannot be minted by a client', () => {
    const selfTypes = sliceBetween(
      notificationsFn,
      'const CLIENT_SELF_NOTIFICATION_TYPES',
      'exports.sendNotification',
    );
    expect(selfTypes).not.toContain('security_alert');
  });

  test('the registry is bounded', () => {
    expect(userFn).toContain('const MAX_DEVICE_SESSIONS');
    expect(register).toContain('offset(MAX_DEVICE_SESSIONS)');
  });

  test('revoking an unknown device fails instead of writing a phantom row', () => {
    expect(revoke).toContain('not-found');
    expect(revoke).toContain('if (!sessionSnap.exists)');
  });

  test('clients cannot write the registry', () => {
    const block = sliceBetween(rules, 'match /user_devices/{userId}', '// ==================== DAILY UPLOAD COUNTERS');
    expect(block).toContain('allow write: if false;');
    expect(block).not.toContain('allow read, write');
    // The session rows are covered by the same decision.
    expect(block).toContain('match /sessions/{deviceId}');
  });

  test('the settings copy does not promise per-device revocation', () => {
    expect(settings).not.toContain('revoke unfamiliar sessions');
    // The dialog states the real limitation and offers the control that works.
    expect(settings).toContain('Sign out of all devices');
    expect(settings).toContain('Firebase cannot invalidate one device');
  });
});
