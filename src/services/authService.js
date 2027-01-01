import { logIgnored } from '../utils/logIgnored.js';
import { logger, setCorrelationId, getCorrelationId } from '../utils/Logger.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { clearOnboardingRequired } from '../utils/profileCompletion.js';
import { isPlaceholderName } from './profileReadModel.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

const AUTH_CONFIG = {
  MAX_RETRIES: 3,
  RETRY_DELAY: 1000,
  OTP_EXPIRY: 120000,
  EMAIL_VERIFICATION_REQUIRED: true,
  MAX_RESEND_ATTEMPTS: 5,
  PASSWORD_MIN_LENGTH: 8,
  USE_REAL_SMS: true,
  RATE_LIMIT: {
    MAX_ATTEMPTS: 5,
    BACKOFF_FACTOR: 2,
    BASE_DELAY: 1000,
    WINDOW_MS: 15 * 60 * 1000
  },
  SERVER_RATE_LIMIT_FUNCTION: null
};

const GOOGLE_REDIRECT_PENDING_KEY = 'arvdoul_google_redirect_pending';
const GOOGLE_REDIRECT_PENDING_TTL_MS = 2 * 60 * 1000;

export const markGoogleRedirectPending = () => {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(
        GOOGLE_REDIRECT_PENDING_KEY,
        JSON.stringify({ at: Date.now() }),
      );
    }
  } catch (error) {
    logger.warn('Google redirect marker could not be persisted', { message: error?.message });
  }
};

export const hasGoogleRedirectPending = () => {
  try {
    if (typeof sessionStorage === 'undefined') return false;
    const raw = sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY);
    if (!raw) return false;
    if (raw === '1') return true;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.at !== 'number') {
      sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
      return false;
    }
    if (Date.now() - parsed.at > GOOGLE_REDIRECT_PENDING_TTL_MS) {
      sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

export const clearGoogleRedirectPending = () => {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
    }
  } catch (error) { logIgnored('src/services/authService.js:67')(error);
    // Session marker cleanup is best-effort; it contains no credential data.
  }
};

export const APPLE_REDIRECT_PENDING_KEY = 'arvdoul_apple_redirect_pending';
const APPLE_REDIRECT_PENDING_TTL_MS = 2 * 60 * 1000;

export const markAppleRedirectPending = (meta = {}) => {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const flow = meta?.flow === 'link' || meta?.flow === 'signup' ? meta.flow : 'login';
      const rawStep1 = meta?.step1Data && typeof meta.step1Data === 'object' ? meta.step1Data : null;
      const step1Data = rawStep1
        ? {
            ...(typeof rawStep1.firstName === 'string' && rawStep1.firstName.trim()
              ? { firstName: rawStep1.firstName.trim() }
              : {}),
            ...(typeof rawStep1.lastName === 'string' && rawStep1.lastName.trim()
              ? { lastName: rawStep1.lastName.trim() }
              : {}),
            ...(typeof rawStep1.gender === 'string' && rawStep1.gender.trim()
              ? { gender: rawStep1.gender.trim() }
              : {}),
            ...(rawStep1.dob ? { dob: rawStep1.dob } : {}),
          }
        : null;
      sessionStorage.setItem(
        APPLE_REDIRECT_PENDING_KEY,
        JSON.stringify({
          at: Date.now(),
          flow,
          ...(step1Data && Object.keys(step1Data).length > 0 ? { step1Data } : {}),
        }),
      );
    }
  } catch (error) {
    logger.warn('Apple redirect marker could not be persisted', { message: error?.message });
  }
};

export const getAppleRedirectPending = () => {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(APPLE_REDIRECT_PENDING_KEY);
    if (!raw) return null;
    if (raw === '1') return { at: Date.now(), flow: 'login', step1Data: null };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.at !== 'number') {
      sessionStorage.removeItem(APPLE_REDIRECT_PENDING_KEY);
      return null;
    }
    if (Date.now() - parsed.at > APPLE_REDIRECT_PENDING_TTL_MS) {
      sessionStorage.removeItem(APPLE_REDIRECT_PENDING_KEY);
      return null;
    }
    return {
      at: parsed.at,
      flow: parsed.flow === 'link' || parsed.flow === 'signup' ? parsed.flow : 'login',
      step1Data: parsed.step1Data && typeof parsed.step1Data === 'object' ? parsed.step1Data : null,
    };
  } catch {
    return null;
  }
};

export const hasAppleRedirectPending = () => Boolean(getAppleRedirectPending());

export const clearAppleRedirectPending = () => {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(APPLE_REDIRECT_PENDING_KEY);
    }
  } catch (error) { logIgnored('src/services/authService.js:140')(error);
    // Session marker cleanup is best-effort; it contains no credential data.
  }
};

export const isPrivateRelayEmail = (email) =>
  /@privaterelay\.appleid\.com$/i.test(String(email || '').trim());

export const extractAppleUserDetails = (user, additionalInfo = null, providedName = null) => {
  const rawProfile = additionalInfo?.profile || {};
  const profileFullName =
    rawProfile.fullName && typeof rawProfile.fullName === 'object' ? rawProfile.fullName : {};
  const givenFromProvided =
    typeof providedName === 'object' && providedName ? (providedName.givenName || providedName.firstName || '') : '';
  const familyFromProvided =
    typeof providedName === 'object' && providedName ? (providedName.familyName || providedName.lastName || '') : '';
  const rawFullName =
    typeof providedName === 'string'
      ? providedName
      : (providedName && typeof providedName === 'object' ? (providedName.fullName || providedName.displayName || '') : '');

  const firstName = String(
    givenFromProvided ||
      rawProfile.given_name ||
      rawProfile.givenName ||
      rawProfile.firstName ||
      profileFullName.givenName ||
      ''
  ).trim();
  const lastName = String(
    familyFromProvided ||
      rawProfile.family_name ||
      rawProfile.familyName ||
      rawProfile.lastName ||
      profileFullName.familyName ||
      ''
  ).trim();
  const combinedParts = [firstName, lastName].filter(Boolean).join(' ').trim();
  const fullName = String(
    combinedParts ||
      rawFullName ||
      rawProfile.name ||
      user?.displayName ||
      ''
  ).trim();

  const email = String(user?.email || rawProfile.email || '').trim();
  return {
    firstName,
    lastName,
    fullName,
    email,
    isPrivateRelay: isPrivateRelayEmail(email),
  };
};

class AuthError extends Error {
  constructor(code, message, originalError = null) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.originalError = originalError;
  }
}

class ProductionAuthService {
  constructor() {
    this.auth = null;
    this.firebase = null;
    this._firebaseAuthMod = null;
    this.initialized = false;
    this.initializationPromise = null;
    this.googleRedirectError = null;
    this.appleRedirectError = null;
    this.verificationStates = new Map();
    this.recaptchaVerifiers = new Map();
  }

  clearOnboardingRequired() {
    clearOnboardingRequired();
  }

  async initialize() {
    if (this.initialized) return this.auth;
    if (this.initializationPromise) return this.initializationPromise;

    this.initializationPromise = this._initialize();
    try {
      return await this.initializationPromise;
    } finally {
      this.initializationPromise = null;
    }
  }

