// src/screens/Public/ContactScreen.jsx
//
// Public contact & trust/safety inquiry screen for Arvdoul.

import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';
import { ArrowLeft, LifeBuoy, Mail, ShieldAlert } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';

export default function ContactScreen() {
  const { theme } = useTheme();
  const isDark = theme !== 'light';

  return (
    <div className={cn('min-h-screen transition-colors', isDark ? 'bg-[#03071B] text-slate-100' : 'bg-[#F6F8FC] text-slate-900')}>
      <Helmet>
        <title>Contact Arvdoul — Support, Trust &amp; Partnerships</title>
        <meta
          name="description"
          content="Contact Arvdoul support, privacy, moderation, and business inquiry channels."
        />
      </Helmet>

      <header className={cn('border-b', isDark ? 'border-white/[0.08] bg-[#080F2E]/80' : 'border-slate-200 bg-white/90')}>
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link
            to="/"
            className={cn(
              'min-h-[44px] inline-flex items-center gap-2 text-sm font-semibold rounded-xl px-2 -ml-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
              isDark ? 'text-slate-200 hover:bg-white/[0.06]' : 'text-slate-800 hover:bg-slate-100'
            )}
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Back to Arvdoul</span>
          </Link>
          <nav aria-label="Public navigation" className="flex items-center gap-4 text-xs sm:text-sm font-medium">
            <Link to="/about" className="hover:underline">About</Link>
            <Link to="/privacy" className="hover:underline">Privacy</Link>
            <Link to="/terms" className="hover:underline">Terms</Link>
          </nav>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-8">
        <div className="space-y-3">
          <span
            className="inline-block text-xs font-bold uppercase tracking-widest text-white px-3 py-1 rounded-md"
            style={{ background: BRAND_GRADIENT }}
          >
            Contact &amp; Support
          </span>
          <h1 className="text-3xl font-extrabold tracking-tight">Get in Touch with Arvdoul</h1>
          <p className={cn('text-sm sm:text-base leading-relaxed', isDark ? 'text-slate-300' : 'text-slate-600')}>
            Reach our team for account assistance, privacy requests, content safety escalations, or creator partnership questions.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <section className={cn('rounded-2xl border p-6 space-y-3', isDark ? 'bg-[#080F2E] border-white/[0.08]' : 'bg-white border-slate-200')}>
            <Mail className="w-5 h-5 text-sky-500" aria-hidden="true" />
            <h2 className="text-base font-bold">Direct Email Support</h2>
            <p className={cn('text-sm leading-relaxed', isDark ? 'text-slate-300' : 'text-slate-600')}>
              For account, press, or privacy inquiries, reach us directly at:
            </p>
            <a
              href="mailto:arvdoulplatforms@gmail.com"
              className="inline-flex min-h-[44px] items-center text-sm font-bold text-sky-500 hover:underline break-all"
            >
              arvdoulplatforms@gmail.com
            </a>
          </section>

          <section className={cn('rounded-2xl border p-6 space-y-3', isDark ? 'bg-[#080F2E] border-white/[0.08]' : 'bg-white border-slate-200')}>
            <ShieldAlert className="w-5 h-5 text-amber-500" aria-hidden="true" />
            <h2 className="text-base font-bold">Safety, Appeals &amp; In-App Help</h2>
            <p className={cn('text-sm leading-relaxed', isDark ? 'text-slate-300' : 'text-slate-600')}>
              Signed-in members can file tracked support tickets or moderation reports directly inside the Help Center.
            </p>
            <Link
              to="/help"
              className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-bold text-sky-500 hover:underline"
            >
              <LifeBuoy className="w-4 h-4" aria-hidden="true" />
              <span>Open Help Center</span>
            </Link>
          </section>
        </div>
      </main>
    </div>
  );
}
