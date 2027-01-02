import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/app/AppBootstrap.jsx

import { Suspense, useEffect, useRef, useState } from "react";
import { BrowserRouter, useLocation } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { CheckCircle2, AlertCircle, AlertTriangle, Info, X } from 'lucide-react';
import { ThemeProvider, useTheme } from '../context/ThemeContext.jsx';
import { AuthProvider, useAuth } from '../context/AuthContext.jsx';
import { Toaster } from 'sonner';
import GlobalErrorBoundary from './GlobalErrorBoundary.jsx';
import AppRoutes from '../routes/AppRoutes.jsx';
import OfflineIndicator from '../components/UI/OfflineIndicator.jsx';
import ConfirmProvider from '../components/Shared/ConfirmProvider.jsx';
import { initAppBackgroundPrefetch } from '../utils/routePrefetcher.js';
import { getAdaptiveTuning, syncAdaptiveDocumentAttributes } from '../utils/deviceCapabilities.js';
import { syncQueue } from '../offline/syncEngine.js';
import { lazyWithRetry, OptionalChunkBoundary } from '../utils/lazyWithRetry.js';
import { ConsentProvider } from '../context/ConsentContext.jsx';
import { featureFlagService } from '../services/featureFlagService.js';
import { markAppMilestone } from '../utils/devLoadDiagnostics.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import { captureReferralFromLocation, recordReferralIfEligible } from '../services/referralService.js';

const IncomingCallBanner = lazyWithRetry(() => import('../components/Shared/IncomingCallBanner.jsx'), 'IncomingCallBanner');
const PWAInstallBanner = lazyWithRetry(() => import('../components/common/PWAInstallBanner.jsx'), 'PWAInstallBanner');
const SWUpdateBanner = lazyWithRetry(() => import('../components/common/SWUpdateBanner.jsx'), 'SWUpdateBanner');
const ConsentBanner = lazyWithRetry(() => import('../components/Consent/ConsentBanner.jsx'), 'ConsentBanner');
const DevLoadInspector = import.meta.env.DEV
  ? lazyWithRetry(() => import('./DevLoadInspector.jsx'), 'DevLoadInspector')
  : null;

