// Neutral authentication/route gate fallback.
// The branded startup experience belongs exclusively to SplashScreen.jsx.
// This surface keeps protected routes fail-closed while auth state resolves.

import { tokens } from '../../design-system/tokens.js';
import { RouteProgressBar } from '../Navigation/RouteProgressBar.jsx';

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

  return (
    <div
      className="fixed inset-0 z-[9990] w-full min-h-[100dvh] overflow-hidden"
      style={{ backgroundColor: bg }}
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
    >
      {showProgress && <RouteProgressBar isAnimating={true} />}
      <span className="sr-only">{label}</span>
    </div>
  );
}
