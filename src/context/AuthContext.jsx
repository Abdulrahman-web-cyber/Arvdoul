import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/context/AuthContext.jsx

import { logger } from '../utils/Logger.js';
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { AuthContext, useAuth, useOptionalAuth } from './AuthContextValue.js';
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useAppStore } from "../store/appStore";
import { useProfileStore, patchCachedProfile } from "../store/profileStore";
import { useAnalyticsStore } from "../store/analyticsStore";
import { getLevelInfo } from "../shared/levelConfig.cjs";
import {
  computeProfileComplete,
  needsOnboarding as computeNeedsOnboarding,
  markOnboardingRequired,
  clearOnboardingRequired,
  getOnboardingSession,
  isReturningAuthUser,
} from "../utils/profileCompletion.js";
import { getSafeAvatarUrl } from "../utils/avatarUtils.js";
import { cacheManager } from "../utils/CacheManager.js";
import { purgeDeviceLocalContent } from "../utils/localContentCache.js";
import { readWarmProfile, writeWarmProfile } from "../utils/localContentCache.js";
import { PRIVATE_PROFILE_FIELDS } from "../config/profileContracts.js";
import { IDENTITY_INFO_FIELDS, isPlaceholderName as isPlaceholderProfileName } from "../services/profileReadModel.js";
import { useUserSettings } from "../hooks/useUserSettings.js";
import { useMessagingStore } from "../store/messagingStore";
import { useSearchStore } from "../store/searchStore";
import { useVideoStore } from "../store/videoStore";
import { purgeQueueForOwner } from "../offline/syncEngine.js";
import { countersManager } from "../utils/CountersManager.js";
import { settingsService } from "../services/settingsService.js";
import { purgeMessageDraftsForOwner } from "../config/messagingContracts.js";
import { clearDevLoadDiagnostics, markAppMilestone, startLoadSpan } from "../utils/devLoadDiagnostics.js";
import { raceWithTimeout } from "../utils/raceWithTimeout.js";
import { setAccountRestriction, clearAccountRestriction } from "../utils/accountRestriction.js";

const _attemptedDailyLogin = new Set();
const _attemptedDeviceReg = new Set();

// Kick off core auth & user service imports as soon as AuthContext evaluates
// rather than stalling behind post-mount React effect waterfalls.
const _eagerAuthModulePromise = import('../services/authService.js');
const _eagerUserModulePromise = import('../services/userService.js');
const _eagerFirebaseAuthPromise = import('firebase/auth');

function hydrateAndPreserveProfileCounts(incomingProfile, uid, storeSnapshot = null) {
  if (!incomingProfile || typeof incomingProfile !== 'object') return incomingProfile;
  const next = { ...incomingProfile, id: incomingProfile.id || uid, uid: incomingProfile.uid || uid };
  try {
    countersManager.hydrateFromCache({
      items: [next],
      collection: 'users',
      fields: ['followerCount', 'followingCount'],
      scope: 'top',
    });
  } catch (err) {
    logIgnored('src/context/AuthContext.jsx:hydrateAndPreserveProfileCounts')(err);
  }
  const existingProfile =
    storeSnapshot?.profile && (storeSnapshot.profile.uid === uid || storeSnapshot.profile.id === uid)
      ? storeSnapshot.profile
      : null;
  if (existingProfile) {
    for (const key of ['followerCount', 'followingCount', 'friendCount', 'postCount', 'postsCount', 'likesReceived', 'postsLikesCount']) {
      const prevNum = Number(existingProfile[key]);
      const nextNum = Number(next[key]);
      if (Number.isFinite(prevNum) && prevNum > 0 && (!Number.isFinite(nextNum) || nextNum === 0)) {
        next[key] = existingProfile[key];
      }
    }
  }
  if (storeSnapshot && (existingProfile || storeSnapshot.isOwner)) {
    if (typeof storeSnapshot.postsCount === 'number' && Number.isFinite(storeSnapshot.postsCount)) {
      const curPost = Number(next.postCount);
      if (!Number.isFinite(curPost) || storeSnapshot.postsCount > curPost) {
        next.postCount = storeSnapshot.postsCount;
      }
    }
    if (typeof storeSnapshot.postsLikesCount === 'number' && Number.isFinite(storeSnapshot.postsLikesCount)) {
      const curLikes = Number(next.likesReceived);
      if (!Number.isFinite(curLikes) || storeSnapshot.postsLikesCount > curLikes) {
        next.likesReceived = storeSnapshot.postsLikesCount;
      }
    }
    if (typeof storeSnapshot.friendCount === 'number' && Number.isFinite(storeSnapshot.friendCount) && storeSnapshot.friendCount > 0) {
      const curFriends = Number(next.friendCount);
      if (!Number.isFinite(curFriends) || curFriends === 0) {
        next.friendCount = storeSnapshot.friendCount;
      }
    }
  }
  return next;
}

function getOrCreateDeviceId() {
  try {
    const existing = localStorage.getItem('arvdoul_device_id');
    if (existing) return existing;
    const created = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem('arvdoul_device_id', created);
    return created;
  } catch {
    return `dev_${Date.now().toString(36)}`;
  }
}

function getDeviceLabel() {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'Arvdoul Web · iPhone';
  if (/iPad/i.test(ua)) return 'Arvdoul Web · iPad';
  if (/Android/i.test(ua)) return 'Arvdoul Web · Android';
  if (/Mac/i.test(ua)) return 'Arvdoul Web · Mac';
  if (/Win/i.test(ua)) return 'Arvdoul Web · Windows';
  return 'Arvdoul Web · Browser';
}

const AuthStorageManager = {
  clearAll() {
    const sessionItems = [
      'email_auth_data',
      'google_auth_data',
      'apple_auth_data',
      'phone_auth_data',
      'pending_profile_creation',
      'email_not_verified_user',
      'pending_redirect',
      'arvdoul_google_redirect_pending',
      'arvdoul_apple_redirect_pending',
      'last_auth_path',
      'auth_flow_state',
      'phone_verification_data',
      'signup_data',
      'signup_data_persist',
      'signup_step1'
    ];
    const localItems = [
      'auth_verification_attempts',
      'last_auth_method',
      'phone_verification_attempts',
      'signup_data',
      'signup_data_persist',
      'signup_step1'
    ];
    sessionItems.forEach(key => sessionStorage.removeItem(key));
    localItems.forEach(key => localStorage.removeItem(key));
    // Pending signup profiles are keyed per uid and hold name/DOB/gender.
    try {
      Object.keys(localStorage)
        .filter((key) => key.startsWith('pending_profile_'))
        .forEach((key) => localStorage.removeItem(key));
    } catch {
      logIgnored('src/context/AuthContext.jsx:95');
    }
    // Stored identity / cached balance must not outlive the session; the `user`
    // key is written by profile screens and would otherwise resolve to the
    // previous account on a shared browser.
    ['user', 'arvdoul_uid', 'uid', 'arvdoul_has_session'].forEach(key => localStorage.removeItem(key));
    logger.debug('auth storage cleared');
  },
  
  set(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify({
        data: value,
        timestamp: Date.now()
      }));
    } catch (error) {
      __log.warn('Storage set failed:', error);
    }
  },
  
  get(key) {
    try {
      const item = sessionStorage.getItem(key);
      if (!item) return null;
      const parsed = JSON.parse(item);
      if (Date.now() - parsed.timestamp > 24 * 60 * 60 * 1000) {
        this.remove(key);
        return null;
      }
      return parsed.data;
    } catch {
      return null;
    }
  },
  
  remove(key) {
    sessionStorage.removeItem(key);
  },
  
  setVerified(userId, method = 'email') {
    localStorage.setItem(`verified_${userId}`, JSON.stringify({
      verified: true,
      method,
      timestamp: Date.now()
    }));
  },
  
  isVerified(userId) {
    const item = localStorage.getItem(`verified_${userId}`);
    if (!item) return false;
    try {
      const data = JSON.parse(item);
      return data.verified === true;
    } catch {
      return false;
    }
  },
  
  setFlowState(state) {
    this.set('auth_flow_state', state);
  },
  
  getFlowState() {
    return this.get('auth_flow_state') || {};
  },
  
  clearFlowState() {
    this.remove('auth_flow_state');
  }
};

let lastToastTime = 0;
const debouncedToast = (message, type = 'error') => {
  const now = Date.now();
  if (now - lastToastTime > 3000) {
    lastToastTime = now;
    if (type === 'error') toast.error(message);
    else if (type === 'success') toast.success(message);
    else if (type === 'info') toast.info(message);
    else toast(message);
  }
};

const normalizeFirebaseError = (error) => {
  const code = error?.code || 'unknown';
  const commonMap = {
    'auth/email-already-in-use': 'This email is already registered. Please sign in instead.',
    'auth/invalid-email': 'Invalid email address format.',
    'auth/weak-password': 'Password is too weak. Use at least 8 characters with letters and numbers.',
    'auth/user-not-found': 'No account found with this email. Please sign up first.',
    'auth/wrong-password': 'Incorrect password. Please try again.',
    'auth/user-disabled': 'This account has been disabled. Contact support.',
    'auth/too-many-requests': 'Too many attempts. Please try again later.',
    'auth/network-request-failed': 'Network error. Check your connection.',
    'auth/expired-action-code': 'Reset link has expired. Request a new one.',
    'auth/invalid-action-code': 'Invalid reset link.',
    'auth/user-mismatch': 'This reset link is for a different account.',
    'auth/argument-error': 'Invalid reset link format.',
    'auth/popup-closed-by-user': 'Sign-in popup was closed. Please try again.',
    'auth/cancelled-popup-request': 'Sign-in cancelled. Please try again.',
    'auth/popup-blocked': 'Pop-up blocked by browser. Please allow pop-ups.',
    'auth/unauthorized-domain': 'This domain is not authorized for OAuth operations.',
    'auth/account-exists-with-different-credential': 'An account already exists with the same email but different sign-in method.',
    'auth/credential-already-in-use': 'This credential is already associated with a different user account.',
    'auth/invalid-phone-number': 'Invalid phone number format. Use international format: +1234567890',
    'auth/quota-exceeded': 'SMS quota exceeded. Please try again tomorrow.',
    'auth/captcha-check-failed': 'Security check failed. Please try again.',
    'auth/invalid-verification-code': 'Invalid verification code. Please check and try again.',
    'auth/invalid-verification-id': 'Session expired. Please request a new code.',
    'auth/code-expired': 'Verification code expired. Please request a new one.',
    'auth/requires-recent-login': 'Please sign in again to verify your identity.',
    'auth/provider-already-linked': 'This sign-in method is already connected to your account.',
    'auth/cannot-unlink-only-provider': 'You must keep at least one active sign-in method on your account.',
    'auth/app-not-authorized': 'Phone authentication not enabled. Contact support.',
    'auth/operation-not-allowed': 'This sign-in method is not enabled in Firebase Authentication yet.',
    'auth/recaptcha-failed': 'reCAPTCHA setup failed. Check your domain configuration.',
    'permission-denied': 'Missing permissions to complete account setup. Please try signing in again.'
  };
  return commonMap[code] || error?.message || 'Authentication failed. Please try again.';
};

const AuthState = {
  BOOTING: 'booting',
  AUTHENTICATED: 'authenticated',
  PROFILE_INCOMPLETE: 'profile_incomplete',
  BANNED: 'banned',
  SUSPENDED: 'suspended',
  UNAUTHENTICATED: 'unauthenticated',
  ERROR: 'error',
};

async function purgeDepartingAccountQueues(departingUid) {
  if (!departingUid) return;
  await Promise.allSettled([
    purgeQueueForOwner(departingUid),
    import('../services/monetizationService.js').then(({ purgeMonetizationQueueForOwner }) => purgeMonetizationQueueForOwner(departingUid)),
    import('../services/notificationsService.js').then(({ purgeNotificationQueueForOwner }) => purgeNotificationQueueForOwner(departingUid)),
    // The departing uid's device token must be revoked too: leaving it behind
    // delivered the old account's pushes to whoever signed in next on this device.
    import('../services/notificationsService.js').then(({ getNotificationsService }) => getNotificationsService().removePushToken(departingUid)),
    import('../services/videoService.js').then(({ purgeVideoQueueForOwner }) => purgeVideoQueueForOwner(departingUid)),
    import('../services/storyService.js').then(({ purgeStoryQueueForOwner }) => purgeStoryQueueForOwner(departingUid)),
    import('../services/feedService.js').then(({ feedService }) => feedService?.clearUserCache?.(departingUid)),
    import('../services/messagesService.js').then(({ purgeMessageQueueForOwner, getMessagingService }) => {
      purgeMessageQueueForOwner(departingUid);
      const msgSvc = getMessagingService?.();
      if (typeof msgSvc?.resetSession === 'function') {
        msgSvc.resetSession();
      } else {
        msgSvc?.clearCache?.();
      }
    }),
    Promise.resolve().then(() => purgeMessageDraftsForOwner(departingUid)),
    import('../utils/localContentCache.js').then(({ purgeCreatePostStorageForOwner, purgeVideoProjectsForOwner }) =>
      Promise.allSettled([
        purgeCreatePostStorageForOwner(departingUid),
        purgeVideoProjectsForOwner(departingUid),
      ])
    ),
    import('../services/vibeDraftService.js').then(({ purgeVibeDraftsForOwner }) => purgeVibeDraftsForOwner(departingUid)),
    import('../services/audioEditorService.js').then(({ purgeAudioProjectsForOwner }) => purgeAudioProjectsForOwner(departingUid)),
    import('../utils/chatThemes.js').then(({ purgeChatPrefsForOwner }) => purgeChatPrefsForOwner(departingUid)),
    import('../utils/mediaCache.js').then(({ clearMediaCache }) => clearMediaCache()),
    import('../services/supabaseMediaClient.js').then(({ purgeOfflineMediaQueueForOwner, clearMediaUrlCache }) => {
      clearMediaUrlCache();
      return purgeOfflineMediaQueueForOwner(departingUid);
    }),
  ]);
}

