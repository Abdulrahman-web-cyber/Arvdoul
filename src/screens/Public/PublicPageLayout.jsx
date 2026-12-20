// src/screens/Public/PublicPageLayout.jsx
import { Link } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { Sun, Moon, ArrowRight } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { BRAND_GRADIENT, brandCanvasBackground } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';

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
  children,
}) {
  const { isDark, toggleTheme } = useTheme();
  const { isAuthenticated } = useAuth();
  const canonicalUrl = `https://arvdoul-8057b.web.app${canonicalPath}`;

  const surfaceClass = isDark
    ? 'bg-[#080F2E]/88 border-white/[0.09] text-slate-100'
    : 'bg-white border-slate-200/90 text-slate-900 shadow-sm';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-600';

  return (
    <div
      className={cn(
        'min-h-[100dvh] flex flex-col transition-colors',
        isDark ? 'text-slate-100' : 'text-slate-900'
      )}
      style={{ background: brandCanvasBackground(isDark) }}
    >
      <Helmet>
        <title>{title ? `${title} · Arvdoul` : 'Arvdoul'}</title>
        {description && <meta name="description" content={description} />}
        <link rel="canonical" href={canonicalUrl} />
        <meta property="og:title" content={title ? `${title} · Arvdoul` : 'Arvdoul'} />
        {description && <meta property="og:description" content={description} />}
        <meta property="og:url" content={canonicalUrl} />
      </Helmet>

      {/* Top Navigation Bar (3-zone contract) */}
      <header
        className={cn(
          'sticky top-0 z-30 border-b backdrop-blur-xl',
          isDark
            ? 'bg-[#03071B]/85 border-white/[0.08]'
            : 'bg-[#F6F8FC]/90 border-slate-200/80'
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
                  className={cn(
                    'text-sm font-medium whitespace-nowrap shrink-0 transition-colors min-h-[44px] inline-flex items-center border-b-2',
                    active
                      ? isDark
                        ? 'text-white border-arvdoul-purple'
                        : 'text-slate-900 border-arvdoul-indigo'
                      : cn(
                          'border-transparent',
                          isDark ? 'text-slate-400 hover:text-white' : 'text-slate-600 hover:text-slate-900'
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
              onClick={toggleTheme}
              aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              className={cn(
                'min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark
                  ? 'border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/10'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
              )}
            >
              {isDark ? <Sun className="w-4 h-4" aria-hidden="true" /> : <Moon className="w-4 h-4" aria-hidden="true" />}
            </button>

            <Link
              to={isAuthenticated ? '/home' : '/login'}
              className="min-h-[44px] px-4 rounded-xl text-xs font-bold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-sm hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              <span>{isAuthenticated ? 'Open Feed' : 'Sign In'}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
        <div className={cn('rounded-3xl border p-6 sm:p-10', surfaceClass)}>
          {children}
        </div>
      </main>

      {/* Footer */}
      <footer
        className={cn(
          'border-t py-8 px-4 sm:px-6',
          isDark ? 'border-white/[0.08]' : 'border-slate-200/80'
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
