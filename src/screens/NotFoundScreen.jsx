import { useEffect } from 'react';
import { ArrowLeft, Compass, Home, Search, Film, MessageSquare, LifeBuoy, Info } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useOptionalAuth } from '../context/AuthContextValue.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';

/**
 * ARVDOUL 404 SCREEN — Design-system backed, theme-adaptive, accessible & world-class.
 */
export default function NotFoundScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useOptionalAuth() || {};

  const title = t('notFound.title', 'Page not found');
  const description = t('notFound.description', "The screen or cosmic realm you're looking for doesn't exist or has moved.");
  const goHome = t('notFound.goHome', user ? 'Back to Home' : 'Back to Arvdoul');
  const homePath = user ? '/home' : '/';

  useEffect(() => {
    document.title = `${t('notFound.title', 'Page not found')} · Arvdoul`;
  }, [t]);

  const quickLinks = user
    ? [
        { to: '/search', label: t('common.search', 'Search'), icon: Search },
        { to: '/sparks?view=reels', label: t('nav.sparks', 'Sparks'), icon: Film },
        { to: '/messages', label: t('common.messages', 'Messages'), icon: MessageSquare },
      ]
    : [
        { to: '/about', label: t('common.about', 'About'), icon: Info },
        { to: '/help', label: t('common.help', 'Help'), icon: LifeBuoy },
        { to: '/contact', label: t('common.contact', 'Contact'), icon: MessageSquare },
      ];

  const goBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) navigate(-1);
    else navigate(homePath);
  };

  return (
    <main
      id="not-found-screen"
      role="main"
      aria-labelledby="not-found-title"
      className="arv-page relative flex min-h-[100dvh] flex-col items-center justify-center overflow-hidden px-6 text-center transition-colors duration-300"
    >

      <div className="relative z-10 max-w-lg mx-auto flex flex-col items-center">
        {/* Glow Badge */}
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] text-xs font-bold uppercase tracking-wider mb-6 shadow-sm">
          <Compass className="w-3.5 h-3.5" />
          <span>{t('notFound.badge', 'Cosmic anomaly')}</span>
        </div>

        {/* 404 Display */}
        <h1
          id="not-found-title"
          className="text-8xl sm:text-9xl font-black tracking-tight mb-2 select-none"
          style={{
            backgroundImage: BRAND_GRADIENT,
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
          }}
        >
          404
        </h1>

        <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight mb-3">
          {title}
        </h2>
        
        <p className="mb-8 max-w-md text-sm text-arv-ink-secondary sm:text-base">
          {description}
        </p>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-center gap-3 w-full max-w-sm mb-10">
          <Link
            to={homePath}
            className="flex min-w-[140px] flex-1 items-center justify-center gap-2 rounded-2xl px-6 py-3 text-sm font-bold text-onmedia shadow-sm transition-all hover:scale-[1.02] hover:opacity-95 active:scale-[0.98]"
            style={{ background: BRAND_GRADIENT }}
          >
            <Home className="w-4 h-4" aria-hidden="true" />
            <span>{goHome}</span>
          </Link>

          <button
            type="button"
            onClick={goBack}
            className="arv-glass-c flex items-center justify-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-arv-ink transition-all hover:scale-[1.02] active:scale-[0.98]"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>{t('notFound.goBack', 'Go back')}</span>
          </button>
        </div>

        {/* Quick Links */}
        <div className="flex w-full items-center justify-center gap-6 border-t border-arv-line pt-6 text-xs font-semibold text-arv-ink-muted">
          {quickLinks.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              className="flex items-center gap-1.5 transition-colors hover:text-arvdoul-purple dark:hover:text-[var(--arv-brand-violet)]"
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{label}</span>
            </Link>
          ))}
        </div>
      </div>
    </main>
  );
}