  async _initialize() {
    if (this.initialized) return this.auth;
    logger.info('Initializing auth service');
    try {
      const firebaseApp = await import('../firebase/firebase.js');
      const authInstance = firebaseApp.auth || (await firebaseApp.getAuthInstance?.());
      this.auth = authInstance;

      // Firebase Auth persistence should settle before getRedirectResult and
      // before AuthContext installs its initial auth-state observer, but must
      // never hang indefinitely on restricted WebViews or Termux LAN origins.
      const awaitPersistenceReady = async () => await firebaseApp.authPersistenceReady;
      this.authPersistenceMode = await raceWithTimeout(
        awaitPersistenceReady(),
        2000,
        { fallback: 'session' },
      );
      
      // Ensure auth.settings object exists.
      if (!this.auth.settings) {
        this.auth.settings = {};
      }

      this.firebase = firebaseApp;

      // Resolve a pending OAuth redirect BEFORE AuthContext subscribes to
      // onAuthStateChanged, but skip waiting when neither our redirect marker
      // nor OAuth URL parameters are present so normal cold boot is instant.
      this.googleRedirectError = null;
      this.appleRedirectError = null;
      const hadPendingGoogleRedirect = hasGoogleRedirectPending();
      const pendingAppleRedirect = getAppleRedirectPending();
      const hadPendingAppleRedirect = Boolean(pendingAppleRedirect);
      try {
        const hadPendingOAuthRedirect = hadPendingGoogleRedirect || hadPendingAppleRedirect;
        const urlTokens =
          typeof window !== 'undefined'
            ? `${window.location?.search || ''}${window.location?.hash || ''}`
            : '';
        const hasOAuthUrlParams = /[?&#](code|state|error|authuser|session_state)=/i.test(urlTokens);

        if (hadPendingOAuthRedirect || hasOAuthUrlParams) {
          const firebaseAuthMod = await import('firebase/auth');
          this._firebaseAuthMod = firebaseAuthMod;
          const { getRedirectResult, getAdditionalUserInfo, updateProfile } = firebaseAuthMod;
          const redirectTimeoutMs = hadPendingOAuthRedirect ? 10000 : 1200;
          const readRedirectResult = async () => await getRedirectResult(this.auth);
          const redirectResult = await raceWithTimeout(
            readRedirectResult(),
            redirectTimeoutMs,
            { fallback: null },
          );
          const redirectUser = redirectResult?.user || this.auth.currentUser || null;
          if (redirectUser) {
            clearGoogleRedirectPending();
            clearAppleRedirectPending();
          } else {
            if (hadPendingGoogleRedirect) {
              clearGoogleRedirectPending();
              const missingResult = new Error(
                'Google account selection returned to Arvdoul without a completed Firebase session. Check the Firebase authorized domains and try again in Chrome.'
              );
              missingResult.code = 'auth/redirect-result-missing';
              this.googleRedirectError = missingResult;
              logger.error('Google redirect returned without an authenticated user', { code: missingResult.code });
            }
            if (hadPendingAppleRedirect) {
              clearAppleRedirectPending();
              const missingAppleResult = new Error(
                'Apple sign-in returned to Arvdoul without a completed Firebase session. Check your Apple Services ID return URL and Firebase authorized domains, then retry in a standalone browser tab.'
              );
              missingAppleResult.code = 'auth/redirect-result-missing';
              missingAppleResult.provider = 'apple.com';
              this.appleRedirectError = missingAppleResult;
              logger.error('Apple redirect returned without an authenticated user', { code: missingAppleResult.code });
            }
          }
          const userProviders = Array.isArray(redirectUser?.providerData)
            ? redirectUser.providerData.map((p) => p?.providerId).filter(Boolean)
            : [];
          const shouldFinalizeRecoveredSession = Boolean(
            redirectResult?.user ||
            (redirectUser && hadPendingAppleRedirect && userProviders.includes('apple.com')) ||
            (redirectUser && hadPendingGoogleRedirect && userProviders.includes('google.com'))
          );

          if (shouldFinalizeRecoveredSession && redirectUser) {
            const user = redirectUser;
            const additionalInfo = redirectResult ? getAdditionalUserInfo(redirectResult) : null;
            const resultProviderId =
              redirectResult?.providerId ||
              additionalInfo?.providerId ||
              (hadPendingAppleRedirect && !hadPendingGoogleRedirect
                ? 'apple.com'
                : userProviders.includes('apple.com') && !userProviders.includes('google.com')
                  ? 'apple.com'
                  : 'google.com');
            const isAppleRedirect =
              resultProviderId === 'apple.com' ||
              (hadPendingAppleRedirect && !hadPendingGoogleRedirect && userProviders.includes('apple.com'));

            if (isAppleRedirect) {
              logger.info('Apple redirect sign-in completed', {
                uid: user.uid,
                flow: pendingAppleRedirect?.flow || 'login',
                viaFallbackCurrentUser: !redirectResult?.user,
              });
              if (pendingAppleRedirect?.flow === 'link') {
                await this._syncFirstAuthAppleDisplayName(user, additionalInfo, { updateProfile }).catch((syncErr) => {
                  logger.warn('Apple redirect link displayName sync failed', { uid: user.uid, error: syncErr?.message });
                });
              } else {
                await this._finalizeAppleAuthUser(user, additionalInfo, {
                  updateProfile,
                  step1Data: pendingAppleRedirect?.step1Data || null,
                }).catch((bootstrapErr) => {
                  logger.warn('Apple redirect profile bootstrap failed', {
                    uid: user.uid,
                    code: bootstrapErr?.code || null,
                    error: bootstrapErr?.message,
                  });
                });
              }
            } else {
              logger.info('Google redirect sign-in completed', {
                uid: user.uid,
                viaFallbackCurrentUser: !redirectResult?.user,
              });
              await this._finalizeGoogleAuthUser(user, additionalInfo, { updateProfile }).catch((bootstrapErr) => {
                logger.warn('Google redirect profile bootstrap failed', {
                  uid: user.uid,
                  code: bootstrapErr?.code || null,
                  error: bootstrapErr?.message,
                });
              });
            }
          }
        }
      } catch (redirectError) {
        // A malformed/expired redirect must not prevent an already-restored
        // Firebase session from being observed. Keep the original error for
        // diagnostics instead of disguising it as a popup-permission failure.
        clearGoogleRedirectPending();
        clearAppleRedirectPending();
        this.googleRedirectError = redirectError;
        if (hadPendingAppleRedirect || redirectError?.provider === 'apple.com') {
          const formattedAppleErr = this.formatAuthError(redirectError, { provider: 'apple.com' });
          this.appleRedirectError = formattedAppleErr;
          this.googleRedirectError = null;
        }
        logger.error('OAuth redirect result processing failed', {
          code: redirectError?.code || null,
          message: redirectError?.message || String(redirectError),
        });
      }

      // Only mark initialization complete after redirect consumption has
      // settled. Concurrent initialize() callers share initializationPromise.
      this.initialized = true;
      logger.warn('// Auth service ready');
      return this.auth;
    } catch (error) {
      logger.error('❌ Auth initialization failed:', error);
      throw new AuthError('auth/initialization-failed', 'Failed to initialize auth service', error);
    }
  }

  async _sendWelcomeNotification(userId, userName = '') {
    try {
      const notifications = await import('./notificationsService.js').then(
        m => m.getNotificationsService?.() || m.default?.getNotificationsService?.()
      );
      if (!notifications) return;
      await notifications.sendNotification({
        type: 'welcome',
        recipientId: userId,
        title: 'Welcome to Arvdoul!',
        message: `Hi ${userName || 'there'}! Start exploring, connect with friends, and enjoy the experience.`,
        priority: 'normal',
        channel: 'in_app'
      });
      logger.debug('Welcome notification sent', { userId });
    } catch (err) {
      // Non-blocking by design, but observed: retry once via offline queue on failure.
      logger.warn('Welcome notification failed', { error: err.message, userId });
      try {
        const { offlineQueue } = await import('../utils/OfflineQueue.js');
        await offlineQueue.enqueue({ type: 'notification.welcome', payload: { userId, userName } });
      } catch (qErr) {
        logger.debug('Welcome notification queued for retry', { error: qErr.message });
      }
    }
  }

  async _checkServerRateLimit(identifier, action = 'auth') {
    if (!AUTH_CONFIG.SERVER_RATE_LIMIT_FUNCTION) return { allowed: true };
    try {
      const res = await fetch(AUTH_CONFIG.SERVER_RATE_LIMIT_FUNCTION, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, action })
      });
      const data = await res.json();
      return { allowed: data.allowed, waitTime: data.waitTime || 0 };
    } catch (e) {
      // The server rate limiter is the authority; if it cannot be reached we
      // fail open (the client guard still applies) but record the outage.
      logger.warn('Server auth rate-limit check unreachable', { action, error: e?.message });
      return { allowed: true };
    }
  }

  _getRateLimitKey(identifier) {
    return `rate_limit_${identifier}`;
  }

  _checkClientRateLimit(identifier) {
    try {
      const key = this._getRateLimitKey(identifier);
      const stored = localStorage.getItem(key);
      if (!stored) return { allowed: true, waitTime: 0 };
      const data = JSON.parse(stored);
      const now = Date.now();
      if (now - data.timestamp > AUTH_CONFIG.RATE_LIMIT.WINDOW_MS) {
        localStorage.removeItem(key);
        return { allowed: true, waitTime: 0 };
      }
      if (data.attempts >= AUTH_CONFIG.RATE_LIMIT.MAX_ATTEMPTS) {
        const excess = data.attempts - AUTH_CONFIG.RATE_LIMIT.MAX_ATTEMPTS + 1;
        const waitTime = AUTH_CONFIG.RATE_LIMIT.BASE_DELAY *
          Math.pow(AUTH_CONFIG.RATE_LIMIT.BACKOFF_FACTOR, excess);
        return { allowed: false, waitTime };
      }
      return { allowed: true, waitTime: 0 };
    } catch (e) {
      return { allowed: true, waitTime: 0 };
    }
  }

  async _checkRateLimit(identifier) {
    const server = await this._checkServerRateLimit(identifier);
    if (!server.allowed) return server;
    return this._checkClientRateLimit(identifier);
  }

  _recordFailedAttempt(identifier) {
    try {
      const key = this._getRateLimitKey(identifier);
      const stored = localStorage.getItem(key);
      const now = Date.now();
      let data = { attempts: 1, timestamp: now };
      if (stored) {
        const prev = JSON.parse(stored);
        if (now - prev.timestamp <= AUTH_CONFIG.RATE_LIMIT.WINDOW_MS) {
          data = { attempts: prev.attempts + 1, timestamp: prev.timestamp };
        }
      }
      localStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
      // Client backoff bookkeeping; storage may be full or disabled.
      logger.warn('Could not persist failed-login attempt counter', { error: e?.message });
    }
  }

  _clearRateLimit(identifier) {
    try {
      localStorage.removeItem(this._getRateLimitKey(identifier));
    } catch (e) {
      logger.warn('Could not clear failed-login counter', { error: e?.message });
    }
  }

  _getSignupStep1Data() {
    try {
      const raw = sessionStorage.getItem('signup_step1') || 
                  localStorage.getItem('signup_step1') || 
                  sessionStorage.getItem('signup_data') || 
                  localStorage.getItem('signup_data');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  async createUserWithEmailPassword(email, password, profileData = {}) {
    const rateLimit = await this._checkRateLimit(email);
    if (!rateLimit.allowed) {
      throw new AuthError('auth/too-many-requests',
        `Too many attempts. Please wait ${Math.ceil(rateLimit.waitTime / 1000)} seconds.`);
    }

    try {
      await this.initialize();

      const {
        createUserWithEmailAndPassword,
        sendEmailVerification,
        updateProfile,
        setPersistence,
        browserLocalPersistence
      } = await import('firebase/auth');

      logger.warn('Creating user account', { correlationId: this._correlationId || null });
      await setPersistence(this.auth, browserLocalPersistence);

      const userCredential = await createUserWithEmailAndPassword(this.auth, email, password);
      const user = userCredential.user;
      logger.warn('// Firebase user created:', user.uid);

      const step1 = this._getSignupStep1Data();
      const firstName = profileData.firstName || step1.firstName || '';
      const lastName = profileData.lastName || step1.lastName || '';
      const displayName = profileData.displayName ||
        (firstName && lastName ? `${firstName} ${lastName}` : (firstName || lastName || email.split('@')[0]));
      const gender = profileData.gender || step1.gender || '';
      const dob = profileData.dob || step1.dob || {};
      const username = profileData.username || step1.username || '';

      await updateProfile(user, {
        displayName,
        photoURL: profileData.photoURL || null
      });

      const actionCodeSettings = {
        url: `${window.location.origin}/verify-email?userId=${user.uid}&email=${encodeURIComponent(email)}&mode=signup`,
        handleCodeInApp: true
      };
      try {
        await sendEmailVerification(user, actionCodeSettings);
        logger.warn('Verification email sent');
      } catch (emailError) {
        logger.error('❌ Failed to send verification email', emailError);
      }

      // Firestore rules require a verified session, so the profile cannot be
      // written yet. Persist it locally and let checkEmailVerification create it
      // once the ID token carries email_verified=true.
      this._storePendingProfile(user.uid, {
        email: user.email,
        displayName,
        firstName,
        lastName,
        gender,
        dob,
        username,
        authProvider: 'email',
        emailVerified: false,
        photoURL: profileData.photoURL || null
      });

      this._clearRateLimit(email);

      return {
        success: true,
        user: {
          uid: user.uid,
          userId: user.uid,
          email: user.email,
          emailVerified: false,
          displayName,
          isNewUser: true,
          requiresEmailVerification: true,
          authProvider: 'email',
          createdAt: Date.now()
        },
        requiresVerification: true,
        profilePending: true,
        message: 'Account created! Verify your email to finish setting up your profile.'
      };

    } catch (error) {
      logger.error('❌ Email signup failed:', error);
      if (error.code === 'auth/email-already-in-use') {
        this._recordFailedAttempt(email);
      }
      throw this.formatAuthError(error);
    }
  }

  _storePendingProfile(uid, data) {
    try {
      localStorage.setItem(`pending_profile_${uid}`, JSON.stringify({
        data,
        timestamp: Date.now()
      }));
    } catch (e) {
      logger.warn('Could not persist pending profile', { uid, error: e?.message });
    }
  }

  _getPendingProfile(uid) {
    try {
      const item = localStorage.getItem(`pending_profile_${uid}`);
      if (!item) return null;
      const parsed = JSON.parse(item);
      if (Date.now() - parsed.timestamp > 24 * 60 * 60 * 1000) {
        localStorage.removeItem(`pending_profile_${uid}`);
        return null;
      }
      return parsed.data;
    } catch {
      return null;
    }
  }

  _clearPendingProfile(uid) {
    try {
      localStorage.removeItem(`pending_profile_${uid}`);
    } catch (e) {
      logger.warn('Could not clear pending profile', { uid, error: e?.message });
    }
  }

  async signInWithEmailPassword(email, password, { remember = true } = {}) {
    const rateLimit = await this._checkRateLimit(email);
    if (!rateLimit.allowed) {
      throw new AuthError('auth/too-many-requests',
        `Too many attempts. Please wait ${Math.ceil(rateLimit.waitTime / 1000)} seconds.`);
    }

    try {
      await this.initialize();
      const {
        signInWithEmailAndPassword,
        setPersistence,
        browserLocalPersistence,
        browserSessionPersistence,
      } = await import('firebase/auth');
      logger.debug('Attempting email login', { correlationId: this._correlationId || null });
      await setPersistence(this.auth, remember ? browserLocalPersistence : browserSessionPersistence);

      const userCredential = await signInWithEmailAndPassword(this.auth, email, password);
      const user = userCredential.user;
      logger.info('Email login successful', { correlationId: this._correlationId || null });

      this._clearRateLimit(email);

      // Do not touch Firestore with an unverified token: the rules now reject
      // every read/write until email_verified is true. The verification screen
      // polls checkEmailVerification, which creates the pending profile after
      // the claim flips.
      if (!user.emailVerified) {
        return {
          success: true,
          user: {
            uid: user.uid,
            userId: user.uid,
            email: user.email,
            emailVerified: false,
            displayName: user.displayName,
            authProvider: 'email',
            isUnverified: true,
          },
          requiresVerification: true,
          message: 'Please verify your email to access all features.'
        };
      }

      const { getUserProfile, createUserProfile } = await import('./userService.js');
      let profile = null;
      let profileReadFailed = false;
      try {
        profile = await getUserProfile(user.uid, user.uid, { forSelf: true, throwOnReadError: true });
      } catch (err) {
        profileReadFailed = true;
        logger.warn('Profile lookup after email verification failed', { uid: user.uid, error: err?.message });
      }

      if (!profile && !profileReadFailed) {
        const pending = this._getPendingProfile(user.uid);
        if (pending) {
          try {
            await createUserProfile(user.uid, pending);
            profile = await getUserProfile(user.uid, user.uid, { forSelf: true });
            this._clearPendingProfile(user.uid);
            logger.warn('// Pending profile recovered');
          } catch (e) {
            logger.warn('Pending profile recovery failed', { uid: user.uid, error: e?.message });
          }
        }
      }

      const userData = {
        uid: user.uid,
        userId: user.uid,
        email: user.email,
        emailVerified: user.emailVerified,
        displayName: user.displayName,
        authProvider: 'email',
        ...(profile && {
          coins: profile.coins,
          level: profile.level,
          isProfileComplete: profile.isProfileComplete || false
        })
      };

      return { success: true, user: userData, profileReadFailed };

    } catch (error) {
      logger.error('❌ Email sign in failed:', error);
      // A TOTP-enrolled account fails the first factor with
      // `auth/multi-factor-auth-required`. Surface the resolver so the caller can
      // complete the challenge; without this the error was formatted into a
      // generic message and the user could never finish signing in.
      if (error.code === 'auth/multi-factor-auth-required') {
        return {
          success: true,
          requiresMFA: true,
          resolver: error.resolver,
          hints: error.resolver?.hints || [],
        };
      }
      if (error.code === 'auth/user-not-found' || error.code === 'auth/wrong-password') {
        this._recordFailedAttempt(email);
      }
      throw this.formatAuthError(error);
    }
  }

  async checkEmailVerification(userId) {
    try {
      await this.initialize();
      const { reload } = await import('firebase/auth');
      const user = this.auth.currentUser;
      if (!user || user.uid !== userId) {
        return { verified: false, error: 'User not authenticated', requiresLogin: true };
      }
      await reload(user);
      if (user.emailVerified) {
        await user.getIdToken(true).catch(logIgnored('src/services/authService.js:572'));
        const { getUserProfile, createUserProfile } = await import('./userService.js');
        let profile = null;
        let profileReadFailed = false;
        try {
          profile = await getUserProfile(user.uid, user.uid, { forSelf: true, throwOnReadError: true });
        } catch (e) {
          profileReadFailed = true;
          logger.warn('Profile lookup after email verification failed', { uid: user.uid, error: e?.message });
        }
        if (!profile && !profileReadFailed) {
          const pending = this._getPendingProfile(user.uid);
          if (pending) {
            try {
              await createUserProfile(user.uid, pending);
              profile = await getUserProfile(user.uid, user.uid, { forSelf: true });
              this._clearPendingProfile(user.uid);
              this._sendWelcomeNotification(user.uid, pending.displayName || user.email?.split('@')[0] || '');
            } catch (e) {
              // The account is verified but has no profile document; the user
              // would land in onboarding with nothing persisted. Log it.
              logger.warn('Pending profile creation after verification failed', { uid: user.uid, error: e?.message });
            }
          }
        }
        return {
          verified: true,
          profile,
          profileReadFailed,
          user: {
            uid: user.uid,
            userId: user.uid,
            email: user.email,
            emailVerified: true,
            displayName: user.displayName,
            authProvider: 'email'
          }
        };
      }
      return {
        verified: false,
        profile: null,
        user: null
      };
    } catch (error) {
      logger.error('Email verification check failed:', error);
      return { verified: false, error: error.message, requiresLogin: true };
    }
  }

  async sendPasswordResetEmail(email) {
    const rateLimit = await this._checkRateLimit(`reset_${email}`);
    if (!rateLimit.allowed) {
      throw new AuthError('auth/too-many-requests',
        `Too many reset requests. Please wait ${Math.ceil(rateLimit.waitTime / 1000)} seconds.`);
    }
    try {
      await this.initialize();
      const { sendPasswordResetEmail } = await import('firebase/auth');
      const actionCodeSettings = {
        url: `${window.location.origin}/reset-password?email=${encodeURIComponent(email)}`,
        handleCodeInApp: true
      };
      await sendPasswordResetEmail(this.auth, email, actionCodeSettings);
      logger.warn('Password reset email sent', { correlationId: this._correlationId || null });
      this._clearRateLimit(`reset_${email}`);
      return { success: true, message: 'Password reset email sent. Check your inbox.' };
    } catch (error) {
      logger.error('❌ Password reset email failed:', error);
      // Do not turn the reset form into a registered-address oracle.
      if (error.code === 'auth/user-not-found') {
        return {
          success: true,
          message: 'If an account exists for that address, a password reset link has been sent.'
        };
      }
      this._recordFailedAttempt(`reset_${email}`);
      throw this.formatAuthError(error);
    }
  }

  async confirmPasswordReset(actionCode, newPassword) {
    try {
      await this.initialize();
      const { confirmPasswordReset } = await import('firebase/auth');
      await confirmPasswordReset(this.auth, actionCode, newPassword);
      logger.warn('// Password reset successful');
      return { success: true, message: 'Password has been reset successfully.' };
    } catch (error) {
      logger.error('❌ Password reset confirmation failed:', error);
      throw this.formatAuthError(error);
    }
  }

  async resendEmailVerification(userId) {
    try {
      await this.initialize();
      const { sendEmailVerification } = await import('firebase/auth');
      const user = this.auth.currentUser;
      if (!user || user.uid !== userId) {
        throw new AuthError('auth/user-not-authenticated', 'User not authenticated');
      }
      const rateKey = `resend_${userId}`;
      const rateLimit = await this._checkRateLimit(rateKey);
      if (!rateLimit.allowed) {
        throw new AuthError('auth/too-many-requests',
          `Too many resend attempts. Please wait ${Math.ceil(rateLimit.waitTime / 1000)} seconds.`);
      }
      const actionCodeSettings = {
        url: `${window.location.origin}/verify-email?userId=${userId}&email=${encodeURIComponent(user.email)}&mode=resend`,
        handleCodeInApp: true
      };
      await sendEmailVerification(user, actionCodeSettings);
      this._clearRateLimit(rateKey);
      return { success: true, message: 'Verification email resent successfully.' };
    } catch (error) {
      logger.error('❌ Failed to resend verification:', error);
      if (error.code !== 'auth/user-not-authenticated') {
        this._recordFailedAttempt(`resend_${userId}`);
      }
      throw this.formatAuthError(error);
    }
  }

  async sendPhoneVerificationCode(phoneNumber, recaptchaVerifier = null) {
    if (!phoneNumber) {
      throw new AuthError('auth/missing-phone-number', 'Phone number is required.');
    }

    let formattedPhone = phoneNumber.trim();
    if (!formattedPhone.startsWith('+')) {
      formattedPhone = '+' + formattedPhone.replace(/^0+/, '');
    }
    formattedPhone = '+' + formattedPhone.slice(1).replace(/\D/g, '');
    if (formattedPhone.length < 10) {
      throw new AuthError('auth/invalid-phone-number', 'Phone number is too short. Please include country code (e.g. +1234567890).');
    }

    const rateKey = `phone_${formattedPhone}`;
    const rateLimit = await this._checkRateLimit(rateKey);
    if (!rateLimit.allowed) {
      throw new AuthError('auth/too-many-requests',
        `Too many phone verification attempts. Please wait ${Math.ceil(rateLimit.waitTime / 1000)} seconds.`);
    }

    try {
      await this.initialize();
      const { signInWithPhoneNumber } = await import('firebase/auth');

      let verifier = recaptchaVerifier;
      if (!verifier) {
        verifier = await this.createRecaptchaVerifier('signup-recaptcha-container');
      }

      const confirmationResult = await signInWithPhoneNumber(this.auth, formattedPhone, verifier);
      const verificationId = confirmationResult.verificationId;
      logger.warn('// SMS sent. Verification ID:', verificationId);

      this.verificationStates.set(formattedPhone, {
        verificationId,
        phoneNumber: formattedPhone,
        sentAt: Date.now(),
        expiresAt: Date.now() + AUTH_CONFIG.OTP_EXPIRY,
        attempts: 0
      });

      this._clearRateLimit(rateKey);
      return {
        success: true,
        verificationId,
        phoneNumber: formattedPhone,
        message: 'Verification code sent successfully'
      };
    } catch (error) {
      logger.error('❌ Phone verification error:', error);
      this._recordFailedAttempt(rateKey);
      this.cleanupRecaptchaVerifier('signup-recaptcha-container');
      throw this.formatPhoneAuthError(error);
    }
  }

  async verifyPhoneOTP(verificationId, otp, optionalStep1Data = null) {
    try {
      await this.initialize();
      const { PhoneAuthProvider, signInWithCredential, updateProfile } = await import('firebase/auth');
      const { getUserProfile, createUserProfile } = await import('./userService.js');

      if (!verificationId || typeof verificationId !== 'string' || verificationId.trim() === '') {
        throw new AuthError('auth/invalid-verification-id', 'Verification session missing or invalid.');
      }
      const cleanOTP = otp?.replace(/\D/g, '') || '';
      if (cleanOTP.length !== 6) {
        throw new AuthError('auth/invalid-verification-code', 'OTP must be exactly 6 digits');
      }

      const credential = PhoneAuthProvider.credential(verificationId, cleanOTP);
      const userCredential = await signInWithCredential(this.auth, credential);
      const user = userCredential.user;
      await user.getIdToken(true).catch(logIgnored('src/services/authService.js:752'));
      logger.warn('// Phone verification successful:', user.uid);

      const step1 = optionalStep1Data || this._getSignupStep1Data();
      const firstName = (step1.firstName || '').trim();
      const lastName = (step1.lastName || '').trim();
      const step1DisplayName = (firstName && lastName) ? `${firstName} ${lastName}`.trim() : (firstName || lastName || '');
      const hasStep1Names = Boolean(firstName || lastName);

      // If user came through signup flow with step 1 names, mark onboarding required immediately
      if (hasStep1Names) {
        try {
          const { markOnboardingRequired } = await import('../utils/profileCompletion.js');
          markOnboardingRequired(user.uid, { method: 'phone', isSignup: true, step1Data: step1 });
        } catch (e) {
          logger.warn('markOnboardingRequired failed for phone signup', { uid: user.uid, error: e?.message });
        }
      }

      let profile = null;
      try {
        profile = await getUserProfile(user.uid);
      } catch (e) {
        logger.warn('Profile lookup during phone auth failed', { uid: user.uid, error: e?.message });
      }

      const isNewUser = !profile;
      const isLoginMode = Boolean(optionalStep1Data?.isLogin);

      if (isNewUser && isLoginMode) {
        logger.warn('Phone OTP verified on login screen, but no account found for uid:', user.uid);
        await this.signOut();
        throw new AuthError(
          'auth/user-not-found',
          'No Arvdoul account found with this phone number. Please sign up to create an account.'
        );
      }

      let displayName = step1DisplayName || user.displayName;
      if (!displayName || isPlaceholderName(displayName) || displayName === user.phoneNumber) {
        displayName = step1DisplayName || `User ${user.phoneNumber ? user.phoneNumber.slice(-4) : 'Mobile'}`;
      }

      if (isNewUser) {
        let nameCandidate = (firstName && lastName)
          ? `${firstName}_${lastName}`
          : (firstName || 'user');
        nameCandidate = nameCandidate.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);
        let username = '';
        try {
          const { generateUniqueUsername } = await import('./userService.js');
          username = await generateUniqueUsername(nameCandidate, user.uid);
        } catch (uErr) {
          username = nameCandidate.length >= 3 ? nameCandidate : `user_${user.uid.slice(0, 8)}`;
        }

        try {
          await createUserProfile(user.uid, {
            displayName,
            firstName,
            lastName,
            gender: step1.gender || '',
            dob: step1.dob || {},
            username,
            phoneNumber: user.phoneNumber || '',
            authProvider: 'phone',
            phoneVerified: true,
            isProfileComplete: false,
            accountStatus: 'active'
          });
          logger.warn('// Profile created in Firestore for Phone user with username:', username);
          try {
            profile = await getUserProfile(user.uid);
          } catch (e) {
            logger.warn('Profile re-read after phone creation failed', { uid: user.uid, error: e?.message });
          }
        } catch (profileError) {
          logger.error('❌ Profile creation failed for Phone user', profileError);
          this._storePendingProfile(user.uid, {
            displayName,
            firstName,
            lastName,
            gender: step1.gender || '',
            dob: step1.dob || {},
            username,
            phoneNumber: user.phoneNumber,
            authProvider: 'phone',
            phoneVerified: true,
            isProfileComplete: false
          });
        }
      } else if (hasStep1Names) {
        // Heal existing profile or stub document with real names from Step 1
        try {
          const { updateUserProfile } = await import('./userService.js');
          await updateUserProfile(user.uid, {
            displayName,
            firstName,
            lastName,
            gender: step1.gender || profile?.gender || '',
            dob: step1.dob || profile?.dob || {},
            isProfileComplete: false
          });
          profile = await getUserProfile(user.uid);
          logger.warn('// Profile updated with Step 1 names for Phone user:', user.uid);
        } catch (upErr) {
          logger.warn('Could not update profile with Step 1 names:', upErr?.message);
        }
      }

      try {
        if (displayName && user.displayName !== displayName) {
          await updateProfile(user, { displayName });
        }
      } catch (e) {
        logger.warn('Display-name update after phone auth failed', { uid: user.uid, error: e?.message });
      }

      // If user came with step 1 names, profile completion in setup-profile is strictly required
      const isComplete = hasStep1Names ? false : (profile ? (profile.isProfileComplete !== false) : false);

      const userData = {
        uid: user.uid,
        userId: user.uid,
        phoneNumber: user.phoneNumber,
        displayName: displayName || user.displayName,
        photoURL: user.photoURL || profile?.photoURL || null,
        isNewUser: isNewUser || hasStep1Names,
        authProvider: 'phone',
        isProfileComplete: isComplete,
        requiresProfileCompletion: !isComplete,
        ...(profile && {
          coins: profile.coins,
          level: profile.level,
          username: profile.username
        })
      };

      this._clearRateLimit(`phone_${user.phoneNumber}`);
      this.cleanupRecaptchaVerifier('signup-recaptcha-container');

      if (isNewUser) {
        this._sendWelcomeNotification(user.uid, displayName);
      }

      return { success: true, user: userData, isNewUser };
    } catch (error) {
      logger.error('❌ OTP verification failed:', error);
      throw this.formatPhoneAuthError(error);
    }
  }

  async _finalizeGoogleAuthUser(user, additionalInfo = null, { updateProfile } = {}) {
    const isNewUser = additionalInfo?.isNewUser || false;

    if (additionalInfo?.profile && typeof updateProfile === 'function') {
      const updateData = {};
      if (additionalInfo.profile.name && !user.displayName) {
        updateData.displayName = additionalInfo.profile.name;
      }
      if (additionalInfo.profile.picture && !user.photoURL) {
        updateData.photoURL = additionalInfo.profile.picture;
      }
      if (Object.keys(updateData).length > 0) {
        try {
          await updateProfile(user, updateData);
        } catch (e) {
          logger.warn('Google display-name/photo update failed', { uid: user.uid, error: e?.message });
        }
      }
    }

    // Ensure Firestore receives an up-to-date ID token with verified claims
    // immediately after OAuth login before reading/writing owner-only docs.
    await user.reload?.().catch(logIgnored('src/services/authService.js:926'));
    await user.getIdToken(true).catch(logIgnored('src/services/authService.js:927'));

    const { getUserProfile, createUserProfile } = await import('./userService.js');
    let profile = null;
    try {
      profile = await getUserProfile(user.uid, user.uid);
    } catch (e) {
      logger.warn('Profile lookup during Google auth failed', { uid: user.uid, error: e?.message });
    }

    const isAccountNew = isNewUser || !profile;
    let profileCreated = false;
    if (!profile) {
      const step1 = this._getSignupStep1Data();
      const firstName = (step1.firstName || additionalInfo?.profile?.given_name || '').trim();
      const lastName = (step1.lastName || additionalInfo?.profile?.family_name || '').trim();
      const step1DisplayName = (firstName && lastName) ? `${firstName} ${lastName}`.trim() : (firstName || lastName || '');

      const initialDisplayName = step1DisplayName || user.displayName || additionalInfo?.profile?.name || user.email?.split('@')[0] || `user ${String(user.uid).slice(0, 6)}`;
      const initialPhoto = user.photoURL || additionalInfo?.profile?.picture || null;

      let nameCandidate = (firstName && lastName)
        ? `${firstName}_${lastName}`
        : (firstName || user.email?.split('@')[0] || initialDisplayName);
      nameCandidate = nameCandidate.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);

      let initialUsername = '';
      try {
        const { generateUniqueUsername } = await import('./userService.js');
        initialUsername = await generateUniqueUsername(nameCandidate || 'user', user.uid);
      } catch (uErr) {
        initialUsername = nameCandidate && nameCandidate.length >= 3 ? nameCandidate : `user_${user.uid.slice(0, 6)}`;
      }

      const createPayload = {
        displayName: initialDisplayName,
        firstName,
        lastName,
        gender: step1.gender || '',
        dob: step1.dob || {},
        username: initialUsername,
        email: user.email || '',
        photoURL: initialPhoto,
        authProvider: 'google',
        emailVerified: Boolean(user.emailVerified),
        phoneVerified: Boolean(user.phoneNumber),
        isProfileComplete: false,
        accountStatus: 'active'
      };

      const attemptCreate = async () => {
        await createUserProfile(user.uid, createPayload);
      };

      try {
        try {
          await attemptCreate();
        } catch (firstErr) {
          if (firstErr?.code === 'permission-denied' || String(firstErr?.message || '').toLowerCase().includes('permission')) {
            await user.reload?.().catch(logIgnored('src/services/authService.js:986'));
            await user.getIdToken(true).catch(logIgnored('src/services/authService.js:987'));
            createPayload.emailVerified = Boolean(user.emailVerified);
            createPayload.phoneVerified = Boolean(user.phoneNumber);
            await attemptCreate();
          } else {
            throw firstErr;
          }
        }
        profileCreated = true;
        logger.warn('// User profile created in Firestore for Google signup/login with username:', initialUsername);
        try {
          const { markOnboardingRequired } = await import('../utils/profileCompletion.js');
          markOnboardingRequired(user.uid, { method: 'google', isSignup: true, step1Data: step1 });
        } catch (e) {
          logger.warn('markOnboardingRequired failed for Google signup', { uid: user.uid, error: e?.message });
        }
        try {
          profile = await getUserProfile(user.uid, user.uid);
        } catch (e) {
          logger.warn('Profile re-read after Google creation failed', { uid: user.uid, error: e?.message });
        }
      } catch (profileError) {
        logger.error('❌ Profile creation failed', profileError);
        this._storePendingProfile(user.uid, {
          displayName: initialDisplayName,
          firstName,
          lastName,
          gender: step1.gender || '',
          dob: step1.dob || {},
          username: initialUsername,
          email: user.email || '',
          photoURL: initialPhoto,
          authProvider: 'google',
          emailVerified: Boolean(user.emailVerified),
          phoneVerified: Boolean(user.phoneNumber),
          isProfileComplete: false
        });
      }
    }

    const isProfileDone = Boolean(profile && profile.isProfileComplete === true && !profileCreated);
    if (isProfileDone) {
      clearOnboardingRequired();
    }

    if (profileCreated) {
      this._sendWelcomeNotification(user.uid, user.displayName || user.email?.split('@')[0]);
    }

    return {
      success: true,
      user: {
        uid: user.uid,
        userId: user.uid,
        email: user.email,
        emailVerified: Boolean(user.emailVerified),
        displayName: user.displayName || profile?.displayName || `user ${String(user.uid).slice(0, 6)}`,
        photoURL: user.photoURL || profile?.photoURL || null,
        isNewUser: isAccountNew,
        hasExistingProfile: Boolean(profile && !profileCreated),
        requiresProfileCompletion: !isProfileDone,
        authProvider: 'google',
        coins: profile?.coins,
        level: profile?.level,
        isProfileComplete: isProfileDone,
        username: profile?.username
      },
      isNewUser: isAccountNew,
      hasExistingProfile: Boolean(profile && !profileCreated)
    };
  }

  async signInWithGoogle(options = {}) {
    this.googleRedirectError = null;
    try {
      let firebaseAuthMod = this._firebaseAuthMod;
      if (!(this.initialized && this.auth && firebaseAuthMod?.GoogleAuthProvider && firebaseAuthMod?.signInWithPopup)) {
        const [, importedAuth] = await Promise.all([
          this.initialize(),
          import('firebase/auth'),
        ]);
        firebaseAuthMod = importedAuth;
        this._firebaseAuthMod = importedAuth;
      }

      const {
        GoogleAuthProvider, signInWithPopup, signInWithRedirect,
        getAdditionalUserInfo, updateProfile
      } = firebaseAuthMod;

      logger.warn('// Starting Google authentication...');
      const provider = new GoogleAuthProvider();
      provider.addScope('profile');
      provider.addScope('email');
      const customParams = { prompt: 'select_account' };
      if (options.email) customParams.login_hint = options.email;
      provider.setCustomParameters(customParams);

      // Always try signInWithPopup first across desktop & mobile: modern
      // third-party cookie / ITP restrictions and embedded preview iframes break
      // signInWithRedirect, whereas popups preserve user activation cleanly.
      const isInIframe = this._isInIframe();

      let result;
      try {
        result = await signInWithPopup(this.auth, provider);
      } catch (popupError) {
        logger.warn('signInWithPopup error:', popupError.code || popupError.message);
        // Never attempt signInWithRedirect inside an iframe (Google blocks
        // accounts.google.com framing and preview origins are not redirect-allowlisted).
        // Do not redirect on popup-closed/cancelled: those are deliberate user actions.
        const redirectFallbackCodes = new Set([
          'auth/popup-blocked',
          'auth/operation-not-supported-in-this-environment',
          'auth/web-storage-unsupported',
          'auth/internal-error',
        ]);
        if (!isInIframe && redirectFallbackCodes.has(popupError.code)) {
          logger.warn('Popup blocked outside iframe; attempting signInWithRedirect fallback...');
          try {
            markGoogleRedirectPending();
            await signInWithRedirect(this.auth, provider);
            return { success: true, redirecting: true };
          } catch (redirectError) {
            clearGoogleRedirectPending();
            logger.error('signInWithRedirect failed:', redirectError);
            throw redirectError;
          }
        }
        throw popupError;
      }

      const user = result.user;
      const additionalInfo = getAdditionalUserInfo(result);
      logger.warn('// Google auth successful. New user:', additionalInfo?.isNewUser || false);

      return await this._finalizeGoogleAuthUser(user, additionalInfo, { updateProfile });
    } catch (error) {
      logger.error('❌ Google authentication failed:', error);
      throw this.formatAuthError(error);
    }
  }

  async createRecaptchaVerifier(containerId = 'signup-recaptcha-container', options = {}) {
    try {
      await this.initialize();
      
      if (!this.auth.settings) {
        this.auth.settings = {};
      }
      
      const { RecaptchaVerifier } = await import('firebase/auth');
      logger.warn('// Creating reCAPTCHA for:', containerId);

      // Clean existing verifier instance safely
      const existing = this.recaptchaVerifiers.get(containerId);
      if (existing && typeof existing.clear === 'function') {
        try { existing.clear(); } catch(e) {
          logger.debug('reCAPTCHA verifier clear failed', { error: e?.message });
        }
      }
      this.recaptchaVerifiers.delete(containerId);

      let container = typeof document !== 'undefined' ? document.getElementById(containerId) : null;
      if (!container && typeof document !== 'undefined') {
        container = document.createElement('div');
        container.id = containerId;
        container.className = 'recaptcha-container';
        container.style.position = 'fixed';
        container.style.bottom = '0';
        container.style.right = '0';
        container.style.zIndex = '9999';
        document.body.appendChild(container);
      } else if (container) {
        container.innerHTML = '';
      }

      const recaptchaVerifier = new RecaptchaVerifier(
        this.auth,
        containerId,
        {
          size: options.size || 'invisible',
          theme: options.theme || 'light',
          callback: () => {
            logger.info('reCAPTCHA challenge solved');
            options.callback?.();
          },
          'expired-callback': () => {
            (options.expiredCallback || options['expired-callback'])?.();
            this.cleanupRecaptchaVerifier(containerId);
          }
        }
      );

      recaptchaVerifier._reset = () => {
        logger.warn('// _reset called (no‑op)');
      };

      try {
        await recaptchaVerifier.render();
      } catch (renderErr) {
        logger.warn('// reCAPTCHA render defer/bypass:', renderErr?.message);
      }

      this.recaptchaVerifiers.set(containerId, recaptchaVerifier);
      logger.warn('// reCAPTCHA rendered for', containerId);
      return recaptchaVerifier;
    } catch (error) {
      logger.error('❌ Failed to create reCAPTCHA:', error);
      throw new AuthError('auth/recaptcha-failed', error.message || 'reCAPTCHA setup failed', error);
    }
  }

  cleanupRecaptchaVerifier(containerId = 'signup-recaptcha-container') {
    try {
      const verifier = this.recaptchaVerifiers.get(containerId);
      if (verifier && typeof verifier.clear === 'function') {
        try { verifier.clear(); } catch(e) {
          logger.debug('reCAPTCHA verifier clear failed', { error: e?.message });
        }
      }
      this.recaptchaVerifiers.delete(containerId);
    } catch (e) {
      logger.warn('reCAPTCHA cleanup failed', { containerId, error: e?.message });
    } finally {
      const container = document.getElementById(containerId);
      if (container) {
        container.innerHTML = '';
      }
    }
  }

  async enrollMFA() {
    await this.initialize();
    const user = this.auth.currentUser;
    if (!user) throw new AuthError('auth/not-authenticated', 'User not signed in');

    const { multiFactor, TotpMultiFactorGenerator } = await import('firebase/auth');
    const session = await multiFactor(user).getSession();
    const totpSecret = await TotpMultiFactorGenerator.generateSecret(session);
    const qrCodeUrl = totpSecret.generateQrCodeUrl(user.email, 'Arvdoul');
    return { success: true, secret: totpSecret.secretKey, qrCodeUrl, session };
  }

  async finalizeMFAEnrollment(verificationCode, session) {
    await this.initialize();
    const user = this.auth.currentUser;
    if (!user) throw new AuthError('auth/not-authenticated', 'User not signed in');

    const { multiFactor, TotpMultiFactorGenerator, TotpSecret } = await import('firebase/auth');
    const credential = TotpMultiFactorGenerator.assertionForEnrollment(
      TotpSecret.fromJSON(session),
      verificationCode
    );
    await multiFactor(user).enroll(credential, 'TOTP Authenticator');
    return { success: true, message: 'MFA enabled successfully' };
  }

  async disableMFA(enrolledFactors) {
    await this.initialize();
    const user = this.auth.currentUser;
    if (!user) throw new AuthError('auth/not-authenticated', 'User not signed in');
    const { multiFactor } = await import('firebase/auth');
    for (const factor of enrolledFactors) {
      await multiFactor(user).unenroll(factor.uid);
    }
    return { success: true, message: 'MFA disabled' };
  }

  /** List the caller's enrolled second factors (empty array when none). */
  async getEnrolledMFAFactors() {
    await this.initialize();
    const user = this.auth.currentUser;
    if (!user) return [];
    const { multiFactor } = await import('firebase/auth');
    return (multiFactor(user).enrolledFactors || []).map((f) => ({
      uid: f.uid,
      displayName: f.displayName || 'Authenticator app',
      factorId: f.factorId,
    }));
  }

  async signInWithEmailPasswordAndMFA(email, password) {
    try {
      await this.initialize();
      const { signInWithEmailAndPassword } = await import('firebase/auth');
      await signInWithEmailAndPassword(this.auth, email, password);
      const user = this.auth.currentUser;
      return { requiresMFA: false, user: { uid: user.uid, email: user.email } };
    } catch (error) {
      if (error.code === 'auth/multi-factor-auth-required') {
        return { requiresMFA: true, resolver: error.resolver, hints: error.resolver.hints };
      }
      throw this.formatAuthError(error);
    }
  }

  async verifyMFAAndSignIn(resolver, verificationCode, selectedIndex = 0) {
    await this.initialize();
    const { TotpMultiFactorGenerator } = await import('firebase/auth');
    const assertion = TotpMultiFactorGenerator.assertionForSignIn(
      resolver.hints[selectedIndex].uid,
      verificationCode
    );
    const userCredential = await resolver.resolveSignIn(assertion);
    const user = userCredential.user;
    return {
      success: true,
      user: {
        uid: user.uid,
        email: user.email,
        emailVerified: user.emailVerified,
        displayName: user.displayName
      }
    };
  }

  async enableMFA() {
    return this.enrollMFA();
  }

  async verifyMFA() {
    throw new AuthError('auth/not-implemented', 'Use verifyMFAAndSignIn with resolver');
  }

  async prewarmGoogleAuth() {
    try {
      const [, firebaseAuthMod] = await Promise.all([
        this.initialize(),
        import('firebase/auth'),
      ]);
      if (firebaseAuthMod) {
        this._firebaseAuthMod = firebaseAuthMod;
      }
      return true;
    } catch {
      return false;
    }
  }

  async prewarmAppleAuth() {
    return this.prewarmGoogleAuth();
  }

  _isInIframe() {
    return typeof window !== 'undefined' && (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();
  }

  _buildAppleProvider(OAuthProviderClass, options = {}) {
    const provider = new OAuthProviderClass('apple.com');
    provider.addScope('email');
    provider.addScope('name');
    const customParams = {};
    if (options?.locale) {
      customParams.locale = options.locale;
    }
    if (Object.keys(customParams).length > 0) {
      provider.setCustomParameters(customParams);
    }
    return provider;
  }

  async _createAppleProvider(options = {}) {
    const firebaseAuthMod = this._firebaseAuthMod || (await import('firebase/auth'));
    this._firebaseAuthMod = firebaseAuthMod;
    return this._buildAppleProvider(firebaseAuthMod.OAuthProvider, options);
  }

  async _syncFirstAuthAppleDisplayName(user, additionalInfo = null, { updateProfile, providedName = null } = {}) {
    if (!user || typeof updateProfile !== 'function') return '';
    const extracted = extractAppleUserDetails(user, additionalInfo, providedName);
    // Apple may supply full name ONLY on the user's first authorization.
    // Capture immediately to Firebase Auth if missing, without overwriting an
    // existing displayName set by the user or another linked provider.
    if (extracted.fullName && !user.displayName) {
      try {
        await updateProfile(user, { displayName: extracted.fullName });
      } catch (e) {
        logger.warn('Apple first-authorization displayName sync failed', { uid: user.uid, error: e?.message });
      }
    }
    return extracted.fullName || '';
  }

  async _buildProviderCollisionError(error, providerId = 'apple.com') {
    const email = error?.customData?.email || error?.email || null;
    let existingMethods = [];
    if (email && this.auth) {
      try {
        const { fetchSignInMethodsForEmail } = await import('firebase/auth');
        if (typeof fetchSignInMethodsForEmail === 'function') {
          existingMethods = (await fetchSignInMethodsForEmail(this.auth, email)) || [];
        }
      } catch {
        // Email enumeration protection may intentionally withhold provider list.
        existingMethods = [];
      }
    }
    const formatted = this.formatAuthError(error, { provider: providerId, existingMethods });
    formatted.collision = {
      email,
      providerId,
      existingMethods,
      isPrivateRelay: isPrivateRelayEmail(email),
    };
    return formatted;
  }

  async _finalizeAppleAuthUser(user, additionalInfo = null, { updateProfile, providedName = null, step1Data = null } = {}) {
    const isNewUser = Boolean(additionalInfo?.isNewUser);
    const extracted = extractAppleUserDetails(user, additionalInfo, providedName);

    await this._syncFirstAuthAppleDisplayName(user, additionalInfo, { updateProfile, providedName });

    // Ensure Firestore receives a fresh ID token with verified claims before
    // reading/writing owner-gated profile documents.
    await user.reload?.().catch(logIgnored('src/services/authService.js:appleReload'));
    await user.getIdToken(true).catch(logIgnored('src/services/authService.js:appleTokenRefresh'));

    const { getUserProfile, createUserProfile, updateUserProfile, generateUniqueUsername } = await import('./userService.js');
    let profile = null;
    try {
      profile = await getUserProfile(user.uid, user.uid);
    } catch (e) {
      logger.warn('Profile lookup during Apple auth failed', { uid: user.uid, error: e?.message });
    }

    const isAccountNew = isNewUser || !profile;
    let profileCreated = false;
    const step1 = step1Data || this._getSignupStep1Data() || {};
    const step1First = String(step1.firstName || '').trim();
    const step1Last = String(step1.lastName || '').trim();
    const firstName = step1First || extracted.firstName || '';
    const lastName = step1Last || extracted.lastName || '';
    const combinedNames = [firstName, lastName].filter(Boolean).join(' ').trim();

    if (!profile) {
      const emailPrefix = !extracted.isPrivateRelay && user.email ? user.email.split('@')[0] : '';
      const initialDisplayName =
        combinedNames ||
        extracted.fullName ||
        (user.displayName && !extracted.isPrivateRelay ? user.displayName : '') ||
        emailPrefix ||
        '';

      let nameCandidate = (firstName && lastName)
        ? `${firstName}_${lastName}`
        : (firstName || initialDisplayName || emailPrefix || (extracted.isPrivateRelay ? 'citizen' : 'member'));
      nameCandidate = nameCandidate.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);

      let initialUsername = '';
      try {
        initialUsername = await generateUniqueUsername(nameCandidate || 'citizen', user.uid);
      } catch {
        initialUsername = nameCandidate && nameCandidate.length >= 3 ? nameCandidate : `user_${user.uid.slice(0, 6)}`;
      }

      const createPayload = {
        displayName: initialDisplayName,
        firstName,
        lastName,
        gender: step1.gender || '',
        dob: step1.dob || {},
        username: initialUsername,
        email: user.email || extracted.email || '',
        photoURL: user.photoURL || null,
        authProvider: 'apple',
        emailVerified: Boolean(user.emailVerified),
        phoneVerified: Boolean(user.phoneNumber),
        isProfileComplete: false,
        accountStatus: 'active',
      };

      const attemptCreate = async () => {
        await createUserProfile(user.uid, createPayload);
      };

      try {
        try {
          await attemptCreate();
        } catch (firstErr) {
          if (firstErr?.code === 'permission-denied' || String(firstErr?.message || '').toLowerCase().includes('permission')) {
            await user.reload?.().catch(logIgnored('src/services/authService.js:appleRetryReload'));
            await user.getIdToken(true).catch(logIgnored('src/services/authService.js:appleRetryToken'));
            createPayload.emailVerified = Boolean(user.emailVerified);
            createPayload.phoneVerified = Boolean(user.phoneNumber);
            await attemptCreate();
          } else {
            throw firstErr;
          }
        }
        profileCreated = true;
        try {
          const { markOnboardingRequired } = await import('../utils/profileCompletion.js');
          markOnboardingRequired(user.uid, { method: 'apple', isSignup: true, step1Data: step1 });
        } catch (e) {
          logger.warn('markOnboardingRequired failed for Apple signup', { uid: user.uid, error: e?.message });
        }
        try {
          profile = await getUserProfile(user.uid, user.uid);
        } catch (e) {
          logger.warn('Profile re-read after Apple creation failed', { uid: user.uid, error: e?.message });
        }
      } catch (profileError) {
        logger.error('❌ Apple profile creation failed', { uid: user.uid, code: profileError?.code || null });
        this._storePendingProfile(user.uid, {
          ...createPayload,
          isProfileComplete: false,
        });
      }
    } else {
      // Returning user or newly-linked account: NEVER overwrite an existing
      // user-defined displayName, firstName, lastName, or photoURL.
      const patch = {};
      const existingName = String(profile.displayName || '').trim();
      // One placeholder definition (read model), not a local `^user[\s_]` regex:
      // that regex missed `Mobile` and digits-only names, so a real name was
      // never backfilled onto a phone-created account.
      const isPlaceholder = !existingName || isPlaceholderName(existingName);
      if (isPlaceholder && (combinedNames || extracted.fullName)) {
        patch.displayName = combinedNames || extracted.fullName;
      }
      if (!profile.firstName && firstName) patch.firstName = firstName;
      if (!profile.lastName && lastName) patch.lastName = lastName;
      if (Object.keys(patch).length > 0 && typeof updateUserProfile === 'function') {
        await updateUserProfile(user.uid, patch).catch((err) => {
          logger.warn('Apple returning-profile non-destructive backfill skipped', { uid: user.uid, error: err?.message });
        });
      }
    }

    const isProfileDone = Boolean(profile && profile.isProfileComplete === true && !profileCreated);
    if (isProfileDone) {
      clearOnboardingRequired();
    }

    if (profileCreated) {
      const greetingName = combinedNames || extracted.fullName || (!extracted.isPrivateRelay ? user.email?.split('@')[0] : '') || '';
      this._sendWelcomeNotification(user.uid, greetingName);
    }

    const resolvedDisplayName =
      profile?.displayName ||
      combinedNames ||
      extracted.fullName ||
      user.displayName ||
      (!extracted.isPrivateRelay && user.email ? user.email.split('@')[0] : '') ||
      `user ${String(user.uid).slice(0, 6)}`;

    return {
      success: true,
      user: {
        uid: user.uid,
        userId: user.uid,
        email: user.email || extracted.email || '',
        isPrivateRelayEmail: extracted.isPrivateRelay,
        emailVerified: Boolean(user.emailVerified),
        displayName: resolvedDisplayName,
        firstName: profile?.firstName || firstName || '',
        lastName: profile?.lastName || lastName || '',
        photoURL: profile?.photoURL || user.photoURL || null,
        isNewUser: isAccountNew,
        hasExistingProfile: Boolean(profile && !profileCreated),
        requiresProfileCompletion: !isProfileDone,
        authProvider: profile?.authProvider || 'apple',
        providerData: user.providerData || [],
        coins: profile?.coins,
        level: profile?.level,
        isProfileComplete: isProfileDone,
        username: profile?.username,
      },
      isNewUser: isAccountNew,
      hasExistingProfile: Boolean(profile && !profileCreated),
    };
  }

  async signInWithApple(options = {}) {
    this.appleRedirectError = null;
    try {
      let firebaseAuthMod = this._firebaseAuthMod;
      if (!(this.initialized && this.auth && firebaseAuthMod?.OAuthProvider && firebaseAuthMod?.signInWithPopup)) {
        const [, importedAuth] = await Promise.all([
          this.initialize(),
          import('firebase/auth'),
        ]);
        firebaseAuthMod = importedAuth;
        this._firebaseAuthMod = importedAuth;
      }

      const {
        OAuthProvider,
        signInWithPopup,
        signInWithRedirect,
        getAdditionalUserInfo,
        updateProfile,
      } = firebaseAuthMod;

      const provider = this._buildAppleProvider(OAuthProvider, options);
      const isInIframe = this._isInIframe();

      let result;
      try {
        result = await signInWithPopup(this.auth, provider);
      } catch (popupError) {
        logger.warn('Apple signInWithPopup error:', popupError?.code || popupError?.message);
        const redirectFallbackCodes = new Set([
          'auth/popup-blocked',
          'auth/operation-not-supported-in-this-environment',
          'auth/web-storage-unsupported',
          'auth/internal-error',
        ]);
        if (!isInIframe && redirectFallbackCodes.has(popupError?.code)) {
          try {
            markAppleRedirectPending({
              flow: options?.flow || 'login',
              step1Data: options?.step1Data || null,
            });
            await signInWithRedirect(this.auth, provider);
            return { success: true, redirecting: true };
          } catch (redirectError) {
            clearAppleRedirectPending();
            throw redirectError;
          }
        }
        throw popupError;
      }

      const user = result.user;
      const additionalInfo = getAdditionalUserInfo(result);
      return await this._finalizeAppleAuthUser(user, additionalInfo, {
        updateProfile,
        step1Data: options?.step1Data || null,
      });
    } catch (error) {
      logger.error('❌ Apple authentication failed:', { code: error?.code || null });
      if (error?.code === 'auth/account-exists-with-different-credential') {
        throw await this._buildProviderCollisionError(error, 'apple.com');
      }
      throw this.formatAuthError(error, { provider: 'apple.com' });
    }
  }

  async linkAppleAccount(options = {}) {
    this.appleRedirectError = null;
    try {
      let firebaseAuthMod = this._firebaseAuthMod;
      if (!(this.initialized && this.auth && firebaseAuthMod?.OAuthProvider && firebaseAuthMod?.linkWithPopup)) {
        const [, importedAuth] = await Promise.all([
          this.initialize(),
          import('firebase/auth'),
        ]);
        firebaseAuthMod = importedAuth;
        this._firebaseAuthMod = importedAuth;
      }

      const currentUser = this.auth?.currentUser;
      if (!currentUser) {
        throw new AuthError('auth/not-authenticated', 'Please sign in before connecting your Apple account.');
      }

      const alreadyLinked = (currentUser.providerData || []).some((p) => p.providerId === 'apple.com');
      if (alreadyLinked) {
        throw new AuthError('auth/provider-already-linked', 'An Apple account is already connected to this Arvdoul profile.');
      }

      const {
        OAuthProvider,
        linkWithPopup,
        linkWithRedirect,
        getAdditionalUserInfo,
        updateProfile,
      } = firebaseAuthMod;

      const provider = this._buildAppleProvider(OAuthProvider, options);
      const isInIframe = this._isInIframe();

      let linkResult;
      try {
        linkResult = await linkWithPopup(currentUser, provider);
      } catch (popupError) {
        const redirectFallbackCodes = new Set([
          'auth/popup-blocked',
          'auth/operation-not-supported-in-this-environment',
          'auth/web-storage-unsupported',
        ]);
        if (!isInIframe && redirectFallbackCodes.has(popupError?.code) && typeof linkWithRedirect === 'function') {
          try {
            markAppleRedirectPending({ flow: 'link' });
            await linkWithRedirect(currentUser, provider);
            return { success: true, redirecting: true };
          } catch (redirectError) {
            clearAppleRedirectPending();
            throw redirectError;
          }
        }
        throw popupError;
      }

      const linkedUser = linkResult?.user || currentUser;
      const additionalInfo = getAdditionalUserInfo(linkResult);
      // Capture Apple name ONLY if the user currently has no Auth displayName.
      await this._syncFirstAuthAppleDisplayName(linkedUser, additionalInfo, { updateProfile });
      await linkedUser.reload?.().catch(logIgnored('src/services/authService.js:linkAppleReload'));
      await linkedUser.getIdToken?.(true).catch(logIgnored('src/services/authService.js:linkAppleToken'));

      return {
        success: true,
        linkedProvider: 'apple.com',
        providers: this.getLinkedProviders(),
      };
    } catch (error) {
      logger.error('❌ Linking Apple account failed:', { code: error?.code || null });
      if (error?.code === 'auth/account-exists-with-different-credential') {
        throw await this._buildProviderCollisionError(error, 'apple.com');
      }
      throw this.formatAuthError(error, { provider: 'apple.com' });
    }
  }

  async reauthenticateForLinking({ providerId, password } = {}) {
    try {
      let firebaseAuthMod = this._firebaseAuthMod;
      if (!(this.initialized && this.auth && firebaseAuthMod?.reauthenticateWithPopup)) {
        const [, importedAuth] = await Promise.all([
          this.initialize(),
          import('firebase/auth'),
        ]);
        firebaseAuthMod = importedAuth;
        this._firebaseAuthMod = importedAuth;
      }

      const currentUser = this.auth?.currentUser;
      if (!currentUser) {
        throw new AuthError('auth/not-authenticated', 'You must be signed in to verify your session.');
      }

      const {
        GoogleAuthProvider,
        OAuthProvider,
        EmailAuthProvider,
        reauthenticateWithPopup,
        reauthenticateWithCredential,
      } = firebaseAuthMod;

      const linkedIds = (currentUser.providerData || []).map((p) => p.providerId);
      const targetProvider = providerId || (linkedIds.includes('google.com')
        ? 'google.com'
        : linkedIds.includes('password')
          ? 'password'
          : linkedIds[0]);

      if (targetProvider === 'password') {
        if (!password || !currentUser.email) {
          throw new AuthError('auth/wrong-password', 'Enter your current password to confirm your identity.');
        }
        const credential = EmailAuthProvider.credential(currentUser.email, password);
        await reauthenticateWithCredential(currentUser, credential);
      } else if (targetProvider === 'google.com') {
        const gProvider = new GoogleAuthProvider();
        gProvider.setCustomParameters({ prompt: 'select_account' });
        await reauthenticateWithPopup(currentUser, gProvider);
      } else if (targetProvider === 'apple.com') {
        const aProvider = this._buildAppleProvider(OAuthProvider);
        await reauthenticateWithPopup(currentUser, aProvider);
      } else {
        throw new AuthError(
          'auth/requires-recent-login',
          'For your security, sign out and sign back in, then connect your Apple account.',
        );
      }

      await currentUser.getIdToken?.(true).catch(logIgnored('src/services/authService.js:reauthToken'));
      return { success: true };
    } catch (error) {
      logger.error('❌ Re-authentication failed:', { code: error?.code || null });
      throw this.formatAuthError(error);
    }
  }

  async unlinkAuthProvider(providerId) {
    try {
      await this.initialize();
      const currentUser = this.auth?.currentUser;
      if (!currentUser) {
        throw new AuthError('auth/not-authenticated', 'You must be signed in to manage connected methods.');
      }
      const providers = currentUser.providerData || [];
      if (!providers.some((p) => p.providerId === providerId)) {
        return { success: true, providers: this.getLinkedProviders() };
      }
      if (providers.length <= 1) {
        throw new AuthError(
          'auth/cannot-unlink-only-provider',
          'You must keep at least one active sign-in method so you are never locked out of your account.',
        );
      }
      const { unlink } = await import('firebase/auth');
      await unlink(currentUser, providerId);
      await currentUser.reload?.().catch(logIgnored('src/services/authService.js:unlinkReload'));
      return {
        success: true,
        unlinkedProvider: providerId,
        providers: this.getLinkedProviders(),
      };
    } catch (error) {
      logger.error('❌ Unlink provider failed:', { code: error?.code || null, providerId });
      throw this.formatAuthError(error, { provider: providerId });
    }
  }

  getLinkedProviders() {
    const currentUser = this.auth?.currentUser;
    if (!currentUser || !Array.isArray(currentUser.providerData)) return [];
    return currentUser.providerData.map((p) => ({
      providerId: p.providerId,
      email: p.email || null,
      phoneNumber: p.phoneNumber || null,
      displayName: p.displayName || null,
      isPrivateRelay: isPrivateRelayEmail(p.email),
    }));
  }

  /**
   * Native iOS Sign in with Apple preparation helper:
   * Generates a cryptographically random rawNonce and its SHA-256 hex digest
   * for ASAuthorizationAppleIDRequest.nonce, ready for future native iOS builds.
   */
  async prepareAppleNativeNonce() {
    const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
    if (!cryptoObj?.getRandomValues || !cryptoObj?.subtle) {
      throw new AuthError('auth/operation-not-supported-in-this-environment', 'WebCrypto is required for native Apple nonce validation.');
    }
    const charset = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-._';
    const randomBytes = new Uint8Array(32);
    cryptoObj.getRandomValues(randomBytes);
    let rawNonce = '';
    for (let i = 0; i < randomBytes.length; i++) {
      rawNonce += charset[randomBytes[i] % charset.length];
    }
    const encoded = new TextEncoder().encode(rawNonce);
    const digest = await cryptoObj.subtle.digest('SHA-256', encoded);
    const hashedNonce = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return { rawNonce, hashedNonce };
  }

  /**
   * Native iOS credential exchange abstraction:
   * Exchanges an Apple identityToken + rawNonce (from ASAuthorizationAppleIDCredential)
   * with Firebase Authentication via OAuthProvider('apple.com').credential({ idToken, rawNonce }).
   */
  async signInWithAppleNativeCredential({ identityToken, rawNonce, fullName = null, step1Data = null } = {}) {
    if (!identityToken || !rawNonce) {
      throw new AuthError('auth/invalid-credential', 'Missing Apple identity token or nonce.');
    }
    try {
      await this.initialize();
      const {
        OAuthProvider,
        signInWithCredential,
        getAdditionalUserInfo,
        updateProfile,
      } = await import('firebase/auth');

      const appleProvider = new OAuthProvider('apple.com');
      const credential = appleProvider.credential({
        idToken: identityToken,
        rawNonce,
      });
      const result = await signInWithCredential(this.auth, credential);
      const additionalInfo = getAdditionalUserInfo(result);
      return await this._finalizeAppleAuthUser(result.user, additionalInfo, {
        updateProfile,
        providedName: fullName,
        step1Data,
      });
    } catch (error) {
      logger.error('❌ Native Apple credential exchange failed:', { code: error?.code || null });
      if (error?.code === 'auth/account-exists-with-different-credential') {
        throw await this._buildProviderCollisionError(error, 'apple.com');
      }
      throw this.formatAuthError(error, { provider: 'apple.com' });
    }
  }

  async signOut() {
    try {
      await this.initialize();
      const { signOut } = await import('firebase/auth');
      const uid = this.auth?.currentUser?.uid || null;
      await signOut(this.auth);
      clearGoogleRedirectPending();
      clearAppleRedirectPending();
      this.googleRedirectError = null;
      this.appleRedirectError = null;
      this.verificationStates.clear();
      this.recaptchaVerifiers.clear();
      auditLogger.log('auth.logout', { userId: uid, correlationId: getCorrelationId() || null });
      return { success: true };
    } catch (error) {
      logger.error('Sign out failed', { error: error.message });
      throw error;
    }
  }

  formatPhoneAuthError(error) {
    const errorCode = error.code || 'auth/phone-verification-failed';
    let errorMessage = error.message || 'Phone verification failed';
    const isIframe = typeof window !== 'undefined' && window.self !== window.top;
    const map = {
      'auth/invalid-phone-number': 'Invalid phone number format. Please use international format (e.g. +1234567890).',
      'auth/missing-phone-number': 'Phone number is required.',
      'auth/quota-exceeded': 'SMS quota reached. Please sign in with Email or Google.',
      'auth/captcha-check-failed': isIframe
        ? 'Security check failed in preview iframe. Open in a new tab or sign in with Email / Google.'
        : 'Security check failed. Please try again or sign in with Email / Google.',
      'auth/invalid-verification-code': 'Invalid verification code. Please check the digits and try again.',
      'auth/invalid-verification-id': 'Session expired. Please request a fresh code.',
      'auth/code-expired': 'Verification code expired. Please request a fresh code.',
      'auth/too-many-requests': 'Too many attempts. Please wait a moment before trying again.',
      'auth/credential-already-in-use': 'This phone number is already linked to another account.',
      'auth/account-exists-with-different-credential': 'An account already exists with this phone number.',
      'auth/requires-recent-login': 'Session expired. Please sign in again.',
      'auth/app-not-authorized': 'Phone authentication is not authorized for this domain. Please use Email or Google sign-in.',
      'auth/app-not-installed': 'Firebase app is not configured properly.',
      'auth/network-request-failed': 'Network error. Please check your internet connection.',
      'auth/invalid-app-credential': isIframe
        ? 'App verification restricted in iframe. Please open the app in a new tab or sign in with Email / Google.'
        : 'Security verification failed. Please try again or sign in with Email / Google.',
      'auth/internal-error': isIframe
        ? 'SMS service restricted in preview environment. Please open in a new tab or sign in with Email / Google.'
        : 'Phone verification service error. Please check the phone number or try Email / Google sign-in.',
      'auth/unauthorized-domain': 'This domain is not authorized in Firebase for phone sign-in. Please use Email or Google.',
      'auth/argument-error': 'Invalid verification request. Please try again.',
      'auth/missing-verification-id': 'Verification session missing. Please request a new code.',
      'auth/recaptcha-failed': isIframe
        ? 'reCAPTCHA check failed in preview. Open in a new tab or use Email / Google sign-in.'
        : 'reCAPTCHA check failed. Please try again or use Email / Google sign-in.'
    };
    errorMessage = map[errorCode] || errorMessage;
    return new AuthError(errorCode, errorMessage, error);
  }

  formatAuthError(error, context = {}) {
    if (error instanceof AuthError) return error;
    const errorCode = error?.code || 'auth/unknown-error';
    const isApple = context?.provider === 'apple.com' || error?.provider === 'apple.com';
    const providerLabel = isApple ? 'Apple' : 'Google';
    let errorMessage = error?.message || 'Authentication failed';
    const map = {
      'auth/email-already-in-use': 'This email is already registered. Please sign in instead.',
      'auth/invalid-email': 'Invalid email address format.',
      'auth/weak-password': 'Password is too weak. Please use at least 8 characters.',
      'auth/user-not-found': 'Invalid email or password. Please check your credentials.',
      'auth/wrong-password': 'Invalid email or password. Please check your credentials.',
      'auth/invalid-credential': isApple
        ? 'Apple could not verify this sign-in session. Please try Sign in with Apple again.'
        : 'Invalid email or password. Please check your credentials.',
      'auth/internal-error': typeof window !== 'undefined' && window.self !== window.top
        ? `${providerLabel} sign-in cannot complete inside this embedded preview. Open Arvdoul in a top-level browser tab and retry.`
        : `${providerLabel} sign-in could not complete. This is not an operating-system permission request; check the OAuth provider configuration, authorized domain, browser storage and network, then retry.`,
      'auth/user-disabled': 'This account has been disabled.',
      'auth/too-many-requests': 'Too many attempts. Please try again later.',
      'auth/operation-not-allowed': isApple
        ? 'Sign in with Apple is not enabled in Firebase Authentication yet. Enable the Apple provider in Firebase Console.'
        : 'This sign-in provider is not enabled in Firebase Authentication. Enable the selected provider under Sign-in method.',
      'auth/operation-not-supported-in-this-environment': `This browser cannot complete the ${providerLabel} sign-in popup. Open Arvdoul in Chrome or another supported browser and retry.`,
      'auth/web-storage-unsupported': `This browser blocks the storage required for ${providerLabel} sign-in. Open Arvdoul in Chrome or another supported browser.`,
      'auth/requires-recent-login': 'Please re-authenticate to confirm your identity before linking or modifying sign-in methods.',
      'auth/network-request-failed': 'Network error. Check your connection.',
      'auth/expired-action-code': 'Reset link has expired. Please request a new one.',
      'auth/invalid-action-code': 'Invalid reset link. Please request a new one.',
      'auth/user-mismatch': 'This reset link is for a different account.',
      'auth/argument-error': 'Invalid request parameters. Please try again.',
      'auth/popup-closed-by-user': isApple ? 'Apple sign-in was cancelled.' : 'Sign-in popup was closed before completion. Please try again.',
      'auth/cancelled-popup-request': isApple ? 'Apple sign-in was cancelled.' : 'Sign-in cancelled. Please try again.',
      'auth/popup-blocked': typeof window !== 'undefined' && window.self !== window.top
        ? 'Pop-up blocked by browser or preview iframe. Open in a new tab or use Email / Phone.'
        : 'Pop-up blocked by browser. Please allow pop-ups for this site.',
      'auth/redirect-result-missing': isApple
        ? 'Apple sign-in could not finish returning to Arvdoul. Allow pop-ups or open Arvdoul in a standalone browser tab and try again.'
        : 'Google sign-in could not finish returning to Arvdoul. Allow pop-ups or open Arvdoul in a standalone browser tab and try again.',
      'auth/unauthorized-domain': `This domain${typeof window !== 'undefined' && window.location?.hostname ? ` (${window.location.hostname})` : ''} is not authorized for ${providerLabel} OAuth. Add it in Firebase Authentication > Settings > Authorized domains.`,
      'auth/account-exists-with-different-credential': 'An account already exists with this email using a different sign-in method. Sign in with your existing method first, then connect Apple in Settings.',
      'auth/credential-already-in-use': 'This Apple account is already linked to a different Arvdoul profile.',
      'auth/provider-already-linked': 'This Apple account is already connected to your Arvdoul profile.',
      'auth/cannot-unlink-only-provider': 'You must keep at least one active sign-in method on your account.',
      'permission-denied': 'Missing permissions while setting up your account. Please refresh and sign in again.'
    };
    errorMessage = map[errorCode] || errorMessage;
    return new AuthError(errorCode, errorMessage, error);
  }

  getCurrentUser() {
    return this.auth?.currentUser;
  }

  isAuthenticated() {
    return !!this.auth?.currentUser;
  }

  /**
   * Update the Firebase Auth profile (displayName/photoURL) for the signed-in
   * user. Canonical wrapper so screens never import firebase/auth directly.
   */
  async updateAuthProfile({ displayName, photoURL }) {
    const current = this.auth?.currentUser || (await this.initialize())?.currentUser;
    if (!current) return false;
    const { updateProfile } = await import('firebase/auth');
    await updateProfile(current, { displayName, photoURL });
    return true;
  }

  /**
   * Apply an email action code (e.g. verifyEmail from an emailed link) and
   * reload the current user if signed in.
   */
  async applyEmailActionCode(oobCode) {
    await this.initialize();
    const { applyActionCode } = await import('firebase/auth');
    await applyActionCode(this.auth, oobCode);
    const current = this.auth?.currentUser;
    if (current?.reload) await current.reload();
    // Rules read `email_verified` from the ID token, not from the local user
    // record. Refresh it before the caller tries to create the profile.
    if (current?.emailVerified) {
      await current.getIdToken(true).catch(logIgnored('src/services/authService.js:applyEmailActionCode'));
    }
    return true;
  }

  /** Delete the currently signed-in Firebase Auth user (signup cancellation). */
  async deleteCurrentUser() {
    const current = this.auth?.currentUser || (await this.initialize())?.currentUser;
    if (!current) return false;
    const { deleteUser } = await import('firebase/auth');
    await deleteUser(current);
    return true;
  }

  async getAuthToken() {
    if (!this.auth?.currentUser) return null;
    try {
      const { getIdToken } = await import('firebase/auth');
      return await getIdToken(this.auth.currentUser);
    } catch (error) {
      logger.error('Failed to get auth token:', error);
      return null;
    }
  }
}