const syncUserWithAppStore = (user, userProfile, setCurrentUser) => {
  if (!user) {
    setCurrentUser(null);
    return null;
  }
  
  const isProfileComplete = computeProfileComplete(user, userProfile);
  
  const isPrivateRelayEmail = /@privaterelay\.appleid\.com$/i.test(String(user.email || ''));
  const emailUsernameCandidate = !isPrivateRelayEmail ? user.email?.split('@')[0]?.toLowerCase().replace(/[^a-z0-9_]/g, '') : '';
  const isDigitsOnly = (str) => /^\+?\d+$/.test(String(str || '').trim());
  const cleanDerivedUsername = (userProfile?.username && !userProfile.username.startsWith('user_') && !isDigitsOnly(userProfile.username))
    ? userProfile.username
    : (user.displayName && !isDigitsOnly(user.displayName) && !user.displayName.startsWith('+') && !/^User\s+\d{2,6}$/i.test(user.displayName)
        ? user.displayName.toLowerCase().replace(/[^a-z0-9_]/g, '')
        : (emailUsernameCandidate || (userProfile?.username && !isDigitsOnly(userProfile.username) ? userProfile.username : 'member')));

  // An unresolved identity stays the real uid prefix; the literal 'User' was a
  // fabricated name (N402). Falls back only when there is no profile/auth name
  // and no non-relay email local part to derive from.
  const uidLabel = `user ${String(user.uid || '').slice(0, 6)}`;
  const resolvedDisplayName = [
    userProfile?.displayName,
    user.displayName,
    !isPrivateRelayEmail ? user.email?.split('@')[0] : null,
  ].find((candidate) => candidate && !isPlaceholderProfileName(candidate)) || uidLabel;

  const userData = {
    uid: user.uid,
    email: user.email,
    isPrivateRelayEmail,
    emailVerified: user.emailVerified,
    displayName: resolvedDisplayName,
    username: cleanDerivedUsername,
    photoURL: getSafeAvatarUrl(
      userProfile?.photoURL || user.photoURL,
      resolvedDisplayName,
      user.uid
    ),
    phoneNumber: userProfile?.phoneNumber || user.phoneNumber,
    authProvider: userProfile?.authProvider || user.providerData?.[0]?.providerId || 'email',
    providerData: Array.isArray(user.providerData)
      ? user.providerData.map((p) => ({
          providerId: p.providerId,
          email: p.email || null,
          phoneNumber: p.phoneNumber || null,
          displayName: p.displayName || null,
        }))
      : [],
    isProfileComplete,
    accountStatus: userProfile?.accountStatus || 'active',
    // Absent counts stay null (unknown); a fabricated 0 claims a measured
    // empty account. Surfaces render `—` for null.
    coins: userProfile?.coins ?? null,
    level: userProfile?.level !== undefined ? userProfile.level : null,
    // The mirror previously omitted standing/economy fields, so any consumer
    // that read them off `currentUser` (QuickAccessPanel's XP bar, level badge,
    // creator gate, earnings) silently saw `undefined` — the XP bar rendered a
    // fabricated Level 1 and the creator gate locked real creators. Mirror the
    // canonical profile fields so one identity source stays complete.
    experience: userProfile?.experience ?? null,
    experienceToNextLevel: userProfile?.experienceToNextLevel ?? null,
    reputation: userProfile?.reputation ?? null,
    totalEarned: userProfile?.totalEarned ?? null,
    isCreator: !!userProfile?.isCreator,
    isVerified: !!(userProfile?.isVerified || userProfile?.verified),
    postCount: userProfile?.postCount ?? null,
    videoCount: userProfile?.videoCount ?? null,
    savedCount: userProfile?.savedCount ?? null,
    followerCount: userProfile?.followerCount ?? null,
    followingCount: userProfile?.followingCount ?? null,
    // Active days are the canonical `users/{uid}.activeDaysCount` (written by
    // functions/levelSystem recordActiveDay); absent stays null (unknown).
    activeDaysCount: userProfile?.activeDaysCount ?? userProfile?.activeDays ?? null,
    activeStreak: userProfile?.activeStreak ?? null,
    // The signed-in session is by definition online. Live presence of *other*
    // users is read from the scope-gated user_presence/{uid} (N321); do not
    // fabricate a `lastActive` timestamp on the session object.
    bio: typeof userProfile?.bio === 'string' ? userProfile.bio : '',
    tagline: typeof userProfile?.tagline === 'string' ? userProfile.tagline : '',
    location: typeof userProfile?.location === 'string' ? userProfile.location : '',
    locationPrivacy: userProfile?.locationPrivacy || 'public',
    website: typeof userProfile?.website === 'string' ? userProfile.website : '',
    pronouns: typeof userProfile?.pronouns === 'string' ? userProfile.pronouns : '',
    profession: typeof userProfile?.profession === 'string' ? userProfile.profession : '',
    education: typeof userProfile?.education === 'string' ? userProfile.education : '',
    gender: typeof userProfile?.gender === 'string' ? userProfile.gender : '',
    links: Array.isArray(userProfile?.links) ? userProfile.links : [],
    defaultTab: userProfile?.defaultTab || 'posts',
    isOnline: true,
    createdAt: user.metadata?.creationTime || new Date().toISOString(),
    isNewUser: user.isNewUser || false,
    requiresProfileCompletion: !isProfileComplete
  };
  
  setCurrentUser(userData);
  return userData;
};

const pendingOperations = new Map();
const CLEANUP_INTERVAL = 60000;

// Pruned on access rather than by a module-level setInterval: the timer was a
// permanent 60 s wake-up for the whole session to garbage-collect a map that only
// grows when an operation hangs, and nothing could ever clear it.
const prunePendingOperations = (keepKey) => {
  if (pendingOperations.size === 0) return;
  const now = Date.now();
  for (const [key, startedAt] of pendingOperations.entries()) {
    if (key !== keepKey && now - startedAt > CLEANUP_INTERVAL) pendingOperations.delete(key);
  }
};

const runOnce = async (key, fn) => {
  prunePendingOperations(key);
  if (pendingOperations.has(key)) return { alreadyRunning: true };
  pendingOperations.set(key, Date.now());
  try {
    return await fn();
  } finally {
    pendingOperations.delete(key);
  }
};

