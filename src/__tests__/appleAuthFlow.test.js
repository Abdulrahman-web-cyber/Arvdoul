/**
 * Comprehensive unit & regression tests for Sign in with Apple authentication,
 * first-authorization name preservation, Private Relay hygiene, redirect recovery,
 * account linking / collision handling, native iOS nonce/credential exchange,
 * and routing / UI wiring.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

const mockAuth = {
  currentUser: null,
  settings: {},
};

const mockProviderInstance = {
  providerId: 'apple.com',
  addScope: jest.fn(),
  setCustomParameters: jest.fn(),
  credential: jest.fn(({ idToken, rawNonce }) => ({
    providerId: 'apple.com',
    idToken,
    rawNonce,
  })),
};

const mockOAuthProvider = jest.fn(() => mockProviderInstance);
const mockGoogleAuthProvider = jest.fn(() => ({
  addScope: jest.fn(),
  setCustomParameters: jest.fn(),
}));
const mockEmailCredential = jest.fn((email, password) => ({
  providerId: 'password',
  email,
  password,
}));

const mockSignInWithPopup = jest.fn();
const mockSignInWithRedirect = jest.fn();
const mockGetRedirectResult = jest.fn();
const mockGetAdditionalUserInfo = jest.fn();
const mockUpdateProfile = jest.fn();
const mockLinkWithPopup = jest.fn();
const mockLinkWithRedirect = jest.fn();
const mockReauthenticateWithPopup = jest.fn();
const mockReauthenticateWithCredential = jest.fn();
const mockUnlink = jest.fn();
const mockFetchSignInMethodsForEmail = jest.fn();
const mockSignInWithCredential = jest.fn();
const mockSignOut = jest.fn();

const mockGetUserProfile = jest.fn();
const mockCreateUserProfile = jest.fn();
const mockUpdateUserProfile = jest.fn();
const mockGenerateUniqueUsername = jest.fn();

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  auth: mockAuth,
  db: {},
  storage: {},
  authPersistenceReady: Promise.resolve('local'),
  getAuthInstance: jest.fn(async () => mockAuth),
}));

jest.unstable_mockModule('firebase/auth', () => ({
  OAuthProvider: mockOAuthProvider,
  GoogleAuthProvider: mockGoogleAuthProvider,
  EmailAuthProvider: { credential: mockEmailCredential },
  signInWithPopup: mockSignInWithPopup,
  signInWithRedirect: mockSignInWithRedirect,
  getRedirectResult: mockGetRedirectResult,
  getAdditionalUserInfo: mockGetAdditionalUserInfo,
  updateProfile: mockUpdateProfile,
  linkWithPopup: mockLinkWithPopup,
  linkWithRedirect: mockLinkWithRedirect,
  reauthenticateWithPopup: mockReauthenticateWithPopup,
  reauthenticateWithCredential: mockReauthenticateWithCredential,
  unlink: mockUnlink,
  fetchSignInMethodsForEmail: mockFetchSignInMethodsForEmail,
  signInWithCredential: mockSignInWithCredential,
  signOut: mockSignOut,
}));

jest.unstable_mockModule('../services/userService.js', () => ({
  getUserProfile: mockGetUserProfile,
  createUserProfile: mockCreateUserProfile,
  updateUserProfile: mockUpdateUserProfile,
  generateUniqueUsername: mockGenerateUniqueUsername,
}));

jest.unstable_mockModule('../utils/AuditLogger.js', () => ({
  auditLogger: { log: jest.fn() },
}));

jest.unstable_mockModule('../utils/Logger.js', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
  setCorrelationId: jest.fn(),
  getCorrelationId: jest.fn(() => 'corr_test'),
}));

jest.unstable_mockModule('../utils/OfflineQueue.js', () => ({
  offlineQueue: { enqueue: jest.fn(async () => true) },
}));

jest.unstable_mockModule('../services/notificationsService.js', () => ({
  getNotificationsService: jest.fn(() => ({
    sendNotification: jest.fn(async () => true),
  })),
}));

const authServiceModule = await import('../services/authService.js');
const {
  ProductionAuthService,
  APPLE_REDIRECT_PENDING_KEY,
  markAppleRedirectPending,
  getAppleRedirectPending,
  clearAppleRedirectPending,
  isPrivateRelayEmail,
  extractAppleUserDetails,
} = authServiceModule;
const { needsOnboarding } = await import('../utils/profileCompletion.js');

describe('ProductionAuthService — Sign in with Apple', () => {
  let service;

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    mockAuth.currentUser = null;
    mockAuth.settings = {};

    mockProviderInstance.addScope.mockClear();
    mockProviderInstance.setCustomParameters.mockClear();
    mockProviderInstance.credential.mockImplementation(({ idToken, rawNonce }) => ({
      providerId: 'apple.com',
      idToken,
      rawNonce,
    }));
    mockOAuthProvider.mockImplementation(() => mockProviderInstance);
    mockGoogleAuthProvider.mockImplementation(() => ({
      addScope: jest.fn(),
      setCustomParameters: jest.fn(),
    }));
    mockEmailCredential.mockImplementation((email, password) => ({
      providerId: 'password',
      email,
      password,
    }));

    mockGetRedirectResult.mockResolvedValue(null);
    mockGetAdditionalUserInfo.mockReturnValue({ isNewUser: false, profile: {} });
    mockUpdateProfile.mockResolvedValue(undefined);
    mockGenerateUniqueUsername.mockResolvedValue('ada_lovelace');
    mockCreateUserProfile.mockResolvedValue({ success: true });
    mockUpdateUserProfile.mockResolvedValue({ success: true });
    mockFetchSignInMethodsForEmail.mockResolvedValue(['google.com']);
    mockSignOut.mockResolvedValue(undefined);

    service = new ProductionAuthService();
    jest.spyOn(service, '_isInIframe').mockReturnValue(false);
  });

  test('new Apple registration requests email & name scopes, captures first-auth name, and routes to onboarding', async () => {
    const firebaseUser = {
      uid: 'apple-uid-1',
      email: 'ada@example.com',
      emailVerified: true,
      displayName: '',
      photoURL: null,
      providerData: [{ providerId: 'apple.com', email: 'ada@example.com' }],
      reload: jest.fn(async () => {}),
      getIdToken: jest.fn(async () => 'token-1'),
    };

    mockSignInWithPopup.mockResolvedValue({ user: firebaseUser, providerId: 'apple.com' });
    mockGetAdditionalUserInfo.mockReturnValue({
      isNewUser: true,
      providerId: 'apple.com',
      profile: { given_name: 'Ada', family_name: 'Lovelace', email: 'ada@example.com' },
    });
    mockGetUserProfile
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        uid: 'apple-uid-1',
        displayName: 'Ada Lovelace',
        firstName: 'Ada',
        lastName: 'Lovelace',
        username: 'ada_lovelace',
        authProvider: 'apple',
        isProfileComplete: false,
      });

    const res = await service.signInWithApple({ flow: 'signup' });

    expect(mockOAuthProvider).toHaveBeenCalledWith('apple.com');
    expect(mockProviderInstance.addScope).toHaveBeenCalledWith('email');
    expect(mockProviderInstance.addScope).toHaveBeenCalledWith('name');
    expect(mockUpdateProfile).toHaveBeenCalledWith(firebaseUser, { displayName: 'Ada Lovelace' });
    expect(mockCreateUserProfile).toHaveBeenCalledWith(
      'apple-uid-1',
      expect.objectContaining({
        displayName: 'Ada Lovelace',
        firstName: 'Ada',
        lastName: 'Lovelace',
        username: 'ada_lovelace',
        email: 'ada@example.com',
        authProvider: 'apple',
        emailVerified: true,
        isProfileComplete: false,
      }),
    );
    expect(res.success).toBe(true);
    expect(res.user.isNewUser).toBe(true);
    expect(res.user.requiresProfileCompletion).toBe(true);
    expect(needsOnboarding({ authUser: res.user, profile: { isProfileComplete: false } })).toBe(true);
  });

  test('returning Apple login never overwrites saved profile name when Apple omits name', async () => {
    const firebaseUser = {
      uid: 'apple-uid-2',
      email: 'citizen@privaterelay.appleid.com',
      emailVerified: true,
      displayName: 'Saved Citizen',
      photoURL: 'https://cdn.arvdoul.test/avatar.jpg',
      providerData: [{ providerId: 'apple.com', email: 'citizen@privaterelay.appleid.com' }],
      reload: jest.fn(async () => {}),
      getIdToken: jest.fn(async () => 'token-2'),
    };

    mockSignInWithPopup.mockResolvedValue({ user: firebaseUser, providerId: 'apple.com' });
    mockGetAdditionalUserInfo.mockReturnValue({
      isNewUser: false,
      providerId: 'apple.com',
      profile: { email: 'citizen@privaterelay.appleid.com' },
    });
    mockGetUserProfile.mockResolvedValue({
      uid: 'apple-uid-2',
      displayName: 'Saved Citizen',
      firstName: 'Saved',
      lastName: 'Citizen',
      username: 'saved_citizen',
      photoURL: 'https://cdn.arvdoul.test/avatar.jpg',
      authProvider: 'apple',
      isProfileComplete: true,
    });

    const res = await service.signInWithApple({ flow: 'login' });

    expect(mockCreateUserProfile).not.toHaveBeenCalled();
    expect(mockUpdateUserProfile).not.toHaveBeenCalled();
    expect(mockUpdateProfile).not.toHaveBeenCalled();
    expect(res.user.displayName).toBe('Saved Citizen');
    expect(res.user.isPrivateRelayEmail).toBe(true);
    expect(res.user.isProfileComplete).toBe(true);
    expect(needsOnboarding({ authUser: res.user, profile: { isProfileComplete: true } })).toBe(false);
  });

  test('Private Relay hygiene avoids generating handles or displayNames from relay hash prefix', async () => {
    expect(isPrivateRelayEmail('x9k2m7pq8z@privaterelay.appleid.com')).toBe(true);
    expect(isPrivateRelayEmail('alice@icloud.com')).toBe(false);

    const extracted = extractAppleUserDetails(
      { email: 'x9k2m7pq8z@privaterelay.appleid.com', displayName: '' },
      { profile: {} },
    );
    expect(extracted.isPrivateRelay).toBe(true);
    expect(extracted.fullName).toBe('');

    const relayUser = {
      uid: 'apple-relay-1',
      email: 'x9k2m7pq8z@privaterelay.appleid.com',
      emailVerified: true,
      displayName: '',
      photoURL: null,
      providerData: [{ providerId: 'apple.com', email: 'x9k2m7pq8z@privaterelay.appleid.com' }],
      reload: jest.fn(async () => {}),
      getIdToken: jest.fn(async () => 'token-relay'),
    };
    mockSignInWithPopup.mockResolvedValue({ user: relayUser, providerId: 'apple.com' });
    mockGetAdditionalUserInfo.mockReturnValue({ isNewUser: true, profile: {} });
    mockGetUserProfile.mockResolvedValueOnce(null).mockResolvedValueOnce({
      uid: 'apple-relay-1',
      username: 'citizen_1',
      isProfileComplete: false,
    });
    mockGenerateUniqueUsername.mockResolvedValue('citizen_1');

    await service.signInWithApple({ flow: 'signup' });

    expect(mockGenerateUniqueUsername).toHaveBeenCalledWith('citizen', 'apple-relay-1');
    expect(mockCreateUserProfile).toHaveBeenCalledWith(
      'apple-relay-1',
      expect.objectContaining({
        displayName: '',
        email: 'x9k2m7pq8z@privaterelay.appleid.com',
      }),
    );
  });

  test('popup cancellation does not redirect and surfaces clean cancellation error', async () => {
    mockSignInWithPopup.mockRejectedValue({ code: 'auth/popup-closed-by-user' });

    await expect(service.signInWithApple()).rejects.toMatchObject({
      code: 'auth/popup-closed-by-user',
      message: 'Apple sign-in was cancelled.',
    });
    expect(mockSignInWithRedirect).not.toHaveBeenCalled();
  });

  test('popup blocked falls back to redirect outside iframe and recovers session on initialize()', async () => {
    mockSignInWithPopup.mockRejectedValue({ code: 'auth/popup-blocked' });
    mockSignInWithRedirect.mockResolvedValue(undefined);

    const redirectStart = await service.signInWithApple({ flow: 'signup' });
    expect(redirectStart).toEqual({ success: true, redirecting: true });
    expect(mockSignInWithRedirect).toHaveBeenCalledTimes(1);
    expect(getAppleRedirectPending()).toMatchObject({ flow: 'signup' });

    const recoveredUser = {
      uid: 'apple-redirect-uid',
      email: 'redirect@example.com',
      emailVerified: true,
      displayName: '',
      providerData: [{ providerId: 'apple.com', email: 'redirect@example.com' }],
      reload: jest.fn(async () => {}),
      getIdToken: jest.fn(async () => 'token-redirect'),
    };
    mockGetRedirectResult.mockResolvedValue({
      user: recoveredUser,
      providerId: 'apple.com',
    });
    mockGetAdditionalUserInfo.mockReturnValue({
      isNewUser: true,
      providerId: 'apple.com',
      profile: { given_name: 'Grace', family_name: 'Hopper' },
    });
    mockGetUserProfile.mockResolvedValue(null);

    const freshService = new ProductionAuthService();
    await freshService.initialize();

    expect(sessionStorage.getItem(APPLE_REDIRECT_PENDING_KEY)).toBeNull();
    expect(freshService.appleRedirectError).toBeNull();
    expect(mockCreateUserProfile).toHaveBeenCalledWith(
      'apple-redirect-uid',
      expect.objectContaining({
        displayName: 'Grace Hopper',
        authProvider: 'apple',
      }),
    );
  });

  test('iframe blocks redirect fallback and missing redirect sets appleRedirectError', async () => {
    service._isInIframe.mockReturnValue(true);
    mockSignInWithPopup.mockRejectedValue({ code: 'auth/popup-blocked' });

    await expect(service.signInWithApple()).rejects.toMatchObject({
      code: 'auth/popup-blocked',
    });
    expect(mockSignInWithRedirect).not.toHaveBeenCalled();

    markAppleRedirectPending({ flow: 'login' });
    mockGetRedirectResult.mockResolvedValue(null);
    const freshService = new ProductionAuthService();
    await freshService.initialize();

    expect(freshService.appleRedirectError).toMatchObject({
      code: 'auth/redirect-result-missing',
      provider: 'apple.com',
    });
    clearAppleRedirectPending();
  });

  test('prewarmAppleAuth invokes signInWithPopup synchronously with zero preceding async awaits', async () => {
    await service.prewarmAppleAuth();

    const firebaseUser = {
      uid: 'apple-sync-uid',
      email: 'sync@example.com',
      emailVerified: true,
      displayName: 'Sync User',
      providerData: [{ providerId: 'apple.com', email: 'sync@example.com' }],
      reload: jest.fn(async () => {}),
      getIdToken: jest.fn(async () => 'sync-token'),
    };
    let popupCalledSynchronously = false;
    mockSignInWithPopup.mockImplementation(() => {
      popupCalledSynchronously = true;
      return Promise.resolve({ user: firebaseUser, providerId: 'apple.com' });
    });
    mockGetAdditionalUserInfo.mockReturnValue({ isNewUser: false, profile: {} });
    mockGetUserProfile.mockResolvedValue({
      uid: 'apple-sync-uid',
      displayName: 'Sync User',
      username: 'sync_user',
      isProfileComplete: true,
    });

    const callPromise = service.signInWithApple({ flow: 'login' });
    expect(popupCalledSynchronously).toBe(true);
    await callPromise;
  });

  test('recovers Apple signup via currentUser when Safari ITP yields null getRedirectResult', async () => {
    markAppleRedirectPending({ flow: 'signup' });
    sessionStorage.setItem('signup_step1', JSON.stringify({ firstName: 'Satoshi', lastName: 'Nakamoto' }));
    mockGetRedirectResult.mockResolvedValue(null);
    mockAuth.currentUser = {
      uid: 'apple-itp-uid',
      email: 'itp@privaterelay.appleid.com',
      emailVerified: true,
      displayName: '',
      providerData: [{ providerId: 'apple.com', email: 'itp@privaterelay.appleid.com' }],
      reload: jest.fn(async () => {}),
      getIdToken: jest.fn(async () => 'itp-token'),
    };
    mockGetUserProfile.mockResolvedValue(null);

    const freshService = new ProductionAuthService();
    await freshService.initialize();

    expect(freshService.appleRedirectError).toBeNull();
    expect(sessionStorage.getItem(APPLE_REDIRECT_PENDING_KEY)).toBeNull();
    expect(mockCreateUserProfile).toHaveBeenCalledWith(
      'apple-itp-uid',
      expect.objectContaining({
        displayName: 'Satoshi Nakamoto',
        firstName: 'Satoshi',
        lastName: 'Nakamoto',
        authProvider: 'apple',
      }),
    );
  });

  test('provider collision never merges accounts or creates a second profile', async () => {
    const collisionErr = Object.assign(new Error('account exists'), {
      code: 'auth/account-exists-with-different-credential',
      customData: { email: 'existing@example.com' },
    });
    mockSignInWithPopup.mockRejectedValue(collisionErr);
    mockFetchSignInMethodsForEmail.mockResolvedValue(['google.com']);

    await expect(service.signInWithApple()).rejects.toMatchObject({
      code: 'auth/account-exists-with-different-credential',
      collision: {
        email: 'existing@example.com',
        providerId: 'apple.com',
        existingMethods: ['google.com'],
        isPrivateRelay: false,
      },
    });
    expect(mockCreateUserProfile).not.toHaveBeenCalled();
  });

  test('account linking, sole-provider unlink protection, recent-login reauth, and duplicate-credential guard', async () => {
    const signedInUser = {
      uid: 'uid-existing',
      email: 'existing@example.com',
      displayName: 'Existing User',
      providerData: [{ providerId: 'password', email: 'existing@example.com' }],
      reload: jest.fn(async () => {}),
      getIdToken: jest.fn(async () => 'token-linked'),
    };
    mockAuth.currentUser = signedInUser;

    // Cannot unlink the only remaining provider
    await expect(service.unlinkAuthProvider('password')).rejects.toMatchObject({
      code: 'auth/cannot-unlink-only-provider',
    });

    // Requires recent login surfaces cleanly, then reauth + link succeeds
    mockLinkWithPopup.mockRejectedValueOnce({ code: 'auth/requires-recent-login' });
    await expect(service.linkAppleAccount()).rejects.toMatchObject({
      code: 'auth/requires-recent-login',
    });

    mockReauthenticateWithCredential.mockResolvedValueOnce({ user: signedInUser });
    const reauthRes = await service.reauthenticateForLinking({
      providerId: 'password',
      password: 'CorrectPassword1!',
    });
    expect(reauthRes).toEqual({ success: true });
    expect(mockEmailCredential).toHaveBeenCalledWith('existing@example.com', 'CorrectPassword1!');

    // Duplicate credential error on already-owned Apple ID
    mockLinkWithPopup.mockRejectedValueOnce({ code: 'auth/credential-already-in-use' });
    await expect(service.linkAppleAccount()).rejects.toMatchObject({
      code: 'auth/credential-already-in-use',
    });

    // Successful link appends provider without clobbering existing displayName
    const linkedUser = {
      ...signedInUser,
      providerData: [
        { providerId: 'password', email: 'existing@example.com' },
        { providerId: 'apple.com', email: 'existing@example.com' },
      ],
    };
    mockLinkWithPopup.mockResolvedValueOnce({ user: linkedUser });
    mockGetAdditionalUserInfo.mockReturnValueOnce({
      isNewUser: false,
      profile: { given_name: 'Different', family_name: 'Name' },
    });

    const linkRes = await service.linkAppleAccount();
    expect(linkRes.success).toBe(true);
    expect(linkRes.linkedProvider).toBe('apple.com');
    expect(mockUpdateProfile).not.toHaveBeenCalled();

    // Unlink works once user has >1 providers
    mockAuth.currentUser = linkedUser;
    const unlinkRes = await service.unlinkAuthProvider('apple.com');
    expect(mockUnlink).toHaveBeenCalledWith(linkedUser, 'apple.com');
    expect(unlinkRes.success).toBe(true);
  });

  test('native iOS nonce generation & Apple credential exchange produce SHA-256 nonce and pass rawNonce', async () => {
    const { rawNonce, hashedNonce } = await service.prepareAppleNativeNonce();
    expect(rawNonce).toHaveLength(32);
    expect(hashedNonce).toMatch(/^[a-f0-9]{64}$/);
    expect(hashedNonce).not.toBe(rawNonce);

    const nativeUser = {
      uid: 'apple-ios-uid',
      email: 'ios@example.com',
      emailVerified: true,
      displayName: '',
      providerData: [{ providerId: 'apple.com', email: 'ios@example.com' }],
      reload: jest.fn(async () => {}),
      getIdToken: jest.fn(async () => 'ios-token'),
    };
    mockSignInWithCredential.mockResolvedValue({ user: nativeUser });
    mockGetAdditionalUserInfo.mockReturnValue({ isNewUser: true, profile: {} });
    mockGetUserProfile.mockResolvedValue(null);

    const res = await service.signInWithAppleNativeCredential({
      identityToken: 'apple-jwt-token',
      rawNonce,
      fullName: { givenName: 'Tim', familyName: 'Cook' },
    });

    expect(mockProviderInstance.credential).toHaveBeenCalledWith({
      idToken: 'apple-jwt-token',
      rawNonce,
    });
    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
    expect(mockCreateUserProfile).toHaveBeenCalledWith(
      'apple-ios-uid',
      expect.objectContaining({
        displayName: 'Tim Cook',
        firstName: 'Tim',
        lastName: 'Cook',
        authProvider: 'apple',
      }),
    );
    expect(res.success).toBe(true);
  });
});

describe('Sign in with Apple — routing & UI integration contracts', () => {
  test('AppStateGuard exempts Apple OAuth accounts from /verify-email', () => {
    const guard = read('src/app/AppStateGuard.jsx');
    expect(guard).toContain('provider.includes("apple")');
    expect(guard).toContain('id === "apple.com"');
  });

  test('AuthContext exposes Apple auth, linking, re-auth, unlink, and handles Private Relay safely', () => {
    const ctx = read('src/context/AuthContext.jsx');
    expect(ctx).toContain('signInWithApple');
    expect(ctx).toContain('linkAppleAccount');
    expect(ctx).toContain('reauthenticateForLinking');
    expect(ctx).toContain('unlinkAuthProvider');
    expect(ctx).toContain('getLinkedProviders');
    expect(ctx).toContain('arvdoul_apple_redirect_pending');
    expect(ctx).toContain('isPrivateRelayEmail');
  });

  test('LoginScreen & SignupStep2VerifyContact wire Apple auth tab, collision recovery, and prewarming', () => {
    const login = read('src/screens/LoginScreen.jsx');
    const signup2 = read('src/screens/SignupStep2VerifyContact.jsx');
    expect(login).toContain('UltimateAppleAuth');
    expect(login).toContain('prewarmAppleAuth');
    expect(login).toContain("authError.startsWith('Apple sign-in')");
    expect(login).toContain('auth/account-exists-with-different-credential');
    expect(login).toContain('requiresProfileCompletion: Boolean(result.user?.requiresProfileCompletion)');
    expect(login).toContain('completedExistingProfile');

    expect(signup2).toContain('UltimateAppleAuth');
    expect(signup2).toContain('prewarmAppleAuth');
    expect(signup2).toContain("authErr.startsWith('Apple sign-in')");
    expect(signup2).toContain('auth/account-exists-with-different-credential');
  });

  test('SetupProfile handles Private Relay cleanly without prefilling relay hash or placeholder names', () => {
    const setup = read('src/screens/SetupProfile.jsx');
    expect(setup).toContain('apple: { label: "Apple"');
    expect(setup).toContain('Apple Private Relay');
    expect(setup).toContain('isPrivateRelayEmail');
    expect(setup).toContain('isPlaceholderName');
    expect(setup).toContain('maxSize: 10 * 1024 * 1024');
  });

  test('SettingsScreen provides Connected Sign-In Methods management with Apple linking and recent-login re-auth', () => {
    const settings = read('src/screens/SettingsScreen.jsx');
    expect(settings).toContain('Connected Sign-In Methods');
    expect(settings).toContain('linkAppleAccount');
    expect(settings).toContain('unlinkAuthProvider');
    expect(settings).toContain('reauthenticateForLinking');
    expect(settings).toContain('auth/requires-recent-login');
  });
});
