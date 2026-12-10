import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/app/AppBootstrap.jsx

import { Suspense, useEffect, useState } from "react";
import { BrowserRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { MotionConfig } from 'framer-motion';
import { CheckCircle2, AlertCircle, AlertTriangle, Info, X } from 'lucide-react';
import { ThemeProvider, useTheme } from '../context/ThemeContext.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { Toaster } from 'sonner';
import GlobalErrorBoundary from './GlobalErrorBoundary.jsx';
import AppRoutes from '../routes/AppRoutes.jsx';
import OfflineIndicator from '../components/UI/OfflineIndicator.jsx';
import IncomingCallBanner from '../components/Shared/IncomingCallBanner.jsx';
import ConfirmProvider from '../components/Shared/ConfirmProvider.jsx';
import PWAInstallBanner from '../components/common/PWAInstallBanner.jsx';
import SWUpdateBanner from '../components/common/SWUpdateBanner.jsx';
import { initAppBackgroundPrefetch } from '../utils/routePrefetcher.js';
import { getAdaptiveTuning, syncAdaptiveDocumentAttributes } from '../utils/deviceCapabilities.js';

/**
 * System initialization manager
 */
const SystemInitializer = ({ onReady = () => {} }) => {
  useEffect(() => {
    syncAdaptiveDocumentAttributes();
    const initialize = async () => {
      try {
        __log.info('🚀 Starting Arvdoul system initialization...');
        
        // Stage 1: Load essential configurations (non-blocking)
        
        // Dynamically import essential services (non-blocking)
        await Promise.allSettled([
          import('../services/authService.js'),
          import('../services/userService.js'),
          import('../services/storageService.js'),
          // Importing this module constructs the singleton, which attaches the
          // window 'error' / 'unhandledrejection' listeners. Without it, errors
          // thrown outside React's render path (event handlers, async work)
          // were never captured anywhere.
          import('../services/crashReportingService.js')
        ]);
        
        // Stage 2: Load Firebase in background (non-critical)
        
        // Initialize Firebase in background - don't block app startup
        const firebaseInit = async () => {
          try {
            const { initializeFirebase } = await import('../firebase/firebase.js');
            await initializeFirebase();
          } catch (error) {
            __log.warn('⚠️ Background Firebase init:', error.message);
            // Continue anyway - auth system will handle reconnection
          }
        };
        
        // Don't await - let it run in background
        firebaseInit();

        // Feature flags: pull Firebase Remote Config in the background and
        // subscribe to the server-governed `feature_flags` overrides so a kill
        // switch applies to every signed-in user. Until either resolves (or
        // fails), the static defaults are active, so nothing blocks startup.
        const featureFlagsInit = async () => {
          try {
            const { featureFlagService } = await import('../services/featureFlagService.js');
            await featureFlagService.init();
            const { getFirestoreInstance } = await import('../firebase/firebase.js');
            const firestore = await getFirestoreInstance();
            await featureFlagService.attachFirestoreOverrides(firestore);
          } catch (error) {
            __log.warn('⚠️ Feature flags init failed (defaults active):', error.message);
          }
        };
        featureFlagsInit();

        // Real User Monitoring: wire Core Web Vitals + route timings into the
        // metrics pipeline (best-effort; never blocks startup).
        const rumInit = async () => {
          try {
            const { rumService } = await import('../services/rumService.js');
            rumService.attachToMetrics();
          } catch (error) {
            __log.warn('⚠️ RUM init failed:', error.message);
          }
        };
        rumInit();

        // Wire the global offline-queue drain. Wait for auth persistence + initial
        // session restoration so cold-start signed-in reloads still drain queued ops.
        let unsubDrainAuth = null;
        const wireOfflineDrain = async () => {
          try {
            const [{ authPersistenceReady, getAuthInstance }, { onAuthStateChanged }] = await Promise.all([
              import('../firebase/firebase.js'),
              import('firebase/auth'),
            ]);
            await Promise.race([
              authPersistenceReady,
              new Promise((r) => setTimeout(r, 1500)),
            ]);
            const authInst = await getAuthInstance().catch(() =>
              typeof window !== 'undefined' ? window._arvdoul_auth : null
            );
            const triggerDrain = async (uid) => {
              if (!uid) return;
              const { syncQueue } = await import('../offline/syncEngine.js');
              syncQueue({ ownerUid: uid }).catch((e) => {
                __log.warn('Startup queue drain failed', e?.message);
              });
            };
            if (authInst?.currentUser?.uid) {
              await triggerDrain(authInst.currentUser.uid);
            } else if (authInst) {
              unsubDrainAuth = onAuthStateChanged(authInst, (resolvedUser) => {
                if (unsubDrainAuth) {
                  unsubDrainAuth();
                  unsubDrainAuth = null;
                }
                if (resolvedUser?.uid) {
                  triggerDrain(resolvedUser.uid);
                }
              });
            }
          } catch (err) {
            __log.warn('Offline drain wiring skipped:', err.message);
          }
        };
        wireOfflineDrain();

        // Schedule proactive warm-cache sweeping & adaptive background prefetch once idle
        const runIdleWarmMaintenance = () => {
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
        };
        if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
          window.requestIdleCallback(runIdleWarmMaintenance, { timeout: 600 });
        } else {
          setTimeout(runIdleWarmMaintenance, 120);
        }

        // Stage 3: Complete
        __log.info('✅ System initialization complete');
        onReady();
        return () => {
          if (typeof unsubDrainAuth === 'function') unsubDrainAuth();
        };
        
      } catch (error) {
        __log.error('❌ System initialization error:', error);
        onReady(); // Continue anyway - error boundaries will handle
      }
    };
    
    // Start initialization immediately
    let cleanupDrain = null;
    initialize().then((cleanup) => {
      if (typeof cleanup === 'function') cleanupDrain = cleanup;
    });
    return () => {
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

/**
 * Main App Bootstrap Component
 */
export default function AppBootstrap() {
  const [liteMotion, setLiteMotion] = useState(() => getAdaptiveTuning().isLiteMode);

  useEffect(() => {
    const syncMotion = () => setLiteMotion(getAdaptiveTuning().isLiteMode);
    window.addEventListener('arvdoul-litemode-change', syncMotion);
    return () => window.removeEventListener('arvdoul-litemode-change', syncMotion);
  }, []);

  return (
    <HelmetProvider>
      <ThemeProvider>
        <GlobalErrorBoundary>
          {/* System initializer (invisible background tasks). It reports
              completion through an optional callback; AppBootstrap has nothing
              to do on ready, so it passes none rather than a dead no-op. */}
          <SystemInitializer />
          
          {/* Main application renders immediately without blocking screens */}
          <BrowserRouter>
            <AuthProvider>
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

              {/* Incoming 1:1 call ring (subscribes to ringing calls for the callee) */}
              <IncomingCallBanner />
              
              {/* PWA Install and Update Banners */}
              <PWAInstallBanner />
              <SWUpdateBanner />
              
              {/* Frosted glassmorphic, theme-adaptive toast notifications */}
              <ThemedToaster />
              </ConfirmProvider>
            </AuthProvider>
          </BrowserRouter>
        </GlobalErrorBoundary>
      </ThemeProvider>
    </HelmetProvider>
  );
}