function warmSupabaseOrigin() {
  if (typeof document === 'undefined') return;
  try {
    const raw = String(
      import.meta.env?.VITE_SUPABASE_FUNCTIONS_BASE_URL ||
      import.meta.env?.VITE_SUPABASE_URL ||
      ''
    ).trim();
    if (!raw) return;
    const origin = new URL(raw).origin;
    if (!origin || document.head?.querySelector?.(`link[rel="preconnect"][href="${origin}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = origin;
    link.crossOrigin = 'anonymous';
    document.head?.appendChild?.(link);
  } catch (err) {
    logIgnored('src/app/AppBootstrap.jsx:warmSupabaseOrigin')(err);
  }
}

const AUTH_ROUTE_TITLES = [
  ['/login', 'Sign in'],
  ['/signup', 'Create an account'],
  ['/otp', 'Verify your code'],
  ['/verify-email', 'Verify your email'],
  ['/forgot-password', 'Reset your password'],
  ['/reset-password', 'Choose a new password'],
  ['/setup-profile', 'Set up your profile'],
  ['/join/', 'Join a group'],
];

// Authenticated screens set their title from the rendered h1 (MainLayout) and
// public screens through useDocumentHead. Auth screens sit outside both, so a
// public page's title used to stay in the tab while signing in.
function AuthRouteTitleSync() {
  const { pathname } = useLocation();
  useEffect(() => {
    const match = AUTH_ROUTE_TITLES.find(([prefix]) => pathname === prefix || pathname.startsWith(prefix));
    if (match) document.title = `${match[1]} · Arvdoul`;
  }, [pathname]);
  return null;
}

const IncomingCallBannerGate = () => {
  const { user } = useAuth();
  if (!user?.uid) return null;
  return (
    <Suspense fallback={null}>
      <IncomingCallBanner />
    </Suspense>
  );
};

/**
 * System initialization manager
 */
const NOOP = () => {};

const SystemInitializer = ({ onReady = NOOP }) => {
  const onReadyRef = useRef(onReady);
  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    syncAdaptiveDocumentAttributes();
    warmSupabaseOrigin();
    let idleHandle = null;
    let idleTimer = null;
    const initialize = async () => {
      try {
        __log.info('🚀 Starting Arvdoul system initialization...');

        // Stage 1: Load only auth, user profile, and crash listeners eagerly.
        await Promise.allSettled([
          import('../services/authService.js'),
          import('../services/userService.js'),
          // Importing this module constructs the singleton, which attaches the
          // window 'error' / 'unhandledrejection' listeners. Without it, errors
          // thrown outside React's render path (event handlers, async work)
          // were never captured anywhere.
          import('../services/crashReportingService.js')
        ]);

        // Stage 2: Load Firebase in background (non-critical)
        const firebaseInit = async () => {
          try {
            const { initializeFirebase } = await import('../firebase/firebase.js');
            await initializeFirebase();
          } catch (error) {
            __log.warn('⚠️ Background Firebase init:', error.message);
          }
        };
        firebaseInit();

        // Wire the global offline-queue drain. Wait for auth persistence + initial
        // session restoration so cold-start signed-in reloads still drain queued ops.
        let unsubDrainAuth = null;
        let offlineDrainDisposed = false;
        let offlineDrainCleanup = null;
        const wireOfflineDrain = async () => {
          try {
            const { authPersistenceReady, getAuthInstance } = await import('../firebase/firebase.js');
            await raceWithTimeout(authPersistenceReady, 1500, { fallback: null, adaptive: false });
            const authInst = await getAuthInstance().catch(() =>
              typeof window !== 'undefined' ? window._arvdoul_auth : null
            );
            let adMobInitPromise = null;
            const ensureAdMobInitialized = () => {
              if (!adMobInitPromise) {
                adMobInitPromise = import('../services/adMobService.js')
                  .then(async ({ adMobService }) => {
                    if (
                      !adMobService?._remoteConfigSynced &&
                      !adMobService?.isSyncInCooldown?.() &&
                      typeof adMobService?.syncFirebaseAdConfig === 'function'
                    ) {
                      await adMobService.syncFirebaseAdConfig().catch(() => null);
                    }
                    if (adMobService?.isGoogleAdsConfigured?.()) {
                      return adMobService.initialize().catch(() => false);
                    }
                    return false;
                  })
                  .catch((err) => {
                    logIgnored('src/app/AppBootstrap.jsx:adMobInit')(err);
                    return false;
                  });
              }
              return adMobInitPromise;
            };
            if (typeof window !== 'undefined') {
              window.__arvdoulEnsureAdMobInitialized = ensureAdMobInitialized;
            }
            const triggerDrain = async (uid) => {
              if (!uid) return;
              syncQueue({ ownerUid: uid }).catch((e) => {
                __log.warn('Startup queue drain failed', e?.message);
              });
              ensureAdMobInitialized();
            };
            if (authInst?.currentUser?.uid) {
              await triggerDrain(authInst.currentUser.uid);
            }
            // AuthContext owns the single Firebase auth listener. Queue draining
            // follows its canonical session event instead of opening a second
            // onAuthStateChanged observer.
            const onAuthChanged = (event) => {
              const uid = event?.detail?.uid;
              if (uid) {
                triggerDrain(uid).catch((err) => __log.warn('Offline drain failed:', err.message));
              }
            };
            if (typeof window !== 'undefined') {
              window.addEventListener('arvdoul:auth_changed', onAuthChanged);
              unsubDrainAuth = () => window.removeEventListener('arvdoul:auth_changed', onAuthChanged);
              offlineDrainCleanup = unsubDrainAuth;
              if (offlineDrainDisposed) offlineDrainCleanup();
            }
          } catch (err) {
            __log.warn('Offline drain wiring skipped:', err.message);
          }
        };
        wireOfflineDrain();

        // Defer feature flags, RUM, storage warm-up, route prefetching & warm-cache sweep
        // until after first paint settles so splash/auth startup has zero main-thread competition.
        const runIdleWarmMaintenance = () => {
          import('../services/storageService.js').catch(logIgnored('src/app/AppBootstrap.jsx:storageWarm'));

          featureFlagService.init()
            .then(async () => {
              const { getFirestoreInstance } = await import('../firebase/firebase.js');
              const firestore = await getFirestoreInstance();
              await featureFlagService.attachFirestoreOverrides(firestore);
            })
            .catch((error) => {
              __log.warn('⚠️ Feature flags init failed (defaults active):', error.message);
            });

          import('../services/rumService.js')
            .then(({ rumService }) => rumService.attachToMetrics())
            .catch((error) => {
              __log.warn('⚠️ RUM init failed:', error.message);
            });

          const adaptive = getAdaptiveTuning();
          if (!adaptive.isLiteMode && !adaptive.saveData && adaptive.networkQuality !== 'poor') {
            initAppBackgroundPrefetch();
          }
          let currentUid = null;
          try {
            currentUid = (typeof window !== 'undefined' && (window._arvdoul_auth?.currentUser?.uid || window.localStorage?.getItem('arvdoul_uid') || window.localStorage?.getItem('uid'))) || null;
          } catch {
            currentUid = null;
          }
          import('../utils/localContentCache.js')
            .then(({ sweepStaleWarmCaches }) => sweepStaleWarmCaches?.({ currentUid }))
            .catch(logIgnored('src/app/AppBootstrap.jsx:135'));

          if (typeof window !== 'undefined' && typeof window.__arvdoulEnsureAdMobInitialized === 'function') {
            window.__arvdoulEnsureAdMobInitialized();
          } else {
            import('../services/adMobService.js')
              .then(async ({ adMobService }) => {
                if (
                  !adMobService?._remoteConfigSynced &&
                  !adMobService?.isSyncInCooldown?.() &&
                  typeof adMobService?.syncFirebaseAdConfig === 'function'
                ) {
                  await adMobService.syncFirebaseAdConfig().catch(() => null);
                }
                if (adMobService?.isGoogleAdsConfigured?.()) {
                  return adMobService.initialize();
                }
                return false;
              })
              .catch(logIgnored('src/app/AppBootstrap.jsx:adMobWarm'));
          }
        };
        if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
          idleHandle = window.requestIdleCallback(runIdleWarmMaintenance, { timeout: 900 });
        } else {
          idleTimer = setTimeout(runIdleWarmMaintenance, 250);
        }

        __log.info('✅ System initialization complete');
        markAppMilestone('systemInit', 'Core services warmed');
        onReadyRef.current();
        return () => {
          offlineDrainDisposed = true;
          if (typeof offlineDrainCleanup === 'function') offlineDrainCleanup();
          else if (typeof unsubDrainAuth === 'function') unsubDrainAuth();
          if (idleHandle !== null && typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
            window.cancelIdleCallback(idleHandle);
          }
          if (idleTimer !== null) clearTimeout(idleTimer);
        };

      } catch (error) {
        __log.error('❌ System initialization error:', error);
        onReadyRef.current();
      }
    };

    let cleanupDrain = null;
    let disposed = false;
    initialize().then((cleanup) => {
      if (typeof cleanup !== 'function') return;
      if (disposed) cleanup();
      else cleanupDrain = cleanup;
    });
    return () => {
      disposed = true;
      if (typeof cleanupDrain === 'function') cleanupDrain();
    };
  }, [onReady]);

  return null;
};

const ThemedToaster = () => {
  const { isDark } = useTheme();

  return (
    <Toaster
      theme={isDark ? 'dark' : 'light'}
      position="bottom-center"
      offset={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 22px)' }}
      mobileOffset={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 74px)', left: 12, right: 12 }}
      visibleToasts={2}
      gap={8}
      duration={2800}
      swipeDirections={['bottom', 'right', 'left']}
      closeButton
      icons={{
        success: <CheckCircle2 className="w-4 h-4 shrink-0" />,
        error: <AlertCircle className="w-4 h-4 shrink-0" />,
        warning: <AlertTriangle className="w-4 h-4 shrink-0" />,
        info: <Info className="w-4 h-4 shrink-0" />,
        close: <X className="w-3.5 h-3.5" />,
      }}
      toastOptions={{
        classNames: {
          toast: `arvdoul-toast ${isDark ? 'arvdoul-toast-dark' : 'arvdoul-toast-light'}`,
          title: 'arvdoul-toast-title',
          description: 'arvdoul-toast-desc',
          icon: 'arvdoul-toast-icon',
          closeButton: 'arvdoul-toast-close',
          actionButton: 'arvdoul-toast-action',
          cancelButton: 'arvdoul-toast-cancel',
          success: 'arvdoul-toast-success',
          error: 'arvdoul-toast-error',
          warning: 'arvdoul-toast-warning',
          info: 'arvdoul-toast-info',
        },
      }}
    />
  );
};

// A referral captured before signup used to be attributed only inside
// createUserProfile. A transient gateway failure there silently lost the
// invitation forever. Retry once per account on boot, after auth is restored.
const ReferralAttributionRetry = () => {
  const { user } = useAuth();
  const attemptedUidRef = useRef(null);
  useEffect(() => {
    const uid = user?.uid;
    if (!uid || attemptedUidRef.current === uid) return;
    attemptedUidRef.current = uid;
    void recordReferralIfEligible(uid, { force: true }).catch(
      logIgnored('AppBootstrap.jsx:referralAttributionRetry'),
    );
  }, [user?.uid]);
  return null;
};

/**
 * Main App Bootstrap Component
 */
export default function AppBootstrap() {
  const [liteMotion, setLiteMotion] = useState(() => getAdaptiveTuning().isLiteMode);

  useEffect(() => {
    // This effect runs after React's first committed render, which is the real
    // mount point. The entry file used to stamp `reactMount` before calling
    // root.render(), so the metric measured a render request, not a commit.
    markAppMilestone('reactMount', 'React root committed first frame');
    captureReferralFromLocation();
    const syncMotion = () => setLiteMotion(getAdaptiveTuning().isLiteMode);
    window.addEventListener('arvdoul-litemode-change', syncMotion);
    return () => window.removeEventListener('arvdoul-litemode-change', syncMotion);
  }, []);

  return (
    <ThemeProvider>
      <GlobalErrorBoundary>
        {/* System initializer (invisible background tasks). It reports
            completion through an optional callback; AppBootstrap has nothing
            to do on ready, so it passes none rather than a dead no-op. */}
        <SystemInitializer />

        {/* Main application renders immediately without blocking screens */}
        <BrowserRouter>
          <AuthRouteTitleSync />
          <AuthProvider>
            <ReferralAttributionRetry />
            <ConsentProvider>
              {/* Promise-based confirmation primitive (replaces window.confirm);
                  must wrap every screen that calls `useConfirm()`. */}
              <ConfirmProvider>
                {/* Global motion policy: respects prefers-reduced-motion AND forces
                    reduced motion when Lite Mode / low-end device heuristics trigger. */}
                <MotionConfig reducedMotion={liteMotion ? 'always' : 'user'}>
                  <Suspense fallback={null}>
                    <AppRoutes />
                  </Suspense>
                </MotionConfig>

                {/* Global offline sync indicator */}
                <OfflineIndicator />

                {/* Incoming 1:1 call ring (only loaded/subscribed once signed in) */}
                <OptionalChunkBoundary>
                  <IncomingCallBannerGate />
                </OptionalChunkBoundary>

                {/* PWA Install, Update & Privacy Consent Banners */}
                <OptionalChunkBoundary>
                  <Suspense fallback={null}>
                    <PWAInstallBanner />
                    <SWUpdateBanner />
                    <ConsentBanner />
                  </Suspense>
                </OptionalChunkBoundary>

                {/* Frosted glassmorphic, theme-adaptive toast notifications */}
                <ThemedToaster />

                {/* Development-only load bottleneck inspector (tree-shaken in production) */}
                {import.meta.env.DEV && DevLoadInspector && (
                  <Suspense fallback={null}>
                    <DevLoadInspector />
                  </Suspense>
                )}
              </ConfirmProvider>
            </ConsentProvider>
          </AuthProvider>
        </BrowserRouter>
      </GlobalErrorBoundary>
    </ThemeProvider>
  );
}
