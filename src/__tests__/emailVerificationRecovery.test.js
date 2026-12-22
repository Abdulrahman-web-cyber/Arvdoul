/**
 * Email verification is the gate for every Firestore read (rules require a
 * verified ID-token claim). The check must return the owner profile so
 * AuthContext can stop treating the account as unverified, and the context
 * must update its identity on both the check and the forced token refresh.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';

jest.unstable_mockModule('../utils/AuditLogger.js', () => ({
  auditLogger: { log: async () => {} },
  default: { log: async () => {} },
}));

const reload = jest.fn(async (user) => { user.emailVerified = true; });
jest.unstable_mockModule('firebase/auth', () => ({
  reload,
  getAuth: () => ({ currentUser: null }),
  onAuthStateChanged: () => () => {},
  onIdTokenChanged: () => () => {},
}));

const getUserProfile = jest.fn(async (uid) => ({
  id: uid,
  uid,
  username: 'verified_user',
  displayName: 'Verified User',
  isProfileComplete: true,
}));
const createUserProfile = jest.fn(async () => {});

jest.unstable_mockModule('../services/userService.js', () => ({
  getUserProfile,
  createUserProfile,
}));

const { ProductionAuthService } = await import('../services/authService.js');

test('a verified email returns the owner profile and refreshes the ID token', async () => {
  const service = new ProductionAuthService();
  const getIdToken = jest.fn(async () => 'token');
  service.initialized = true;
  service.auth = {
    currentUser: {
      uid: 'user-1',
      email: 'user@example.com',
      displayName: 'Verified User',
      emailVerified: false,
      getIdToken,
    },
  };

  const result = await service.checkEmailVerification('user-1');

  expect(reload).toHaveBeenCalled();
  expect(getIdToken).toHaveBeenCalledWith(true);
  expect(getUserProfile).toHaveBeenCalledWith(
    'user-1',
    'user-1',
    expect.objectContaining({ forSelf: true, throwOnReadError: true })
  );
  expect(result).toMatchObject({
    verified: true,
    user: { uid: 'user-1', emailVerified: true },
    profile: { id: 'user-1', isProfileComplete: true },
  });
});

test('AuthContext updates the verified identity and profile, not only local storage', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const context = fs.readFileSync(path.join(root, 'src/context/AuthContext.jsx'), 'utf8');

  expect(context).toMatch(/result\.verified && result\.user[\s\S]*setUser\(/);
  expect(context).toMatch(/emailVerified: true/);
  expect(context).toMatch(/if \(result\.profile\)[\s\S]*setUserProfile\(result\.profile\)/);
  expect(context).toMatch(/onIdTokenChanged[\s\S]*firebaseUser\.emailVerified/);
});
