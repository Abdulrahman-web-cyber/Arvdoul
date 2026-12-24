// src/screens/Public/ContactScreen.jsx
//
// Public contact & trust/safety inquiry screen for Arvdoul.

import { Link } from 'react-router-dom';
import { LifeBuoy, Mail, ShieldAlert } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';
import PublicPageLayout from './PublicPageLayout.jsx';

export default function ContactScreen() {
  const { isDark } = useTheme();

  return (
    <PublicPageLayout
      title="Contact Arvdoul — Support, Trust & Partnerships"
      description="Contact Arvdoul support, privacy, moderation, and business inquiry channels."
      canonicalPath="/contact"
    >
      <div className="space-y-8">
        <div className="space-y-3">
          <span
            className="inline-block text-xs font-bold uppercase tracking-widest text-onmedia px-3 py-1 rounded-md"
            style={{ background: BRAND_GRADIENT }}
          >
            Contact &amp; Support
          </span>
          <h1 className="text-3xl font-extrabold tracking-tight">Get in Touch with Arvdoul</h1>
          <p className={cn('text-sm sm:text-base leading-relaxed', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
            Reach our team for account assistance, privacy requests, content safety escalations, or creator partnership questions.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <section className={cn('rounded-2xl border p-6 space-y-3', isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]' : 'bg-arv-canvas border-arv-line')}>
            <Mail className="w-5 h-5 text-[var(--arv-info)]" aria-hidden="true" />
            <h2 className="text-base font-bold">Direct Email Support</h2>
            <p className={cn('text-sm leading-relaxed', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
              For account, press, or privacy inquiries, reach us directly at:
            </p>
            <a
              href="mailto:arvdoulplatforms@gmail.com"
              className="inline-flex min-h-[44px] items-center text-sm font-bold text-[var(--arv-info)] hover:underline break-all"
            >
              arvdoulplatforms@gmail.com
            </a>
          </section>

          <section className={cn('rounded-2xl border p-6 space-y-3', isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] border-white/[0.08]' : 'bg-arv-canvas border-arv-line')}>
            <ShieldAlert className="w-5 h-5 text-[var(--arv-warning)]" aria-hidden="true" />
            <h2 className="text-base font-bold">Safety, Appeals &amp; In-App Help</h2>
            <p className={cn('text-sm leading-relaxed', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
              Signed-in members can file tracked support tickets or moderation reports directly inside the Help Center.
            </p>
            <Link
              to="/help"
              className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-bold text-[var(--arv-info)] hover:underline"
            >
              <LifeBuoy className="w-4 h-4" aria-hidden="true" />
              <span>Open Help Center</span>
            </Link>
          </section>
        </div>
      </div>
    </PublicPageLayout>
  );
}
