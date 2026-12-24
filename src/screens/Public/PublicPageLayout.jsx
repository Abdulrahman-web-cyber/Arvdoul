// src/screens/Public/PublicPageLayout.jsx
import { useEffect, useId, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Sun, Moon, ArrowRight, Menu, X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { BRAND_GRADIENT, brandCanvasBackground } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';
import { useDocumentHead } from '../../hooks/useDocumentHead.js';

const NAV_LINKS = [
  { to: '/about', label: 'About' },
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/cookies', label: 'Cookies' },
  { to: '/contact', label: 'Contact' },
];

export default function PublicPageLayout({
  title,
  description,
  canonicalPath = '/about',
  plain = false,
  children,
}) {
  const { isDark, toggleTheme } = useTheme();
  const { isAuthenticated } = useAuth();
  const { pathname } = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mobileNavId = useId();
  useDocumentHead({ title, description, canonicalPath });

  useEffect(() => {
    setMobileNavOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileNavOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setMobileNavOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  const surfaceClass = isDark
    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_88%,transparent)] border-white/[0.09] text-arv-ink-muted'
    : 'bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] text-arv-ink shadow-sm';
  const mutedText = isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary';

  return (
    <div
      className={cn(
        'min-h-[100dvh] flex flex-col transition-colors',
        isDark ? 'text-arv-ink-muted' : 'text-arv-ink'
      )}
      style={{ background: brandCanvasBackground(isDark) }}
    >
      <a
        href="#public-main-content"
        className="sr-only rounded-xl bg-arv-surface-raised px-4 py-2 text-sm font-semibold text-arv-ink focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50"
      >
        Skip to content
      </a>

      {/* Top Navigation Bar (3-zone contract) */}
      <header
        className={cn(
          'sticky top-0 z-30 border-b backdrop-blur',
          isDark
            ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_85%,transparent)] border-white/[0.08]'
            : 'bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
        )}
      >
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <Link
            to="/intro"
            className="text-lg font-extrabold tracking-tight whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-lg px-1"
          >
            Arvdoul
          </Link>

          <nav aria-label="Public site navigation" className="hidden md:flex items-center gap-6">
            {NAV_LINKS.map((item) => {
              const active = canonicalPath === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'text-sm font-medium whitespace-nowrap shrink-0 transition-colors min-h-[44px] inline-flex items-center border-b-2',
                    active
                      ? isDark
                        ? 'text-onmedia border-arvdoul-purple'
                        : 'text-arv-ink border-arvdoul-indigo'
                      : cn(
                          'border-transparent',
                          isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
                        )
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen((open) => !open)}
              aria-label={mobileNavOpen ? 'Close public site navigation' : 'Open public site navigation'}
              aria-expanded={mobileNavOpen}
              aria-controls={mobileNavId}
              className={cn(
                'md:hidden min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark
                  ? 'border-white/10 bg-white/[0.04] text-arv-ink-muted hover:bg-white/10'
                  : 'border-arv-line bg-white text-arv-ink hover:bg-[var(--arv-surface-hover)]'
              )}
            >
              {mobileNavOpen ? <X className="w-4 h-4" aria-hidden="true" /> : <Menu className="w-4 h-4" aria-hidden="true" />}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              className={cn(
                'min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark
                  ? 'border-white/10 bg-white/[0.04] text-arv-ink-muted hover:bg-white/10'
                  : 'border-arv-line bg-white text-arv-ink hover:bg-[var(--arv-surface-hover)]'
              )}
            >
              {isDark ? <Sun className="w-4 h-4" aria-hidden="true" /> : <Moon className="w-4 h-4" aria-hidden="true" />}
            </button>

            <Link
              to={isAuthenticated ? '/home' : '/login'}
              className="min-h-[44px] px-4 rounded-xl text-xs font-bold text-onmedia inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-sm hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              <span>{isAuthenticated ? 'Open Feed' : 'Sign In'}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>

        {mobileNavOpen && (
          <nav
            id={mobileNavId}
            aria-label="Public site navigation"
            className={cn(
              'md:hidden border-t px-4 py-3',
              isDark ? 'border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-canvas)_96%,transparent)]' : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] bg-arv-canvas'
            )}
          >
            <div className="grid grid-cols-2 gap-2">
              {NAV_LINKS.map((item) => {
                const active = canonicalPath === item.to;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileNavOpen(false)}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'min-h-[44px] rounded-xl border px-3.5 inline-flex items-center justify-between text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      active
                        ? 'border-transparent text-onmedia'
                        : isDark
                          ? 'border-white/10 text-arv-ink-muted hover:bg-white/[0.06] hover:text-onmedia'
                          : 'border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
                    )}
                    style={active ? { background: BRAND_GRADIENT } : undefined}
                  >
                    <span>{item.label}</span>
                    <ArrowRight className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
                  </Link>
                );
              })}
            </div>
          </nav>
        )}
      </header>

      {/* Main Content */}
      <main
        id="public-main-content"
        tabIndex={-1}
        className={cn('flex-1 w-full mx-auto px-4 sm:px-6 py-8 sm:py-12', plain ? 'max-w-5xl' : 'max-w-4xl')}
      >
        {plain ? (
          children
        ) : (
          <div className={cn('rounded-3xl border p-6 sm:p-10', surfaceClass)}>
            {children}
          </div>
        )}
      </main>

      {/* Footer */}
      <footer
        className={cn(
          'border-t py-8 px-4 sm:px-6',
          isDark ? 'border-white/[0.08]' : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
        )}
      >
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <p className={cn('text-xs', mutedText)}>
            © {new Date().getFullYear()} Arvdoul · Public platform documentation &amp; policies
          </p>
          <nav aria-label="Legal and support footer navigation" className="flex flex-wrap items-center gap-4 text-xs">
            <Link to="/about" className={cn('min-h-[44px] inline-flex items-center hover:underline', mutedText)}>
              About
            </Link>
            <Link to="/privacy" className={cn('min-h-[44px] inline-flex items-center hover:underline', mutedText)}>
              Privacy Policy
            </Link>
            <Link to="/terms" className={cn('min-h-[44px] inline-flex items-center hover:underline', mutedText)}>
              Terms of Service
            </Link>
            <Link to="/cookies" className={cn('min-h-[44px] inline-flex items-center hover:underline', mutedText)}>
              Cookie &amp; Ad Policy
            </Link>
            <Link to="/contact" className={cn('min-h-[44px] inline-flex items-center hover:underline', mutedText)}>
              Contact
            </Link>
            <Link to="/help" className={cn('min-h-[44px] inline-flex items-center hover:underline', mutedText)}>
              Help Center
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