// Singleton
let authServiceInstance = null;
function getAuthService() {
  if (!authServiceInstance) {
    authServiceInstance = new ProductionAuthService();
  }
  return authServiceInstance;
}

// Named exports - only email, phone, Google, and MFA.
// Every security-sensitive flow is audited (AuditLogger) and tagged with a
// correlationId (Logger) per the Engineering Constitution. PII (email, phone)
// is never written to logs - only a stable non-reversible identifier hash.
function _piiHash(value) {
  // Non-reversible 128-bit FNV-1a double hash - no raw PII in logs, no deps.
  if (!value) return null;
  const str = String(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    h1 ^= str.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= str.charCodeAt(i) + 0x9e3779b9;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

function _newCorrelationId(action) {
  const id = `${action}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  setCorrelationId(id);
  return id;
}

export async function signInWithEmailPassword(email, password, options = {}) {
  const correlationId = _newCorrelationId('login');
  try {
    const service = getAuthService();
    const result = await service.signInWithEmailPassword(email, password, options);
    auditLogger.log('auth.login', { correlationId, meta: { userId: result?.user?.uid || null, method: 'email' } });
    return result;
  } catch (err) {
    auditLogger.log('auth.login_failed', { correlationId, meta: { identifierHash: _piiHash(email), method: 'email', code: err?.code || null } });
    throw err;
  }
}

export async function prewarmGoogleAuth() {
  const service = getAuthService();
  return await service.prewarmGoogleAuth();
}

export async function signInWithGoogle(options = {}) {
  const correlationId = _newCorrelationId('login_google');
  try {
    const service = getAuthService();
    const result = await service.signInWithGoogle(options);
    auditLogger.log('auth.login', { correlationId, meta: { userId: result?.user?.uid || null, method: 'google' } });
    return result;
  } catch (err) {
    auditLogger.log('auth.login_failed', { correlationId, meta: { method: 'google', code: err?.code || null } });
    throw err;
  }
}

export async function prewarmAppleAuth() {
  const service = getAuthService();
  return await service.prewarmAppleAuth();
}

export async function signInWithApple(options = {}) {
  const correlationId = _newCorrelationId('login_apple');
  try {
    const service = getAuthService();
    const result = await service.signInWithApple(options);
    auditLogger.log('auth.login', { correlationId, meta: { userId: result?.user?.uid || null, method: 'apple' } });
    return result;
  } catch (err) {
    auditLogger.log('auth.login_failed', { correlationId, meta: { method: 'apple', code: err?.code || null } });
    throw err;
  }
}

export async function linkAppleAccount(options = {}) {
  const correlationId = _newCorrelationId('link_apple');
  try {
    const service = getAuthService();
    const result = await service.linkAppleAccount(options);
    auditLogger.log('auth.provider_linked', { correlationId, meta: { method: 'apple' } });
    return result;
  } catch (err) {
    auditLogger.log('auth.provider_link_failed', { correlationId, meta: { method: 'apple', code: err?.code || null } });
    throw err;
  }
}

export async function reauthenticateForLinking(options = {}) {
  const correlationId = _newCorrelationId('reauth_link');
  try {
    const service = getAuthService();
    const result = await service.reauthenticateForLinking(options);
    auditLogger.log('auth.reauthenticated', { correlationId, meta: { method: options?.providerId || 'auto' } });
    return result;
  } catch (err) {
    auditLogger.log('auth.reauth_failed', { correlationId, meta: { method: options?.providerId || 'auto', code: err?.code || null } });
    throw err;
  }
}

export async function unlinkAuthProvider(providerId) {
  const correlationId = _newCorrelationId('unlink_provider');
  try {
    const service = getAuthService();
    const result = await service.unlinkAuthProvider(providerId);
    auditLogger.log('auth.provider_unlinked', { correlationId, meta: { method: providerId } });
    return result;
  } catch (err) {
    auditLogger.log('auth.provider_unlink_failed', { correlationId, meta: { method: providerId, code: err?.code || null } });
    throw err;
  }
}

export function getLinkedProviders() {
  const service = getAuthService();
  return service.getLinkedProviders();
}

export async function prepareAppleNativeNonce() {
  const service = getAuthService();
  return await service.prepareAppleNativeNonce();
}

export async function signInWithAppleNativeCredential(payload) {
  const correlationId = _newCorrelationId('login_apple_native');
  try {
    const service = getAuthService();
    const result = await service.signInWithAppleNativeCredential(payload);
    auditLogger.log('auth.login', { correlationId, meta: { userId: result?.user?.uid || null, method: 'apple_native' } });
    return result;
  } catch (err) {
    auditLogger.log('auth.login_failed', { correlationId, meta: { method: 'apple_native', code: err?.code || null } });
    throw err;
  }
}

export async function sendPhoneVerificationCode(phoneNumber, recaptchaVerifier = null) {
  const correlationId = _newCorrelationId('phone_verify_request');
  try {
    const service = getAuthService();
    const result = await service.sendPhoneVerificationCode(phoneNumber, recaptchaVerifier);
    auditLogger.log('auth.phone_code_sent', { correlationId, meta: { phoneHash: _piiHash(phoneNumber) } });
    return result;
  } catch (err) {
    auditLogger.log('auth.phone_code_failed', { correlationId, meta: { phoneHash: _piiHash(phoneNumber), code: err?.code || null } });
    throw err;
  }
}

export async function verifyPhoneOTP(verificationId, otp) {
  const correlationId = _newCorrelationId('phone_verify');
  try {
    const service = getAuthService();
    const result = await service.verifyPhoneOTP(verificationId, otp);
    auditLogger.log('auth.phone_verified', { correlationId, meta: { userId: result?.user?.uid || null } });
    return result;
  } catch (err) {
    auditLogger.log('auth.phone_verify_failed', { correlationId, meta: { code: err?.code || null } });
    throw err;
  }
}

export async function createRecaptchaVerifier(containerId, options = {}) {
  const service = getAuthService();
  return await service.createRecaptchaVerifier(containerId, options);
}

export function cleanupRecaptchaVerifier(containerId = 'signup-recaptcha-container') {
  const service = getAuthService();
  service.cleanupRecaptchaVerifier(containerId);
}

export async function checkEmailVerification(userId) {
  const service = getAuthService();
  return await service.checkEmailVerification(userId);
}

export async function resendEmailVerification(userId) {
  const service = getAuthService();
  return await service.resendEmailVerification(userId);
}

export async function sendPasswordResetEmail(email) {
  const correlationId = _newCorrelationId('password_reset_request');
  try {
    const service = getAuthService();
    const result = await service.sendPasswordResetEmail(email);
    auditLogger.log('auth.password_reset_requested', { correlationId, meta: { identifierHash: _piiHash(email) } });
    return result;
  } catch (err) {
    auditLogger.log('auth.password_reset_failed', { correlationId, meta: { code: err?.code || null } });
    throw err;
  }
}

export async function confirmPasswordReset(actionCode, newPassword) {
  const correlationId = _newCorrelationId('password_change');
  try {
    const service = getAuthService();
    const result = await service.confirmPasswordReset(actionCode, newPassword);
    auditLogger.log('auth.password_changed', { correlationId });
    return result;
  } catch (err) {
    auditLogger.log('auth.password_change_failed', { correlationId, meta: { code: err?.code || null } });
    throw err;
  }
}

// MFA exports
export async function enrollMFA() {
  const correlationId = _newCorrelationId('mfa_enroll');
  const service = getAuthService();
  const result = await service.enrollMFA();
  auditLogger.log('auth.mfa_enrolled', { correlationId });
  return result;
}

export async function finalizeMFAEnrollment(verificationCode, session) {
  const correlationId = _newCorrelationId('mfa_finalize');
  const service = getAuthService();
  const result = await service.finalizeMFAEnrollment(verificationCode, session);
  auditLogger.log('auth.mfa_finalized', { correlationId });
  return result;
}

export async function disableMFA(enrolledFactors) {
  const correlationId = _newCorrelationId('mfa_disable');
  const service = getAuthService();
  const result = await service.disableMFA(enrolledFactors);
  auditLogger.log('auth.mfa_disabled', { correlationId });
  return result;
}

export async function signInWithEmailPasswordAndMFA(email, password) {
  const correlationId = _newCorrelationId('login_mfa');
  const service = getAuthService();
  const result = await service.signInWithEmailPasswordAndMFA(email, password);
  auditLogger.log('auth.login', { correlationId, meta: { method: 'email+mfa', userId: result?.user?.uid || null } });
  return result;
}

export async function verifyMFAAndSignIn(resolver, verificationCode, selectedIndex) {
  const correlationId = _newCorrelationId('login_mfa_verify');
  const service = getAuthService();
  const result = await service.verifyMFAAndSignIn(resolver, verificationCode, selectedIndex);
  auditLogger.log('auth.login', { correlationId, meta: { method: 'mfa', userId: result?.user?.uid || null } });
  return result;
}

// Backward-compatible MFA REALs
export async function enableMFA() {
  const service = getAuthService();
  return await service.enableMFA();
}

export async function verifyMFA() {
  const service = getAuthService();
  return await service.verifyMFA();
}

export async function createUserWithEmailPassword(email, password, profileData = {}) {
  const correlationId = _newCorrelationId('signup');
  try {
    const service = getAuthService();
    const result = await service.createUserWithEmailPassword(email, password, profileData);
    auditLogger.log('auth.signup', { correlationId, meta: { userId: result?.user?.uid || null, method: 'email' } });
    return result;
  } catch (err) {
    auditLogger.log('auth.signup_failed', { correlationId, meta: { identifierHash: _piiHash(email), method: 'email', code: err?.code || null } });
    throw err;
  }
}

export async function signOut() {
  const correlationId = _newCorrelationId('logout');
  try {
    const service = getAuthService();
    const result = await service.signOut();
    auditLogger.log('auth.logout', { correlationId });
    return result;
  } catch (err) {
    auditLogger.log('auth.logout_failed', { correlationId, error: err?.message || null });
    throw err;
  }
}

export function getCurrentUser() {
  const service = getAuthService();
  return service.getCurrentUser();
}

export function isAuthenticated() {
  const service = getAuthService();
  return service.isAuthenticated();
}

export async function getAuthToken() {
  const service = getAuthService();
  return await service.getAuthToken();
}

export { getAuthService, ProductionAuthService };
export default getAuthService;