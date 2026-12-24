// src/app/GlobalErrorBoundary.jsx

import { logIgnored } from '../utils/logIgnored.js';
import { logger as __log } from '../utils/Logger.js';
import { Component, createRef } from "react";
import { ShieldAlert } from "lucide-react";
import { useTheme } from '../context/ThemeContext';
import { ERROR_CODES } from "../utils/errorCodes";
import { withLanguage } from '../i18n/index.js';

/**
 * Wrapper to inject theme into class component
 */
function withTheme(ComponentClass) {
  return function Wrapper(props) {
    const theme = useTheme();
    return <ComponentClass {...props} theme={theme || { resolvedTheme: 'dark' }} />;
  };
}

class GlobalErrorBoundaryBase extends Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      recoveryAttempts: 0,
      isRecovering: false,
      copied: false
    };
    this.headingRef = createRef();
  }

  componentDidUpdate(prevProps, prevState) {
    // Accessibility: move focus to the crash heading when a crash appears so
    // screen readers announce it immediately.
    if (!prevState.hasError && this.state.hasError && this.headingRef.current) {
      this.headingRef.current.focus();
    }
  }

  componentWillUnmount() {
    if (this.copyResetTimer) clearTimeout(this.copyResetTimer);
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  async componentDidCatch(error, errorInfo) {
    this.setState({ errorInfo });

    try {
      localStorage.setItem(
        "arvdoul_crash_log",
        JSON.stringify({
          message: error?.message,
          stack: error?.stack,
          componentStack: errorInfo?.componentStack,
          time: new Date().toISOString(),
        })
      );
    } catch (error) { logIgnored('src/app/GlobalErrorBoundary.jsx:58')(error);
      /* reporting must never throw */
    }

    __log.error("ARVDOUL CRASH:", error, errorInfo);

    // React render errors do not reach the window 'error' listener, so forward
    // them to the crash reporter explicitly. It is dynamically imported to keep
    // the service out of the initial chunk; captureException is a safe no-op if
    // the import fails.
    try {
      import('../services/crashReportingService.js').then(({ crashReportingService }) => {
        crashReportingService.captureException(error, {
          source: 'GlobalErrorBoundary',
          componentStack: errorInfo?.componentStack,
        });
      }).catch((importError) => {
        logIgnored('src/app/GlobalErrorBoundary.jsx:crash-reporter')(importError);
      });
    } catch (error) { logIgnored('src/app/GlobalErrorBoundary.jsx:77')(error);
      /* reporting must never throw */
    }
  }

  // A failed dynamic import() — "Failed to fetch dynamically imported module",
  // "error loading dynamically imported module", "Importing a module script
  // failed" — means the module request itself failed or a stale service worker
  // served a poisoned cache entry. The only reliable recovery is to purge the
  // SW + caches and reload; re-initializing Firebase cannot fix it.
  isModuleLoadError(error) {
    const msg = error?.message || String(error?.stack || '');
    return /dynamically imported module|module script failed|Loading chunk .* failed|import\(\) of .* failed/i.test(msg);
  }

  // Best-effort: unregister every service worker and delete every cache.
  // Never rejects — recovery must proceed even if storage is blocked.
  async purgeServiceWorkerState() {
    try {
      if ('serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((reg) => reg.unregister()));
      }
    } catch (err) {
      __log.warn('SW unregister failed (continuing):', err.message);
    }
    try {
      if (window.caches && typeof window.caches.keys === 'function') {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((k) => window.caches.delete(k)));
      }
    } catch (err) {
      __log.warn('Cache purge failed (continuing):', err.message);
    }
  }

  handleRecover = async () => {
    this.setState(prev => ({
      recoveryAttempts: prev.recoveryAttempts + 1,
      isRecovering: true
    }));

    const { error } = this.state;

    // Module-load failures: purge the service worker + caches, then hard reload.
    if (this.isModuleLoadError(error)) {
      await this.purgeServiceWorkerState();
      window.location.reload();
      return;
    }

    try {
      const mod = await import('../firebase/firebase.js');
      await mod?.initializeFirebase?.();

      this.setState({
        hasError: false,
        error: null,
        errorInfo: null,
        isRecovering: false
      });

    } catch (recoveryError) {
      logIgnored('src/app/GlobalErrorBoundary.jsx:handleRecover')(recoveryError);
      this.setState({ isRecovering: false });

      if (this.state.recoveryAttempts >= 2) {
        window.location.reload();
      }
    }
  };

  handleReload = () => window.location.reload();

  handleReset = () => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch (storageError) {
      logIgnored('src/app/GlobalErrorBoundary.jsx:handleReset')(storageError);
    }
    // Also drop any service worker / cache state that could be serving stale
    // code, so "Clear Cache & Reset" actually clears everything.
    this.purgeServiceWorkerState().finally(() => window.location.reload());
  };

  handleCopy = async () => {
    const data = {
      message: this.state.error?.message,
      stack: this.state.error?.stack,
      componentStack: this.state.errorInfo?.componentStack
    };

    try {
      await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
    } catch (clipboardError) {
      logIgnored('src/app/GlobalErrorBoundary.jsx:handleCopy')(clipboardError);
      // Clipboard API unavailable (insecure context/webview) - manual fallback
      const textarea = document.createElement("textarea");
      textarea.value = JSON.stringify(data, null, 2);
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      if (!document.execCommand("copy")) {
        __log.warn('Clipboard copy fallback was rejected');
      }
      document.body.removeChild(textarea);
    }
    this.setState({ copied: true });
    this.copyResetTimer = setTimeout(() => this.setState({ copied: false }), 1500);
  };

  // Optical semantic elevation (zero-glow)
  getGlow(type) {
    const styles = {
      purple: "shadow-md border-arv-line-strong",
      blue: "shadow-md border-[var(--arv-info)]",
      red: "shadow-md border-[var(--arv-error)]",
    };

    return styles[type] || "";
  }

  renderSection(title, content, color = "purple") {
    return (
      <div
        className={`
          rounded-xl border p-3 mb-3 backdrop-blur
          bg-[var(--arv-surface-overlay)] border-arv-line
          ${this.getGlow(color)}
        `}
      >
        <p className="text-xs uppercase tracking-wider mb-2 text-arv-ink-secondary">
          {title}
        </p>

        {content}
      </div>
    );
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    const bg = "bg-arv-canvas text-arv-ink";

    const { t } = this.props;

    return (
      <div role="alert" className={`min-h-[100dvh] flex items-center justify-center p-4 ${bg}`}>

        <div className="w-full max-w-xl">

          {/* HEADER */}
          <div className="text-center mb-6">

            <div
              className={`w-16 h-16 mx-auto rounded-full flex items-center justify-center
              ${this.getGlow("red")} bg-[var(--arv-surface-overlay)]`}
            >
              <ShieldAlert className="w-7 h-7 text-[var(--arv-error)]" aria-hidden="true" />
            </div>

            <h1
              ref={this.headingRef}
              tabIndex={-1}
              className="text-2xl font-bold mt-4 outline-none"
            >
              {t('crash.title')}
            </h1>

            <p className="text-sm mt-1 text-arv-ink-secondary">
              {t('crash.subtitle')}
            </p>

            <p className="text-[11px] text-arv-ink-muted mt-2">
              {t('crash.crashId')}: {Date.now()}
            </p>

          </div>

          {/* ERROR */}
          {this.renderSection(
            t('crash.errorMessage'),
              <p className="text-[var(--arv-error)] font-medium break-words">
                {this.state.error?.message || t('crash.unknownError')} <span className="text-xs opacity-60">(code: {ERROR_CODES.INTERNAL_ERROR})</span>
              </p>,
            "red"
          )}

          {/* STACK */}
          {this.state.error?.stack &&
            this.renderSection(
              t('crash.stackTrace'),
              <pre className="text-[11px] text-[var(--arv-brand-soft-violet)] overflow-auto whitespace-pre-wrap">
                {this.state.error.stack}
              </pre>,
              "purple"
            )}

          {/* COMPONENT TRACE */}
          {this.state.errorInfo?.componentStack &&
            this.renderSection(
              t('crash.componentTrace'),
              <pre className="text-[11px] text-[var(--arv-info)] overflow-auto whitespace-pre-wrap">
                {this.state.errorInfo.componentStack}
              </pre>,
              "blue"
            )}

          {/* ACTIONS */}
          <div className="space-y-3 mt-5">

            <button type="button"
              onClick={this.handleRecover}
              disabled={this.state.isRecovering}
              className={`w-full py-3 rounded-xl font-semibold text-onmedia
              bg-arvdoul-gradient
              ${this.getGlow("purple")} transition hover:scale-[1.02]
              disabled:opacity-60 disabled:cursor-not-allowed`}
            >
              {this.state.isRecovering ? t('common.loading') : t('crash.autoRecover')}
            </button>

            <button type="button"
              onClick={this.handleCopy}
              className={`w-full py-3 rounded-xl font-semibold text-onmedia
              bg-arvdoul-blue hover:bg-arvdoul-indigo
              ${this.getGlow("blue")} transition hover:scale-[1.02]`}
            >
              {this.state.copied ? t('crash.copied') : t('crash.copyReport')}
            </button>

            <button type="button"
              onClick={this.handleReload}
              className="w-full py-3 rounded-xl font-semibold bg-arv-surface-raised text-arv-ink transition hover:scale-[1.02]"
            >
              {t('crash.reload')}
            </button>

            <button type="button"
              onClick={this.handleReset}
              className={`w-full py-3 rounded-xl font-semibold text-[var(--arv-error)]
              bg-[var(--arv-surface-hover)] border border-[var(--arv-error)]
              ${this.getGlow("red")}
              transition hover:scale-[1.02]`}
            >
              {t('crash.clearCache')}
            </button>

          </div>

          {/* FOOTER */}
          <div className="mt-6 text-center text-[11px] text-arv-ink-muted">
            {t('crash.recoveryAttempts')}: {this.state.recoveryAttempts}
          </div>

        </div>
      </div>
    );
  }
}

export default withLanguage(withTheme(GlobalErrorBoundaryBase));
