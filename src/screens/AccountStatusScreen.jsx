// src/screens/AccountStatusScreen.jsx
//
// The terminal state for a suspended or banned account. It is intentionally
// outside MainLayout and the authenticated route tree: a banned session is
// signed out before this screen is reached, so the explanation must not depend
// on a live profile read.

import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ShieldAlert, LogOut, LifeBuoy, ArrowLeft } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { getAccountRestriction, clearAccountRestriction } from '../utils/accountRestriction.js';
import { useTheme } from '../context/ThemeContext.jsx';

export default function AccountStatusScreen() {
  const navigate = useNavigate();
  const { user, authState, signOut } = useAuth();
  const { isDark } = useTheme();
  const restriction = getAccountRestriction();
  const restrictionBelongsToSession = Boolean(restriction && (!user?.uid || !restriction.uid || restriction.uid === user.uid));
  const status = (restrictionBelongsToSession ? restriction?.status : null)
    || (authState === 'banned' ? 'banned' : authState === 'suspended' ? 'suspended' : null);

  useEffect(() => {
    if (!status) navigate(user?.uid ? '/home' : '/login', { replace: true });
  }, [status, user?.uid, navigate]);

  if (!status) return null;
  const banned = status === 'banned';

  const handleSignOut = async () => {
    clearAccountRestriction();
    try {
      await signOut?.();
    } finally {
      navigate('/login', { replace: true });
    }
  };

  return (
    <main className={`arv-page flex min-h-[100dvh] w-full items-start justify-center overflow-y-auto px-4 pb-56 pt-10 sm:items-center sm:pb-10 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
      <section className="arv-glass-c w-full max-w-lg rounded-[28px] p-6 sm:p-8" role="alert" aria-labelledby="account-status-title">
        <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)]">
          <ShieldAlert className="h-6 w-6" aria-hidden="true" />
        </div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-arv-ink-muted">
          Account status
        </p>
        <h1 id="account-status-title" className="mt-1 font-display text-2xl font-bold">
          {banned ? 'This account has been banned' : 'This account is temporarily suspended'}
        </h1>
        <p className="mt-3 text-sm leading-6 text-arv-ink-secondary">
          {banned
            ? 'The account can no longer sign in to Arvdoul. If you believe this is a mistake, contact support with your account email and any relevant details.'
            : 'Sign-in is paused while the account is under review. Your data and connections remain intact; try again later or contact support for an update.'}
        </p>

        <div className="mt-6 flex flex-col gap-2 sm:flex-row">
          <Link
            to="/contact"
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-arvdoul-gradient px-4 text-sm font-semibold text-onmedia focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <LifeBuoy className="h-4 w-4" aria-hidden="true" />
            Contact support
          </Link>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl border border-arv-line bg-arv-surface-inset px-4 text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            {user?.uid ? 'Sign out' : 'Back to sign in'}
          </button>
        </div>
        <button
          type="button"
          onClick={() => navigate('/intro', { replace: true })}
          className="mt-5 inline-flex min-h-[44px] items-center gap-1.5 text-xs font-medium text-arv-ink-muted underline-offset-4 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Back to welcome
        </button>
      </section>
    </main>
  );
}
