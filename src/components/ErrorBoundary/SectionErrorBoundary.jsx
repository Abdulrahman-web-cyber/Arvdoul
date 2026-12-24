import { logIgnored } from '../../utils/logIgnored.js';
import { logger as __log } from '../../utils/Logger.js';
import { Component } from "react";
import { 
  AlertCircle, 
  RefreshCw, 
  Layers, 
  MessageSquare, 
  User, 
  Image, 
  Sparkles, 
  Home, 
  RotateCcw,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  ShieldAlert
} from "lucide-react";
import { isDynamicImportError, purgeServiceWorkerState } from '../../utils/lazyWithRetry.js';

/**
 * SectionErrorBoundary - Catches runtime exceptions in isolated UI sections
 * without crashing the main application or kicking the user out of their session.
 * Styled with ARVDOUL premium dark/light glass aesthetic.
 */
export class SectionErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { 
      hasError: false, 
      error: null, 
      errorInfo: null,
      retryCount: 0, 
      isRetrying: false,
      showDetails: false,
      copied: false
    };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    __log.warn(`[SectionErrorBoundary:${this.props.sectionName || "Section"}] caught error:`, error, errorInfo);
    this.setState({ errorInfo });
  }

  handleReset = async () => {
    const nextRetry = (this.state.retryCount || 0) + 1;
    this.setState({ isRetrying: true });

    // Dynamic import / stale chunk failures are memoized inside React.lazy until
    // the document reloads with fresh module URLs. Purge any stale SW/caches
    // and perform a clean reload instead of re-throwing the same rejected promise.
    if (isDynamicImportError(this.state.error) && typeof window !== 'undefined') {
      await purgeServiceWorkerState();
      window.location.reload();
      return;
    }

    // Self-healing: heal corrupted local storage entries
    try {
      if (typeof window !== 'undefined') {
        const suspectKeys = ['user', 'authUser', 'profile', 'theme'];
        suspectKeys.forEach((k) => {
          const raw = localStorage.getItem(k);
          if (raw === 'undefined' || raw === '[object Object]' || raw === 'null') {
            localStorage.removeItem(k);
          }
        });
      }
    } catch (error) { logIgnored('src/components/ErrorBoundary/SectionErrorBoundary.jsx:73')(error);
      // Ignore storage errors
    }

    if (this.props.onReset) {
      try {
        this.props.onReset();
      } catch (err) {
        __log.warn('onReset callback note:', err);
      }
    }

    setTimeout(() => {
      this.setState({
        hasError: false,
        error: null,
        errorInfo: null,
        retryCount: nextRetry,
        isRetrying: false,
      });
    }, 150);
  };

  handleReload = async () => {
    if (typeof window !== 'undefined') {
      if (isDynamicImportError(this.state.error)) {
        await purgeServiceWorkerState();
      }
      window.location.reload();
    }
  };

  handleGoHome = () => {
    if (typeof window !== 'undefined') {
      window.location.href = '/home';
    }
  };

  handleCopyError = () => {
    const errText = `${this.state.error?.name || 'Error'}: ${this.state.error?.message || 'Unknown error'}\n${this.state.error?.stack || ''}`;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(errText).then(() => {
        this.setState({ copied: true });
        setTimeout(() => this.setState({ copied: false }), 2000);
      }).catch((e) => {
        __log.warn('Copy error details failed', e?.message);
      });
    }
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      const { sectionName = "Section", icon: Icon = AlertCircle } = this.props;
      const { retryCount, isRetrying, error, showDetails, copied } = this.state;
      const isChunkError = isDynamicImportError(error);
      const errorMessage = error?.message || "A temporary issue occurred while rendering this view.";

      return (
        <div className="w-full max-w-xl mx-auto my-8 px-4 animate-in fade-in zoom-in-95 duration-200">
          <div className="relative rounded-3xl p-6 sm:p-8 arv-glass-c text-center overflow-hidden">
            <div className="relative z-10 space-y-4">
              {/* Section Badge */}
              <div className="inline-flex items-center px-3 py-1 rounded-full text-[11px] font-semibold tracking-wide bg-arvdoul-purple/10 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] border border-arvdoul-purple/20">
                <span>{sectionName}</span>
              </div>

              {/* Optical Icon Container */}
              <div className="relative mx-auto w-16 h-16 rounded-2xl p-[2px] bg-arvdoul-gradient shadow-sm">
                <div className="w-full h-full rounded-2xl bg-arv-surface-raised flex items-center justify-center text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]">
                  <Icon className="w-8 h-8" />
                </div>
              </div>

              {/* Title & Subtitle */}
              <div className="space-y-1.5 max-w-md mx-auto">
                <h3 className="text-lg sm:text-xl font-bold tracking-tight text-arv-ink dark:text-onmedia">
                  {isChunkError ? `Refresh needed for ${sectionName}` : `Unable to display ${sectionName}`}
                </h3>
                <p className="text-xs sm:text-sm leading-relaxed text-arv-ink-secondary dark:text-arv-ink-secondary">
                  {isChunkError
                    ? 'A newer module build or updated cache is available. Reloading will fetch the latest screen cleanly.'
                    : 'A temporary synchronization hiccup occurred while preparing this section. You can retry safely without losing your state.'}
                </p>
              </div>

              {/* Primary & Secondary Action CTAs */}
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={this.handleReset}
                  disabled={isRetrying}
                  className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-full font-bold text-xs sm:text-sm text-onmedia bg-arvdoul-gradient hover:opacity-95 shadow-sm active:scale-95 transition-all disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${isRetrying ? 'animate-spin' : ''}`} />
                  <span>{isRetrying ? 'Syncing...' : 'Retry Loading'}</span>
                </button>

                <button
                  type="button"
                  onClick={this.handleGoHome}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full font-semibold text-xs sm:text-sm text-arv-ink dark:text-arv-ink bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] dark:bg-white/10 dark:hover:bg-white/15 border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/10 transition-all active:scale-95 cursor-pointer"
                >
                  <Home className="w-4 h-4" />
                  <span>Return Home</span>
                </button>

                {retryCount > 0 && (
                  <button
                    type="button"
                    onClick={this.handleReload}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-full font-semibold text-xs text-arv-ink-secondary dark:text-arv-ink hover:text-arv-ink dark:hover:text-onmedia transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reload Page</span>
                  </button>
                )}
              </div>

              {/* Diagnostic Collapsible Accordion (Premium Dev & Tech Support Experience) */}
              {error && (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={() => this.setState(prev => ({ showDetails: !prev.showDetails }))}
                    className="inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold text-arv-ink-secondary hover:text-[var(--arv-brand-violet)] dark:text-arv-ink-secondary dark:hover:text-[var(--arv-brand-violet)] transition-colors"
                  >
                    <span>{showDetails ? 'Hide Diagnostics' : 'View Diagnostics'}</span>
                    {showDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>

                  {showDetails && (
                    <div className="mt-3 p-3.5 rounded-2xl bg-[color-mix(in_srgb,var(--arv-bg-dark)_90%,transparent)] dark:bg-black/80 border border-arv-line-strong text-arv-ink-muted text-xs font-mono text-left relative overflow-hidden">
                      <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10 text-[10px] uppercase tracking-wider text-arv-ink-muted">
                        <div className="flex items-center gap-1.5">
                          <ShieldAlert className="w-3.5 h-3.5 text-[var(--arv-warning)]" />
                          <span>Technical Details</span>
                        </div>
                        <button
                          type="button"
                          onClick={this.handleCopyError}
                          className="inline-flex items-center gap-1 text-[11px] text-[var(--arv-brand-violet)] hover:text-[var(--arv-brand-violet)] transition-colors"
                          title="Copy details"
                        >
                          {copied ? <Check className="w-3.5 h-3.5 text-[var(--arv-success)]" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copied ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                      <p className="text-[var(--arv-error)] font-semibold text-[11px] break-all">
                        {errorMessage}
                      </p>
                      {error?.stack && (
                        <pre className="mt-2 text-[10px] text-arv-ink-secondary overflow-x-auto max-h-32 scrollbar-thin">
                          {error.stack.split('\n').slice(0, 5).join('\n')}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export const FeedErrorBoundary = (props) => (
  <SectionErrorBoundary sectionName="Feed" icon={Layers} {...props} />
);

export const PostErrorBoundary = (props) => (
  <SectionErrorBoundary sectionName="Post" icon={Image} {...props} />
);

export const ProfileErrorBoundary = (props) => (
  <SectionErrorBoundary sectionName="Profile" icon={User} {...props} />
);

export const ChatErrorBoundary = (props) => (
  <SectionErrorBoundary sectionName="Chat" icon={MessageSquare} {...props} />
);

export const CreatorErrorBoundary = (props) => (
  <SectionErrorBoundary sectionName="Creator Studio" icon={Sparkles} {...props} />
);

export default SectionErrorBoundary;
