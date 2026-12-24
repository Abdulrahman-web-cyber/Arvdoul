/**
 * Account-takeover and session-security regressions.
 *
 * These are the invariants that prevent a freshly-created (unverified) account
 * from acting as a verified user, a member from forging group policy, and a
 * sender from resurrecting a moderated message.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { safeReturnPath } from '../utils/profileCompletion.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const require = createRequire(import.meta.url);

describe('unverified sessions are not authenticated sessions', () => {
  const rules = read('firestore.rules');
  const auth = require('../../functions/auth.js');

  test('Firestore treats only a verified email/phone/custom session as signed in', () => {
    expect(rules).toMatch(/function isVerifiedSession\(\)/);
    expect(rules).toMatch(/function isSignedIn\(\)\s*\{\s*return isVerifiedSession\(\);\s*\}/);
    expect(rules).toMatch(/email_verified/);
    expect(rules).toMatch(/phone_number/);
  });

  test('sign-out clears the signup PII draft from both storages', () => {
    const context = read('src/context/AuthContext.jsx');
    expect(context).toMatch(/signup_data/);
    expect(context).toMatch(/signup_data_persist/);
    expect(context).toMatch(/signup_step1/);
    expect(context).toMatch(/localItems[\s\S]*signup_data[\s\S]*signup_data_persist[\s\S]*signup_step1/);
    expect(context).toMatch(/startsWith\('pending_profile_'\)/);
  });

  test('Storage uses the same verified-session definition', () => {
    const storage = read('storage.rules');
    expect(storage).toMatch(/function isVerifiedSession\(\)/);
    expect(storage).toMatch(/request\.auth\.token\.email_verified == true/);
    expect(storage).toMatch(/function isOwner\(userId\)[\s\S]*isVerifiedSession\(\)/);
  });

  test('callables reject an unverified email token unless the path opts out', () => {
    expect(() => auth.getUserIdFromContext({ auth: { uid: 'u', token: {} } }))
      .toThrow(/Verify your email/);
    expect(auth.getUserIdFromContext({ auth: { uid: 'u', token: { email_verified: true } } })).toBe('u');
    expect(auth.getUserIdFromContext({ auth: { uid: 'u', token: { phone_number: '+15555550100' } } })).toBe('u');
    expect(auth.getUserIdFromContext(
      { auth: { uid: 'u', token: {} } },
      { allowUnverified: true }
    )).toBe('u');
  });

  test('account deletion is the only callable that opts out of verification', () => {
    const user = read('functions/user.js');
    expect(user).toMatch(/deleteUserData[\s\S]*allowUnverified:\s*true/);
    const offenders = [];
    for (const file of fs.readdirSync(path.join(root, 'functions'))) {
      if (!file.endsWith('.js') || file === 'auth.js' || file === 'user.js') continue;
      const src = read(`functions/${file}`);
      if (/getUserIdFromContext\(context,\s*\{\s*allowUnverified:\s*true/.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  test('signup/login never write a profile with an unverified token', () => {
    const authSrc = read('src/services/authService.js');
    const signup = authSrc.slice(
      authSrc.indexOf('async createUserWithEmailPassword'),
      authSrc.indexOf('async signInWithEmailPassword')
    );
    expect(signup).not.toMatch(/createUserProfile\s*\(/);
    expect(signup).toMatch(/_storePendingProfile/);
    const login = authSrc.slice(
      authSrc.indexOf('async signInWithEmailPassword'),
      authSrc.indexOf('async checkEmailVerification')
    );
    expect(login).toMatch(/if \(!user\.emailVerified\)[\s\S]*requiresVerification: true/);
  });

  test('password reset does not disclose whether an address is registered', () => {
    const authSrc = read('src/services/authService.js');
    expect(authSrc).toMatch(/error\.code === 'auth\/user-not-found'[\s\S]*If an account exists/);
    expect(authSrc).toMatch(/'auth\/user-not-found': 'Invalid email or password/);
    expect(authSrc).toMatch(/'auth\/wrong-password': 'Invalid email or password/);
  });
});

describe('session revocation', () => {
  const user = read('functions/user.js');
  const callables = read('src/services/callableService.js');
  const settings = read('src/screens/SettingsScreen.jsx');

  test('revokeAllSessions invalidates refresh tokens and marks the registry', () => {
    const body = user.slice(user.indexOf('exports.revokeAllSessions'));
    expect(body).toMatch(/admin\.auth\(\)\.revokeRefreshTokens\(uid\)/);
    expect(body).toMatch(/revoked:\s*true/);
    expect(body).toMatch(/writeAudit\(/);
  });

  test('the client exposes the real sign-out-everywhere control', () => {
    expect(callables).toMatch(/REVOKE_ALL_SESSIONS:\s*'revokeAllSessions'/);
    expect(settings).toMatch(/FUNCTIONS\.REVOKE_ALL_SESSIONS/);
    expect(settings).toMatch(/Sign out of all devices/);
  });
});

describe('redirects and rule surfaces', () => {
  test('safeReturnPath rejects protocol-relative backslash and control-character payloads', () => {
    expect(safeReturnPath('/home')).toBe('/home');
    expect(safeReturnPath('/\\evil.example')).toBe('/home');
    expect(safeReturnPath('/\u0000evil')).toBe('/home');
    expect(safeReturnPath('//evil.example')).toBe('/home');
    expect(safeReturnPath('/login')).toBe('/home');
  });

  test('creator bearer values are not listable by every signed-in user', () => {
    const rules = read('firestore.rules');
    expect(rules).toMatch(/match \/affiliate_links\/\{linkId\}[\s\S]*allow read: if false;/);
    expect(rules).toMatch(/match \/promo_codes\/\{codeId\}[\s\S]*allow read: if false;/);
    expect(rules).toMatch(/match \/ads\/\{adId\}[\s\S]*resource\.data\.get\('active', false\) == true/);
  });

  test('group policy and message moderation fields are server/role owned', () => {
    const rules = read('firestore.rules');
    expect(rules).toMatch(/request\.resource\.data\.get\('disappearAfter', null\) == resource\.data\.get\('disappearAfter', null\)/);
    expect(rules).toMatch(/request\.resource\.data\.get\('disableReadReceipts', false\) == resource\.data\.get\('disableReadReceipts', false\)/);
    expect(rules).toMatch(/isConvModerator\(\)[\s\S]*whoCanPin/);
    expect(rules).toMatch(/request\.resource\.data\.isDeleted == true/);
    expect(rules).toMatch(/request\.resource\.data\.get\('type', null\) == resource\.data\.get\('type', null\)/);
  });

  test('scrapeLink uses the verified helper and blocks additional special ranges', () => {
    const src = read('functions/index.js');
    expect(src).toMatch(/exports\.scrapeLink[\s\S]*getUserIdFromContext\(context\)/);
    expect(src).toMatch(/a === 100 && b >= 64 && b <= 127/);
    expect(src).toMatch(/64:ff9b:|2001:db8|2002:/);
    expect(src).toMatch(/function safePreviewImage/);
  });
});

describe('reCAPTCHA verifier plumbing', () => {
  const auth = read('src/services/authService.js');

  test('never logs or forwards the challenge response', () => {
    expect(auth).toMatch(/callback: \(\) => \{/);
    expect(auth).not.toMatch(/logger\.[a-z]+\([^)]*response/);
  });

  test('honours both expired-callback option spellings', () => {
    expect(auth).toMatch(/options\.expiredCallback \|\| options\['expired-callback'\]/);
  });
});