function resolveInitialWarmSession() {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return null;
  try {
    if (window.localStorage.getItem('arvdoul_has_session') !== 'true') return null;
    const uid = window.localStorage.getItem('arvdoul_uid') || window.localStorage.getItem('uid') || null;
    if (!uid || typeof uid !== 'string') return null;
    if (getOnboardingSession(uid)) return null;
    if (AuthStorageManager.get('email_not_verified_user')) return null;

    const warmProfile = readWarmProfile(uid);
    if (!warmProfile || warmProfile.uid !== uid || warmProfile.isProfileComplete !== true) {
      return null;
    }
    if (['banned', 'suspended', 'deleted', 'deactivated', 'disabled'].includes(warmProfile.accountStatus)) {
      return null;
    }
    if (warmProfile.isDeleted === true) return null;
    // A shared device can still hold account A's warm profile while Firebase
    // has already restored account B. Prefer the live Firebase persistence
    // record when the browser exposes it, so frame 1 never paints A's identity.
    try {
      const persistedUids = [];
      const authApiKey = window._arvdoul_auth?.app?.options?.apiKey;
      const exactKey = authApiKey ? `firebase:authUser:${authApiKey}:[DEFAULT]` : null;
      const keys = exactKey
        ? (window.localStorage.getItem(exactKey) ? [exactKey] : [])
        : Object.keys(window.localStorage).filter((key) => key.startsWith('firebase:authUser:'));
      for (const key of keys) {
        const raw = window.localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (parsed?.uid) persistedUids.push(parsed.uid);
      }
      if (persistedUids.length > 0 && !persistedUids.includes(uid)) return null;
    } catch (authStorageError) {
      // Auth persistence may be IndexedDB-only or unreadable; the live
      // onAuthStateChanged callback remains the authority.
      logIgnored('src/context/AuthContext.jsx:persistedAuthLookup')(authStorageError);
    }

    const warmProvider = warmProfile.authProvider || 'unknown';
    const providerProvesVerification = /google|apple|phone/i.test(warmProvider);
    const warmUser = {
      uid,
      // Do not retain the account email in a device-local snapshot. The live
      // Firebase user supplies it after auth restoration.
      email: '',
      // `!== false` treated a missing field as verified, so a warm session
      // could claim email verification it never had. Only an OAuth/phone
      // provider proves possession; an email/password session waits for the
      // live Firebase user before claiming verification.
      emailVerified: warmProfile.emailVerified === true || providerProvesVerification,
      displayName: warmProfile.displayName || null,
      photoURL: warmProfile.photoURL || null,
      phoneNumber: warmProfile.phoneNumber || '',
      authProvider: warmProvider,
      metadata: {
        creationTime: warmProfile.createdAt || null,
        lastSignInTime: null,
      },
      isNewUser: false,
    };

    return { uid, warmUser, warmProfile };
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const navigate = useNavigate();
  // React Router 7's BrowserRouter navigate identity changes on every route.
  // Keeping it out of the auth-listener effect deps prevents a full auth/profile
  // teardown and re-subscribe on each navigation (P0-1).
  const navigateRef = useRef(navigate);
  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);
  const isMounted = useRef(true);
  
  const { setCurrentUser, clearUserData } = useAppStore();
  const setCurrentUserRef = useRef(setCurrentUser);
  const clearUserDataRef = useRef(clearUserData);
  
  useEffect(() => {
    setCurrentUserRef.current = setCurrentUser;
    clearUserDataRef.current = clearUserData;
  }, [setCurrentUser, clearUserData]);

  const initialWarmSession = useMemo(() => resolveInitialWarmSession(), []);
  
  // React state for UI (synchronously restored from uid-scoped warm session when eligible)
  const [user, setUser] = useState(() => initialWarmSession?.warmUser ?? null);
  const [userProfile, setUserProfile] = useState(() => initialWarmSession?.warmProfile ?? null);
  const [loading, setLoading] = useState(() => !initialWarmSession);
  const [error, setError] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [authService, setAuthService] = useState(null);
  const [userService, setUserService] = useState(null);
  const [authState, setAuthState] = useState(() => (
    initialWarmSession ? AuthState.AUTHENTICATED : AuthState.BOOTING
  ));

  // Apply the signed-in user's persisted settings document-wide (reduce-motion
  // etc.) for the whole session, not just while the Settings screen is mounted.
  useUserSettings(user?.uid);
  
  const [isSignupInProgress, setIsSignupInProgress] = useState(false);
  const [authInitialized, setAuthInitialized] = useState(() => Boolean(initialWarmSession));
  const [profileResolved, setProfileResolved] = useState(() => Boolean(initialWarmSession));
  const [securityChecks, setSecurityChecks] = useState({
    firebaseReady: false,
    servicesLoaded: false,
    authListenerActive: false
  });

  useEffect(() => {
    if (initialWarmSession) {
      syncUserWithAppStore(
        initialWarmSession.warmUser,
        initialWarmSession.warmProfile,
        setCurrentUserRef.current
      );
    }
  }, [initialWarmSession]);

  const navigationLock = useRef(false);
  const listenerSetUp = useRef(false);
  const isLoggingOutRef = useRef(false);
  const prevProfileRef = useRef(initialWarmSession?.warmProfile ?? null);
  const unsubscribeProfileRef = useRef(null);
  // Monotonic token that invalidates an in-flight profile listener setup.
  // `setupRealtimeProfile` awaits `userService.initialize()` and a dynamic
  // B) left A's listener alive and let A's snapshot overwrite B's session.
  const profileListenerGenerationRef = useRef(0);
  // The uid whose profile we last hydrated; used to detect account switches.
  const lastProfileUidRef = useRef(initialWarmSession?.uid ?? null);

  // Wipes every account-scoped store. Called on sign-out, token expiry, unmount
  // and sign-in so a previous account's profile/analytics cannot render in the
  // next session on the same device.
  const clearSessionStores = useCallback(() => {
    useProfileStore.getState().clear();
    useAnalyticsStore.getState().clear();
    useMessagingStore.getState().reset();
    useSearchStore.getState().clearSession();
    useVideoStore.getState().clearSession();
    clearUserDataRef.current();
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('arvdoul:session-clear'));
      } catch (error) { logIgnored('src/context/AuthContext.jsx:549')(error);
        /* ignore custom event failure */
      }
    }
    try { countersManager?.clearCache?.(); } catch (err) { __log.warn('[Auth] counters cache clear failed', err?.message); }
    import('../services/searchService.js')
      .then(({ getSearchService }) => getSearchService?.()?.clearCache?.())
      .catch((err) => __log.warn('[Auth] search cache clear failed', err?.message));
    import('../services/feedService.js')
      .then(({ feedService }) => feedService?.clearCache?.())
      .catch((err) => __log.warn('[Auth] feed cache clear failed', err?.message));
    import('../services/communityService.js')
      .then(({ getCommunityService }) => getCommunityService?.()?.clearCache?.())
      .catch((err) => __log.warn('[Auth] community cache clear failed', err?.message));
    import('../services/notificationsService.js')
      .then(({ getNotificationsService }) => getNotificationsService?.()?.clearCache?.())
      .catch((err) => __log.warn('[Auth] notification cache clear failed', err?.message));
    import('../services/userService.js')
      .then(({ getUserService }) => getUserService?.()?.clearCache?.())
      .catch((err) => __log.warn('[Auth] user cache clear failed', err?.message));
    // Drop the in-memory service cache too. Firestore/feed/video/counter reads
    // are cached by uid; without this a signed-out session (or the next account
    // on a shared device) could be served the previous user's cached documents.
    try {
      cacheManager.clear();
    } catch (cacheError) {
      __log.warn('Cache clear on session reset failed:', cacheError?.message);
    }
    // Device-local post/comment caches are not uid-scoped, so HomeScreen,
    // feedService and profileStore merge the *previous* account's freshly
    // published posts into the next account's feed. Purge them on every
    // session reset.
    try {
      purgeDeviceLocalContent();
    } catch (purgeError) {
      __log.warn('Local content purge on session reset failed:', purgeError?.message);
    }
    import('../services/supabaseMediaClient.js')
      .then(({ clearMediaUrlCache }) => clearMediaUrlCache())
      .catch((err) => __log.warn('[Auth] media URL cache clear failed', err?.message));
  }, []);
  const unsubscribeAuthRef = useRef(null);
  const unsubscribeIdTokenRef = useRef(null);
  const broadcastRef = useRef(null);
  const storageEventHandlerRef = useRef(null);
  const userServiceRef = useRef(null);
  const authServiceRef = useRef(null);
  // The uid that currently owns the single profile snapshot listener. Set
  // before the listener exists so concurrent auth callbacks cannot start a
  // second setup for the same account.
  const profileSubscriptionUidRef = useRef(null);
  // The uid whose listener setup is currently awaiting Firestore init. The
  // subscription ref is only populated after onSnapshot returns, so without
  // this guard concurrent auth callbacks can start duplicate listeners.
  const profileSetupInFlightRef = useRef(null);
  // A bounded retry for a transient (timeout/unavailable) profile-listener
  // setup failure. Without it the auth fallback resolved and the listener was
  // never attempted again on the same session.
  const profileSetupRetryRef = useRef(new Map());
  const profileSetupRetryTimersRef = useRef(new Map());
  // Milestones describe the first auth resolution, not every later token or
  // account callback. Overwriting it made a short restore look like 125 s.
  const authResolutionMilestoneRef = useRef(false);
  
  // Guard to prevent loading flicker after initial profile load
  const initialProfileLoaded = useRef(false);
  
  useEffect(() => {
    let channel;
    let storageHandler;
    
    const handleMessage = (event) => {
      const data = event.data || event.detail;
      if (data?.type === 'signOut') {
        if (authService?.signOut) authService.signOut();
      }
    };
    
    if (typeof window !== 'undefined') {
      if (window.BroadcastChannel) {
        channel = new BroadcastChannel('arvdoul_auth');
        channel.addEventListener('message', handleMessage);
        broadcastRef.current = channel;
      } else {
        storageHandler = (e) => {
          if (e.key === 'arvdoul_auth_broadcast' && e.newValue) {
            try {
              const data = JSON.parse(e.newValue);
              handleMessage({ data });
            } catch (err) {
              __log.warn('Cross-tab auth broadcast parse failed', err?.message);
            }
          }
        };
        window.addEventListener('storage', storageHandler);
        storageEventHandlerRef.current = storageHandler;
        broadcastRef.current = {
          postMessage: (data) => {
            localStorage.setItem('arvdoul_auth_broadcast', JSON.stringify({ ...data, _timestamp: Date.now() }));
            setTimeout(() => localStorage.removeItem('arvdoul_auth_broadcast'), 100);
          },
          close: () => {}
        };
      }
    }
    
    return () => {
      if (channel) {
        channel.removeEventListener('message', handleMessage);
        channel.close();
      }
      if (storageHandler) {
        window.removeEventListener('storage', storageHandler);
      }
      broadcastRef.current = null;
    };
  }, [authService]);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- bump the live generation so late profile reads are ignored
      profileListenerGenerationRef.current++;
      if (unsubscribeAuthRef.current) unsubscribeAuthRef.current();
      if (unsubscribeIdTokenRef.current) unsubscribeIdTokenRef.current();
      if (unsubscribeProfileRef.current) unsubscribeProfileRef.current();
      profileSubscriptionUidRef.current = null;
      profileSetupInFlightRef.current = null;
      useProfileStore.getState().clear();
      useAnalyticsStore.getState().clear();
      logger.debug('auth context cleanup completed');
    };
  }, []);

  useEffect(() => {
    const abortController = new AbortController();
    let mounted = true;
    
    const initServices = async () => {
      if (!mounted || abortController.signal.aborted) return;
      const finishInitSpan = startLoadSpan({
        category: 'auth',
        label: 'Load auth & user services',
        reason: 'Importing authService and userService modules',
      });
      try {
        logger.debug('initializing auth services');
        // Auth must not wait for the much larger user/profile service module.
        // Keep the imports parallel, but publish and start auth as soon as its
        // module resolves. Profile hydration can start when userService lands;
        // Firebase auth readiness must not inherit that dependency.
        const authModule = await _eagerAuthModulePromise;
        if (!mounted || abortController.signal.aborted) {
          finishInitSpan();
          return;
        }

        const resolvedAuthService = authModule.getAuthService
          ? authModule.getAuthService()
          : (typeof authModule.default === 'function' ? authModule.default() : authModule.default);

        // Start Firebase auth persistence check immediately instead of waiting for next render effect
        resolvedAuthService?.initialize?.().catch((err) => logIgnored('src/context/AuthContext.jsx:701')(err));

        setAuthService(resolvedAuthService);

        const userModule = await _eagerUserModulePromise;
        if (!mounted || abortController.signal.aborted) {
          finishInitSpan();
          return;
        }
        const resolvedUserService = userModule.getUserService
          ? userModule.getUserService()
          : (typeof userModule.default === 'function' ? userModule.default() : userModule.default);

        setUserService(resolvedUserService);
        setSecurityChecks(prev => ({ ...prev, servicesLoaded: true }));
        finishInitSpan();
        markAppMilestone('authServicesReady', 'Auth & User services loaded');
        logger.debug('auth services initialized');
      } catch (error) {
        finishInitSpan();
        if (!mounted || abortController.signal.aborted) return;
        __log.error('❌ Service initialization failed:', error);
        setError('Failed to initialize authentication services');
        setAuthError(error?.message || 'Service initialization error');
        setAuthState(AuthState.ERROR);
        setLoading(false);
        setAuthInitialized(true);
        setProfileResolved(true);
        debouncedToast('Authentication service unavailable. Please refresh.', 'error');
      }
    };
    
    initServices();
    
    return () => {
      mounted = false;
      abortController.abort();
    };
  }, []);

  const setupRealtimeProfile = useCallback(async (uid, firebaseUser) => {
    const activeUserService = userServiceRef.current;
    const activeAuthService = authServiceRef.current;
    if (!activeUserService || !uid || !firebaseUser) return;

    // One account, one profile listener. Auth callbacks can repeat for the same
    // uid (token/provider updates, StrictMode remounts); each repeat used to
    // tear down and recreate the snapshot listener. That produced six
    // simultaneous "Attach realtime profile snapshot" spans for one document.
    if (
      profileSubscriptionUidRef.current === uid
      && (unsubscribeProfileRef.current || profileSetupInFlightRef.current === uid)
    ) {
      return;
    }
    profileSubscriptionUidRef.current = uid;
    profileSetupInFlightRef.current = uid;

    // Invalidate any in-flight setup and tear down the current listener BEFORE
    // awaiting, so a concurrent sign-in cannot resurrect a stale subscription.
    const generation = ++profileListenerGenerationRef.current;
    if (unsubscribeProfileRef.current) unsubscribeProfileRef.current();

    // Start the bounded resolution watchdog BEFORE awaiting Firestore/IndexedDB
    // initialization so a stalled persistence layer (common in mobile WebViews
    // or Termux environments) can never trap loading=true / profileResolved=false.
    let isFirstSnapshot = true;
    let fallbackTimer = null;
    // The span is created after this watchdog is armed. Keep its finish handle
    // here so a snapshot timeout closes the operation instead of leaving an
    // "Attach realtime profile snapshot" span active for the whole session.
    let finishProfileSubSpan = null;
    const closeProfileSubSpan = (meta) => {
      finishProfileSubSpan?.(meta);
      finishProfileSubSpan = null;
    };
    const resolveWithAuthFallback = (reason) => {
      // The span must close even when the fallback has no work to do. A warm
      // profile can set initialProfileLoaded before the listener attaches; the
      // old early return then left this span open until the eventual snapshot
      // (the 240 s "listener attachment" trace).
      if (generation !== profileListenerGenerationRef.current) {
        closeProfileSubSpan({
          cacheStatus: 'coalesced',
          reason: 'Superseded profile listener setup',
        });
        return;
      }
      if (!isFirstSnapshot || !isMounted.current || initialProfileLoaded.current) {
        closeProfileSubSpan({
          cacheStatus: 'coalesced',
          reason: 'Profile already resolved from warm/auth identity before listener attach',
        });
        return;
      }
      __log.warn(reason);
      closeProfileSubSpan({
        cacheStatus: 'coalesced',
        reason: 'Resolved from warm/auth identity before the snapshot arrived',
      });
      const warmMatches = Boolean(
        prevProfileRef.current &&
        prevProfileRef.current.uid === uid &&
        prevProfileRef.current.isProfileComplete === true
      );
      const returning = warmMatches || (isReturningAuthUser(firebaseUser) && !getOnboardingSession(firebaseUser.uid));
      setAuthState(returning ? AuthState.AUTHENTICATED : AuthState.PROFILE_INCOMPLETE);
      setLoading(false);
      setProfileResolved(true);
      initialProfileLoaded.current = true;
      isFirstSnapshot = false;
      // The snapshot can be delayed by a locked IndexedDB or a stalled
      // websocket. A bounded point read is a fallback for the profile data,
      // not a second subscription: the live snapshot still wins when it
      // arrives. Without it the shell resolved but profile surfaces could
      // stay empty for the whole transport timeout.
      void (async () => {
        try {
          const { doc, getDoc } = await import('firebase/firestore');
          const firestore = activeUserService.firestore
            || await raceWithTimeout(
              activeUserService.ensureFirestoreReady(),
              2000,
              { fallback: null, adaptive: false },
            );
          if (!firestore) {
            __log.warn('[Auth] Profile fallback read skipped: Firestore not ready');
            return;
          }
          const snap = await raceWithTimeout(
            getDoc(doc(firestore, 'users', uid)),
            4000,
            { fallback: null, adaptive: false },
          );
          if (!snap || !snap.exists?.()) return;
          if (!isMounted.current || generation !== profileListenerGenerationRef.current) return;
          if (prevProfileRef.current?.uid === uid && prevProfileRef.current?.isProfileComplete === true) return;
          const profile = hydrateAndPreserveProfileCounts(
            { id: snap.id, ...snap.data() },
            uid,
            useProfileStore.getState(),
          );
          prevProfileRef.current = profile;
          setUserProfile(profile);
          syncUserWithAppStore(firebaseUser, profile, setCurrentUserRef.current);
          if (profile.isProfileComplete === true || profile.profileCompletedAt) writeWarmProfile(uid, profile);
          markAppMilestone('profileFallbackFetched', 'Profile point-read after snapshot timeout');
        } catch (err) {
          __log.warn('[Auth] profile fallback read failed', err?.message);
        }
      })();
    };

    fallbackTimer = setTimeout(() => {
      if (isMounted.current && generation === profileListenerGenerationRef.current) {
        markAppMilestone('profileSnapshotTimeout', 'No cache/server snapshot within 2.5 s; UI resolved from warm/auth identity');
      }
      resolveWithAuthFallback('Profile snapshot timeout – resolving with auth-only identity');
    }, 2500);

    try {
      finishProfileSubSpan = startLoadSpan({
        category: 'profile',
        label: 'Attach realtime profile snapshot',
        reason: 'Initializing Firestore and awaiting initial users/{uid} document',
        target: `users/${uid}`,
      });
      finishProfileSubSpan?.markStage?.('firestore-init-start');
      // Ensure Firestore is initialized (bounded so IndexedDB locks cannot stall boot)
      await raceWithTimeout(
        activeUserService.ensureFirestoreReady(),
        2500,
        { timeoutError: 'UserService Firestore initialization timeout', adaptive: false },
      );
      const { doc, onSnapshot } = await import('firebase/firestore');
      const firestore = activeUserService.firestore;
      if (!firestore) throw new Error('Firestore not ready');

      // A newer setup started, or the provider unmounted, while we were
      // awaiting - abandon this one before registering a live listener.
      if (!isMounted.current || generation !== profileListenerGenerationRef.current) {
        clearTimeout(fallbackTimer);
        closeProfileSubSpan({ cacheStatus: 'coalesced', reason: 'Superseded before listener registration' });
        if (profileSetupInFlightRef.current === uid) profileSetupInFlightRef.current = null;
        return;
      }

      finishProfileSubSpan?.markStage?.('firestore-init-complete');
      const userDocRef = doc(firestore, 'users', uid);
      // Mark the attach boundary before registering: a cache snapshot can be
      // delivered synchronously, which previously made "snapshot received"
      // appear earlier than "listener attached".
      markAppMilestone('realtimeProfileAttached', 'Firestore profile listener registered');

      let firstSnapRecorded = false;
      const unsubscribe = onSnapshot(userDocRef,
        (snap) => {
          // A superseded listener must not emit milestones or clear the retry
          // budget before the account/generation guard below.
          if (!isMounted.current || generation !== profileListenerGenerationRef.current) return;
          if (!firstSnapRecorded) {
            firstSnapRecorded = true;
            profileSetupRetryRef.current.delete(uid);
            const fromCache = Boolean(snap?.metadata?.fromCache);
            finishProfileSubSpan?.markStage?.('first-snapshot', fromCache ? 'cache' : 'network');
            finishProfileSubSpan?.({
              cacheStatus: fromCache ? 'hit' : 'network',
              reason: fromCache ? 'Served from IndexedDB cache' : 'Served from Firestore server',
            });
            finishProfileSubSpan = null;
            markAppMilestone(
              'profileSnapshotReceived',
              fromCache ? 'First snapshot from cache' : 'First snapshot from server',
            );
            markAppMilestone(
              fromCache ? 'cachedProfileSnapshotReceived' : 'serverProfileSnapshotReceived',
              fromCache ? 'Cache snapshot arrived' : 'Server snapshot arrived',
            );
          }
          // Ignore snapshots from a superseded listener (account switch).
          if (!isMounted.current || generation !== profileListenerGenerationRef.current) return;
          
          if (fallbackTimer) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
          }
          
          if (snap.exists()) {
            const profile = { id: snap.id, ...snap.data() };
            const incomingStamp = profile.updatedAt?.toMillis?.() ?? profile.updatedAt ?? null;
            const prevStamp = prevProfileRef.current?.updatedAt?.toMillis?.() ?? prevProfileRef.current?.updatedAt ?? null;
            const changed =
              isFirstSnapshot ||
              !prevProfileRef.current ||
              incomingStamp !== prevStamp ||
              profile.bio !== prevProfileRef.current?.bio ||
              profile.tagline !== prevProfileRef.current?.tagline ||
              profile.website !== prevProfileRef.current?.website ||
              profile.location !== prevProfileRef.current?.location ||
              profile.isPrivate !== prevProfileRef.current?.isPrivate ||
              profile.followerCount !== prevProfileRef.current?.followerCount ||
              profile.followingCount !== prevProfileRef.current?.followingCount ||
              JSON.stringify(profile.links || []) !== JSON.stringify(prevProfileRef.current?.links || []) ||
              profile.displayName !== prevProfileRef.current?.displayName ||
              profile.username !== prevProfileRef.current?.username ||
              profile.photoURL !== prevProfileRef.current?.photoURL ||
              profile.level !== prevProfileRef.current?.level ||
              profile.experience !== prevProfileRef.current?.experience ||
              profile.xp !== prevProfileRef.current?.xp ||
              profile.activeStreak !== prevProfileRef.current?.activeStreak ||
              profile.activeDaysCount !== prevProfileRef.current?.activeDaysCount ||
              profile.lastActiveDay !== prevProfileRef.current?.lastActiveDay ||
              profile.reputation !== prevProfileRef.current?.reputation ||
              profile.reputationScore !== prevProfileRef.current?.reputationScore ||
              profile.coins !== prevProfileRef.current?.coins ||
              profile.isCreator !== prevProfileRef.current?.isCreator ||
              profile.creatorStatus !== prevProfileRef.current?.creatorStatus ||
              profile.creatorTier !== prevProfileRef.current?.creatorTier ||
              profile.isVerified !== prevProfileRef.current?.isVerified ||
              JSON.stringify(profile.activeTitle || null) !== JSON.stringify(prevProfileRef.current?.activeTitle || null);

            const progressionChanged = Boolean(
              !isFirstSnapshot &&
              prevProfileRef.current &&
              (profile.level !== prevProfileRef.current?.level ||
                profile.experience !== prevProfileRef.current?.experience ||
                profile.xp !== prevProfileRef.current?.xp ||
                profile.activeStreak !== prevProfileRef.current?.activeStreak ||
                profile.activeDaysCount !== prevProfileRef.current?.activeDaysCount)
            );

            if (changed) {
              const storeSnapBefore = useProfileStore.getState();
              const hydratedSnapshotProfile = hydrateAndPreserveProfileCounts(profile, uid, storeSnapBefore);
              prevProfileRef.current = hydratedSnapshotProfile;
              setUserProfile(hydratedSnapshotProfile);
              activeUserService.primeProfileCache?.(uid, uid, hydratedSnapshotProfile);
              syncUserWithAppStore(firebaseUser, hydratedSnapshotProfile, setCurrentUserRef.current);
              const nextRawXp = hydratedSnapshotProfile.experience ?? hydratedSnapshotProfile.xp;
              const nextXp = nextRawXp !== undefined && nextRawXp !== null && Number.isFinite(Number(nextRawXp)) ? Number(nextRawXp) : null;
              const nextLevel = hydratedSnapshotProfile.level !== undefined && hydratedSnapshotProfile.level !== null && Number.isFinite(Number(hydratedSnapshotProfile.level)) ? Number(hydratedSnapshotProfile.level) : null;
              const nextLevelInfo = nextXp !== null ? getLevelInfo(nextXp) : null;
              useProfileStore.setState((s) => {
                if (s.profile && (s.profile.uid === uid || s.profile.id === uid)) {
                  const reconciled = hydrateAndPreserveProfileCounts(
                    { ...s.profile, ...hydratedSnapshotProfile },
                    uid,
                    s
                  );
                  const nextState = { profile: reconciled };
                  if (nextXp !== null) nextState.experience = nextXp;
                  if (nextLevel !== null) nextState.level = nextLevel;
                  if (nextLevelInfo) nextState.levelInfo = nextLevelInfo;
                  return nextState;
                }
                return s;
              });
              if (progressionChanged) {
                patchCachedProfile(uid, {
                  ...(nextXp !== null ? { experience: nextXp } : {}),
                  ...(nextLevel !== null ? { level: nextLevel } : {}),
                  ...(hydratedSnapshotProfile.activeStreak != null ? { activeStreak: hydratedSnapshotProfile.activeStreak } : {}),
                  ...(hydratedSnapshotProfile.activeDaysCount != null ? { activeDaysCount: hydratedSnapshotProfile.activeDaysCount } : {}),
                  ...(hydratedSnapshotProfile.lastActiveDay ? { lastActiveDay: hydratedSnapshotProfile.lastActiveDay } : {}),
                });
                import('../services/levelSystemService.js')
                  .then(({ levelSystemService }) => levelSystemService.invalidate?.(uid))
                  .catch(logIgnored('AuthContext.jsx:722 level cache invalidation'));
              }
              if (hydratedSnapshotProfile.isProfileComplete === true || hydratedSnapshotProfile.profileCompletedAt) {
                writeWarmProfile(uid, hydratedSnapshotProfile);
              }
              // Contact/PII fields live on users_private (owner-only) and extended
              // identity fields (bio, tagline, website, links, location, etc.) are
              // dual-written to users/{uid}/profile_info/details. Merge both async.
              Promise.all([
                activeUserService.getPrivateProfile(uid).catch(() => null),
                typeof activeUserService.getIdentityInfo === 'function'
                  ? activeUserService.getIdentityInfo(uid).catch(() => null)
                  : Promise.resolve(null),
              ]).then(([privateData, identityData]) => {
                if (generation !== profileListenerGenerationRef.current) return;
                if (!privateData && !identityData) return;
                const merged = { ...(prevProfileRef.current || hydratedSnapshotProfile) };
                if (privateData) {
                  for (const key of PRIVATE_PROFILE_FIELDS) {
                    if (privateData[key] !== undefined) merged[key] = privateData[key];
                  }
                }
                if (identityData) {
                  for (const key of IDENTITY_INFO_FIELDS) {
                    if (identityData[key] !== undefined) merged[key] = identityData[key];
                  }
                }
                const reconciledMerged = hydrateAndPreserveProfileCounts(merged, uid, useProfileStore.getState());
                prevProfileRef.current = reconciledMerged;
                setUserProfile(reconciledMerged);
                activeUserService.primeProfileCache?.(uid, uid, reconciledMerged);
                syncUserWithAppStore(firebaseUser, reconciledMerged, setCurrentUserRef.current);
                useProfileStore.setState((s) => {
                  if (s.profile && (s.profile.uid === uid || s.profile.id === uid)) {
                    const nextProfile = hydrateAndPreserveProfileCounts(
                      { ...s.profile, ...reconciledMerged },
                      uid,
                      s
                    );
                    const nextState = { profile: nextProfile };
                    if (nextXp !== null) nextState.experience = nextXp;
                    if (nextLevel !== null) nextState.level = nextLevel;
                    if (nextLevelInfo) nextState.levelInfo = nextLevelInfo;
                    return nextState;
                  }
                  return s;
                });
                if (reconciledMerged.isProfileComplete === true || reconciledMerged.profileCompletedAt) {
                  writeWarmProfile(uid, reconciledMerged);
                }
              }).catch(logIgnored('src/context/AuthContext.jsx:792 private/identity merge'));
            }

            if (isFirstSnapshot) {
              markAppMilestone('profileHydrationCompleted', 'Profile document applied to app state');
              const today = new Date().toISOString().slice(0, 10);
              const dailyKey = `${uid}:${today}`;
              if (profile.lastActiveDay === today) {
                activeUserService._markRecordedActiveDay?.(uid, today);
              }
              const hasAnyXp = (Number(profile.experience ?? profile.xp) || 0) > 0;
              let shouldCreditDailyLogin = (profile.lastActiveDay !== today || !hasAnyXp) && !_attemptedDailyLogin.has(dailyKey);
              if (shouldCreditDailyLogin) {
                try {
                  if (localStorage.getItem(`arvdoul_daily_login_verified_${uid}`) === today && hasAnyXp) {
                    shouldCreditDailyLogin = false;
                  }
                } catch (error) { logIgnored('src/context/AuthContext.jsx:916')(error); /* storage restricted */ }
              }
              if (shouldCreditDailyLogin) {
                _attemptedDailyLogin.add(dailyKey);
                import('../services/levelSystemService.js')
                  .then(({ levelSystemService, getLevelInfo: computeLevel }) =>
                    levelSystemService.recordActiveDay({ userId: uid }).then((res) => {
                      levelSystemService.invalidate?.(uid);
                      if (!isMounted.current || generation !== profileListenerGenerationRef.current) return res;
                      if (res?.success) {
                        activeUserService._markRecordedActiveDay?.(uid, today);
                        const patch = {
                          ...(res.activeStreak != null ? { activeStreak: res.activeStreak } : {}),
                          ...(res.activeDaysCount != null ? { activeDaysCount: res.activeDaysCount } : {}),
                          lastActiveDay: res.lastActiveDay || today,
                          ...(res.experience != null ? { experience: res.experience } : {}),
                          ...(res.newLevel != null ? { level: res.newLevel } : {}),
                        };
                        const base = prevProfileRef.current || profile;
                        const updated = { ...base, ...patch };
                        prevProfileRef.current = updated;
                        setUserProfile(updated);
                        syncUserWithAppStore(firebaseUser, updated, setCurrentUserRef.current);
                        useProfileStore.setState((s) => {
                          if (s.profile && (s.profile.uid === uid || s.profile.id === uid)) {
                            const nextXpVal = res.experience ?? s.experience;
                            const nextLvlVal = res.newLevel ?? s.level;
                            const nextInfo = typeof nextXpVal === 'number' && typeof computeLevel === 'function'
                              ? computeLevel(nextXpVal)
                              : s.levelInfo;
                            return {
                              profile: { ...s.profile, ...patch },
                              ...(typeof nextXpVal === 'number' ? { experience: nextXpVal } : {}),
                              ...(typeof nextLvlVal === 'number' ? { level: nextLvlVal } : {}),
                              ...(nextInfo ? { levelInfo: nextInfo } : {}),
                            };
                          }
                          return s;
                        });
                        patchCachedProfile(uid, patch);
                        if (updated.isProfileComplete === true || updated.profileCompletedAt) {
                          writeWarmProfile(uid, updated);
                        }
                      }
                      return res;
                    })
                  )
                  .catch((err) => {
                    _attemptedDailyLogin.delete(dailyKey);
                    activeUserService._clearRecordedActiveDay?.(uid, today);
                    __log.warn('[Auth] daily-login XP not credited', err?.message);
                  });
              }
              if (activeUserService?.updateLastActive) {
                activeUserService.updateLastActive(uid, { skipActiveDay: true }).catch((err) =>
                  __log.warn('[Auth] last-active update failed', err?.message));
              }
              const deviceId = getOrCreateDeviceId();
              const deviceKey = `${uid}:${deviceId}`;
              const deviceRegKey = `arvdoul_device_reg_${deviceKey}`;
              let shouldRegisterDevice = !_attemptedDeviceReg.has(deviceKey);
              if (shouldRegisterDevice) {
                try {
                  if (sessionStorage.getItem(deviceRegKey) === '1') {
                    shouldRegisterDevice = false;
                  }
                } catch (error) { logIgnored('src/context/AuthContext.jsx:981')(error); /* storage restricted */ }
              }
              if (shouldRegisterDevice) {
                // Registration is a non-critical side effect. Keep it off the
                // profile-snapshot critical path so a slow Edge write cannot
                // compete with first paint; failures re-arm for a later session.
                const schedule = typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function'
                  ? (fn) => window.requestIdleCallback(fn, { timeout: 5000 })
                  : (fn) => setTimeout(fn, 3000);
                schedule(() => {
                  _attemptedDeviceReg.add(deviceKey);
                  import('../services/callableService.js')
                    .then(({ callFunction, FUNCTIONS }) =>
                      callFunction(FUNCTIONS.REGISTER_DEVICE_SESSION, {
                        deviceId,
                        label: getDeviceLabel(),
                        platform: 'web',
                      })
                    )
                    .then(() => {
                      try { sessionStorage.setItem(deviceRegKey, '1'); } catch (error) { logIgnored('src/context/AuthContext.jsx:994')(error); /* ignore */ }
                    })
                    .catch((err) => {
                      _attemptedDeviceReg.delete(deviceKey);
                      __log.warn('[Auth] device session registration skipped', err?.message);
                    });
                });
              }
            }

            const status = profile.accountStatus;
            if (status === 'banned' || status === 'suspended') {
              setAccountRestriction(status, '', uid);
              setAuthState(status === 'banned' ? AuthState.BANNED : AuthState.SUSPENDED);
              debouncedToast(
                status === 'banned'
                  ? 'Your account has been banned. Please contact support.'
                  : 'Your account is temporarily suspended.',
                'error'
              );
              if (status === 'banned' && activeAuthService?.signOut) activeAuthService.signOut();
              if (isFirstSnapshot || !initialProfileLoaded.current) {
                isFirstSnapshot = false;
                initialProfileLoaded.current = true;
                setLoading(false);
                setProfileResolved(true);
              }
              return;
            }
            clearAccountRestriction();

            const isDocComplete = profile.isProfileComplete === true || !!profile.profileCompletedAt;

            if (isDocComplete) {
              try {
                sessionStorage.removeItem('signup_step1');
                sessionStorage.removeItem('signup_data');
                localStorage.removeItem('signup_step1');
                localStorage.removeItem('signup_data');
                localStorage.removeItem('signup_data_persist');
              } catch (e) {
                __log.warn('Signup draft cleanup failed', e?.message);
              }
              clearOnboardingRequired();
            }

            // Check if Step 1 has personal details from current signup flow only when profile is still incomplete
            let step1Data = null;
            if (!isDocComplete) {
              try {
                const raw = sessionStorage.getItem('signup_step1') || localStorage.getItem('signup_step1') ||
                            sessionStorage.getItem('signup_data') || localStorage.getItem('signup_data');
                if (raw) step1Data = JSON.parse(raw);
              } catch (e) {
                __log.warn('Signup step-1 data parse failed', e?.message);
              }
            }

            const hasStep1Names = Boolean(!isDocComplete && (step1Data?.firstName || step1Data?.lastName));
            const step1FullName = (step1Data?.firstName && step1Data?.lastName)
              ? `${step1Data.firstName} ${step1Data.lastName}`.trim()
              : (step1Data?.firstName || step1Data?.lastName || '');

            // If profile has a placeholder name (e.g. User 1234 or Mobile) and step 1 has real name, heal it immediately
            const profileNameIsPlaceholder = !profile.displayName
              || isPlaceholderProfileName(profile.displayName)
              || profile.displayName === profile.phoneNumber;
            if (hasStep1Names && profileNameIsPlaceholder && step1FullName) {
              profile.displayName = step1FullName;
              profile.firstName = step1Data.firstName || '';
              profile.lastName = step1Data.lastName || '';
              activeUserService.updateUserProfile(uid, {
                displayName: step1FullName,
                firstName: step1Data.firstName || '',
                lastName: step1Data.lastName || '',
              }).catch((err) => __log.warn('[Auth] step-1 name backfill failed', err?.message));
            }

            const isGoogle = firebaseUser.providerData?.some((p) => p.providerId === 'google.com') || profile.authProvider === 'google';
            const isApple = firebaseUser.providerData?.some((p) => p.providerId === 'apple.com') || profile.authProvider === 'apple';
            const isOAuthUser = isGoogle || isApple;
            const oauthMethod = isApple && !isGoogle ? 'apple' : 'google';
            const isOAuthProfileComplete = isOAuthUser && isDocComplete;
            if (isOAuthProfileComplete || isDocComplete) {
              clearOnboardingRequired();
            }

            const isComplete = isDocComplete || (hasStep1Names ? false : computeProfileComplete(firebaseUser, profile, { profileResolved: true }));
            const onboarding = isDocComplete
              ? false
              : (isOAuthUser
                  ? !isOAuthProfileComplete
                  : (hasStep1Names ? true : computeNeedsOnboarding({
                      authUser: firebaseUser,
                      profile,
                      profileResolved: true,
                    })));

            if (!isDocComplete) {
              if (hasStep1Names && !isOAuthUser) {
                markOnboardingRequired(firebaseUser.uid, { method: 'phone', isSignup: true, step1Data });
              } else if (isOAuthUser && onboarding) {
                markOnboardingRequired(firebaseUser.uid, { method: oauthMethod, isSignup: true });
              }
            }

            if (isComplete && !onboarding && profile.isProfileComplete !== true) {
              activeUserService.updateUserProfile(uid, { isProfileComplete: true }).catch((err) =>
                __log.warn('[Auth] could not flag profile complete', err?.message));
            }
            if (!onboarding) clearOnboardingRequired();
            if (status === 'active' || !status) {
              setAuthState(onboarding ? AuthState.PROFILE_INCOMPLETE : AuthState.AUTHENTICATED);
            }
          } else {
            let step1Data = null;
            try {
              const raw = sessionStorage.getItem('signup_step1') || localStorage.getItem('signup_step1') ||
                          sessionStorage.getItem('signup_data') || localStorage.getItem('signup_data');
              if (raw) step1Data = JSON.parse(raw);
            } catch (e) {
              __log.warn('Signup step-1 data parse failed', e?.message);
            }

            const isGoogle = firebaseUser.providerData?.some((p) => p.providerId === 'google.com');
            const isApple = firebaseUser.providerData?.some((p) => p.providerId === 'apple.com');
            const isPrivateRelay = /@privaterelay\.appleid\.com$/i.test(String(firebaseUser.email || ''));
            const step1FullName = (step1Data?.firstName && step1Data?.lastName)
              ? `${step1Data.firstName} ${step1Data.lastName}`.trim()
              : (step1Data?.firstName || step1Data?.lastName || '');

            const pending = activeAuthService?._getPendingProfile?.(uid) || null;
            const onboarding = pending?.isProfileComplete ? false : true;
            if (onboarding) {
              const fallbackMethod = isApple ? 'apple' : (isGoogle ? 'google' : 'phone');
              markOnboardingRequired(firebaseUser.uid, { method: fallbackMethod, isSignup: true, step1Data });
            } else {
              clearOnboardingRequired();
            }

            const nonRelayEmailPrefix = !isPrivateRelay ? firebaseUser.email?.split('@')[0] : '';
            const basicName = step1FullName || pending?.displayName || firebaseUser.displayName || nonRelayEmailPrefix || `user ${String(firebaseUser.uid || '').slice(0, 6)}`;
            let candidateBase = step1FullName
              ? step1FullName.toLowerCase().replace(/[^a-z0-9_]/g, '')
              : (nonRelayEmailPrefix || firebaseUser.displayName?.toLowerCase().replace(/[^a-z0-9_]/g, '') || 'arvdoul_member');
            const fallbackUsername = pending?.username || (candidateBase || 'member').replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
            const fallbackProfile = {
              uid: firebaseUser.uid,
              displayName: basicName,
              firstName: step1Data?.firstName || pending?.firstName || '',
              lastName: step1Data?.lastName || pending?.lastName || '',
              username: fallbackUsername,
              email: firebaseUser.email || '',
              phoneNumber: firebaseUser.phoneNumber || '',
              photoURL: pending?.photoURL || firebaseUser.photoURL || null,
              authProvider: pending?.authProvider || firebaseUser.providerData?.[0]?.providerId || 'phone',
              isProfileComplete: !onboarding,
              coins: null,
              level: null,
              accountStatus: 'active'
            };
            setUserProfile(fallbackProfile);
            syncUserWithAppStore(firebaseUser, fallbackProfile, setCurrentUserRef.current);
            setAuthState(onboarding ? AuthState.PROFILE_INCOMPLETE : AuthState.AUTHENTICATED);

            if (pending) {
              activeUserService.createUserProfile(uid, {
                ...pending,
                displayName: basicName,
                username: fallbackUsername,
                email: firebaseUser.email || pending.email || '',
                phoneNumber: firebaseUser.phoneNumber || pending.phoneNumber || '',
                photoURL: pending.photoURL || firebaseUser.photoURL || null,
                emailVerified: Boolean(firebaseUser.emailVerified),
                phoneVerified: Boolean(firebaseUser.phoneNumber),
              }).then(() => {
                activeAuthService?._clearPendingProfile?.(uid);
              }).catch((e) => __log.warn('Deferred pending profile recovery failed:', e?.message));
            }
          }

          if (isFirstSnapshot || !initialProfileLoaded.current) {
            isFirstSnapshot = false;
            initialProfileLoaded.current = true;
            setLoading(false);
            setProfileResolved(true);
          }
        },
        (err) => {
          __log.warn('Profile snapshot error:', err);
          if (fallbackTimer) clearTimeout(fallbackTimer);
          // A terminal snapshot error leaves no live listener. Release ownership
          // so a later auth/session effect can reattach instead of treating the
          // dead unsubscribe handle as an active subscription.
          if (generation === profileListenerGenerationRef.current) {
            if (profileSubscriptionUidRef.current === uid) profileSubscriptionUidRef.current = null;
            if (unsubscribeProfileRef.current === unsubscribe) unsubscribeProfileRef.current = null;
            if (profileSetupInFlightRef.current === uid) profileSetupInFlightRef.current = null;
            finishProfileSubSpan?.markStage?.('listener-error');
            closeProfileSubSpan({ cacheStatus: 'network', reason: 'Profile snapshot listener failed', error: err });
          }
          if (isFirstSnapshot && isMounted.current && !initialProfileLoaded.current) {
            const warmMatches = Boolean(
              prevProfileRef.current &&
              prevProfileRef.current.uid === uid &&
              prevProfileRef.current.isProfileComplete === true
            );
            const returning = warmMatches || (isReturningAuthUser(firebaseUser) && !getOnboardingSession(firebaseUser.uid));
            setAuthState(returning ? AuthState.AUTHENTICATED : AuthState.PROFILE_INCOMPLETE);
            setLoading(false);
            setProfileResolved(true);
            initialProfileLoaded.current = true;
            isFirstSnapshot = false;
          }
        }
      );
      

      // Only the current generation may own the unsubscribe handle.
      if (generation === profileListenerGenerationRef.current) {
        unsubscribeProfileRef.current = unsubscribe;
        profileSetupInFlightRef.current = null;
      } else {
        unsubscribe();
      }
    } catch (err) {
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      finishProfileSubSpan?.markStage?.('setup-error');
      closeProfileSubSpan({ cacheStatus: 'network', reason: 'Profile listener setup failed', error: err });
      if (generation !== profileListenerGenerationRef.current) return;
      if (profileSubscriptionUidRef.current === uid) profileSubscriptionUidRef.current = null;
      if (profileSetupInFlightRef.current === uid) profileSetupInFlightRef.current = null;
      __log.error('Failed to setup realtime profile:', err);
      if (!initialProfileLoaded.current) {
        const warmMatches = Boolean(
          prevProfileRef.current &&
          prevProfileRef.current.uid === uid &&
          prevProfileRef.current.isProfileComplete === true
        );
        const returning = warmMatches || (isReturningAuthUser(firebaseUser) && !getOnboardingSession(firebaseUser.uid));
        if (!warmMatches) setUserProfile(null);
        setAuthState(returning ? AuthState.AUTHENTICATED : AuthState.PROFILE_INCOMPLETE);
        setLoading(false);
        setProfileResolved(true);
        initialProfileLoaded.current = true;
        isFirstSnapshot = false;
      }
      const retryable = !/permission-denied|unauthenticated|not-found|invalid/i.test(
        String(err?.code || err?.message || '')
      );
      const retryCount = profileSetupRetryRef.current.get(uid) || 0;
      if (retryable && retryCount < 2 && isMounted.current && lastProfileUidRef.current === uid) {
        profileSetupRetryRef.current.set(uid, retryCount + 1);
        const priorRetry = profileSetupRetryTimersRef.current.get(uid);
        if (priorRetry) clearTimeout(priorRetry);
        const retryTimer = setTimeout(() => {
          profileSetupRetryTimersRef.current.delete(uid);
          if (!isMounted.current || lastProfileUidRef.current !== uid) return;
          if (typeof window === 'undefined' || window._arvdoul_auth?.currentUser?.uid !== uid) return;
          void setupRealtimeProfileRef.current(uid, window._arvdoul_auth.currentUser);
        }, 2500 * (retryCount + 1));
        profileSetupRetryTimersRef.current.set(uid, retryTimer);
      }
    }
  }, []);

  const setupRealtimeProfileRef = useRef(setupRealtimeProfile);
  useEffect(() => {
    setupRealtimeProfileRef.current = setupRealtimeProfile;
  }, [setupRealtimeProfile]);

  // Auth may resolve before userService finishes loading. Profile hydration is
  // independent of auth readiness and starts as soon as the service exists.
  useEffect(() => {
    userServiceRef.current = userService;
    authServiceRef.current = authService;
    if (!userService || !lastProfileUidRef.current || profileSubscriptionUidRef.current) return;
    const liveUser = typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser : null;
    if (liveUser?.uid === lastProfileUidRef.current) {
      void setupRealtimeProfileRef.current(liveUser.uid, liveUser);
    }
  }, [userService, authService]);

  useEffect(() => {
    if (!authService || listenerSetUp.current || !isMounted.current) return;
    
    const abortController = new AbortController();
    // Stable ref objects for the teardown path; values are read at cleanup time.
    const profileGenerationRef = profileListenerGenerationRef;
    const retryTimersRef = profileSetupRetryTimersRef;

    // Safety net: never leave the app stuck on an infinite loading/blank screen
    // if auth initialization hangs (e.g. a dynamic import that never resolves).
    // If a session is stored, give Firebase adequate time to restore tokens before timing out.
    const storedSession = typeof localStorage !== 'undefined' && (
      localStorage.getItem('arvdoul_has_session') === 'true' ||
      localStorage.getItem('arvdoul_uid') ||
      localStorage.getItem('uid')
    );
    let pendingGoogleRedirect = false;
    try {
      const rawRedirect = sessionStorage.getItem('arvdoul_google_redirect_pending');
      if (rawRedirect === '1') {
        pendingGoogleRedirect = true;
      } else if (rawRedirect) {
        const parsed = JSON.parse(rawRedirect);
        if (parsed && typeof parsed.at === 'number' && Date.now() - parsed.at <= 120000) {
          pendingGoogleRedirect = true;
        } else {
          sessionStorage.removeItem('arvdoul_google_redirect_pending');
        }
      }
    } catch {
      pendingGoogleRedirect = false;
    }
    let pendingAppleRedirect = false;
    try {
      const rawAppleRedirect = sessionStorage.getItem('arvdoul_apple_redirect_pending');
      if (rawAppleRedirect === '1') {
        pendingAppleRedirect = true;
      } else if (rawAppleRedirect) {
        const parsedApple = JSON.parse(rawAppleRedirect);
        if (parsedApple && typeof parsedApple.at === 'number' && Date.now() - parsedApple.at <= 120000) {
          pendingAppleRedirect = true;
        } else {
          sessionStorage.removeItem('arvdoul_apple_redirect_pending');
        }
      }
    } catch {
      pendingAppleRedirect = false;
    }
    const pendingOAuthRedirect = pendingGoogleRedirect || pendingAppleRedirect;
    let finishInitialAuthSpan = null;
    let warmSessionDemoted = false;
    const authReadyTimer = setTimeout(() => {
      finishInitialAuthSpan?.({
        reason: 'Auth ready watchdog elapsed before the first onAuthStateChanged callback',
      });
      finishInitialAuthSpan = null;
      // OAuth redirect responses need a longer window for Firebase to consume
      // the provider callback. Do not release profile surfaces as anonymous
      // while that hand-off is still pending.
      if (pendingGoogleRedirect) {
        setAuthError('Google sign-in is taking too long to return. Check your connection, then retry sign-in in Chrome.');
      } else if (pendingAppleRedirect) {
        setAuthError('Apple sign-in is taking too long to return. Check your connection, then retry sign-in in your browser.');
      }
      // A warm profile is a cache, not proof of a live session. If Firebase
      // never resolves online, do not leave a stale account authenticated
      // forever. Offline keeps the warm shell so the app remains usable.
      if (
        initialWarmSession &&
        !authResolutionMilestoneRef.current &&
        !pendingOAuthRedirect &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        try { clearSessionStores(); } catch (sessionError) { __log.warn('[Auth] warm-session teardown failed', sessionError?.message); }
        setUser(null);
        setUserProfile(null);
        prevProfileRef.current = null;
        lastProfileUidRef.current = null;
        initialProfileLoaded.current = false;
        try {
          localStorage.removeItem('arvdoul_has_session');
          localStorage.removeItem('arvdoul_uid');
          localStorage.removeItem('uid');
        } catch (storageError) { __log.warn('[Auth] session marker clear failed', storageError?.message); }
        setAuthError('Your session could not be verified. Please sign in again.');
        warmSessionDemoted = true;
      }
      setAuthInitialized(true);
      setLoading(false);
      setProfileResolved(true);
      setAuthState((prev) => (prev === AuthState.BOOTING || warmSessionDemoted ? AuthState.UNAUTHENTICATED : prev));
    }, pendingOAuthRedirect ? 15000 : (storedSession ? 4500 : 2500));
    
    finishInitialAuthSpan = startLoadSpan({
      category: 'auth',
      label: 'Resolve Firebase Auth session',
      reason: 'Awaiting authService.initialize() and initial onAuthStateChanged callback',
    });

    const setupAuthListener = async () => {
      try {
        const [, firebaseAuth] = await Promise.all([
          authService.initialize(),
          _eagerFirebaseAuthPromise,
        ]);
        if (!isMounted.current || abortController.signal.aborted) {
          finishInitialAuthSpan();
          return;
        }
        if (authService.googleRedirectError) {
          const redirectMessage = authService.googleRedirectError.message || 'Google sign-in could not be completed.';
          setAuthError(`Google sign-in could not be completed: ${redirectMessage}`);
        } else if (authService.appleRedirectError) {
          const appleRedirectMessage = authService.appleRedirectError.message || 'Apple sign-in could not be completed.';
          setAuthError(`Apple sign-in could not be completed: ${appleRedirectMessage}`);
        }

        const { onAuthStateChanged, onIdTokenChanged } = firebaseAuth;
        let auth = authService.auth;
        if (!auth) {
          const { getAuthInstance } = await import('../firebase/firebase.js');
          auth = await getAuthInstance();
        }
        if (!auth) throw new Error('Failed to get Firebase auth instance');

        const unsubscribeAuth = onAuthStateChanged(auth, async (firebaseUser) => {
          clearTimeout(authReadyTimer);
          finishInitialAuthSpan?.({
            reason: firebaseUser ? 'Signed-in user restored' : 'Anonymous / signed-out state confirmed',
          });
          finishInitialAuthSpan = null;
          if (!authResolutionMilestoneRef.current) {
            authResolutionMilestoneRef.current = true;
            markAppMilestone('authStateResolved', firebaseUser ? 'authenticated' : 'guest');
          }
          if (!isMounted.current) return;
          if (typeof window !== 'undefined') {
            // Canonical auth-session signal. AppBootstrap and other offline/queue
            // consumers subscribe to this instead of attaching a second
            // Firebase onAuthStateChanged listener.
            window.dispatchEvent(new CustomEvent('arvdoul:auth_changed', {
              detail: { uid: firebaseUser?.uid || null, signedIn: Boolean(firebaseUser) },
            }));
          }
          
          logger.debug('auth state changed', { signedIn: Boolean(firebaseUser) });
          navigationLock.current = true;
          
          if (firebaseUser) {
            isLoggingOutRef.current = false;
            // A different uid than the one we last loaded means the user
            // switched accounts (not a token refresh). Wipe the previous
            // account's stores before hydrating the new one.
            if (lastProfileUidRef.current && lastProfileUidRef.current !== firebaseUser.uid) {
              useProfileStore.getState().clear();
              useAnalyticsStore.getState().clear();
              useSearchStore.getState().clearSession();
              useVideoStore.getState().clearSession();
              // The in-memory service cache is keyed by uid; a leftover entry
              // from the departing account would be served to the new one.
              try {
                cacheManager.clear();
              } catch (cacheError) {
                __log.warn('Cache clear on account switch failed:', cacheError?.message);
              }
              // Device-local post/comment caches are not uid-scoped; purge them
              // so the departing account's posts do not bleed into the new one.
              try {
                purgeDeviceLocalContent();
              } catch (purgeError) {
                __log.warn('Local content purge on account switch failed:', purgeError?.message);
              }
              // Drop the departing account's queued offline writes, editor drafts,
              // and media URL caches so they cannot drain or leak into this session.
              const departingSwitchUid = lastProfileUidRef.current;
              purgeDepartingAccountQueues(departingSwitchUid).catch(logIgnored('src/context/AuthContext.jsx:accountSwitchPurge'));
              useMessagingStore.getState().reset();
              try { settingsService?.invalidate?.(lastProfileUidRef.current); } catch (err) { __log.warn('[Auth] settings cache invalidation on switch failed', err?.message); }
              import('../services/communityService.js')
                .then(({ getCommunityService }) => getCommunityService?.()?.clearCache?.())
                .catch((err) => __log.warn('[Auth] community cache clear on switch failed', err?.message));
              import('../services/notificationsService.js')
                .then(({ getNotificationsService }) => getNotificationsService?.()?.clearCache?.())
                .catch((err) => __log.warn('[Auth] notification cache clear on switch failed', err?.message));
              import('../services/userService.js')
                .then(({ getUserService }) => getUserService?.()?.clearCache?.())
                .catch((err) => __log.warn('[Auth] user cache clear on switch failed', err?.message));
              initialProfileLoaded.current = false;
              prevProfileRef.current = null;
              profileSetupRetryRef.current.delete(departingSwitchUid);
              // Relationship pages are authorized per viewer; a page cached for
              // the departing account must not be replayed to the next one.
              import('../services/socialGraphService.js')
                .then(({ getSocialGraphService }) => getSocialGraphService?.()?.clearCache?.())
                .catch((err) => __log.warn('[Auth] social graph cache clear on switch failed', err?.message));
            }
            lastProfileUidRef.current = firebaseUser.uid;
            try {
              localStorage.setItem('arvdoul_has_session', 'true');
              localStorage.setItem('arvdoul_uid', firebaseUser.uid);
              localStorage.setItem('uid', firebaseUser.uid);
            } catch (e) {
              __log.warn('Session marker write failed', e?.message);
            }

            // Instant frame-1 hydration from uid-scoped warm cache for returning completed accounts
            // BEFORE awaiting any getIdTokenResult() network refresh, so returning users render immediately.
            const userData = {
              uid: firebaseUser.uid,
              email: firebaseUser.email,
              emailVerified: firebaseUser.emailVerified,
              displayName: firebaseUser.displayName,
              photoURL: firebaseUser.photoURL,
              phoneNumber: firebaseUser.phoneNumber,
              authProvider: firebaseUser.providerData[0]?.providerId || 'unknown',
              metadata: {
                creationTime: firebaseUser.metadata.creationTime,
                lastSignInTime: firebaseUser.metadata.lastSignInTime
              },
              isNewUser: false
            };

            const warmProfile = !initialProfileLoaded.current
              ? readWarmProfile(firebaseUser.uid)
              : null;
            const hasPendingOnboarding = Boolean(getOnboardingSession(firebaseUser.uid));
            const canWarmBoot = Boolean(
              warmProfile &&
                warmProfile.uid === firebaseUser.uid &&
                warmProfile.isProfileComplete === true &&
                warmProfile.accountStatus !== 'banned' &&
                warmProfile.accountStatus !== 'suspended' &&
                !hasPendingOnboarding
            );

            setUser(userData);
            setAuthInitialized(true);

            if (canWarmBoot) {
              prevProfileRef.current = warmProfile;
              setUserProfile(warmProfile);
              syncUserWithAppStore(firebaseUser, warmProfile, setCurrentUserRef.current);
              setAuthState(AuthState.AUTHENTICATED);
              setLoading(false);
              setProfileResolved(true);
              initialProfileLoaded.current = true;
              markAppMilestone('warmProfileApplied', 'Instant frame-1 warm profile');
              markAppMilestone('cachedProfileApplied', 'Warm profile rendered before Firestore snapshot');
            } else if (!initialProfileLoaded.current) {
              setLoading(true);
              setProfileResolved(false);
              setAuthState(AuthState.BOOTING);
            }

            // A user who just verified their email can still hold an ID token minted before
            // verification, and Firestore rules read `email_verified` from that token.
            // Sync it in background for warm boots; only await upfront when freshly cold-signing-in via email.
            const syncVerificationClaim = async () => {
              try {
                const tokenResult = await firebaseUser.getIdTokenResult();
                if (firebaseUser.emailVerified && tokenResult?.claims?.email_verified !== true) {
                  await firebaseUser.getIdToken(true);
                }
              } catch (err) {
                __log.warn('Email-verification token refresh failed', { error: err?.message });
              }
            };
            const needsBlockingClaimSync =
              !canWarmBoot &&
              firebaseUser.emailVerified &&
              (userData.authProvider === 'password' || userData.authProvider === 'unknown');
            if (needsBlockingClaimSync) {
              await syncVerificationClaim();
            } else if (firebaseUser.emailVerified) {
              void syncVerificationClaim();
            }

            // A warm profile has already resolved the shell. Attach the live
            // listener in the background so a token/provider callback is not
            // held open by Firestore/IndexedDB initialization on that path.
            const profileSetup = setupRealtimeProfileRef.current(firebaseUser.uid, firebaseUser);
            if (canWarmBoot) {
              void profileSetup.catch((profileErr) => {
                __log.warn('[Auth] background profile listener setup failed', profileErr?.message);
              });
            } else {
              await profileSetup;
            }
            
          } else {
            isLoggingOutRef.current = true;
            // Clear the signed-out account's queued offline writes.
            const departingUid = lastProfileUidRef.current;
            if (departingUid) {
              purgeDepartingAccountQueues(departingUid).catch(logIgnored('src/context/AuthContext.jsx:1150'));
            }
            lastProfileUidRef.current = null;
            try {
              localStorage.removeItem('arvdoul_has_session');
              localStorage.removeItem('arvdoul_uid');
              localStorage.removeItem('uid');
              localStorage.removeItem('user');
            } catch (e) {
              __log.warn('Session marker clear failed', e?.message);
            }
            initialProfileLoaded.current = false;
            setUser(null);
            setUserProfile(null);
            prevProfileRef.current = null;
            profileGenerationRef.current++;
            if (unsubscribeProfileRef.current) unsubscribeProfileRef.current();
            profileSubscriptionUidRef.current = null;
            profileSetupInFlightRef.current = null;
            profileSetupRetryRef.current.delete(departingUid);
            clearDevLoadDiagnostics();
            clearSessionStores();
            AuthStorageManager.clearAll();
            clearOnboardingRequired();
            setAuthState(AuthState.UNAUTHENTICATED);
            setLoading(false);
            setProfileResolved(true);
            setAuthInitialized(true);
            logger.debug('auth state: signed out');
          }
          navigationLock.current = false;
        });
        
        // Token refresh listener
        const unsubscribeIdToken = onIdTokenChanged(auth, async (firebaseUser) => {
          if (!isMounted.current) return;
          if (firebaseUser && firebaseUser.uid === lastProfileUidRef.current) {
            // A forced token refresh is how email verification becomes visible
            // to Firestore rules. `onAuthStateChanged` does not fire for it, so
            // keep the context user in step or AppStateGuard keeps redirecting
            // a just-verified account back to /verify-email.
            setUser((prev) => prev ? {
              ...prev,
              emailVerified: firebaseUser.emailVerified,
              displayName: firebaseUser.displayName ?? prev.displayName,
              photoURL: firebaseUser.photoURL ?? prev.photoURL,
            } : prev);
            return;
          }
          if (!firebaseUser && lastProfileUidRef.current) {
            try {
              const { getAuth } = firebaseAuth;
              const currentAuth = getAuth();
              const currentUser = currentAuth.currentUser;
              // `currentUser?.getIdToken()` on a missing user is a no-op that
              // resolves successfully. Returning here left the React session
              // authenticated after the Firebase token disappeared, so every
              // subsequent Firestore read failed until a full reload.
              if (currentUser) {
                await currentUser.getIdToken(true);
                logger.debug('auth token refreshed');
                return;
              }
            } catch (refreshError) {
              __log.warn('Token refresh failed, signing out', refreshError);
            }
            
            logger.warn('auth token expired or account disabled; signing out');
            isLoggingOutRef.current = true;
            const expiredUid = lastProfileUidRef.current;
            lastProfileUidRef.current = null;
            if (expiredUid) {
              purgeDepartingAccountQueues(expiredUid).catch(logIgnored('src/context/AuthContext.jsx:1198'));
            }
            initialProfileLoaded.current = false;
            setUser(null);
            setUserProfile(null);
            profileListenerGenerationRef.current++;
            if (unsubscribeProfileRef.current) unsubscribeProfileRef.current();
            profileSubscriptionUidRef.current = null;
            profileSetupInFlightRef.current = null;
            profileSetupRetryRef.current.delete(expiredUid);
            clearDevLoadDiagnostics();
            clearSessionStores();
            AuthStorageManager.clearAll();
            debouncedToast('Session expired. Please sign in again.', 'info');
            setAuthState(AuthState.UNAUTHENTICATED);
            navigateRef.current('/login', { replace: true });
          }
        });
        
        if (!isMounted.current || abortController.signal.aborted) {
          unsubscribeAuth();
          unsubscribeIdToken();
          return;
        }

        unsubscribeAuthRef.current = unsubscribeAuth;
        unsubscribeIdTokenRef.current = unsubscribeIdToken;

        setSecurityChecks(prev => ({ ...prev, firebaseReady: true, authListenerActive: true }));
        listenerSetUp.current = true;
        logger.debug('auth listener attached');
        
      } catch (error) {
        if (!isMounted.current || abortController.signal.aborted) return;
        __log.error('❌ Auth listener setup failed:', error);
        setAuthError(error.message);
        debouncedToast('Authentication system error', 'error');
        setLoading(false);
        setAuthInitialized(true);
        setProfileResolved(true);
        setAuthState(AuthState.ERROR);
      }
    };
    
    setupAuthListener();
    
    return () => {
      abortController.abort();
      clearTimeout(authReadyTimer);
      finishInitialAuthSpan?.({ reason: 'Auth listener effect torn down' });
      finishInitialAuthSpan = null;
      if (unsubscribeAuthRef.current) unsubscribeAuthRef.current();
      if (unsubscribeIdTokenRef.current) unsubscribeIdTokenRef.current();
      if (unsubscribeProfileRef.current) unsubscribeProfileRef.current();
      profileGenerationRef.current++;
      profileSubscriptionUidRef.current = null;
      profileSetupInFlightRef.current = null;
      for (const timer of retryTimersRef.current.values()) clearTimeout(timer);
      retryTimersRef.current.clear();
      unsubscribeAuthRef.current = null;
      unsubscribeIdTokenRef.current = null;
      unsubscribeProfileRef.current = null;
      listenerSetUp.current = false;
    };
    // `user` is NOT in dependencies – prevents re‑subscription on every profile change
  }, [authService, clearSessionStores, initialWarmSession]);

  const signUpWithEmailPassword = useCallback(async (email, password, profileData = {}) => {
    return runOnce(`signup_${email}`, async () => {
      if (!authService) throw new Error('Auth service not ready');
      navigationLock.current = true;
      try {
        setIsSignupInProgress(true);
        setError(null);
        const result = await authService.createUserWithEmailPassword(email, password, profileData);
        if (!result.success) throw new Error(result.error || 'Email signup failed');
        markOnboardingRequired(result.user?.uid || result.user?.userId, { method: 'email' });
        AuthStorageManager.set('email_auth_data', {
          userId: result.user.userId,
          email: result.user.email,
          requiresVerification: true,
          profileData,
          isUnverified: true,
          createdAt: Date.now(),
          flow: 'signup'
        });
        AuthStorageManager.set('pending_profile_creation', {
          userId: result.user.userId,
          method: 'email',
          userData: result.user,
          profileData,
          timestamp: Date.now(),
          requiresVerification: true
        });
        toast.success('Account created! Please verify your email.');
        return { success: true, user: result.user, requiresVerification: true };
      } catch (error) {
        __log.error('❌ Email signup error:', error);
        const errorMessage = normalizeFirebaseError(error);
        debouncedToast(errorMessage, 'error');
        throw error;
      } finally {
        if (isMounted.current) setIsSignupInProgress(false);
        navigationLock.current = false;
      }
    });
  }, [authService]);

  const signInWithEmailPassword = useCallback(async (email, password, options = {}) => {
    return runOnce(`login_${email}`, async () => {
      if (!authService) throw new Error('Auth service not ready');
      navigationLock.current = true;
      try {
        setError(null);
        const result = await authService.signInWithEmailPassword(email, password, options);
        // Second factor required: hand the resolver back to the caller so the
        // screen can collect the TOTP code. Do NOT treat this as a login.
        if (result?.requiresMFA) {
          return { success: false, requiresMFA: true, resolver: result.resolver, hints: result.hints };
        }
        if (!result.success) throw new Error(result.error || 'Failed to sign in');
        if (result.requiresVerification || result.user?.isUnverified) {
          AuthStorageManager.set('email_not_verified_user', {
            email,
            userId: result.user.uid,
            requiresVerification: true,
            fromLogin: true,
            userData: result.user
          });
          debouncedToast('Please verify your email to access all features.', 'info');
          return { ...result, requiresVerification: true };
        }
        toast.success('Welcome back!');
        return result;
      } catch (error) {
        __log.error('❌ Email sign in failed:', error);
        const errorMessage = normalizeFirebaseError(error);
        if (error.code === 'auth/email-not-verified') {
          AuthStorageManager.set('email_not_verified_user', {
            email,
            userId: error.originalError?.userId,
            requiresVerification: true,
            fromLogin: true
          });
          debouncedToast('Please verify your email before logging in.', 'info');
          return { success: false, requiresVerification: true };
        }
        debouncedToast(errorMessage, 'error');
        throw error;
      } finally {
        navigationLock.current = false;
      }
    });
  }, [authService]);

  const verifyMFAAndSignIn = useCallback(async (resolver, code, selectedIndex = 0) => {
    return runOnce('mfa_verify', async () => {
      if (!authService) throw new Error('Auth service not ready');
      try {
        setError(null);
        const result = await authService.verifyMFAAndSignIn(resolver, code, selectedIndex);
        if (!result.success) throw new Error(result.error || 'Verification failed');
        toast.success('Welcome back!');
        return result;
      } catch (error) {
        const errorMessage = normalizeFirebaseError(error);
        debouncedToast(errorMessage, 'error');
        throw error;
      }
    });
  }, [authService]);

  const signInWithGoogle = useCallback(async (options = {}) => {
    return runOnce('google_login', async () => {
      if (!authService) throw new Error('Auth service not ready');
      navigationLock.current = true;
      try {
        setIsSignupInProgress(true);
        setError(null);
        setAuthError(null);
        const result = await authService.signInWithGoogle(options);
        if (result?.redirecting) {
          toast.info('Redirecting to Google Sign-In...');
          return result;
        }
        if (!result.success) throw new Error(result.error || 'Google auth failed');
        const needsSetup = Boolean(
          result.isNewUser ||
          result.user?.isProfileComplete === false ||
          result.user?.requiresProfileCompletion === true
        );
        if (needsSetup) {
          markOnboardingRequired(result.user?.uid, { method: 'google' });
          AuthStorageManager.set('pending_profile_creation', {
            userId: result.user.uid,
            method: 'google',
            userData: result.user,
            timestamp: Date.now(),
            emailVerified: Boolean(result.user?.emailVerified),
            requiresProfile: true
          });
          toast.success('Welcome to Arvdoul! Complete your profile.');
        } else {
          clearOnboardingRequired();
          toast.success('Welcome back!');
        }
        return result;
      } catch (error) {
        __log.error('❌ Google auth error:', error);
        if (error.code !== 'auth/popup-closed-by-user' && error.code !== 'auth/cancelled-popup-request') {
          const errorMessage = normalizeFirebaseError(error);
          debouncedToast(errorMessage, 'error');
          setError(errorMessage);
        }
        throw error;
      } finally {
        if (isMounted.current) setIsSignupInProgress(false);
        navigationLock.current = false;
      }
    });
  }, [authService]);

  const signInWithApple = useCallback(async (options = {}) => {
    return runOnce('apple_login', async () => {
      if (!authService) throw new Error('Auth service not ready');
      navigationLock.current = true;
      try {
        setIsSignupInProgress(true);
        setError(null);
        setAuthError(null);
        const result = await authService.signInWithApple(options);
        if (result?.redirecting) {
          toast.info('Redirecting to Sign in with Apple...');
          return result;
        }
        if (!result.success) throw new Error(result.error || 'Apple auth failed');
        const needsSetup = Boolean(
          result.isNewUser ||
          result.user?.isProfileComplete === false ||
          result.user?.requiresProfileCompletion === true
        );
        if (needsSetup) {
          markOnboardingRequired(result.user?.uid, { method: 'apple' });
          AuthStorageManager.set('pending_profile_creation', {
            userId: result.user.uid,
            method: 'apple',
            userData: result.user,
            timestamp: Date.now(),
            emailVerified: Boolean(result.user?.emailVerified),
            requiresProfile: true
          });
          toast.success('Welcome to Arvdoul! Complete your profile.');
        } else {
          clearOnboardingRequired();
          toast.success('Welcome back!');
        }
        return result;
      } catch (error) {
        __log.error('❌ Apple auth error:', { code: error?.code || null });
        if (error?.code !== 'auth/popup-closed-by-user' && error?.code !== 'auth/cancelled-popup-request') {
          const errorMessage = error?.message || normalizeFirebaseError(error);
          debouncedToast(errorMessage, 'error');
          setError(errorMessage);
        }
        throw error;
      } finally {
        if (isMounted.current) setIsSignupInProgress(false);
        navigationLock.current = false;
      }
    });
  }, [authService]);

  const linkAppleAccount = useCallback(async (options = {}) => {
    return runOnce('apple_link', async () => {
      if (!authService) throw new Error('Auth service not ready');
      const result = await authService.linkAppleAccount(options);
      if (result?.redirecting) {
        toast.info('Redirecting to Apple to connect your account...');
        return result;
      }
      const liveUser = authService.getCurrentUser?.();
      if (liveUser && isMounted.current) {
        setUser(liveUser);
        syncUserWithAppStore(liveUser, prevProfileRef.current, setCurrentUserRef.current);
      }
      return result;
    });
  }, [authService]);

  const reauthenticateForLinking = useCallback(async (options = {}) => {
    return runOnce('reauth_link', async () => {
      if (!authService) throw new Error('Auth service not ready');
      return await authService.reauthenticateForLinking(options);
    });
  }, [authService]);

  const unlinkAuthProvider = useCallback(async (providerId) => {
    return runOnce(`unlink_${providerId}`, async () => {
      if (!authService) throw new Error('Auth service not ready');
      const result = await authService.unlinkAuthProvider(providerId);
      const liveUser = authService.getCurrentUser?.();
      if (liveUser && isMounted.current) {
        setUser(liveUser);
        syncUserWithAppStore(liveUser, prevProfileRef.current, setCurrentUserRef.current);
      }
      return result;
    });
  }, [authService]);

  const getLinkedProviders = useCallback(() => {
    return authService?.getLinkedProviders?.() || [];
  }, [authService]);

  const signInWithAppleNativeCredential = useCallback(async (payload) => {
    return runOnce('apple_native_login', async () => {
      if (!authService) throw new Error('Auth service not ready');
      navigationLock.current = true;
      try {
        setIsSignupInProgress(true);
        setError(null);
        setAuthError(null);
        const result = await authService.signInWithAppleNativeCredential(payload);
        if (!result.success) throw new Error(result.error || 'Apple auth failed');
        const needsSetup = Boolean(
          result.isNewUser ||
          result.user?.isProfileComplete === false ||
          result.user?.requiresProfileCompletion === true
        );
        if (needsSetup) {
          markOnboardingRequired(result.user?.uid, { method: 'apple' });
          AuthStorageManager.set('pending_profile_creation', {
            userId: result.user.uid,
            method: 'apple',
            userData: result.user,
            timestamp: Date.now(),
            emailVerified: Boolean(result.user?.emailVerified),
            requiresProfile: true
          });
          toast.success('Welcome to Arvdoul! Complete your profile.');
        } else {
          clearOnboardingRequired();
          toast.success('Welcome back!');
        }
        return result;
      } catch (error) {
        __log.error('❌ Native Apple auth error:', { code: error?.code || null });
        if (error?.code !== 'auth/popup-closed-by-user' && error?.code !== 'auth/cancelled-popup-request') {
          const errorMessage = error?.message || normalizeFirebaseError(error);
          debouncedToast(errorMessage, 'error');
          setError(errorMessage);
        }
        throw error;
      } finally {
        if (isMounted.current) setIsSignupInProgress(false);
        navigationLock.current = false;
      }
    });
  }, [authService]);

  const sendPhoneVerificationCode = useCallback(async (phoneNumber, recaptchaVerifier) => {
    return runOnce(`phone_send_${phoneNumber}`, async () => {
      if (!authService) throw new Error('Auth service not ready');
      navigationLock.current = true;
      try {
        setIsSignupInProgress(true);
        setError(null);
        const result = await authService.sendPhoneVerificationCode(phoneNumber, recaptchaVerifier);
        if (!result.success) throw new Error(result.error || 'Failed to send code');
        AuthStorageManager.set('phone_verification_data', {
          verificationId: result.verificationId,
          phoneNumber: result.phoneNumber,
          sentAt: Date.now()
        });
        toast.success(`Code sent to ${result.phoneNumber}`);
        return result;
      } catch (error) {
        __log.error('❌ Phone verification failed:', error);
        const errorMessage = normalizeFirebaseError(error);
        debouncedToast(errorMessage, 'error');
        throw error;
      } finally {
        if (isMounted.current) setIsSignupInProgress(false);
        navigationLock.current = false;
      }
    });
  }, [authService]);

  const verifyPhoneOTP = useCallback(async (verificationId, otp, step1Data = null) => {
    return runOnce(`phone_verify_${verificationId}`, async () => {
      if (!authService) throw new Error('Auth service not ready');
      navigationLock.current = true;
      try {
        setError(null);
        const result = await authService.verifyPhoneOTP(verificationId, otp, step1Data);
        if (!result.success) throw new Error(result.error || 'Failed to verify OTP');
        const isPhoneComplete = result.user?.isProfileComplete !== false && result.user?.requiresProfileCompletion !== true && !result.isNewUser;
        if (result.isNewUser || !isPhoneComplete) {
          markOnboardingRequired(result.user?.uid, { method: 'phone' });
          AuthStorageManager.set('pending_profile_creation', {
            userId: result.user.uid,
            method: 'phone',
            userData: result.user,
            timestamp: Date.now(),
            phoneVerified: true
          });
          toast.success('Phone verified! Complete your profile.');
        } else {
          clearOnboardingRequired();
          toast.success('Phone number verified!');
        }
        return result;
      } catch (error) {
        __log.error('❌ OTP verification failed:', error);
        const errorMessage = normalizeFirebaseError(error);
        debouncedToast(errorMessage, 'error');
        throw error;
      } finally {
        navigationLock.current = false;
      }
    });
  }, [authService]);

  const checkEmailVerification = useCallback(async (userId) => {
    if (!authService) throw new Error('Auth service not ready');
    try {
      const result = await authService.checkEmailVerification(userId);
      if (result.verified && result.user) {
        // The Auth listener does not re-emit on a `reload()`; update the context
        // identity here so AppStateGuard stops treating a verified account as
        // unverified on the very next render.
        setUser((prev) => ({
          ...(prev || {}),
          ...result.user,
          emailVerified: true,
          authProvider: prev?.authProvider || result.user.authProvider || 'email',
        }));
        if (result.profile) {
          prevProfileRef.current = result.profile;
          setUserProfile(result.profile);
        }
        AuthStorageManager.setVerified(userId);
        AuthStorageManager.remove('email_not_verified_user');
        AuthStorageManager.remove('email_auth_data');
        toast.success('Email verified! Welcome back.');
        return { ...result, hasProfile: !!result.profile, profileComplete: result.profile?.isProfileComplete };
      }
      return result;
    } catch (error) {
      __log.error('❌ Email verification check failed:', error);
      return { verified: false, error: error.message };
    }
  }, [authService]);

  const resendEmailVerification = useCallback(async (userId) => {
    if (!authService) throw new Error('Auth service not ready');
    try {
      const result = await authService.resendEmailVerification(userId);
      toast.success('Verification email resent!');
      return result;
    } catch (error) {
      __log.error('❌ Failed to resend verification:', error);
      const errorMessage = normalizeFirebaseError(error);
      debouncedToast(errorMessage, 'error');
      throw error;
    }
  }, [authService]);

  const createUserProfile = useCallback(async (profileData) => {
    return runOnce(`create_profile_${user?.uid}`, async () => {
      if (!userService || !user) throw new Error('Services not ready');
      navigationLock.current = true;
      try {
        const result = await userService.createUserProfile(user.uid, {
          ...profileData,
          // `user.emailVerified || true` was a constant `true` — it fabricated a
          // verified email on every profile (and the `|| true` meant a false
          // Firebase value could never be represented). Carry the real value.
          emailVerified: Boolean(user.emailVerified),
          phoneVerified: Boolean(user.phoneNumber),
          authProvider: user.authProvider || 'email',
          isProfileComplete: true
        });
        if (isMounted.current && result.profile) setUserProfile(result.profile);
        AuthStorageManager.clearAll();
        AuthStorageManager.setVerified(user.uid, 'profile_complete');
        clearOnboardingRequired();
        toast.success('Profile created successfully! Welcome to Arvdoul.');
        return { ...result, success: true };
      } catch (error) {
        __log.error('❌ Profile creation failed:', error);
        const errorMessage = normalizeFirebaseError(error);
        debouncedToast(errorMessage, 'error');
        throw error;
      } finally {
        navigationLock.current = false;
      }
    });
  }, [userService, user]);

  const updateUserProfile = useCallback(async (updates, options = {}) => {
    if (!userService || !user) throw new Error('Services not ready');
    try {
      const result = options?.stateOnly
        ? { success: true, updatedFields: updates }
        : await userService.updateUserProfile(user.uid, updates);
      const patched = {
        ...(result?.updatedFields || updates),
        ...(options?.statePatch || {}),
      };
      if (isMounted.current) {
        setUserProfile((prev) => {
          const next = { ...(prev || {}), ...patched };
          prevProfileRef.current = next;
          syncUserWithAppStore(user, next, setCurrentUserRef.current);
          writeWarmProfile(user.uid, next);
          return next;
        });
      }
      if (!options?.silent) {
        toast.success('Profile updated!');
      }
      return result;
    } catch (error) {
      if (!options?.silent) {
        const errorMessage = normalizeFirebaseError(error);
        debouncedToast(errorMessage, 'error');
      }
      throw error;
    }
  }, [userService, user]);

  const sendPasswordResetEmail = useCallback(async (email) => {
    return runOnce(`reset_${email}`, async () => {
      if (!authService) throw new Error('Auth service not ready');
      navigationLock.current = true;
      try {
        const result = await authService.sendPasswordResetEmail(email);
        AuthStorageManager.set('password_reset_attempt', { email, timestamp: Date.now() });
        toast.success('Password reset email sent! Check your inbox.');
        return result;
      } catch (error) {
        __log.error('❌ Password reset failed:', error);
        const errorMessage = normalizeFirebaseError(error);
        debouncedToast(errorMessage, 'error');
        throw error;
      } finally {
        navigationLock.current = false;
      }
    });
  }, [authService]);

  const confirmPasswordReset = useCallback(async (actionCode, newPassword) => {
    if (!authService) throw new Error('Auth service not ready');
    navigationLock.current = true;
    try {
      const result = await authService.confirmPasswordReset(actionCode, newPassword);
      AuthStorageManager.remove('password_reset_attempt');
      toast.success('Password reset successful! You can now login.');
      setTimeout(() => {
        navigateRef.current('/login', {
          state: { passwordResetSuccess: true },
          replace: true
        });
      }, 1500);
      return result;
    } catch (error) {
      __log.error('❌ Password reset confirmation failed:', error);
      const errorMessage = normalizeFirebaseError(error);
      debouncedToast(errorMessage, 'error');
      throw error;
    } finally {
      navigationLock.current = false;
    }
  }, [authService]);

  const createRecaptchaVerifier = useCallback(async (containerId, options = {}) => {
    if (!authService) throw new Error('Auth service not ready');
    try {
      return await authService.createRecaptchaVerifier(containerId, options);
    } catch (error) {
      __log.error('❌ Failed to create reCAPTCHA:', error);
      throw error;
    }
  }, [authService]);
  
  const cleanupRecaptchaVerifier = useCallback((containerId) => {
    if (!authService) return;
    try {
      authService.cleanupRecaptchaVerifier(containerId);
    } catch (error) {
      __log.warn('Failed to cleanup reCAPTCHA:', error);
    }
  }, [authService]);

  useEffect(() => {
    const uid = user?.uid || null;
    if (!uid || typeof window === 'undefined') return undefined;

    const applyProgressionEvent = (evt) => {
      const detail = evt?.detail;
      if (!detail || (detail.userId && detail.userId !== uid)) return;
      const xpVal = detail.experience != null && Number.isFinite(Number(detail.experience))
        ? Number(detail.experience)
        : null;
      const lvlVal = detail.newLevel != null && Number.isFinite(Number(detail.newLevel))
        ? Number(detail.newLevel)
        : null;
      const coinDelta = detail.coinReward != null && Number.isFinite(Number(detail.coinReward))
        ? Number(detail.coinReward)
        : 0;
      const patch = {
        ...(xpVal !== null ? { experience: xpVal } : {}),
        ...(lvlVal !== null ? { level: lvlVal } : {}),
        ...(detail.activeStreak != null ? { activeStreak: detail.activeStreak } : {}),
        ...(detail.activeDaysCount != null ? { activeDaysCount: detail.activeDaysCount } : {}),
        ...(detail.lastActiveDay ? { lastActiveDay: detail.lastActiveDay } : {}),
        ...(Number.isFinite(Number(detail.reputation)) ? { reputation: Number(detail.reputation), reputationScore: Number(detail.reputationScore ?? detail.reputation) } : {}),
        ...(detail.reputationTier ? { reputationTier: detail.reputationTier } : {}),
        ...(Number.isFinite(Number(detail.influence)) ? { influence: Number(detail.influence), influenceScore: Number(detail.influenceScore ?? detail.influence) } : {}),
        ...(Number.isFinite(Number(detail.contribution)) ? { contribution: Number(detail.contribution), contributionScore: Number(detail.contributionScore ?? detail.contribution) } : {}),
      };
      if (Object.keys(patch).length === 0 && coinDelta <= 0) return;

      const baseProfile = prevProfileRef.current && (prevProfileRef.current.uid === uid || prevProfileRef.current.id === uid)
        ? prevProfileRef.current
        : (userProfile && (userProfile.uid === uid || userProfile.id === uid) ? userProfile : null);
      if (baseProfile) {
        const nextCoins = coinDelta > 0 && typeof baseProfile.coins === 'number'
          ? baseProfile.coins + coinDelta
          : baseProfile.coins;
        const updated = {
          ...baseProfile,
          ...patch,
          ...(nextCoins !== undefined ? { coins: nextCoins } : {}),
        };
        prevProfileRef.current = updated;
        setUserProfile(updated);
        syncUserWithAppStore(user, updated, setCurrentUserRef.current);
        if (updated.isProfileComplete === true || updated.profileCompletedAt) {
          writeWarmProfile(uid, updated);
        }
      }

      const nextInfo = xpVal !== null ? getLevelInfo(xpVal) : null;
      useProfileStore.setState((s) => {
        const next = {};
        if (s.profile && (s.profile.uid === uid || s.profile.id === uid)) {
          next.profile = { ...s.profile, ...patch };
          if (xpVal !== null) next.experience = xpVal;
          if (lvlVal !== null) next.level = lvlVal;
          if (nextInfo) next.levelInfo = nextInfo;
          if (coinDelta > 0 && typeof s.balance === 'number') {
            next.balance = s.balance + coinDelta;
          }
        } else if (s.isOwner) {
          if (xpVal !== null) next.experience = xpVal;
          if (lvlVal !== null) next.level = lvlVal;
          if (nextInfo) next.levelInfo = nextInfo;
          if (coinDelta > 0 && typeof s.balance === 'number') {
            next.balance = s.balance + coinDelta;
          }
        }
        return Object.keys(next).length > 0 ? next : s;
      });
      patchCachedProfile(uid, patch);
      if (detail.leveledUp && lvlVal !== null) {
        const levelToastKey = `arvdoul_lvl_toast_${uid}_${lvlVal}`;
        let alreadyShown = false;
        try {
          alreadyShown = sessionStorage.getItem(levelToastKey) === '1';
          if (!alreadyShown) sessionStorage.setItem(levelToastKey, '1');
        } catch (error) { logIgnored('src/context/AuthContext.jsx:2155')(error); /* ignore */ }
        if (!alreadyShown) {
          const rankLabel = getLevelInfo(xpVal ?? 0)?.title;
          const coinSuffix = coinDelta > 0 ? ` (+${coinDelta} coins)` : '';
          toast.success(`Level ${lvlVal}${rankLabel ? ` · ${rankLabel}` : ''} unlocked!${coinSuffix}`, {
            id: `level-up-${uid}-${lvlVal}`,
          });
        }
      } else if (
        detail.xpAwarded > 0 &&
        detail.action === 'daily_login'
      ) {
        const dailyToastKey = `arvdoul_daily_xp_toast_${uid}_${new Date().toISOString().slice(0, 10)}`;
        let alreadyShown = false;
        try {
          alreadyShown = sessionStorage.getItem(dailyToastKey) === '1';
          if (!alreadyShown) sessionStorage.setItem(dailyToastKey, '1');
        } catch (error) { logIgnored('src/context/AuthContext.jsx:2172')(error); /* ignore */ }
        if (!alreadyShown) {
          toast.success(`+${detail.xpAwarded} XP daily login bonus!`, {
            id: `daily-xp-${uid}`,
          });
        }
      }
    };

    const handleVisibilityRollover = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const curProfile = prevProfileRef.current;
      if (!curProfile || (curProfile.uid && curProfile.uid !== uid)) return;
      const today = new Date().toISOString().slice(0, 10);
      const dailyKey = `${uid}:${today}`;
      if (curProfile.lastActiveDay === today || _attemptedDailyLogin.has(dailyKey)) return;
      try {
        if (localStorage.getItem(`arvdoul_daily_login_verified_${uid}`) === today) return;
      } catch (error) { logIgnored('src/context/AuthContext.jsx:2190')(error); /* ignore */ }
      _attemptedDailyLogin.add(dailyKey);
      import('../services/levelSystemService.js')
        .then(({ levelSystemService }) => levelSystemService.recordActiveDay({ userId: uid }))
        .then((res) => {
          if (res?.success) {
            userService?._markRecordedActiveDay?.(uid, today);
          }
        })
        .catch(() => {
          _attemptedDailyLogin.delete(dailyKey);
          userService?._clearRecordedActiveDay?.(uid, today);
        });
    };

    window.addEventListener('arvdoul:xp_updated', applyProgressionEvent);
    window.addEventListener('arvdoul:level_up', applyProgressionEvent);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityRollover);
    }
    return () => {
      window.removeEventListener('arvdoul:xp_updated', applyProgressionEvent);
      window.removeEventListener('arvdoul:level_up', applyProgressionEvent);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityRollover);
      }
    };
  }, [user, userProfile, userService]);

  useEffect(() => {
    const uid = user?.uid;
    if (!uid) return undefined;
    import('../services/notificationsService.js')
      .then(({ getNotificationsService }) => {
        const service = getNotificationsService?.();
        // A permission granted in an earlier session had no device token until
        // the user re-toggled push in Settings. Register silently on sign-in;
        // this never prompts. `ensurePushRegistration` also initializes the
        // service, so a rejected init has exactly one handler.
        service?.ensurePushRegistration?.(uid)
          .catch((err) => __log.warn('[Auth] push registration failed', err?.message));
      })
      .catch((err) => __log.warn('[Auth] notifications bootstrap failed', err?.message));
    return undefined;
  }, [user?.uid]);

  // Keep `user_presence/{uid}` fresh while the user is actively interacting
  // (240s < 5m staleness threshold), and skip writes on idle open tabs.
  const lastPresenceBeatRef = useRef(0);
  const lastPresenceActivityRef = useRef(Date.now());
  useEffect(() => {
    const activeUid = user?.uid;
    if (!activeUid || !userService?.updateLastActive) return undefined;

    lastPresenceActivityRef.current = Date.now();
    const markActivity = () => {
      lastPresenceActivityRef.current = Date.now();
    };

    const beat = (force = false, requireRecentActivity = false) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (requireRecentActivity && now - lastPresenceActivityRef.current > 5 * 60 * 1000) return;
      if (!force && now - lastPresenceBeatRef.current < 90 * 1000) return;
      lastPresenceBeatRef.current = now;
      userService.updateLastActive(activeUid, { skipActiveDay: true }).catch(logIgnored('AuthContext:presence'));
    };

    beat(true, false);
    const interval = setInterval(() => beat(true, true), 240 * 1000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        lastPresenceActivityRef.current = Date.now();
        beat(false, false);
      }
    };
    const handleFocus = () => {
      lastPresenceActivityRef.current = Date.now();
      beat(false, false);
    };
    const handlePageHide = () => {
      userService.setOfflinePresence?.(activeUid)?.catch?.(logIgnored('AuthContext:offline-presence'));
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleFocus);
      window.addEventListener('pagehide', handlePageHide);
      window.addEventListener('pointerdown', markActivity, { passive: true });
      window.addEventListener('keydown', markActivity, { passive: true });
    }

    return () => {
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleFocus);
        window.removeEventListener('pagehide', handlePageHide);
        window.removeEventListener('pointerdown', markActivity);
        window.removeEventListener('keydown', markActivity);
      }
    };
  }, [user?.uid, userService]);

  const signOut = useCallback(async ({ redirectTo = '/' } = {}) => {
    if (!authService) throw new Error('Auth service not ready');
    navigationLock.current = true;
    isLoggingOutRef.current = true;
    try {
      // Deregister this device's FCM token before the session ends, while the
      // rules still authorise the write (push_tokens/{uid}/devices/{deviceId}
      // is owner-gated). Otherwise a signed-out device keeps receiving the
      // account's push notifications. Best-effort: never block sign-out.
      const uidForToken = authService?.getCurrentUser?.()?.uid || user?.uid;
      if (uidForToken) {
        await raceWithTimeout(
          userService?.setOfflinePresence?.(uidForToken),
          450,
          { fallback: null, adaptive: false },
        ).catch(logIgnored('AuthContext:presence'));
        import('../services/notificationsService.js')
          .then(({ getNotificationsService }) => getNotificationsService().removePushToken(uidForToken))
          .catch((err) => __log.warn('[Auth] push-token cleanup on logout failed', err?.message));
        import('../services/callableService.js')
          .then(({ callFunction, FUNCTIONS }) =>
            callFunction(FUNCTIONS.REVOKE_DEVICE_SESSION, { deviceId: getOrCreateDeviceId() })
          )
          .catch((err) => __log.warn('[Auth] device session revoke on logout failed', err?.message));
      }
      await authService.signOut();
      if (isMounted.current) {
        setUser(null);
        setUserProfile(null);
        setIsSignupInProgress(false);
      }
      clearSessionStores();
      if (uidForToken) {
        purgeDepartingAccountQueues(uidForToken).catch(logIgnored('src/context/AuthContext.jsx:1651'));
      }
      try {
        localStorage.removeItem('arvdoul_has_session');
        localStorage.removeItem('arvdoul_uid');
        localStorage.removeItem('uid');
        localStorage.removeItem('user');
      } catch (e) {
        __log.warn('Sign-out session marker clear failed', e?.message);
      }
      AuthStorageManager.clearAll();
      clearOnboardingRequired();
      broadcastRef.current?.postMessage({ type: 'signOut' });
      toast.success('Signed out successfully');
      if (redirectTo) {
        setTimeout(() => navigateRef.current(redirectTo, { replace: true }), 300);
      }
    } catch (error) {
      __log.error('❌ Sign out failed:', error);
      debouncedToast('Failed to sign out', 'error');
      throw error;
    } finally {
      navigationLock.current = false;
      isLoggingOutRef.current = false;
    }
  }, [authService, clearSessionStores, user?.uid, userService]);

  const getCurrentUser = useCallback(() => user, [user]);
  const clearError = useCallback(() => setError(null), []);
  const resetSignupState = useCallback(() => {
    setIsSignupInProgress(false);
    AuthStorageManager.clearAll();
  }, []);

  const isProfileComplete = useMemo(
    () => computeProfileComplete(user, userProfile, { profileResolved }),
    [user, userProfile, profileResolved]
  );

  const needsOnboarding = useMemo(
    () => computeNeedsOnboarding({
      authUser: user,
      profile: userProfile,
      profileResolved,
      isSignupInProgress,
    }),
    [user, userProfile, profileResolved, isSignupInProgress]
  );

  const checkAuthState = useCallback(() => ({
    isAuthenticated: !!user,
    isEmailVerified: !!(user && user.emailVerified),
    isProfileComplete: computeProfileComplete(user, userProfile, { profileResolved }),
    needsOnboarding: computeNeedsOnboarding({
      authUser: user,
      profile: userProfile,
      profileResolved,
      isSignupInProgress,
    }),
    profileResolved,
    hasPendingProfile: !!AuthStorageManager.get('pending_profile_creation'),
    requiresVerification: !!AuthStorageManager.get('email_not_verified_user'),
    authState,
  }), [user, userProfile, authState, profileResolved, isSignupInProgress]);

  const prewarmGoogleAuth = useCallback(
    () => authService?.prewarmGoogleAuth?.() ?? Promise.resolve(false),
    [authService]
  );

  const prewarmAppleAuth = useCallback(
    () => authService?.prewarmAppleAuth?.() ?? Promise.resolve(false),
    [authService]
  );

  const requiresEmailVerification = useMemo(() => {
    if (!user || user.emailVerified) return false;
    const provider = String(user.authProvider || '').toLowerCase();
    const hasVerifiedOAuthProvider = Array.isArray(user.providerData) && user.providerData.some((p) => {
      const id = String(p?.providerId || '').toLowerCase();
      return id === 'google.com' || id === 'apple.com' || id === 'phone';
    });
    if (hasVerifiedOAuthProvider || provider.includes('google') || provider.includes('apple') || provider.includes('phone')) {
      return false;
    }
    return true;
  }, [user]);

  const contextValue = useMemo(() => ({
    user,
    userProfile,
    loading,
    error,
    authError,
    isSignupInProgress,
    authInitialized,
    profileResolved,
    needsOnboarding,
    securityChecks,
    authService,
    userService,
    authState,
    isAuthenticated: !!user,
    isEmailVerified: !!(user && user.emailVerified),
    isProfileComplete,
    requiresEmailVerification,
    signInWithEmailPassword,
    verifyMFAAndSignIn,
    signUpWithEmailPassword,
    signInWithGoogle,
    prewarmGoogleAuth,
    signInWithApple,
    prewarmAppleAuth,
    linkAppleAccount,
    reauthenticateForLinking,
    unlinkAuthProvider,
    getLinkedProviders,
    signInWithAppleNativeCredential,
    sendPhoneVerificationCode,
    verifyPhoneOTP,
    signOut,
    checkEmailVerification,
    resendEmailVerification,
    sendPasswordResetEmail,
    confirmPasswordReset,
    createRecaptchaVerifier,
    cleanupRecaptchaVerifier,
    createUserProfile,
    updateUserProfile,
    getCurrentUser,
    clearError,
    resetSignupState,
    checkAuthState
  }), [
    user, userProfile, loading, error, authError, isSignupInProgress, authInitialized,
    profileResolved, needsOnboarding, isProfileComplete, requiresEmailVerification,
    securityChecks, authService, userService, authState,
    signInWithEmailPassword, verifyMFAAndSignIn, signUpWithEmailPassword, signInWithGoogle,
    prewarmGoogleAuth, signInWithApple, prewarmAppleAuth, linkAppleAccount,
    reauthenticateForLinking, unlinkAuthProvider, getLinkedProviders, signInWithAppleNativeCredential,
    sendPhoneVerificationCode, verifyPhoneOTP, signOut, checkEmailVerification,
    resendEmailVerification, sendPasswordResetEmail, confirmPasswordReset,
    createRecaptchaVerifier, cleanupRecaptchaVerifier, createUserProfile,
    updateUserProfile, getCurrentUser, clearError, resetSignupState, checkAuthState
  ]);

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
}

export { AuthContext, useAuth, useOptionalAuth };
