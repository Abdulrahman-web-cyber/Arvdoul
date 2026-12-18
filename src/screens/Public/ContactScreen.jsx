// src/screens/Public/ContactScreen.jsx
import { Link } from 'react-router-dom';
import { Mail, LifeBuoy, ShieldCheck } from 'lucide-react';
import PublicPageLayout from './PublicPageLayout.jsx';
import { useTheme } from '../../context/ThemeContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';

export default function ContactScreen() {
  const { isDark } = useTheme();
  const body = isDark ? 'text-slate-200' : 'text-slate-700';
  const muted = isDark ? 'text-slate-400' : 'text-slate-600';
  const divider = isDark ? 'border-white/[0.08]' : 'border-slate-200';
  const cardClass = isDark
    ? 'bg-white/[0.03] border-white/[0.08]'
    : 'bg-slate-50/70 border-slate-200/80';

  return (
    <PublicPageLayout
      title="Contact & Support"
      description="Official contact channels for Arvdoul support, privacy requests, safety reports, and publisher inquiries."
      canonicalPath="/contact"
    >
      <article className="space-y-8">
        <header className={cn('pb-6 border-b space-y-3', divider)}>
          <p className={cn('text-xs font-medium', muted)}>
            Support &amp; Trust Channels · Arvdoul
          </p>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight">
            Contact Arvdoul
          </h1>
          <p className={cn('text-base leading-relaxed max-w-2xl', body)}>
            Reach the Arvdoul team for account assistance, privacy and data requests, moderation
            appeals, or advertising and publisher inquiries.
          </p>
        </header>

        <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className={cn('p-5 rounded-2xl border space-y-3', cardClass)}>
            <div className="flex items-center gap-2.5">
              <Mail className="w-5 h-5 text-arvdoul-purple" aria-hidden="true" />
              <h2 className="text-base font-bold">Direct Email Support</h2>
            </div>
            <p className={cn('text-sm leading-relaxed', muted)}>
              For privacy inquiries, data protection requests (NDPA / GDPR), legal notices, or
              publisher correspondence:
            </p>
            <a
              href="mailto:arvdoulplatforms@gmail.com"
              className="min-h-[44px] inline-flex items-center text-sm font-semibold underline"
            >
              arvdoulplatforms@gmail.com
            </a>
          </div>

          <div className={cn('p-5 rounded-2xl border space-y-3', cardClass)}>
            <div className="flex items-center gap-2.5">
              <LifeBuoy className="w-5 h-5 text-arvdoul-blue" aria-hidden="true" />
              <h2 className="text-base font-bold">In-App Help Center &amp; Tickets</h2>
            </div>
            <p className={cn('text-sm leading-relaxed', muted)}>
              Signed-in members can file tracked support tickets and browse answers on accounts,
              verification, payouts, and safety tools.
            </p>
            <Link
              to="/help"
              className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-white inline-flex items-center hover:opacity-95 transition-opacity"
              style={{ background: BRAND_GRADIENT }}
            >
              Open Help Center
            </Link>
          </div>
        </section>

        <section className={cn('pt-6 border-t space-y-2.5', divider)}>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-arvdoul-purple" aria-hidden="true" />
            <h2 className="text-base font-bold">Safety Reports &amp; Abuse</h2>
          </div>
          <p className={cn('text-sm leading-relaxed', body)}>
            Use the report action directly on any post, comment, Vibe, Spark, message, or profile to
            route urgent abuse reports to our moderation queue immediately.
          </p>
        </section>
      </article>
    </PublicPageLayout>
  );
}
