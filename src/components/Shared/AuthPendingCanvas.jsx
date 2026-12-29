// Neutral authentication/route gate fallback.
// The branded startup experience belongs exclusively to SplashScreen.jsx.
// This surface keeps protected routes fail-closed while auth state resolves.

import { tokens } from '../../design-system/tokens.js';
import { RouteProgressBar } from '../Navigation/RouteProgressBar.jsx';
import { useDevLoadStatus } from '../../utils/devLoadDiagnostics.js';

function resolvePendingDark(isDarkProp) {
  if (typeof isDarkProp === 'boolean') return isDarkProp;
  if (typeof document !== 'undefined') {
    const attr = document.documentElement?.getAttribute?.('data-theme');
    if (attr === 'dark') return true;
    if (attr === 'light') return false;
    if (document.documentElement?.classList?.contains?.('dark')) return true;
  }
  return false;
}

export default function AuthPendingCanvas({
  isDark: isDarkProp,
  label = 'Preparing screen',
  showProgress = false,
}) {
  const isDark = resolvePendingDark(isDarkProp);
  const bg = isDark ? tokens.color.bg.dark : tokens.color.bg.light;
  const devStatus = useDevLoadStatus();
  const devReason =
    import.meta.env.DEV && devStatus.enabled && devStatus.primaryWaitReason
      ? devStatus.primaryWaitReason.text
      : null;

  return (
    <div
      className="fixed inset-0 z-[9990] w-full min-h-[100dvh] overflow-hidden flex items-center justify-center"
      style={{ backgroundColor: bg }}
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
    >
      {showProgress && <RouteProgressBar isAnimating={true} />}
      {import.meta.env.DEV && devReason && (
        <div className="mx-4 max-w-md arv-glass-c px-3.5 py-2 rounded-xl text-xs text-arv-ink shadow-md">
          <div className="font-semibold text-[11px] uppercase tracking-wide text-arv-ink-muted mb-0.5">
            Waiting in dev
          </div>
          <div className="leading-snug">{devReason}</div>
        </div>
      )}
      <span className="sr-only">{label}</span>
    </div>
  );
}
