import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/app/AppBootstrap.jsx

import { Suspense, useEffect } from "react";
import { BrowserRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { MotionConfig } from 'framer-motion';
import { ThemeProvider } from '../context/ThemeContext.jsx';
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

/**
 * System initialization manager
 */
const SystemInitializer = ({ onReady = () => {} }) => {
  useEffect(() => {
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
          initAppBackgroundPrefetch();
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

/**
 * Main App Bootstrap Component
 */
export default function AppBootstrap() {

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
                {/* Global motion policy: every Framer Motion animation respects
                    prefers-reduced-motion (WCAG 2.2 2.3.3). */}
                <MotionConfig reducedMotion="user">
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
              
              {/* Toast notifications */}
              <Toaster 
                position="top-right"
                toastOptions={{
                  className: 'font-sans backdrop-blur-sm',
                  duration: 4000,
                  style: {
                    background: 'rgba(255, 255, 255, 0.95)',
                    backdropFilter: 'blur(10px)',
                    border: '1px solid rgba(0, 0, 0, 0.1)',
                  }
                }}
                richColors
                closeButton
                expand
              />
              </ConfirmProvider>
            </AuthProvider>
          </BrowserRouter>
        </GlobalErrorBoundary>
      </ThemeProvider>
    </HelmetProvider>
  );
}